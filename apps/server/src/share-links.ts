import { createHash } from 'node:crypto';
import { frameLabels, storyboardOf } from '@inkadra/canvas-core';
import {
  type AnimaticAudio,
  type Element,
  getAnimaticAudio,
  getBoardAspect,
  hiddenFromGuests,
  readElement,
  roots,
  toGuestElement,
} from '@inkadra/doc-schema';
import type { ShareLinkStatus } from '@inkadra/shared';
import { and, eq, inArray, isNotNull, lte, or, sql } from 'drizzle-orm';
import * as Y from 'yjs';
import { atLeast, linkFileBoards, rolesOnProjectBoards } from './access.ts';
import type { Database } from './db/client.ts';
import {
  asset,
  type board,
  boardAssetApproval,
  boardDoc,
  projectExportSettings,
  shareGuest,
  shareLink,
} from './db/schema.ts';

/**
 * Share links for guests without an account (decision 0013): what a link may show, decided at
 * every request from the creator's current access and the stored board documents.
 */

export type ShareLinkRow = typeof shareLink.$inferSelect;
type BoardRow = typeof board.$inferSelect;

/** Status from the link alone; `suspended` needs the creator's access (resolveLink). */
export function storedStatus(row: ShareLinkRow, now = new Date()): ShareLinkStatus {
  if (row.revokedAt) return 'revoked';
  if (row.expiresAt && row.expiresAt <= now) return 'expired';
  return 'active';
}

/** Retain authors and totals, but clear personal names 90 days after a link stopped. */
export async function clearExpiredGuestNames(db: Database, now = new Date()) {
  const cutoff = new Date(now.getTime() - 90 * 86_400_000);
  const stopped = db
    .select({ id: shareLink.id })
    .from(shareLink)
    .where(or(lte(shareLink.revokedAt, cutoff), lte(shareLink.expiresAt, cutoff)));
  await db
    .update(shareGuest)
    .set({ name: null })
    .where(and(isNotNull(shareGuest.name), inArray(shareGuest.shareLinkId, stopped)));
}

/** A board guests of a link can open, and the board they reach it from. */
export interface LinkBoard {
  row: BoardRow;
  /** Null for the board of the link; else the board whose card leads here. */
  parentBoardId: string | null;
}

export interface LinkContents {
  /** In the order guests reach them, the board of the link first. */
  boards: Map<string, LinkBoard>;
  views: Map<string, BoardView>;
  shown: Map<string, Element[]>;
  /** Last stored timestamp of each board document in `boards`. */
  docUpdatedAt: Map<string, Date>;
  /** `audio`: sound tracks of the link's storyboards, streamed only (decision 0046). */
  assets: { shown: Set<string>; covers: Set<string>; audio: Set<string> };
}

/** What a link shows, with the ids on its boards that were no file when it was read. */
export interface LoadedLink {
  contents: LinkContents;
  missing: string[];
}

export type ResolvedLink =
  { status: Exclude<ShareLinkStatus, 'active'> } | ({ status: 'active' } & LinkContents);

/**
 * Whether a link works now and which boards its guests can open (fail-closed): the board of
 * the link, while the creator has at least editor on it, and with `includeSubBoards` every
 * descendant board reached through a board card visible to guests on a board already
 * included, not in the trash, where the creator has at least editor.
 */
export async function resolveLink(
  db: Database,
  docs: DocViews,
  link: ShareLinkRow,
  now = new Date(),
): Promise<ResolvedLink> {
  const stored = storedStatus(link, now);
  if (stored !== 'active') return { status: stored };
  if (!link.createdBy) return { status: 'suspended' };
  const flightKey = [
    link.id,
    link.createdBy,
    link.boardId,
    link.includeSubBoards,
    link.role,
    link.allowDownload,
    link.proofing,
    link.expiresAt?.getTime() ?? '',
    link.updatedAt.getTime(),
    link.sessionsValidAfter.getTime(),
  ].join(':');
  return docs.coalesceResolve(flightKey, () => resolveActiveLink(db, docs, link));
}

async function resolveActiveLink(
  db: Database,
  docs: DocViews,
  link: ShareLinkRow,
): Promise<ResolvedLink> {
  const creatorId = link.createdBy;
  if (!creatorId) return { status: 'suspended' };
  const { boards, roles, projectRole } = await rolesOnProjectBoards(db, creatorId, link.projectId);
  const byId = new Map(boards.map((b) => [b.id, b]));
  const editable = (id: string) => atLeast(roles.get(id)?.role ?? null, 'editor');
  const top = byId.get(link.boardId);
  // The Production board is never shown to guests (decision 0123): a link on it does not work.
  if (!top || !editable(top.id) || top.kind === 'production') return { status: 'suspended' };

  const isBelowTop = (id: string) => {
    const seen = new Set<string>();
    let at = byId.get(id)?.parentBoardId ?? null;
    while (at && !seen.has(at)) {
      if (at === top.id) return true;
      seen.add(at);
      at = byId.get(at)?.parentBoardId ?? null;
    }
    return false;
  };

  // One metadata query for the project (aggregated approvals LEFT JOIN + project logo LEFT JOIN,
  // no per-row correlated subqueries). Roles and board metadata remain fresh on every request,
  // including trash, covers and grants, and so does what decides who opens a file
  // (`linkFileBoards`): the files each board has recorded (`indexed_at`, the trash included) or
  // approved, and the export logo.
  const roleBoardIds = [...roles.keys()];
  const roleBoardArr = `{${roleBoardIds.join(',')}}`;
  const stamps = await db
    .select({
      id: boardDoc.boardId,
      at: boardDoc.updatedAt,
      indexedAt: boardDoc.indexedAt,
      filesIndexed: boardDoc.filesIndexed,
      approvals: sql<number>`coalesce(approvals.n, 0)`,
      logo: projectExportSettings.logoAssetId,
    })
    .from(boardDoc)
    .leftJoin(
      sql`(select board_id, count(*)::int as n from ${boardAssetApproval} where board_id = any(${roleBoardArr}::uuid[]) group by board_id) approvals`,
      sql`approvals.board_id = ${boardDoc.boardId}`,
    )
    .leftJoin(projectExportSettings, eq(projectExportSettings.projectId, link.projectId))
    .where(inArray(boardDoc.boardId, roleBoardIds));
  const stampById = new Map(stamps.map((r) => [r.id, r.at.getTime()]));
  const key = createHash('sha256')
    .update(
      JSON.stringify({
        link: [
          link.id,
          creatorId,
          link.boardId,
          link.includeSubBoards,
          link.role,
          link.allowDownload,
          link.proofing,
          link.expiresAt,
          link.sessionsValidAfter,
        ],
        boards: [...boards].sort((a, b) => a.id.localeCompare(b.id)),
        roles: [...roles].sort(([a], [b]) => a.localeCompare(b)),
        projectRole,
        // Only the documents the link can reach are read; what other boards record still decides
        // who opens a file.
        stamps: stamps
          .map(({ at, ...r }) => ({ ...r, at: r.id === top.id || isBelowTop(r.id) ? at : null }))
          .sort((a, b) => a.id.localeCompare(b.id)),
      }),
    )
    .digest('hex');
  const load = async (): Promise<LoadedLink> => {
    const views = new Map<string, BoardView>();
    const viewFor = async (id: string) => {
      const known = views.get(id);
      if (known) return known;
      const view = await docs.get(db, id, stampById.get(id) ?? null);
      views.set(id, view);
      return view;
    };

    const included = new Map<string, LinkBoard>([[top.id, { row: top, parentBoardId: null }]]);
    if (link.includeSubBoards) {
      const queue = [top.id];
      for (let next = queue.shift(); next; next = queue.shift()) {
        const view = await viewFor(next);
        for (const el of view.visible) {
          if (el.type !== 'board' || included.has(el.boardId)) continue;
          const row = byId.get(el.boardId);
          if (!row || row.kind === 'production' || !isBelowTop(row.id) || !editable(row.id))
            continue;
          included.set(row.id, { row, parentBoardId: next });
          queue.push(row.id);
        }
      }
    }
    const shown = new Map<string, Element[]>();
    const assets = {
      shown: new Set<string>(),
      covers: new Set<string>(),
      audio: new Set<string>(),
    };
    const placed: Array<{ to: Set<string>; assetId: string; boardId: string }> = [];
    for (const [id, { row }] of included) {
      const view = await viewFor(id);
      const elements = linkElements(view, included);
      shown.set(id, elements);
      for (const el of elements) {
        for (const assetId of elementAssetIds(el))
          placed.push({ to: assets.shown, assetId, boardId: id });
        // Pictures inside a note's text (schema 19) are shown with the note.
        const body = view.bodies.get(el.id);
        if (body)
          for (const assetId of bodyAssetIds(body))
            placed.push({ to: assets.shown, assetId, boardId: id });
      }
      // The creator edits the board, so may download its cover (decision 0148).
      if (row.coverAssetId) assets.covers.add(row.coverAssetId);
      if (row.kind === 'storyboard' && view.audio)
        placed.push({ to: assets.audio, assetId: view.audio.assetId, boardId: id });
    }
    // A file is served the way each board shows it (a card, a sound track), if that board opens it.
    const boardsOf = new Map<string, Set<string>>();
    for (const { assetId, boardId } of placed) {
      const at = boardsOf.get(assetId.toLowerCase());
      if (at) at.add(boardId);
      else boardsOf.set(assetId.toLowerCase(), new Set([boardId]));
    }
    const { opened, missing } = await linkFileBoards(db, creatorId, link.projectId, boardsOf);
    for (const { to, assetId, boardId } of placed)
      if (opened.get(assetId.toLowerCase())?.has(boardId)) to.add(assetId);
    const docUpdatedAt = new Map<string, Date>();
    for (const s of stamps) if (included.has(s.id)) docUpdatedAt.set(s.id, s.at);
    return { contents: { boards: included, views, shown, docUpdatedAt, assets }, missing };
  };
  // An upload can finish after its card was stored, which changes nothing in the key.
  const arrived = async ({ missing }: LoadedLink) =>
    missing.length > 0 &&
    (await db.select({ id: asset.id }).from(asset).where(inArray(asset.id, missing)).limit(1))
      .length > 0;
  return { status: 'active', ...(await docs.linkContents(key, load, arrived)).contents };
}

// Board documents as guests see them -----------------------------------------------

/** What guests may see of one stored board document, before the link is applied. */
export interface BoardView {
  aspect: string | null;
  /** The sound track of the animatic (`meta.animaticAudio`). */
  audio: AnimaticAudio | null;
  /** Valid elements not hidden from guests, nor inside something hidden. */
  visible: Element[];
  /** Rich text of the visible notes, as ProseMirror JSON. */
  bodies: Map<string, Record<string, unknown>>;
  /** Frame shot labels computed on the full document, before hiding or stripping. */
  labels: Map<string, string>;
}

const EMPTY_VIEW: BoardView = {
  aspect: null,
  audio: null,
  visible: [],
  bodies: new Map(),
  labels: new Map(),
};

/** Reads a document, leaving out what is hidden from guests (fails closed, decision 0013). */
export function viewOf(doc: Y.Doc): BoardView {
  const { elements } = roots(doc);
  const lookup = (id: string) => {
    const map = elements.get(id);
    if (!map) return undefined;
    const el = readElement(map);
    // Invalid containers cannot establish a visible chain, just like missing containers.
    return el?.id === id ? el : undefined;
  };
  const all: Element[] = [];
  const visible: Element[] = [];
  const bodies = new Map<string, Record<string, unknown>>();
  for (const [id, map] of elements.entries()) {
    const el = readElement(map);
    if (!el || el.id !== id) continue;
    all.push(el);
    if (hiddenFromGuests(id, lookup)) continue;
    visible.push(el);
    const body = map.get('body');
    if (el.type === 'note' && body instanceof Y.XmlFragment) bodies.set(id, proseMirrorJson(body));
  }
  // By id, so the snapshot and its version do not depend on how the document was decoded.
  visible.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const labels = frameLabels(storyboardOf(all));
  return { aspect: getBoardAspect(doc), audio: getAnimaticAudio(doc), visible, bodies, labels };
}

/**
 * Decoded views of stored board documents, kept while the stored document does not change, so
 * a poll costs a timestamp lookup instead of a decode.
 */
export class DocViews {
  private cache = new Map<string, { stamp: number; view: BoardView }>();
  private links = new Map<string, Promise<LoadedLink>>();
  private resolving = new Map<string, Promise<ResolvedLink>>();
  private versions = new Map<string, BoardView>();
  constructor(private readonly max = 200) {}

  /**
   * Coalesces concurrent `resolveLink` calls for the same link while one is already in flight
   * (e.g., a burst of guest thumbnail/tile requests). Cleared as soon as the promise settles so
   * subsequent requests always read fresh permissions and metadata with zero TTL staleness.
   */
  coalesceResolve(key: string, load: () => Promise<ResolvedLink>): Promise<ResolvedLink> {
    const inflight = this.resolving.get(key);
    if (inflight) return inflight;
    const run = load().finally(() => {
      if (this.resolving.get(key) === run) this.resolving.delete(key);
    });
    this.resolving.set(key, run);
    return run;
  }

  /** The guest view of a saved version; its state never changes, so it is decoded once. */
  versionView(versionId: string, state: Uint8Array): BoardView {
    const known = this.versions.get(versionId);
    if (known) return known;
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, state);
      const view = viewOf(doc);
      this.versions.set(versionId, view);
      if (this.versions.size > this.max) {
        const oldest = this.versions.keys().next().value;
        if (oldest) this.versions.delete(oldest);
      }
      return view;
    } finally {
      doc.destroy();
    }
  }

  /** What a link shows, read once per key for all the requests that ask, again once `stale`. */
  async linkContents(
    key: string,
    load: () => Promise<LoadedLink>,
    stale: (known: LoadedLink) => Promise<boolean>,
  ): Promise<LoadedLink> {
    const known = this.links.get(key);
    const fresh = known && !(await stale(await known));
    // Another request may have read it again meanwhile: its reading is the one to use.
    const current = this.links.get(key);
    const use = current && current !== known ? current : fresh ? known : load();
    this.links.delete(key);
    this.links.set(key, use);
    if (this.links.size > this.max) {
      const oldest = this.links.keys().next().value;
      if (oldest) this.links.delete(oldest);
    }
    try {
      return await use;
    } catch (err) {
      if (this.links.get(key) === use) this.links.delete(key);
      throw err;
    }
  }

  async get(db: Database, boardId: string, knownStamp?: number | null): Promise<BoardView> {
    let stamp = knownStamp;
    if (stamp === undefined) {
      const [meta] = await db
        .select({ updatedAt: boardDoc.updatedAt })
        .from(boardDoc)
        .where(eq(boardDoc.boardId, boardId));
      stamp = meta?.updatedAt.getTime() ?? null;
    }
    if (stamp === null) return EMPTY_VIEW;
    const known = this.cache.get(boardId);
    if (known?.stamp === stamp) return known.view;
    const [row] = await db
      .select({ state: boardDoc.state, updatedAt: boardDoc.updatedAt })
      .from(boardDoc)
      .where(eq(boardDoc.boardId, boardId));
    if (!row) return EMPTY_VIEW;
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, row.state);
      const view = viewOf(doc);
      this.cache.delete(boardId);
      this.cache.set(boardId, { stamp: row.updatedAt.getTime(), view });
      if (this.cache.size > this.max) {
        const oldest = this.cache.keys().next().value;
        if (oldest) this.cache.delete(oldest);
      }
      return view;
    } finally {
      doc.destroy();
    }
  }
}

/**
 * The elements of a board guests of a link receive: board cards of boards outside the link
 * and arrows attached to anything not shown are dropped too.
 */
export function linkElements(view: BoardView, linkBoards: ReadonlyMap<string, unknown>) {
  const shown = view.visible.filter((el) => el.type !== 'board' || linkBoards.has(el.boardId));
  const ids = new Set(shown.map((el) => el.id));
  const attached = (end: { elementId?: string | undefined }) =>
    end.elementId === undefined || ids.has(end.elementId);
  return shown.filter((el) => el.type !== 'arrow' || (attached(el.from) && attached(el.to)));
}

/** Files an element shows. */
export function elementAssetIds(el: Element): string[] {
  switch (el.type) {
    case 'image':
    case 'file':
      return [el.assetId];
    case 'character':
      return [...(el.assetId ? [el.assetId] : []), ...(el.references ?? [])];
    case 'frame':
    case 'location':
      return el.assetId ? [el.assetId] : [];
    case 'link':
    case 'map':
      return el.imageAssetId ? [el.imageAssetId] : [];
    case 'plan':
      return el.background ? [el.background.assetId] : [];
    default:
      return [];
  }
}

/** Pictures guests may pick: image cards and storyboard frames with a picture. */
export function pictureAssetId(el: Element): string | null {
  if (el.type === 'image') return el.assetId;
  if (el.type === 'frame') return el.assetId ?? null;
  return null;
}

/** An element as guests receive it, with the rich text of notes in `body`. */
export function guestElement(view: BoardView, el: Element): Record<string, unknown> {
  const label = el.type === 'frame' ? (view.labels?.get(el.id) ?? el.label) : undefined;
  const out = toGuestElement(el, label);
  // A relation with a character guests don't get would give away its label.
  if (el.type === 'character' && el.relations) {
    const shown = new Set(view.visible.map((other) => other.id));
    out.relations = el.relations.filter((relation) => shown.has(relation.characterId));
  }
  // Nor would a set plan's link to a card guests don't get (decision 0111): the icon keeps its
  // own text, the link goes.
  if (el.type === 'plan') {
    const shown = new Set(view.visible.map((other) => other.id));
    const icons = out.icons as Array<Record<string, unknown>> | undefined;
    if (icons)
      out.icons = icons.map((icon) => {
        const kept = { ...icon };
        for (const key of ['characterId', 'frameId'])
          if (typeof kept[key] === 'string' && !shown.has(kept[key] as string)) delete kept[key];
        return kept;
      });
    if (typeof out.locationId === 'string' && !shown.has(out.locationId)) delete out.locationId;
  }
  const body = view.bodies.get(el.id);
  if (body) out.body = body;
  return out;
}

// Rich text ---------------------------------------------------------------------------

type PmNode = Record<string, unknown>;

/** A Tiptap note body (Y.XmlFragment, as y-prosemirror stores it) as ProseMirror JSON. */
export function proseMirrorJson(fragment: Y.XmlFragment): PmNode {
  return { type: 'doc', content: children(fragment) };
}

/** Asset ids of the `noteImage` nodes of a note body in ProseMirror JSON. */
export function bodyAssetIds(node: PmNode): string[] {
  const attrs = node.attrs as { assetId?: unknown } | undefined;
  const own =
    node.type === 'noteImage' && typeof attrs?.assetId === 'string' ? [attrs.assetId] : [];
  const content = Array.isArray(node.content) ? (node.content as PmNode[]) : [];
  return [...own, ...content.flatMap(bodyAssetIds)];
}

function children(node: Y.XmlFragment | Y.XmlElement): PmNode[] {
  const out: PmNode[] = [];
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlElement) {
      const attrs = child.getAttributes();
      // Guests get the name written in a mention, never the account id behind it.
      if (child.nodeName === 'mention') delete attrs.id;
      const content = children(child);
      out.push({
        type: child.nodeName,
        ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
        ...(content.length > 0 ? { content } : {}),
      });
    } else if (child instanceof Y.XmlText) {
      for (const op of child.toDelta() as Array<{ insert: unknown; attributes?: PmNode }>) {
        if (typeof op.insert !== 'string' || op.insert === '') continue;
        const marks = Object.entries(op.attributes ?? {}).map(([type, attrs]) =>
          attrs && typeof attrs === 'object' && Object.keys(attrs).length > 0
            ? { type: type.split('--')[0], attrs }
            : { type: type.split('--')[0] },
        );
        out.push({ type: 'text', text: op.insert, ...(marks.length > 0 ? { marks } : {}) });
      }
    }
  }
  return out;
}
