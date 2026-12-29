import { isDeepStrictEqual } from 'node:util';
import {
  type BoardNotice,
  boardDocName,
  createBoardDoc,
  getRestoreCount,
  getSchemaVersion,
  hiddenFromGuests,
  migrateBoardDoc,
  prepareFrameMarks,
  preparePlanLists,
  roots,
  SchemaTooNewError,
} from '@inkadra/doc-schema';
import { MAX_NAMED_VERSIONS } from '@inkadra/shared';
import { and, desc, eq, gt, gte, inArray, lte, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import * as Y from 'yjs';
import { CardOutcomeUnknown } from './board-writer.ts';
import type { CollabLimits, CollabServer } from './collab.ts';
import { StaleCollabEpochError } from './collab-epoch.ts';
import type { Database } from './db/client.ts';
import { boardDoc, boardRestore, boardVersion } from './db/schema.ts';
import { prepareImageDrawings } from './image-drawing.ts';

/**
 * Saved states of board documents (decision 0013): automatic versions taken while a board is
 * edited (the state a store replaces), named ones people save, and the state a restore replaced.
 * Each is a full Yjs update.
 *
 * Files are not copied into versions: a version refers to assets by id like the live board.
 * Anything that ever removes files nobody uses must therefore also look inside
 * `board_version`, because restoring a version can bring a file back onto a board.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** The collaboration server takes an automatic version at most this often. */
export const AUTO_VERSION_EVERY_MS = HOUR;
/** Every automatic version is kept this long. */
export const HOURLY_KEEP_MS = 48 * HOUR;
/** The newest automatic version of each day (UTC) is kept this long. */
export const DAILY_KEEP_MS = 30 * DAY;
/** Restore backups follow the same retention as automatic versions. */
export const RESTORE_KEEP_MS = DAILY_KEEP_MS;
/** Bound direct restores too, including boards edited during every backup write. */
const RESTORE_TIMEOUT_MS = 10_000;
const MAX_RESTORE_ATTEMPTS = 10;

/**
 * How long an automatic version may hold up the store it is taken in, for each lock and for each
 * statement: a named save, a rename or the retention may hold what it needs, and a store at
 * shutdown has three seconds in all (SHUTDOWN_STORE_MS).
 * shortcut: a board too big to copy in that time (20 MB take about half a second) gets no
 * automatic versions; copy them outside the store if the log shows it happens.
 */
const AUTO_VERSION_LOCK_MS = 300;
const AUTO_VERSION_STATEMENT_MS = 1500;

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

export interface VersionState {
  state: Uint8Array;
  schemaVersion: number;
  elementCount: number;
}

export function snapshot(doc: Y.Doc): VersionState {
  return {
    state: Y.encodeStateAsUpdate(doc),
    schemaVersion: getSchemaVersion(doc),
    elementCount: roots(doc).elements.size,
  };
}

/** Whether a board's state passes the demo's caps (decision 0084); always without caps. */
export const withinLimits = (limits: CollabLimits | undefined, snap: VersionState) =>
  !limits || (snap.state.byteLength <= limits.stateBytes && snap.elementCount <= limits.elements);

/** Versions of one board are written one at a time, so counts and the cadence hold. */
async function lockBoard(tx: Tx, boardId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`board_version:${boardId}`}))`);
}

const startOfUtcDay = (at: Date) => new Date(Math.floor(at.getTime() / DAY) * DAY);

async function expireEarlierVersions(tx: Tx, boardId: string, kind: 'auto' | 'restore', now: Date) {
  await tx
    .update(boardVersion)
    .set({ expiresAt: sql`${boardVersion.createdAt} + interval '48 hours'` })
    .where(
      and(
        eq(boardVersion.boardId, boardId),
        eq(boardVersion.kind, kind),
        gte(boardVersion.createdAt, startOfUtcDay(now)),
      ),
    );
}

/**
 * Called by the collaboration server in the transaction of a store, before it writes, when an
 * automatic version may be due: saves the board as it is stored until now, unless it has an
 * automatic version from the last hour. Saving what the store replaces, not what it brings, keeps
 * the end of a session even when the next one starts with a mistake. The version is dated `now`,
 * the last moment the board was like that, as a restore's backup is.
 * The newest automatic version of a day is the one kept for 30 days, so the earlier ones of the
 * same day go back to 48 hours.
 * Returns the latest automatic version's time, so the caller can skip checks for an hour, or null
 * when there is none: nothing was stored yet, or the board's latest version is already the same.
 * A savepoint with short timeouts of its own: when it fails, or something it needs is locked, the
 * store goes on without it and the next one tries again.
 */
export async function takeAutoVersion(
  db: Pick<Database, 'transaction'>,
  boardId: string,
  now: Date,
  /** The cards of the stored board, for when its index is missing or behind. */
  storedCards: number,
): Promise<Date | null> {
  return db.transaction(async (tx) => {
    const [before] = await tx.execute<{ lock: string; statement: string }>(sql`
      select current_setting('lock_timeout') as lock,
        current_setting('statement_timeout') as statement`);
    await setTimeouts(tx, `${AUTO_VERSION_LOCK_MS}`, `${AUTO_VERSION_STATEMENT_MS}`);
    const takenAt = await autoVersion(tx, boardId, now, storedCards);
    // Only a rollback to the savepoint puts them back by itself.
    if (before) await setTimeouts(tx, before.lock, before.statement);
    return takenAt;
  });
}

const setTimeouts = (tx: Tx, lock: string, statement: string) =>
  tx.execute(sql`select set_config('lock_timeout', ${lock}, true),
    set_config('statement_timeout', ${statement}, true)`);

async function autoVersion(tx: Tx, boardId: string, now: Date, storedCards: number) {
  await lockBoard(tx, boardId);
  const [recent] = await tx
    .select({ createdAt: boardVersion.createdAt })
    .from(boardVersion)
    .where(
      and(
        eq(boardVersion.boardId, boardId),
        eq(boardVersion.kind, 'auto'),
        gt(boardVersion.createdAt, new Date(now.getTime() - AUTO_VERSION_EVERY_MS)),
      ),
    )
    .orderBy(desc(boardVersion.createdAt))
    .limit(1);
  if (recent) return recent.createdAt;
  const [stored] = await tx
    .select({
      elementCount: sql<number | null>`case when ${boardDoc.indexedAt} >= ${boardDoc.updatedAt}
          then (${boardDoc.counts}->>'elementCount')::int end`,
      // Its columns by name: Drizzle leaves out the table, and here they would be the version's.
      saved: sql<boolean | null>`(
          select v.size = board_doc.size and v.state = board_doc.state
          from board_version v where v.board_id = ${boardId}
          order by v.created_at desc, v.id desc limit 1)`,
    })
    .from(boardDoc)
    .where(eq(boardDoc.boardId, boardId));
  if (!stored || stored.saved) return null;
  const elementCount = stored.elementCount ?? storedCards;
  await expireEarlierVersions(tx, boardId, 'auto', now);
  // Copied inside the database: a large board is not read into this process.
  await tx.execute(sql`
      insert into board_version
        (board_id, kind, state, schema_version, size, element_count, created_at, expires_at)
      select board_id, 'auto', state, schema_version, size, ${elementCount}::int,
        ${now.toISOString()}::timestamptz,
        ${new Date(now.getTime() + DAILY_KEEP_MS).toISOString()}::timestamptz
      from board_doc where board_id = ${boardId}`);
  return now;
}

const stateColumns = (snap: VersionState) => ({
  state: snap.state,
  schemaVersion: snap.schemaVersion,
  size: snap.state.byteLength,
  elementCount: snap.elementCount,
});

/**
 * Retention, run hourly by the worker: automatic and restore versions are kept 48 hours,
 * then the newest of each kind per day (UTC) 30 days; named versions until deleted.
 * Keepers are worked out again on every run, so a day whose kept version was named or
 * deleted keeps its next newest one, as long as that one is still within its 48 hours.
 */
export async function applyVersionRetention(db: Database, now = new Date()) {
  return db.transaction(async (tx) => {
    // Ranks every automatic version: on a large instance this may outlast the pool's statement
    // limit (#800), which is for requests.
    await tx.execute(sql`set local statement_timeout = 0`);
    return retain(tx, now);
  });
}

async function retain(db: Tx, now: Date) {
  await db.execute(sql`
    with ranked as (
      select id, created_at + case
          when row_number() over (
            partition by board_id, kind, (created_at at time zone 'UTC')::date
            order by created_at desc, id desc
          ) = 1 then interval '30 days'
          else interval '48 hours'
        end as expires
      from board_version
      where kind in ('auto', 'restore')
    )
    update board_version v set expires_at = r.expires
    from ranked r
    where v.id = r.id and v.kind in ('auto', 'restore')
      and v.expires_at is distinct from r.expires`);
  const removed = await db
    .delete(boardVersion)
    .where(and(inArray(boardVersion.kind, ['auto', 'restore']), lte(boardVersion.expiresAt, now)))
    .returning({ id: boardVersion.id });
  return { removed: removed.length };
}

/** Saves a named version, unless the board already has the most it may keep. */
export async function insertNamedVersion(
  db: Database,
  input: SaveVersion,
  snap: VersionState,
  fence?: Fence,
): Promise<SaveVersionResult> {
  return db.transaction(async (tx) => {
    await fence?.(tx);
    await lockBoard(tx, input.boardId);
    if ((await countNamed(tx, input.boardId)) >= MAX_NAMED_VERSIONS)
      return { ok: false, reason: 'limit' } as const;
    if (expired(input.expiresAt)) return { ok: false, reason: 'expired' } as const;
    const [row] = await tx
      .insert(boardVersion)
      .values({
        boardId: input.boardId,
        kind: 'named',
        name: input.name,
        createdBy: input.userId,
        ...stateColumns(snap),
        createdAt: new Date(),
      })
      .returning({ id: boardVersion.id });
    if (!row) throw new Error('Version insert returned nothing');
    return { ok: true, versionId: row.id } as const;
  });
}

async function countNamed(tx: Tx, boardId: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(boardVersion)
    .where(and(eq(boardVersion.boardId, boardId), eq(boardVersion.kind, 'named')));
  return row?.n ?? 0;
}

/**
 * Names a version. Naming an automatic or restore version makes it `named`, so retention
 * keeps it, and counts towards the board's limit of named versions.
 */
export async function nameVersion(
  db: Database,
  input: { boardId: string; versionId: string; name: string },
): Promise<{ ok: true } | { ok: false; reason: 'missing' | 'limit' }> {
  return db.transaction(async (tx) => {
    await lockBoard(tx, input.boardId);
    const [row] = await tx
      .select({ kind: boardVersion.kind })
      .from(boardVersion)
      .where(and(eq(boardVersion.id, input.versionId), eq(boardVersion.boardId, input.boardId)));
    if (!row) return { ok: false, reason: 'missing' } as const;
    if (row.kind !== 'named' && (await countNamed(tx, input.boardId)) >= MAX_NAMED_VERSIONS)
      return { ok: false, reason: 'limit' } as const;
    await tx
      .update(boardVersion)
      .set({ name: input.name, kind: 'named', expiresAt: null })
      .where(eq(boardVersion.id, input.versionId));
    return { ok: true } as const;
  });
}

/**
 * The stored state of a version as a document of the current schema. Throws
 * SchemaTooNewError for a version saved by a newer build.
 */
export function versionDoc(row: { state: Uint8Array }, boardId: string): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, row.state);
  migrateBoardDoc(doc, boardId);
  // Its plan lists and frame marks as the live board has them, so an unchanged list compares as
  // the same.
  preparePlanLists(doc);
  prepareFrameMarks(doc);
  return doc;
}

const GUEST_HIDDEN = 'guestHidden';

/** Same content: Yjs types by their JSON (rich text as XML, with its marks), values deeply. */
function same(a: unknown, b: unknown): boolean {
  if (a instanceof Y.AbstractType || b instanceof Y.AbstractType) {
    if (!(a instanceof Y.AbstractType && b instanceof Y.AbstractType)) return false;
    if (a.constructor !== b.constructor) return false;
    // Not as JSON text: the order of a Y.Map's keys can differ between two loads of one content.
    return isDeepStrictEqual(a.toJSON(), b.toJSON());
  }
  return isDeepStrictEqual(a, b);
}

/**
 * Writes the content of `version` on top of `live` as one change: elements missing from the
 * version are removed, elements only in the version are added back, and fields that differ
 * are set, so the CRDT history goes on and concurrent edits still merge. Fields left alone
 * are not touched, so a card edited since only changes where it differs.
 * Nested note text, checklist items and strokes are replaced wholesale when different:
 * offline edits inside the replaced Yjs types do not merge into their replacements.
 *
 * Cards present in both keep their current hiding, including containers (decision 0013):
 * a restore never shows guests a card hidden since the version was taken. Cards brought back keep
 * the flag they had in the version. Comments, reviews and picks live in Postgres and are not
 * touched.
 *
 * Returns the board's new restore count, or null when nothing changed and nothing was counted.
 */
export function writeVersionOver(live: Y.Doc, version: Y.Doc): number | null {
  const now = roots(live);
  const then = roots(version);
  const lookup = (id: string) => {
    const map = now.elements.get(id);
    return map
      ? { guestHidden: map.get(GUEST_HIDDEN) === true, parent: map.get('parent') as string | null }
      : undefined;
  };
  let count: number | null = null;
  live.transact((tr) => {
    const hidden = [...now.elements.keys()].filter(
      (id) => then.elements.has(id) && hiddenFromGuests(id, lookup),
    );
    for (const id of [...now.elements.keys()]) if (!then.elements.has(id)) now.elements.delete(id);
    for (const [id, source] of then.elements.entries()) {
      const target = now.elements.get(id);
      if (!target) {
        now.elements.set(id, source.clone());
        continue;
      }
      for (const key of [...target.keys()])
        if (key !== GUEST_HIDDEN && !source.has(key)) target.delete(key);
      for (const [key, value] of source.entries()) {
        if (key === GUEST_HIDDEN || same(target.get(key), value)) continue;
        target.set(key, value instanceof Y.AbstractType ? value.clone() : value);
      }
    }
    for (const id of hidden)
      if (!hiddenFromGuests(id, lookup)) now.elements.get(id)?.set(GUEST_HIDDEN, true);
    prepareImageDrawings(live);
    // A version saved before the lists were prepared brings them back as they were then.
    preparePlanLists(live);
    prepareFrameMarks(live);
    // The storyboard's aspect and animatic sound track come back with the frames.
    for (const key of ['aspect', 'animaticAudio']) {
      const value = then.meta.get(key);
      if (same(now.meta.get(key), value)) continue;
      if (value === undefined) now.meta.delete(key);
      else now.meta.set(key, value);
    }
    // A restore that changed the board counts itself in the same transaction (decision 0109): a
    // client that edited the older board offline sees the count move before it sends its edits.
    if (tr.changed.size > 0 || tr.deleteSet.clients.size > 0) {
      count = getRestoreCount(live) + 1;
      now.meta.set('restores', count);
    }
  });
  return count;
}

export interface SaveVersion {
  boardId: string;
  name: string;
  userId: string;
  /** Epoch ms: past it nothing is saved (queued saves whose sender stopped waiting). */
  expiresAt?: number;
}

export type SaveVersionResult =
  { ok: true; versionId: string } | { ok: false; reason: 'limit' | 'expired' | 'too_large' };

export interface RestoreVersion {
  boardId: string;
  versionId: string;
  userId: string;
  /** Epoch ms: past it the board is not touched. */
  expiresAt?: number;
}

export type RestoreVersionResult =
  | { ok: true; backupId: string }
  | { ok: false; reason: 'missing' | 'too_new' | 'expired' | 'too_large' };

/**
 * Versions that need the live document: a named save captures what people see, and a restore
 * writes where the document is live (decision 0014). The other operations only touch
 * Postgres.
 */
export interface VersionWriter {
  save(input: SaveVersion): Promise<SaveVersionResult>;
  restore(input: RestoreVersion): Promise<RestoreVersionResult>;
}

const expired = (at?: number) => at !== undefined && Date.now() > at;

/** The stored document of a board nobody has open, as the collaboration server loads it. */
async function storedDoc(db: Database, boardId: string): Promise<Y.Doc> {
  const [row] = await db.select().from(boardDoc).where(eq(boardDoc.boardId, boardId));
  if (!row) return createBoardDoc(boardId);
  return versionDoc(row, boardId);
}

/**
 * Versions through a collaboration server in the same process (`all`, `collab`). The restore
 * is applied through a Hocuspocus direct connection like a clip, and closes like one: the
 * document is stored after the usual debounce, and a store that fails keeps it in memory.
 */
export function directVersionWriter(
  collab: CollabServer,
  db: Database,
  log?: Logger,
  /** The demo's caps: a board past them is not copied into a version (decision 0084). */
  limits?: CollabLimits,
): VersionWriter {
  return {
    async save({ boardId, name, userId, expiresAt }) {
      // Superseded (F-24): its live copy may be older than the newer collab process's.
      if (collab.isSuperseded()) return { ok: false, reason: 'expired' };
      // An open document is newer than what is stored; one nobody has open is not loaded
      // just to be read, which would store it again on unload.
      const live = collab.hocuspocus.documents.get(boardDocName(boardId));
      const snap = snapshot(live ?? (await storedDoc(db, boardId)));
      if (!withinLimits(limits, snap)) return { ok: false, reason: 'too_large' };
      if (expired(expiresAt)) return { ok: false, reason: 'expired' };
      try {
        return await insertNamedVersion(
          db,
          { boardId, name, userId, expiresAt },
          snap,
          collab.fenceWrite,
        );
      } catch (err) {
        if (err instanceof StaleCollabEpochError) return { ok: false, reason: 'expired' };
        throw err;
      }
    },

    async restore({ boardId, versionId, userId, expiresAt = Date.now() + RESTORE_TIMEOUT_MS }) {
      const [row] = await db
        .select({
          state: boardVersion.state,
          kind: boardVersion.kind,
          name: boardVersion.name,
          createdAt: boardVersion.createdAt,
        })
        .from(boardVersion)
        .where(and(eq(boardVersion.id, versionId), eq(boardVersion.boardId, boardId)));
      if (!row) return { ok: false, reason: 'missing' };
      // Superseded (F-24): nothing it changes is stored, so it must not say the board went back.
      if (collab.isSuperseded()) return { ok: false, reason: 'expired' };
      let old: Y.Doc;
      try {
        old = versionDoc(row, boardId);
      } catch (err) {
        if (err instanceof SchemaTooNewError) return { ok: false, reason: 'too_new' };
        throw err;
      }
      if (expired(expiresAt)) return { ok: false, reason: 'expired' };

      // What the version brings back goes on the account of the person restoring (decision 0150).
      const connection = await collab.openFor(boardId, userId);
      let backupId: string | undefined;
      let written = false;
      let count: number | null = null;
      try {
        const doc = connection.document;
        if (!doc) throw new Error('direct connection closed');
        // Saved before anything changes, so the board can always go back.
        let before = snapshot(doc);
        if (!withinLimits(limits, before)) return { ok: false, reason: 'too_large' };
        try {
          backupId = await insertBackup(db, boardId, userId, before, collab.fenceWrite);
        } catch (err) {
          if (err instanceof StaleCollabEpochError) return { ok: false, reason: 'expired' };
          throw err;
        }
        for (
          let attempt = 0;
          !written &&
          !expired(expiresAt) &&
          !collab.isSuperseded() &&
          attempt < MAX_RESTORE_ATTEMPTS;
          attempt += 1
        ) {
          let changed: VersionState | null = null;
          await connection.transact((live) => {
            // Superseded meanwhile (F-24): nothing it writes would be stored.
            if (expired(expiresAt) || collab.isSuperseded()) return;
            const current = snapshot(live);
            // A state vector misses deletion-only edits. Compare full updates, including
            // their delete sets, and persist every intervening edit before replacing it.
            if (!Buffer.from(current.state).equals(before.state)) {
              changed = current;
              return;
            }
            count = writeVersionOver(live, old);
            written = true;
          });
          if (changed) {
            before = changed;
            const id = backupId;
            const backup = stateColumns(before);
            const updated = await db
              .transaction(async (tx) => {
                await collab.fenceWrite(tx);
                return (
                  tx
                    .update(boardVersion)
                    .set(backup)
                    // Only while it is still the backup: once someone names it, it is theirs.
                    .where(and(eq(boardVersion.id, id), eq(boardVersion.kind, 'restore')))
                    .returning({ id: boardVersion.id })
                );
              })
              .catch((err) => {
                // Superseded meanwhile (F-24): the loop ends, and nothing was written.
                if (err instanceof StaleCollabEpochError) return null;
                throw err;
              });
            if (updated === null) break;
            if (updated.length === 0)
              throw new Error('Restore backup was deleted or named meanwhile');
          }
        }
        if (!written) {
          return { ok: false, reason: 'expired' };
        }
        // After the document, never before: a record must not claim a restore that did not
        // happen. If it fails the restore stands without its record (decision 0112).
        // shortcut: one retry, then only a log line and clients say "details unknown"; a
        // durable outbox is the upgrade if records go missing in practice.
        if (count !== null) {
          const record = {
            boardId,
            count,
            restoredBy: userId,
            versionId,
            versionKind: row.kind,
            versionName: row.name,
            versionCreatedAt: row.createdAt,
          };
          try {
            const fence = collab.fenceWrite;
            await recordRestore(db, record, fence).catch((err) => {
              if (err instanceof StaleCollabEpochError) throw err;
              return recordRestore(db, record, fence);
            });
          } catch (err) {
            // Superseded after it wrote (F-24): this process stores nothing more, but the
            // people on the board hold the restored board and send it to the newer process.
            if (err instanceof StaleCollabEpochError)
              throw new CardOutcomeUnknown(
                'Restore outcome unknown: another collab process took over meanwhile.',
                { cause: err },
              );
            log?.error({ err, boardId, count }, 'restore not recorded');
          }
        }
        const notice: BoardNotice = { type: 'restored', versionId };
        doc.broadcastStateless(JSON.stringify(notice));
        return { ok: true, backupId };
      } finally {
        if (backupId && !written) {
          try {
            await db
              .delete(boardVersion)
              .where(and(eq(boardVersion.id, backupId), eq(boardVersion.kind, 'restore')));
          } catch (err) {
            log?.error({ err, boardId, backupId }, 'failed restore backup not removed');
          }
        }
        try {
          await connection.disconnect({ unloadImmediately: false });
        } catch (err) {
          log?.error({ err, boardId }, 'direct connection not closed cleanly');
        }
      }
    },
  };
}

/** First in a transaction of a collab process: refuses once a newer one took over (F-24). */
type Fence = (tx: Tx) => Promise<void>;

async function insertBackup(
  db: Database,
  boardId: string,
  userId: string,
  snap: VersionState,
  fence: Fence,
) {
  const now = new Date();
  return db.transaction(async (tx) => {
    await fence(tx);
    await lockBoard(tx, boardId);
    await expireEarlierVersions(tx, boardId, 'restore', now);
    const [row] = await tx
      .insert(boardVersion)
      .values({
        boardId,
        kind: 'restore',
        createdBy: userId,
        ...stateColumns(snap),
        createdAt: now,
        expiresAt: new Date(now.getTime() + RESTORE_KEEP_MS),
      })
      .returning({ id: boardVersion.id });
    if (!row) throw new Error('Version insert returned nothing');
    return row.id;
  });
}

/** Restores of a board kept in `board_restore`; older ones are removed as new ones come. */
export const MAX_RESTORE_RECORDS = 50;

/**
 * Records a restore that changed the board (decision 0112). A record with the same count is
 * replaced: it belongs to a restore whose document was never stored, or to a count a writer set
 * back (decision 0109). Other records stay, whatever order they are saved in; the most recently
 * saved ones are kept.
 */
export async function recordRestore(
  db: Database,
  values: typeof boardRestore.$inferInsert,
  fence?: Fence,
) {
  await db.transaction(async (tx) => {
    await fence?.(tx);
    await lockBoard(tx, values.boardId);
    await tx
      .insert(boardRestore)
      .values(values)
      .onConflictDoUpdate({
        target: [boardRestore.boardId, boardRestore.count],
        set: {
          restoredBy: values.restoredBy ?? null,
          versionId: values.versionId,
          versionKind: values.versionKind,
          versionName: values.versionName ?? null,
          versionCreatedAt: values.versionCreatedAt,
          createdAt: sql`now()`,
        },
      });
    await tx.execute(sql`
      delete from board_restore where board_id = ${values.boardId} and id not in (
        select id from board_restore where board_id = ${values.boardId}
        order by created_at desc, count desc limit ${MAX_RESTORE_RECORDS})`);
  });
}
