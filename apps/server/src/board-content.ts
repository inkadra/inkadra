import {
  boardDocName,
  type Element,
  getBoardAspect,
  hiddenFromGuests,
  migrateBoardDoc,
  readElement,
  roots,
} from '@inkadra/doc-schema';
import { type BoardColumn, type CrewCharacter, Id } from '@inkadra/shared';
import { eq } from 'drizzle-orm';
import * as Y from 'yjs';
import type { CollabServer } from './collab.ts';
import type { Database } from './db/client.ts';
import { boardDoc } from './db/schema.ts';

/** What the card a comment or review is about looks like in the stored board document. */
export interface StoredElement {
  createdBy: string | null;
}

/**
 * An element of the stored document of a board, or null when the board has no stored document
 * or the element is not in it.
 */
export async function storedElement(
  db: Pick<Database, 'select' | 'execute'>,
  boardId: string,
  elementId: string,
): Promise<StoredElement | null> {
  const [row] = await db
    .select({ state: boardDoc.state })
    .from(boardDoc)
    .where(eq(boardDoc.boardId, boardId));
  if (!row) return null;
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, row.state);
    const map = roots(doc).elements.get(elementId);
    if (!(map instanceof Y.Map)) return null;
    const createdBy = map.get('createdBy');
    return {
      createdBy:
        typeof createdBy === 'string' && Id.safeParse(createdBy).success ? createdBy : null,
    };
  } finally {
    doc.destroy();
  }
}

/** A visible board card connecting two boards in the stored snapshot; fail closed. */
export async function visibleBoardCard(
  db: Pick<Database, 'select' | 'execute'>,
  boardId: string,
  childId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ state: boardDoc.state })
    .from(boardDoc)
    .where(eq(boardDoc.boardId, boardId));
  if (!row) return false;
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, row.state);
    const { elements } = roots(doc);
    for (const [id, el] of elements) {
      if (!(el instanceof Y.Map)) continue;
      if (el.get('type') !== 'board' || el.get('boardId') !== childId) continue;
      if (!hiddenFromGuests(id, guestLookup(elements))) return true;
    }
    return false;
  } finally {
    doc.destroy();
  }
}

/** What hiddenFromGuests reads of the elements of a board document. */
function guestLookup(elements: Y.Map<Y.Map<unknown>>) {
  return (key: string) => {
    const node = elements.get(key);
    if (!(node instanceof Y.Map)) return undefined;
    const parent = node.get('parent');
    // Invalid containers are hidden, never treated as the canvas.
    if (parent !== null && typeof parent !== 'string') return undefined;
    return { parent, guestHidden: node.get('guestHidden') === true };
  };
}

/** What the guest projection (`viewOf` in share-links.ts) reads of an element: null if invalid. */
type GuestInfo = { parent: string | null; guestHidden: boolean } | null;

function guestInfo(elements: Y.Map<Y.Map<unknown>>, id: string): GuestInfo {
  const map = elements.get(id);
  if (!(map instanceof Y.Map)) return null;
  const el = readElement(map);
  return el?.id === id ? { parent: el.parent, guestHidden: el.guestHidden === true } : null;
}

const sameInfo = (a: GuestInfo | undefined, b: GuestInfo | undefined) =>
  a === b || (!!a && !!b && a.parent === b.parent && a.guestHidden === b.guestHidden);

/**
 * Tells, on each call, whether an element guests could see at the previous call is now hidden
 * from them, as share pages decide it (`viewOf`): by its own flag, through a container, or by
 * becoming invalid itself or in a container (a container deleted counts: what stays inside is
 * hidden). Elements added hidden or moved between containers that were already hidden don't
 * count: guests never saw them. A deleted element doesn't count either, on purpose: guests see
 * it go with the usual store, like any other edit.
 *
 * Only the elements a change touches are read again (rich text is skipped: it never decides
 * validity), and the whole board only when one of them changed its parent, its flag or its
 * validity, or was added or deleted; reordering inside a container rewrites the same parent.
 */
export function trackGuestHiding(doc: Y.Doc): () => boolean {
  const { elements } = roots(doc);
  const info = new Map<string, GuestInfo>();
  for (const id of elements.keys()) info.set(id, guestInfo(elements, id));
  const lookup = (id: string) => info.get(id) ?? undefined;
  const visibleIds = () => {
    const visible = new Set<string>();
    for (const id of info.keys()) if (!hiddenFromGuests(id, lookup)) visible.add(id);
    return visible;
  };
  let visible = visibleIds();
  const touched = new Set<string>();
  elements.observeDeep((events) => {
    for (const event of events) {
      if (event.target === elements) {
        for (const id of (event as Y.YMapEvent<unknown>).keysChanged) touched.add(id);
        continue;
      }
      const [id, field] = event.path;
      if (typeof id !== 'string') continue;
      // Rich text, which readElement skips, never decides validity.
      if (typeof field === 'string' && elements.get(id)?.get(field) instanceof Y.XmlFragment)
        continue;
      touched.add(id);
    }
  });
  return () => {
    let stale = false;
    for (const id of touched) {
      const before = info.get(id);
      const now = elements.has(id) ? guestInfo(elements, id) : undefined;
      if (now === undefined) info.delete(id);
      else info.set(id, now);
      if (!sameInfo(before, now)) stale = true;
    }
    touched.clear();
    if (!stale) return false;
    const before = visible;
    visible = visibleIds();
    for (const id of before) if (!visible.has(id) && elements.has(id)) return true;
    return false;
  };
}

/** The columns of a board document, left to right and then top to bottom. */
export function docColumns(doc: Y.Doc): BoardColumn[] {
  const columns: Array<BoardColumn & { x: number; y: number }> = [];
  for (const map of roots(doc).elements.values()) {
    if (!(map instanceof Y.Map) || map.get('type') !== 'column') continue;
    const el = readElement(map);
    if (el?.type === 'column') columns.push({ id: el.id, title: el.title, x: el.x, y: el.y });
  }
  columns.sort((a, b) => a.x - b.x || a.y - b.y || (a.id < b.id ? -1 : 1));
  return columns.map(({ id, title }) => ({ id, title }));
}

/** The columns of the stored document of a board; none when it has no stored document. */
export async function storedColumns(
  db: Pick<Database, 'select' | 'execute'>,
  boardId: string,
): Promise<BoardColumn[]> {
  const [row] = await db
    .select({ state: boardDoc.state })
    .from(boardDoc)
    .where(eq(boardDoc.boardId, boardId));
  if (!row) return [];
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, row.state);
    return docColumns(doc);
  } finally {
    doc.destroy();
  }
}

/** Private character contact previews; callers authorize the board before reading. */
export function docCharacters(doc: Y.Doc, boardId: string): CrewCharacter[] {
  return [...roots(doc).elements.values()].flatMap((map) => {
    const el = readElement(map);
    return el?.type === 'character'
      ? [
          {
            boardId,
            elementId: el.id,
            name: el.name,
            actor: el.actor ?? '',
            contact: el.contact ?? '',
          },
        ]
      : [];
  });
}
export async function storedCharacters(
  db: Pick<Database, 'select'>,
  boardId: string,
): Promise<CrewCharacter[]> {
  const [row] = await db
    .select({ state: boardDoc.state })
    .from(boardDoc)
    .where(eq(boardDoc.boardId, boardId));
  if (!row) return [];
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, row.state);
    return docCharacters(doc, boardId);
  } finally {
    doc.destroy();
  }
}

/** Internal reader; callers must authorize the board before looking up its cards. */
export interface BoardReader {
  element(boardId: string, elementId: string): Promise<StoredElement | null>;
  columns(boardId: string): Promise<BoardColumn[]>;
  characters?(boardId: string): Promise<CrewCharacter[]>;
  /** Characters of a live document when the collab server has it open; null otherwise. */
  liveCharacters?(boardId: string): CrewCharacter[] | null;
  /** The live document when the collab server has it open; null otherwise. */
  scheduleSource?(boardId: string): Promise<ScheduleSourceContent | null>;
}

/** Read the authoritative live document, including deletions, before using stored state. */
export function directBoardReader(
  collab: CollabServer,
  db: Pick<Database, 'select' | 'execute'>,
): BoardReader {
  return {
    async scheduleSource(boardId) {
      const doc = collab.hocuspocus.documents.get(boardDocName(boardId));
      return doc ? docScheduleSource(doc) : null;
    },
    liveCharacters(boardId) {
      const doc = collab.hocuspocus.documents.get(boardDocName(boardId));
      return doc ? docCharacters(doc, boardId) : null;
    },
    async characters(boardId) {
      const doc = collab.hocuspocus.documents.get(boardDocName(boardId));
      return doc ? docCharacters(doc, boardId) : storedCharacters(db, boardId);
    },
    async element(boardId, elementId) {
      const doc = collab.hocuspocus.documents.get(boardDocName(boardId));
      if (!doc) return storedElement(db, boardId, elementId);
      const map = roots(doc).elements.get(elementId);
      if (!(map instanceof Y.Map)) return null;
      const createdBy = map.get('createdBy');
      return {
        createdBy:
          typeof createdBy === 'string' && Id.safeParse(createdBy).success ? createdBy : null,
      };
    },
    async columns(boardId) {
      const doc = collab.hocuspocus.documents.get(boardDocName(boardId));
      return doc ? docColumns(doc) : storedColumns(db, boardId);
    },
  };
}

/** The cards a schedule reads of a storyboard (#826): what its queue, blocks and call sheets show. */
const SCHEDULE_TYPES: ReadonlySet<string> = new Set([
  'scene',
  'frame',
  'character',
  'location',
  'plan',
  'todo',
]);

export interface ScheduleSourceContent {
  aspect: string | null;
  elements: Element[];
}

/** What a schedule reads of a board document; callers authorize the board first. */
export function docScheduleSource(doc: Y.Doc): ScheduleSourceContent {
  const elements: Element[] = [];
  for (const map of roots(doc).elements.values()) {
    if (!(map instanceof Y.Map) || !SCHEDULE_TYPES.has(map.get('type') as string)) continue;
    const el = readElement(map);
    if (el) elements.push(el);
  }
  return { aspect: getBoardAspect(doc), elements };
}

/**
 * What a schedule reads of a stored board document, migrated as the collab server migrates it
 * on load: a document stored by an older build reads as the live one would.
 */
export function scheduleSource(
  boardId: string,
  state: Uint8Array | null | undefined,
): ScheduleSourceContent {
  if (!state) return { aspect: null, elements: [] };
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    // A newer document (a newer server wrote it) is read as it is, as the board list reads it.
    try {
      migrateBoardDoc(doc, boardId);
    } catch {}
    return docScheduleSource(doc);
  } finally {
    doc.destroy();
  }
}
