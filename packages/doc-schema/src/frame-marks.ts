// SPDX-License-Identifier: MPL-2.0
import * as Y from 'yjs';
import { frameMarkMap, roots, storedItemId } from './doc.ts';
import { duplicateEntries } from './plan-lists.ts';

/**
 * The lists of a frame drawing. Since schema 29 each mark in them is a Y.Map of its own, kept in
 * the frame's Y.Array, whose order is the draw order (decision 0147).
 */
export const FRAME_MARK_LISTS = ['strokes', 'shapes'] as const;

const plainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Y.AbstractType);

/**
 * Whether a list of a frame's marks has something to convert: a plain object written before
 * schema 29 (or by an older client offline), or two entries with one id (two writers converting
 * at once). One pass over the list, without copying it.
 */
export function frameMarkListDue(list: Y.Array<unknown>): boolean {
  const seen = new Set<string>();
  let due = false;
  list.forEach((value) => {
    if (due) return;
    if (plainObject(value)) {
      due = true;
      return;
    }
    const id = storedItemId(value);
    if (typeof id !== 'string') return;
    if (seen.has(id)) due = true;
    else seen.add(id);
  });
  return due;
}

/** Whether a frame has marks to convert in one of its lists (frameMarkListDue). */
export function frameMarksDue(map: Y.Map<unknown>): boolean {
  if (map.get('type') !== 'frame') return false;
  return FRAME_MARK_LISTS.some((key) => {
    const list = map.get(key);
    return list instanceof Y.Array && frameMarkListDue(list);
  });
}

/**
 * Converts the marks of one frame to the shape of schema 29, in place: each run of plain objects
 * is replaced by Y.Maps with the same fields at the same place, so the draw order stays. Of two
 * entries with one id, the first in the list (the same on every client) stays and the later goes.
 * Call it inside a transaction. Returns how many lists it changed.
 *
 * Two writers converting at once each delete the same plain items (a delete is idempotent) and
 * insert their own copy next to the other's: the copies hold the same fields, the first one stays,
 * and the next conversion removes the other. Nothing is lost and no mark is shown twice for long,
 * but an edit made to the removed copy before the two met is: so only the server converts a frame
 * everyone already has (as with set plan lists, decision of 23 Nov), and a client only the frame
 * it is creating (a paste).
 */
export function prepareFrameMarksOf(map: Y.Map<unknown>): number {
  if (map.get('type') !== 'frame') return 0;
  let changed = 0;
  for (const key of FRAME_MARK_LISTS) {
    const list = map.get(key);
    if (!(list instanceof Y.Array) || !frameMarkListDue(list)) continue;
    const items = list.toArray();
    let touched = false;
    // From the end, so the places still to visit do not move.
    for (let end = items.length; end > 0; ) {
      if (!plainObject(items[end - 1])) {
        end -= 1;
        continue;
      }
      let start = end - 1;
      while (start > 0 && plainObject(items[start - 1])) start -= 1;
      list.delete(start, end - start);
      list.insert(
        start,
        items.slice(start, end).map((item) => frameMarkMap(item as object)),
      );
      touched = true;
      end = start;
    }
    const extra = duplicateEntries(list);
    for (const index of extra.reverse()) list.delete(index, 1);
    if (touched || extra.length) changed += 1;
  }
  return changed;
}

/**
 * Every frame of a board converted (prepareFrameMarksOf), in one transaction: what the server does
 * when it loads a board or restores a version, before any client syncs. Nothing at all on a board
 * already converted. Returns how many lists it changed.
 */
export function prepareFrameMarks(doc: Y.Doc): number {
  const frames = [...roots(doc).elements.values()].filter(frameMarksDue);
  if (frames.length === 0) return 0;
  let changed = 0;
  doc.transact(() => {
    for (const map of frames) changed += prepareFrameMarksOf(map);
  });
  return changed;
}
