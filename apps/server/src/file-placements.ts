import { readElement, roots } from '@inkadra/doc-schema';
import { atLeast, CAPABILITY_ROLE } from '@inkadra/shared';
import { eq, inArray, sql } from 'drizzle-orm';
import * as Y from 'yjs';
import { assetRoles } from './access.ts';
import type { Database } from './db/client.ts';
import { asset, board, boardAssetApproval } from './db/schema.ts';
import { cardAssetIds, docLevelAssetId } from './search/index-doc.ts';

/**
 * Who placed which file on a board (decision 0150). The board index records a file newly shown
 * on a board only once someone who may download it placed it there: the collaboration server
 * notes the files each write brings onto a board, on the account of whoever wrote it, and
 * approves those they may download. Nothing is refused: a file nobody approved stays in the
 * document and opens, through this board, for nobody.
 */

/** Files someone placed on a board in one write, everyone who wrote it. */
export interface Placement {
  actors: string[];
  ids: string[];
}

/**
 * The context of a direct connection writing on someone's behalf (a clip, a version restore):
 * what it writes goes on their account.
 */
export interface PlacedFor {
  placedBy: string;
}

/** Placements kept for a later try (ids that are not files yet, a failed check), at most. */
const MAX_WAITING = 100;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const NONE: ReadonlySet<string> = new Set();
/** A shared type, as a transaction lists the changed ones. */
type YType = Y.Transaction['changed'] extends Map<infer T, unknown> ? T : never;

/** A field value that cannot name a file: what drags, resizes and most edits write. */
const plain = (value: unknown) =>
  value === undefined ||
  value === null ||
  typeof value === 'number' ||
  typeof value === 'boolean' ||
  (typeof value === 'string' && !UUID.test(value));

interface Origin {
  source?: string;
  connection?: { context?: { actor?: { id: string } } };
  context?: Partial<PlacedFor>;
}

export interface FilePlacements {
  /** Someone writes under a Yjs client id (decision 0120); null for a guest. */
  noteWriter(client: number, actorId: string | null): void;
  /** Resolves once every placement seen so far was checked (tried again, if it waited). */
  settle(): Promise<void>;
}

/**
 * Watches an open board for files its writes bring: only the cards a write touched are read, and
 * only when it changed more than plain values (a drag reads nothing). A file is new when the card
 * did not show it before the write. It goes to `approve` with everyone who wrote that write: the
 * connection's person and whoever wrote under each client id it added to, as noted. A write
 * nobody can be named for (the server's own, a guest, an id two people wrote under) approves
 * nothing. The watch goes with the document when it unloads.
 */
export function watchFilePlacements(
  doc: Y.Doc,
  approve: (placements: Placement[]) => Promise<Placement[]>,
  onError: (err: unknown) => void,
): FilePlacements {
  const { elements, meta } = roots(doc);
  const filesOf = (card: Y.Map<unknown>): ReadonlySet<string> => {
    const el = readElement(card);
    return el ? cardAssetIds(el, card) : NONE;
  };
  const shown = new WeakMap<Y.Map<unknown>, ReadonlySet<string>>();
  for (const card of elements.values()) {
    const ids = filesOf(card);
    if (ids.size) shown.set(card, ids);
  }
  let sound = docLevelAssetId(doc);
  const writers = new Map<number, string | null>();
  let waiting: Placement[] = [];
  let checked: Promise<void> = Promise.resolve();

  const writersOf = (tr: Y.Transaction): string[] | null => {
    const origin = tr.origin as Origin | null;
    if (origin?.source === 'local')
      return origin.context?.placedBy ? [origin.context.placedBy] : null;
    const by = origin?.source === 'connection' ? origin.connection?.context?.actor?.id : undefined;
    if (!by) return null;
    const actors = new Set([by]);
    // Items another socket sent earlier can be integrated by this write: their writers count too.
    for (const [client, clock] of tr.afterState) {
      if (clock <= (tr.beforeState.get(client) ?? 0)) continue;
      const writer = writers.get(client);
      if (!writer) return null;
      actors.add(writer);
    }
    return [...actors];
  };

  const check = () => {
    checked = checked.then(async () => {
      const batch = waiting;
      waiting = [];
      if (batch.length === 0) return;
      let left: Placement[];
      try {
        left = await approve(batch);
      } catch (err) {
        left = batch;
        onError(err);
      }
      waiting = [...left, ...waiting].slice(-MAX_WAITING);
    });
    return checked;
  };

  doc.on('afterTransaction', (tr: Y.Transaction) => {
    const touched = new Set<Y.Map<unknown>>();
    let soundChanged = false;
    for (const [type, keys] of tr.changed) {
      if ((type as unknown) === elements) {
        for (const key of keys) {
          const card = key === null ? undefined : elements.get(key);
          if (card instanceof Y.Map) touched.add(card);
        }
        continue;
      }
      if ((type as unknown) === meta) {
        if (keys.has('animaticAudio')) soundChanged = true;
        continue;
      }
      // The card the changed type belongs to, and its field that holds it.
      let field: YType = type;
      while (field.parent && (field.parent as unknown) !== elements) field = field.parent;
      if ((field.parent as unknown) !== elements || !(field instanceof Y.Map)) continue;
      const card = field as Y.Map<unknown>;
      if ((type as unknown) === card) {
        if ([...keys].every((key) => key !== null && plain(card.get(key)))) continue;
      } else {
        // Text in a note: its pictures are elements (noteImageAssetIds), never text.
        const body = card.get('body');
        if (
          body instanceof Y.XmlFragment &&
          topOf(type, card) === body &&
          type instanceof Y.XmlText
        )
          continue;
      }
      touched.add(card);
    }
    if (touched.size === 0 && !soundChanged) return;
    const fresh = new Set<string>();
    for (const card of touched) {
      const now = filesOf(card);
      const was = shown.get(card) ?? NONE;
      for (const id of now) if (!was.has(id)) fresh.add(id);
      if (now.size) shown.set(card, now);
      else shown.delete(card);
    }
    if (soundChanged) {
      const now = docLevelAssetId(doc);
      if (now && now !== sound) fresh.add(now);
      sound = now;
    }
    if (fresh.size === 0) return;
    const actors = writersOf(tr);
    if (!actors) return;
    waiting.push({ actors, ids: [...fresh] });
    void check();
  });

  return {
    noteWriter(client, actorId) {
      const known = writers.get(client);
      writers.set(client, known === undefined || known === actorId ? actorId : null);
    },
    settle: check,
  };
}

/** The field of `card` that holds `type`. */
function topOf(type: YType, card: Y.Map<unknown>): unknown {
  let field = type;
  while (field.parent && (field.parent as unknown) !== card) field = field.parent;
  return field;
}

/**
 * Approves on `boardId` the files of each placement that every one of its writers may download
 * (decision 0150), for the board index. Files the board already shows or has approved, and files
 * of other projects, need nothing. Returns the placements of ids that are no file yet (an upload
 * still on its way), to try again later.
 */
export async function approvePlacements(
  db: Database,
  boardId: string,
  placements: Placement[],
): Promise<Placement[]> {
  const ids = [...new Set(placements.flatMap((p) => p.ids))];
  if (ids.length === 0) return [];
  const rows = await db
    .select({
      id: asset.id,
      due: sql<boolean>`${asset.projectId} = ${board.projectId}
        and not exists (select 1 from board_asset s
          where s.board_id = ${board.id} and s.asset_id = ${asset.id})
        and not exists (select 1 from board_asset_approval a
          where a.board_id = ${board.id} and a.asset_id = ${asset.id})`,
    })
    .from(asset)
    .innerJoin(board, eq(board.id, boardId))
    .where(inArray(asset.id, ids));
  const files = new Set(rows.map((r) => r.id));
  const due = new Set(rows.flatMap((r) => (r.due ? [r.id] : [])));
  const approved = new Map<string, string>();
  for (const { actors, ids } of placements) {
    let ok = ids.filter((id) => due.has(id) && !approved.has(id));
    for (const actor of actors) {
      if (ok.length === 0) break;
      const roles = await assetRoles(db, { id: actor }, ok);
      ok = ok.filter((id) => {
        const role = roles.get(id)?.role;
        return !!role && atLeast(role, CAPABILITY_ROLE.download);
      });
    }
    for (const id of ok) approved.set(id, actors[0] as string);
  }
  if (approved.size > 0)
    await db
      .insert(boardAssetApproval)
      .values([...approved].map(([assetId, approvedBy]) => ({ boardId, assetId, approvedBy })))
      .onConflictDoNothing();
  return placements.flatMap(({ actors, ids }) => {
    const later = ids.filter((id) => !files.has(id));
    return later.length ? [{ actors, ids: later }] : [];
  });
}
