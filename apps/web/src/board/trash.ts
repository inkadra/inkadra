// SPDX-License-Identifier: AGPL-3.0-only
import { isContainer, recoverScenes } from '@inkadra/canvas-core';
import {
  CURRENT_SCHEMA_VERSION,
  checkCard,
  type Element,
  getSchemaVersion,
  hiddenFromGuests,
  prepareFrameMarksOf,
  preparePlanListsOf,
  readElement,
  roots,
  UNSORTED,
} from '@inkadra/doc-schema';
import type { BoardVersion } from '@inkadra/shared';
import * as Y from 'yjs';
import { type BoardStore, LOCAL } from './store.ts';
import { versionStore } from './versions.ts';

/** Only the snapshot's id is kept: the bytes are fetched again on restore. */
export type TrashItem = { element: Element; savedAt: string; versionId: string };

/**
 * Newest snapshots come first. Keep only the most recent recoverable state per id, and
 * skip ids that are alive in the current document.
 */
export function collectTrash(
  items: Map<string, TrashItem>,
  version: BoardVersion,
  update: Uint8Array,
  boardId: string,
  isLive: (id: string) => boolean = () => false,
) {
  const source = versionStore(update, boardId);
  try {
    for (const element of source.getSnapshot().byId.values()) {
      if (!items.has(element.id) && !isLive(element.id))
        items.set(element.id, { element, savedAt: version.createdAt, versionId: version.id });
    }
  } finally {
    source.destroy();
    source.doc.destroy();
  }
}

/** `refused`: the card is on the board, or not in the version. `tooNew`: a newer build wrote it. */
export type TrashOutcome = 'restored' | 'refused' | 'tooNew';

/**
 * Clone CRDT fields, including rich text, rather than merging an old board into the live doc. A
 * card still stored but damaged past reading is replaced; one a newer build wrote never is. Asks
 * the document, as the store's snapshot can be behind it.
 */
export function restoreTrashItem(
  store: BoardStore,
  item: TrashItem,
  update: Uint8Array,
  boardId: string,
): TrashOutcome {
  const { elements } = roots(store.doc);
  const { element } = item;
  const { id } = element;
  const read = (key: string) => {
    const map = elements.get(key);
    return map instanceof Y.Map ? readElement(map) : null;
  };
  if (getSchemaVersion(store.doc) > CURRENT_SCHEMA_VERSION) return 'tooNew';
  // A scene that lost its number is still on the board, unread: it only takes the number back.
  if (element.type === 'scene') {
    store.undo.stopCapturing();
    const found = recoverScenes(store.doc, new Map([[id, element.number]]), LOCAL);
    store.undo.stopCapturing();
    if (found.length) return 'restored';
  }
  if (read(id)) return 'refused';
  const current: unknown = elements.get(id);
  if (current instanceof Y.Map) {
    const compat = checkCard(current);
    // Damage alone leaves only `invalid` issues; a key, value or type unknown here is newer.
    if (compat.status === 'foreign' && compat.issues.some((i) => i.kind !== 'invalid'))
      return 'tooNew';
  }
  // Fails closed, as the server does: a container that cannot be read, or a parent that is no
  // container's id, hides what is inside.
  const hidden = () =>
    hiddenFromGuests(id, (key) => {
      const map: unknown = elements.get(key);
      if (!(map instanceof Y.Map) || (key !== id && !readElement(map))) return undefined;
      const parent: unknown = map.get('parent');
      if (parent !== null && typeof parent !== 'string') return undefined;
      return { parent, guestHidden: map.get('guestHidden') === true };
    });
  const wasHidden = elements.has(id) && hidden();
  const source = versionStore(update, boardId);
  try {
    const original = source.map(id);
    if (!original) return 'refused';
    const copy = original.clone();
    const parent = element.parent;
    const liveParent = parent ? read(parent) : null;
    // It showed in Unsorted, maybe for a container that was gone and may be back since.
    if (parent === UNSORTED) copy.set('parent', UNSORTED);
    else if (parent !== null && (!source.map(parent) || !liveParent || !isContainer(liveParent))) {
      copy.set('parent', null);
      // Guests did not see what was in a container already gone, as a loose frame is, or damaged.
      if (!source.getSnapshot().byId.has(parent)) copy.set('guestHidden', true);
    }
    store.undo.stopCapturing();
    store.doc.transact(() => {
      elements.set(id, copy);
      preparePlanListsOf(copy);
      prepareFrameMarksOf(copy);
      // Hidden from guests until now, by itself or by where it was, it stays so (decision 0013).
      if (wasHidden && !hidden()) copy.set('guestHidden', true);
    }, LOCAL);
    store.undo.stopCapturing();
    return 'restored';
  } finally {
    source.destroy();
    source.doc.destroy();
  }
}
