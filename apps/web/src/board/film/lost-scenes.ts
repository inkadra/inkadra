// SPDX-License-Identifier: AGPL-3.0-only
import { savedSceneNumbers } from '@inkadra/canvas-core';
import type { BoardVersion } from '@inkadra/shared';
import * as Y from 'yjs';
import { api, RequestError } from '../../lib/api.ts';

/**
 * The numbers these scenes had, each from the newest saved version that has it. A version gone
 * meanwhile (404) or of a newer Inkadra (409) is passed over; any other failure is thrown, so a
 * scene is never given a new number because the server did not answer.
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
    for (const { id } of page.items) {
      const left = ids.filter((scene) => !found.has(scene));
      if (left.length === 0) return found;
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, await api.bytes(`${base}/${id}/state`, signal));
        for (const [scene, number] of savedSceneNumbers(doc, left)) found.set(scene, number);
      } catch (err) {
        if (!(err instanceof RequestError) || (err.status !== 404 && err.status !== 409)) throw err;
      } finally {
        doc.destroy();
      }
    }
    cursor = page.nextCursor;
  } while (cursor && found.size < ids.length);
  return found;
}
