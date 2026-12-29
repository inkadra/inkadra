import { linkedLocation, linkedPlan } from '@inkadra/canvas-core';
import {
  CATALOG_UUID,
  compareZ,
  type Element,
  getAnimaticAudio,
  noteImageAssetIds,
  readElement,
  roots,
} from '@inkadra/doc-schema';
import type { ServerRole } from '@inkadra/shared';
import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import postgres from 'postgres';
import * as Y from 'yjs';
import { leaveUploadBoard } from '../access.ts';
import { docCounts, openTasks, unsortedInDoc } from '../board-preview.ts';
import { reviveUsed } from '../classifications.ts';
import type { Database } from '../db/client.ts';
import {
  asset,
  board,
  boardAsset,
  boardAssetApproval,
  boardDoc,
  boardElementIndex,
  project,
} from '../db/schema.ts';
import { boardProblem, recordProblem } from '../monitor/problems.ts';
import type { MonitorStore } from '../monitor/store.ts';
import { elementAssetIds } from '../share-links.ts';
import { settledWithin } from '../shutdown.ts';

/** One row of board_element_index, before the board and project ids are added. */
export interface IndexEntry {
  elementId: string;
  type: string;
  title: string;
  text: string;
  tags: string[];
  assetId: string | null;
  data: Record<string, unknown> | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TEXT = 20_000;

/** Plain text of a Tiptap note, paragraphs separated by spaces. */
export function fragmentText(fragment: Y.XmlFragment): string {
  const parts: string[] = [];
  const walk = (node: Y.XmlElement | Y.XmlText | Y.XmlFragment) => {
    if (node instanceof Y.XmlText) {
      parts.push(node.toString().replace(/<[^>]*>/g, ''));
      return;
    }
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlText || child instanceof Y.XmlElement) walk(child);
    }
    parts.push(' ');
  };
  walk(fragment);
  return clean(parts.join(''));
}

function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function join(...parts: Array<string | undefined | null | string[]>): string {
  return clean(parts.flat().filter(Boolean).join(' ')).slice(0, MAX_TEXT);
}

function uuidOrNull(id: string | undefined): string | null {
  return id && UUID.test(id) ? id : null;
}

/** A, B, … Z, AA: the same letters as frameLetter in @inkadra/canvas-core. */
function letter(n: number): string {
  let s = '';
  for (let i = n; i >= 0; i = Math.floor(i / 26) - 1) s = String.fromCharCode(65 + (i % 26)) + s;
  return s;
}

/**
 * Shot numbers that frames without a label show (scene number + letter, in order), as the
 * storyboard computes them, so a search finds "4C" too.
 */
export function autoFrameLabels(elements: readonly Element[]): Map<string, string> {
  const scenes = new Map<string, string>();
  for (const el of elements) if (el.type === 'scene') scenes.set(el.id, el.number);
  const byScene = new Map<string, Element[]>();
  for (const el of elements) {
    if (el.type !== 'frame' || !el.parent || !scenes.has(el.parent)) continue;
    byScene.set(el.parent, [...(byScene.get(el.parent) ?? []), el]);
  }
  const labels = new Map<string, string>();
  for (const [sceneId, frames] of byScene) {
    frames.sort(compareZ);
    frames.forEach((f, i) => {
      labels.set(f.id, `${scenes.get(sceneId)}${letter(i)}`);
    });
  }
  return labels;
}

/** What search sees of one element. Rich text comes from the note body. */
export function entryFor(el: Element, body: string, autoLabel?: string): IndexEntry {
  const base = {
    elementId: el.id,
    type: el.type,
    tags: [...new Set((el.tags ?? []).map((t) => t.toLowerCase()))],
    assetId: null as string | null,
    data: null as Record<string, unknown> | null,
  };
  switch (el.type) {
    case 'note': {
      const title = body.slice(0, 80);
      return { ...base, title, text: join(body) };
    }
    case 'image':
    case 'file':
      return {
        ...base,
        title: el.caption?.slice(0, 80) ?? '',
        text: join(el.caption),
        assetId: uuidOrNull(el.assetId),
      };
    case 'link':
      return {
        ...base,
        title: el.title ?? el.url,
        text: join(el.title, el.description, el.url),
        assetId: uuidOrNull(el.imageAssetId),
      };
    case 'todo':
      return {
        ...base,
        title: el.title ?? el.items[0]?.text ?? '',
        // First, never cut off: the UUID of a kind added to the catalog, whose uses are counted
        // (decision 0136).
        text: join(
          el.list && CATALOG_UUID.test(el.list) ? el.list : undefined,
          el.title,
          el.items.map((i) => i.text),
        ),
      };
    case 'color':
      return { ...base, title: el.label ?? el.hex, text: join(el.label, el.hex) };
    case 'column':
    case 'section':
      return { ...base, title: el.title, text: join(el.title) };
    case 'board':
      return { ...base, title: '', text: '' };
    case 'map':
      return {
        ...base,
        title: el.name || el.address || '',
        text: join(el.name, el.address),
        assetId: uuidOrNull(el.imageAssetId),
      };
    case 'plan': {
      // Labels of icons and the texts written on the plan, as on the card; makes and notes of
      // icons and labels of walls and openings (decision 0104); the notes of blocking positions,
      // the last one's in `stepNote` since version 26 (decision 0119).
      const words = [
        ...(el.icons ?? []).flatMap((i) => [
          i.label,
          i.make,
          i.note,
          i.stepNote,
          ...(i.steps ?? []).map((step) => step.note),
        ]),
        ...(el.shapes ?? []).map((s) => s.text),
        ...(el.walls ?? []).map((w) => w.label),
        ...(el.openings ?? []).map((o) => o.label),
      ].filter((w): w is string => !!w);
      // `autoLabel`: the name of the location it links to. A setup says whose it is: a listing
      // of plans names the bases only (a setup has no title of its own, decision 0117).
      return {
        ...base,
        title: el.title ?? '',
        text: join(el.title, autoLabel, words),
        data: el.variantOf ? { variantOf: el.variantOf } : null,
      };
    }
    case 'table': {
      const cells = el.rows.flatMap((r) => el.columns.map((c) => r.cells[c.id] ?? ''));
      return { ...base, title: cells.find(Boolean) ?? '', text: join(cells) };
    }
    case 'scene':
      return {
        ...base,
        title: join(el.number, el.title),
        text: join(el.number, el.title, el.location, el.synopsis),
        data: { number: el.number },
      };
    case 'frame': {
      // Custom classification values carry UUIDs whose uses are counted via this index
      // (decision 0136); built-in English enum codes (e.g. "cu", "handheld") are left out
      // so raw internal codes never leak into search snippets.
      const catalogId = (value: string | undefined) =>
        value && CATALOG_UUID.test(value) ? value : undefined;
      return {
        ...base,
        title: el.label ?? autoLabel ?? '',
        text: join(
          catalogId(el.shot),
          catalogId(el.angle),
          catalogId(el.movement),
          el.label ?? autoLabel,
          el.action,
          el.lens,
          el.audio,
          el.dialogue,
          el.notes,
          el.location,
          el.cast,
        ),
        assetId: uuidOrNull(el.assetId),
        data: {
          scene: el.parent,
          label: el.label ?? null,
          status: el.status ?? 'draft',
          durationMs: el.durationMs ?? null,
        },
      };
    }
    case 'arrow':
      return { ...base, title: el.label ?? '', text: join(el.label) };
    case 'character':
      return {
        ...base,
        title: el.name,
        text: join(
          el.name,
          el.role,
          el.age,
          el.description,
          el.actor,
          el.nickname,
          el.profession,
          el.origin,
          el.appearance,
          el.wants,
          el.fears,
          el.arc,
          el.costume,
          el.relations?.map((r) => r.label),
          el.contact,
          el.notes,
          el.scenes,
        ),
        assetId: uuidOrNull(el.assetId),
        data: { role: el.role ?? null },
      };
    case 'location':
      return {
        ...base,
        title: el.name,
        text: join(el.name, el.address, el.light, el.availability, el.contact, el.notes, el.scenes),
        assetId: uuidOrNull(el.assetId),
        data: { setting: el.setting ?? null },
      };
  }
}

type ReadElements = Array<{ el: Element; map: Y.Map<unknown> }>;

/** Every valid element of a document. Elements a newer client wrote are skipped. */
function readElements(doc: Y.Doc): ReadElements {
  const read: ReadElements = [];
  for (const map of roots(doc).elements.values()) {
    const el = readElement(map);
    if (el) read.push({ el, map });
  }
  return read;
}

/** Entries for every valid element of a document (`read`: its elements, if already read). */
export function entriesFor(doc: Y.Doc, read = readElements(doc)): IndexEntry[] {
  const labels = autoFrameLabels(read.map((r) => r.el));
  // A plan is found by the live names of what it links to (decision 0104): the characters its
  // actors play and its location, as they read now.
  const byId = new Map(read.map((r) => [r.el.id, r.el]));
  return read.map(({ el, map }) => {
    const body = map.get('body');
    const text = body instanceof Y.XmlFragment ? fragmentText(body) : '';
    if (el.type === 'plan')
      return entryFor(linkedPlan(el, byId), text, linkedLocation(el, byId)?.name);
    return entryFor(el, text, labels.get(el.id));
  });
}

/** A file id as the index keeps it: a uuid, in lower case as Postgres writes it; else null. */
function fileId(id: string | undefined): string | null {
  return uuidOrNull(id)?.toLowerCase() ?? null;
}

/**
 * The files one card shows (decision 0148): what it shows, the video a still was taken from and
 * the pictures in a note. `map` is the card in the document, for the note's body.
 */
export function cardAssetIds(el: Element, map: Y.Map<unknown>): Set<string> {
  const ids = new Set<string>();
  const add = (id: string | undefined) => {
    const valid = fileId(id);
    if (valid) ids.add(valid);
  };
  for (const id of elementAssetIds(el)) add(id);
  if ((el.type === 'image' || el.type === 'frame') && el.source?.kind === 'uploaded-video')
    add(el.source.assetId);
  const body = map.get('body');
  if (body instanceof Y.XmlFragment) for (const id of noteImageAssetIds(body)) add(id);
  return ids;
}

/** The animatic's sound, a file the board shows outside its cards, if any. */
export function docLevelAssetId(doc: Y.Doc): string | null {
  return fileId(getAnimaticAudio(doc)?.assetId);
}

/**
 * Every file a board document shows its people (decision 0148): what its cards show (cardAssetIds)
 * and the animatic's sound. Lower case, as Postgres writes uuids.
 */
export function docAssetIds(doc: Y.Doc, read = readElements(doc)): Set<string> {
  const ids = new Set<string>();
  for (const { el, map } of read) for (const id of cardAssetIds(el, map)) ids.add(id);
  const sound = docLevelAssetId(doc);
  if (sound) ids.add(sound);
  return ids;
}

/**
 * Makes the board_asset rows of a board match `files`, writing only the rows that differ. A file
 * newly shown is recorded only when someone who may download it placed it there (an approval,
 * used up here), it was uploaded to this board, or every file is trusted (`trusted`: a document
 * whose files were never indexed, decision 0150); the others stay in the document and open for
 * nobody through this board. A file of the project shown for the first time leaves its upload
 * board (asset.board_id): from now on the boards that show it decide, and once none does, the
 * project role (decision 0148).
 */
async function writeBoardAssets(
  tx: Tx | Database,
  projectId: string,
  boardId: string,
  files: Set<string>,
  trusted: boolean,
) {
  const kept = await tx
    .select({ assetId: boardAsset.assetId })
    .from(boardAsset)
    .where(eq(boardAsset.boardId, boardId));
  const had = new Set(kept.map((r) => r.assetId));
  const gone = [...had].filter((id) => !files.has(id));
  let added = [...files].filter((id) => !had.has(id));
  if (!trusted && added.length > 0) {
    const allowed = new Set<string>();
    for (let i = 0; i < added.length; i += 500) {
      const chunk = added.slice(i, i + 500);
      const [approved, uploaded] = await Promise.all([
        tx
          .select({ id: boardAssetApproval.assetId })
          .from(boardAssetApproval)
          .where(
            and(
              eq(boardAssetApproval.boardId, boardId),
              inArray(boardAssetApproval.assetId, chunk),
            ),
          ),
        tx
          .select({ id: asset.id })
          .from(asset)
          .where(and(inArray(asset.id, chunk), eq(asset.boardId, boardId))),
      ]);
      for (const r of [...approved, ...uploaded]) allowed.add(r.id);
    }
    added = added.filter((id) => allowed.has(id));
  }
  for (let i = 0; i < gone.length; i += 500)
    await tx
      .delete(boardAsset)
      .where(
        and(eq(boardAsset.boardId, boardId), inArray(boardAsset.assetId, gone.slice(i, i + 500))),
      );
  for (let i = 0; i < added.length; i += 500) {
    const chunk = added.slice(i, i + 500);
    await tx
      .insert(boardAsset)
      .values(chunk.map((assetId) => ({ boardId, assetId })))
      .onConflictDoNothing();
    await tx
      .delete(boardAssetApproval)
      .where(
        and(eq(boardAssetApproval.boardId, boardId), inArray(boardAssetApproval.assetId, chunk)),
      );
    await leaveUploadBoard(tx, projectId, chunk);
  }
}

/** Lower case tags prefixed with U+0001 for GIN trigram prefix matching, empty when none. */
export function tagsTextOf(tags: readonly string[]): string {
  return tags.length > 0 ? `\x01${tags.join('\x01')}` : '';
}

/** What a row says, the same however Postgres orders the keys of its jsonb data. */
function rowKey(
  r: Omit<IndexEntry, 'elementId'> & { projectId: string; tagsText: string },
): string {
  const sorted = (_key: string, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : value;
  return JSON.stringify(
    [r.projectId, r.type, r.title, r.text, r.tags, r.tagsText, r.assetId ?? null, r.data ?? null],
    sorted,
  );
}

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * Locks a board for an index write, in the order every deletion takes the same rows (#906):
 * the project (shared, as the index rows' foreign key does), the board, then its document row.
 * Deleting a project or an account starts from the project and cascades down; taking the rows
 * the other way round (document row first) deadlocked with them. Returns the project id, or null
 * when the board is gone, deleted meanwhile: nothing to index, not an error.
 */
export async function lockBoardForIndex(tx: Tx | Database, boardId: string) {
  const [owner] = await tx
    .select({ projectId: board.projectId })
    .from(board)
    .where(eq(board.id, boardId));
  if (!owner) return null;
  const [kept] = await tx
    .select({ id: project.id })
    .from(project)
    .where(eq(project.id, owner.projectId))
    .for('key share');
  if (!kept) return null;
  const [locked] = await tx
    .select({ id: board.id })
    .from(board)
    .where(and(eq(board.id, boardId), eq(board.projectId, owner.projectId)))
    .for('no key update');
  if (!locked) return null;
  await tx
    .select({ boardId: boardDoc.boardId })
    .from(boardDoc)
    .where(eq(boardDoc.boardId, boardId))
    .for('update');
  return owner.projectId;
}

/**
 * Makes the index rows of a board match the content of `doc`, writing only the rows that differ.
 * Idempotent: running it twice on the same document leaves the same rows, and writes none.
 * Holds the board and its document row until the transaction ends (lockBoardForIndex): two
 * writes of the same board (a store and the backfill, or a retried store) take turns, and each
 * reads `doc` only once it has the turn. A caller that read the stored state itself rereads it
 * after this lock (backfillIndex), so an older state never lands after a newer one.
 */
export async function writeBoardIndex(tx: Tx | Database, boardId: string, doc: Y.Doc) {
  // A tag or storyboard value removed while this document still held it comes back (0126). Its
  // locks (classification uses, then the catalog: locks.ts) come before any row (#906). The
  // entries are read for it only if some value was removed, and read again under the lock.
  let early: IndexEntry[] | undefined;
  const seen = () => {
    early ??= entriesFor(doc);
    return early;
  };
  await reviveUsed(tx, {
    tags: {
      *[Symbol.iterator]() {
        for (const e of seen()) yield* e.tags;
      },
    },
    text: {
      *[Symbol.iterator]() {
        for (const e of seen()) if (e.type === 'frame' || e.type === 'todo') yield e.text;
      },
    },
  });
  const projectId = await lockBoardForIndex(tx, boardId);
  if (!projectId) return 0;
  // One pass over the cards for the rows and the tasks.
  const read = readElements(doc);
  const entries = entriesFor(doc, read);
  // File cards are searchable by both their file name and their caption.
  const fileIds = entries.flatMap((e) => (e.type === 'file' && e.assetId ? [e.assetId] : []));
  const names = new Map<string, string>();
  if (fileIds.length > 0) {
    const rows = await tx
      .select({ id: asset.id, filename: asset.filename })
      .from(asset)
      // A document may name a file of another project: its name stays there.
      .where(and(inArray(asset.id, fileIds), eq(asset.projectId, projectId)));
    for (const r of rows) names.set(r.id, r.filename);
  }
  for (const e of entries) {
    if (e.type === 'file' && e.assetId) {
      const name = names.get(e.assetId) ?? '';
      e.title = name || e.title;
      e.text = join(name, e.text);
    }
  }
  // #797: only the rows that changed are written. Rewriting every row of the board on every
  // store churned the GIN indexes and the WAL in proportion to the board, not to the edit.
  // shortcut: the rows are read back to compare them, which costs no WAL; keep the last indexed
  // rows in memory per open board if that read ever shows up.
  const kept = await tx
    .select({
      elementId: boardElementIndex.elementId,
      projectId: boardElementIndex.projectId,
      type: boardElementIndex.type,
      title: boardElementIndex.title,
      text: boardElementIndex.text,
      tags: boardElementIndex.tags,
      tagsText: boardElementIndex.tagsText,
      assetId: boardElementIndex.assetId,
      data: boardElementIndex.data,
    })
    .from(boardElementIndex)
    .where(eq(boardElementIndex.boardId, boardId));
  const was = new Map(kept.map((r) => [r.elementId, rowKey(r)]));
  const rows = entries.map((e) => ({ ...e, tagsText: tagsTextOf(e.tags), boardId, projectId }));
  const changed = rows.filter((r) => was.get(r.elementId) !== rowKey(r));
  const live = new Set(entries.map((e) => e.elementId));
  const gone = kept.flatMap((r) => (live.has(r.elementId) ? [] : [r.elementId]));
  for (let i = 0; i < gone.length; i += 500) {
    await tx
      .delete(boardElementIndex)
      .where(
        and(
          eq(boardElementIndex.boardId, boardId),
          inArray(boardElementIndex.elementId, gone.slice(i, i + 500)),
        ),
      );
  }
  for (let i = 0; i < changed.length; i += 500) {
    await tx
      .insert(boardElementIndex)
      .values(changed.slice(i, i + 500))
      .onConflictDoUpdate({
        target: [boardElementIndex.boardId, boardElementIndex.elementId],
        set: {
          projectId: sql`excluded.project_id`,
          type: sql`excluded.type`,
          title: sql`excluded.title`,
          text: sql`excluded.text`,
          tags: sql`excluded.tags`,
          tagsText: sql`excluded.tags_text`,
          assetId: sql`excluded.asset_id`,
          data: sql`excluded.data`,
          updatedAt: new Date(),
        },
      });
  }
  // A document whose files were never indexed (stored before decision 0148, or imported) has
  // them all recorded, as stored: nobody placed them over a connection the server watched.
  const [stored] = await tx
    .select({ filesIndexed: boardDoc.filesIndexed })
    .from(boardDoc)
    .where(eq(boardDoc.boardId, boardId));
  await writeBoardAssets(
    tx,
    projectId,
    boardId,
    docAssetIds(doc, read),
    stored?.filesIndexed === false,
  );
  // Keep updated_at as it is: it says when the document changed, not the index.
  await tx
    .update(boardDoc)
    .set({
      indexedAt: new Date(),
      counts: docCounts(doc),
      tasks: openTasks(
        doc,
        read.map((r) => r.el),
      ),
      unsorted: unsortedInDoc(
        doc,
        read.map((r) => r.el),
      ),
      filesIndexed: true,
      updatedAt: sql`${boardDoc.updatedAt}`,
    })
    .where(eq(boardDoc.boardId, boardId));
  return entries.length;
}

/**
 * Indexes boards stored before the index existed, whose last indexing failed, or indexed before
 * their tasks and tray were stored with them (#803), or before their files were (decision
 * 0148); at most
 * `limit` boards per call, in board order after `after`. A board that cannot be indexed is
 * listed in `failed` and skipped (#815): pass `last` as `after` to go on with the next ones.
 */
export async function backfillIndex(db: Database, limit = 200, after?: string) {
  const stale = await db
    .select({ boardId: boardDoc.boardId })
    .from(boardDoc)
    .where(
      and(
        // The predicates of board_doc_unindexed_idx and board_doc_files_unindexed_idx.
        sql`(${boardDoc.indexedAt} is null or ${boardDoc.indexedAt} < ${boardDoc.updatedAt}
          or ${boardDoc.tasks} is null or not ${boardDoc.filesIndexed})`,
        after ? gt(boardDoc.boardId, after) : undefined,
      ),
    )
    .orderBy(boardDoc.boardId)
    .limit(limit);
  let indexed = 0;
  const failed: Array<{ boardId: string; err: unknown }> = [];
  for (const row of stale) {
    const doc = new Y.Doc();
    try {
      // Reread under the lock: a store may have written a newer state and its index since.
      const done = await db.transaction(async (tx) => {
        // shortcut: the rows are locked before reviveUsed (in writeBoardIndex) takes its
        // advisory locks, the other way round from a store; only a store of the same board that
        // brings back a value at the same moment can still deadlock, and the next hourly run
        // retries it.
        if (!(await lockBoardForIndex(tx, row.boardId))) return false;
        const [locked] = await tx
          .select({
            state: boardDoc.state,
            indexedAt: boardDoc.indexedAt,
            updatedAt: boardDoc.updatedAt,
            tasks: boardDoc.tasks,
            filesIndexed: boardDoc.filesIndexed,
          })
          .from(boardDoc)
          .where(eq(boardDoc.boardId, row.boardId))
          .for('update');
        if (
          !locked ||
          (locked.indexedAt &&
            locked.indexedAt >= locked.updatedAt &&
            locked.tasks !== null &&
            locked.filesIndexed)
        )
          return false;
        Y.applyUpdate(doc, locked.state);
        await writeBoardIndex(tx, row.boardId, doc);
        return true;
      });
      if (done) indexed += 1;
    } catch (err) {
      failed.push({ boardId: row.boardId, err });
      // A document that cannot be indexed must not keep its project on the rule before decision
      // 0148 for good: its files are recorded as stored without the rest of the index, or, if
      // they cannot be read either, its board shows none for now. It counts as done, and the
      // hourly run tries it again (indexed_at null), until it is fixed.
      const done = (tx: Tx | Database) =>
        tx
          .update(boardDoc)
          .set({ filesIndexed: true, indexedAt: null, updatedAt: sql`${boardDoc.updatedAt}` })
          .where(and(eq(boardDoc.boardId, row.boardId), eq(boardDoc.filesIndexed, false)));
      await db
        .transaction(async (tx) => {
          const projectId = await lockBoardForIndex(tx, row.boardId);
          const [due] = await tx
            .select({ state: boardDoc.state })
            .from(boardDoc)
            .where(and(eq(boardDoc.boardId, row.boardId), eq(boardDoc.filesIndexed, false)));
          if (!projectId || !due) return;
          Y.applyUpdate(doc, due.state);
          await writeBoardAssets(tx, projectId, row.boardId, docAssetIds(doc), true);
          await done(tx);
        })
        .catch(() => done(db))
        .catch(() => undefined);
    } finally {
      doc.destroy();
    }
  }
  return { indexed, failed, last: stale.at(-1)?.boardId };
}

/** How long a stop waits for the current backfill batch, within the shutdown deadline. */
const BACKFILL_STOP_MS = 5_000;

/** Session lock key: one search-index backfill at a time across processes (#815). */
const BACKFILL_LOCK = 10895;

/**
 * Run by the collaboration server, which writes the index: catches up at start, then every
 * hour for boards whose indexing failed.
 */
export function startIndexBackfill(
  db: Database,
  log: Logger,
  everyMs = 60 * 60 * 1000,
  monitor?: { store: MonitorStore; role: ServerRole },
) {
  let stopped = false;
  let running: Promise<void> | undefined;
  const run = async () => {
    // Several collab or all-in-one processes share the database: one backfill at a time
    // (#815). The lock lives in the session of a connection of its own, with the pool's
    // settings, reserved for the whole run (an idle connection would be closed after the
    // pool's idle timeout, and the lock with it) and closed after it: closing it frees the lock
    // whatever happened, and the backfill's queries never wait for a connection the lock holds.
    const session = postgres({
      ...db.$client.options,
      max: 1,
      shared: { retries: 0 },
      parameters: {},
    } as unknown as postgres.Options<Record<string, postgres.PostgresType>>);
    let reserved: Awaited<ReturnType<typeof session.reserve>> | undefined;
    try {
      reserved = await session.reserve();
      const [lock] = await reserved<
        { ok: boolean }[]
      >`select pg_try_advisory_lock(${BACKFILL_LOCK}) as ok`;
      if (!lock?.ok) return;
      let total = 0;
      let after: string | undefined;
      for (;;) {
        const batch = await backfillIndex(db, 200, after);
        total += batch.indexed;
        for (const { boardId, err } of batch.failed) {
          log.error({ err, boardId }, 'board not indexed for search: retried in an hour');
          if (monitor)
            recordProblem(
              monitor.store,
              boardProblem(
                'board_index_failed',
                monitor.role,
                boardId,
                err instanceof Error ? err : new Error(String(err)),
              ),
              log,
            );
        }
        if (!batch.last || stopped) break;
        after = batch.last;
      }
      if (total > 0) log.info({ boards: total }, 'board search index caught up');
    } catch (err) {
      log.error({ err }, 'board search index backfill failed');
    } finally {
      reserved?.release();
      await session.end({ timeout: 5 }).catch((err: unknown) => {
        log.warn({ err }, 'board search index backfill lock connection not closed cleanly');
      });
    }
  };
  const start = () => {
    running ??= run().finally(() => {
      running = undefined;
    });
  };
  start();
  const timer = setInterval(start, everyMs);
  timer.unref();
  return {
    /** Stops the runs, and waits a few seconds for the current one to close its connection. */
    async stop() {
      stopped = true;
      clearInterval(timer);
      if (running) await settledWithin(running, BACKFILL_STOP_MS);
    },
  };
}
