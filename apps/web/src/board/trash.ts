// SPDX-License-Identifier: AGPL-3.0-only
import { isContainer, recoverScenes } from '@inkadra/canvas-core';
import { type Element, roots, UNSORTED } from '@inkadra/doc-schema';
import type { BoardVersion } from '@inkadra/shared';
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

/** Clone CRDT fields, including rich text, rather than merging an old board into the live doc. */
export function restoreTrashItem(
  store: BoardStore,
  item: TrashItem,
  update: Uint8Array,
  boardId: string,
): boolean {
  const { element } = item;
  // A scene that lost its number is still on the board, unread: it only takes the number back.
  if (element.type === 'scene') {
    store.undo.stopCapturing();
    const found = recoverScenes(store.doc, new Map([[element.id, element.number]]), LOCAL);
    store.undo.stopCapturing();
    if (found.length) return true;
  }
  const { elements } = roots(store.doc);
  if (elements.has(item.element.id)) return false;
  const source = versionStore(update, boardId);
  try {
    const original = source.map(item.element.id);
    if (!original) return false;
    const copy = original.clone();
    const parent = item.element.parent;
    const liveParent = parent ? store.getSnapshot().byId.get(parent) : undefined;
    // It showed in Unsorted, maybe for a container that was gone and may be back since.
    if (parent === UNSORTED) copy.set('parent', UNSORTED);
    else if (parent !== null && (!source.map(parent) || !liveParent || !isContainer(liveParent))) {
      copy.set('parent', null);
      // Guests did not see what was in a container already gone, as a loose frame is, or damaged.
      if (!source.getSnapshot().byId.has(parent)) copy.set('guestHidden', true);
    }
    store.undo.stopCapturing();
    store.doc.transact(() => elements.set(item.element.id, copy), LOCAL);
    store.undo.stopCapturing();
    return true;
  } finally {
    source.destroy();
    source.doc.destroy();
  }
}
