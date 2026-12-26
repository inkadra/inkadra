// SPDX-License-Identifier: AGPL-3.0-only
import { readLostScene, savedSceneNumbers } from '@inkadra/canvas-core';
import { CURRENT_SCHEMA_VERSION, getSchemaVersion, roots } from '@inkadra/doc-schema';
import { type BoardVersion, BoardVersionConflict } from '@inkadra/shared';
import * as Y from 'yjs';
import { api, RequestError } from '../../lib/api.ts';

/**
 * Follows the lost scenes of a board, which its BoardStore does not show: every card is read once
 * at the start, then only the cards an edit touches.
 */
export class LostSceneWatch {
  private ids = new Set<string>();
  private changes = 0;
  private listeners = new Set<() => void>();

  constructor(private readonly doc: Y.Doc) {
    this.scan();
  }

  /** How many scenes are lost; none for `lostScenes` either on a board of a newer schema. */
  count = () => (getSchemaVersion(this.doc) > CURRENT_SCHEMA_VERSION ? 0 : this.ids.size);
  /** A new number whenever `lostScenes` may give another list, frame counts included. */
  version = () => this.changes;

  subscribe = (listener: () => void) => {
    const { elements } = roots(this.doc);
    if (this.listeners.size === 0) {
      // Edits made while nobody listened.
      this.scan();
      elements.observeDeep(this.onChange);
    }
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) elements.unobserveDeep(this.onChange);
    };
  };

  private scan() {
    this.ids.clear();
    for (const [id, map] of roots(this.doc).elements.entries())
      if (readLostScene(id, map)) this.ids.add(id);
    this.changes++;
  }

  private onChange = (events: Array<Y.YEvent<Y.AbstractType<unknown>>>) => {
    const { elements } = roots(this.doc);
    const before = this.ids.size;
    let changed = false;
    const check = (id: string) => {
      const map = elements.get(id);
      const was = this.ids.has(id);
      if (map && readLostScene(id, map)) this.ids.add(id);
      else this.ids.delete(id);
      changed ||= was || this.ids.has(id);
    };
    for (const event of events) {
      const { target } = event;
      // Cards added and deleted: any of them may be a frame of a lost scene.
      if (target === elements) {
        for (const id of event.changes.keys.keys()) check(id);
        changed = true;
      } else if (target.parent === elements) {
        const id = target._item?.parentSub;
        if (id && (this.ids.has(id) || (target as Y.Map<unknown>).get('type') === 'scene'))
          check(id);
        changed ||= (event as Y.YMapEvent<unknown>).keysChanged.has('parent');
      }
    }
    // Nothing to tell while the board has no lost scenes, before and after.
    if (!changed || (before === 0 && this.ids.size === 0)) return;
    this.changes++;
    for (const listener of this.listeners) listener();
  };
}

/**
 * The numbers these scenes had, each from the newest saved version that has it. Versions of a
 * newer Inkadra are passed over; any other failure is thrown, so a scene is never given a new
 * number because the versions were not read. That includes every 404: a version and a board that
 * are gone answer alike, and trying again reads the list again.
 * shortcut: versions are read one by one, newest first; if boards with a hundred versions saved
 * since the loss turn up, have the server look instead.
 */
export async function findSceneNumbers(
  boardId: string,
  ids: readonly string[],
  signal: AbortSignal,
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const base = `/boards/${boardId}/versions`;
  let cursor: string | null = null;
  do {
    const page: { items: BoardVersion[]; nextCursor: string | null } = await api.get(
      `${base}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
      signal,
    );
    for (const { id, docSchemaVersion, elementCount } of page.items) {
      if (docSchemaVersion > CURRENT_SCHEMA_VERSION || elementCount === 0) continue;
      const left = ids.filter((scene) => !found.has(scene));
      if (left.length === 0) return found;
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, await api.bytes(`${base}/${id}/state`, signal));
        for (const [scene, number] of savedSceneNumbers(doc, left)) found.set(scene, number);
      } catch (err) {
        if (!isNewerSchema(err)) throw err;
      } finally {
        doc.destroy();
      }
    }
    cursor = page.nextCursor;
  } while (cursor && found.size < ids.length);
  return found;
}

function isNewerSchema(err: unknown): boolean {
  if (!(err instanceof RequestError) || err.status !== 409) return false;
  return BoardVersionConflict.safeParse(err.details).data?.reason === 'newer_schema';
}
