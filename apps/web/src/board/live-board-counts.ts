import { contentCounts, type Element } from '@inkadra/doc-schema';
import { useEffect } from 'react';
import {
  expireReleasedCounts,
  holdsReleasedCounts,
  RELEASED_HOLD_MS,
  releaseLiveCounts,
  setLiveCounts,
} from '../routes/seed-queue.tsx';
import type { BoardConnection } from './connection.ts';
import { refreshBoardCounts } from './live-counts.ts';

/**
 * Whether two elements produce the same inputs to `contentCounts`. Keeps drag, move, resize,
 * typing and drawing transactions from running an O(N) recount on every frame.
 */
function sameCountFields(a: Element, b: Element): boolean {
  if (a === b) return true;
  if (a.type !== b.type) return false;
  if (a.type === 'frame' && b.type === 'frame')
    return (a.status === 'shot') === (b.status === 'shot');
  if (a.type === 'plan' && b.type === 'plan')
    return (a.sceneIds?.length ?? 0) > 0 === (b.sceneIds?.length ?? 0) > 0;
  if (a.type === 'todo' && b.type === 'todo')
    return Boolean(a.list) === Boolean(b.list) && a.sceneId === b.sceneId;
  return true;
}

function sameCountInputs(
  prev: ReadonlyMap<string, Element>,
  next: ReadonlyMap<string, Element>,
): boolean {
  if (prev === next) return true;
  if (prev.size !== next.size) return false;
  for (const [id, el] of next) {
    const old = prev.get(id);
    if (!old || !sameCountFields(old, el)) return false;
  }
  return true;
}

/** When a closed board is counted again, after it closed. */
const RECOUNT_AFTER_MS = [3000, 15_000, 45_000, 90_000, RELEASED_HOLD_MS];
// The recounts still to come for each closed board; a board opened or closed again replaces them.
const recounts = new Map<string, ReturnType<typeof setTimeout>[]>();
const cancelRecounts = (boardId: string) => {
  for (const timer of recounts.get(boardId) ?? []) clearTimeout(timer);
  recounts.delete(boardId);
};

/**
 * Keeps the navigation's counts of the open board to what its synced doc holds, whichever view
 * shows it: imports, grabbed frames and added or deleted frames count at once, not when the
 * server has stored the board.
 */
export function useLiveBoardCounts(
  conn: BoardConnection | null | undefined,
  boardId: string | undefined,
) {
  const store = conn?.store;
  const synced = conn?.status === 'synced';
  // Without rendering who calls it: this follows every edit of the board.
  useEffect(() => {
    if (!store || !synced || !boardId) return;
    let lastById = store.getSnapshot().byId;
    setLiveCounts(boardId, contentCounts(lastById.values()));
    const stop = store.subscribe(() => {
      const nextById = store.getSnapshot().byId;
      if (sameCountInputs(lastById, nextById)) {
        lastById = nextById;
        return;
      }
      lastById = nextById;
      setLiveCounts(boardId, contentCounts(nextById.values()));
    });
    return () => void stop();
  }, [store, synced, boardId]);
  useEffect(() => {
    if (!boardId) return;
    cancelRecounts(boardId);
    return () => {
      releaseLiveCounts(boardId);
      // Counted again until the server's counts match the local ones, which hold until then
      // (forgetSeededCounts): once it has likely stored the last edits, once it should have,
      // then while a failed store is retried, and a last time when the local ones expire,
      // whether or not a response still has the board (its project may be left).
      cancelRecounts(boardId);
      recounts.set(
        boardId,
        RECOUNT_AFTER_MS.map((ms, i) =>
          setTimeout(() => {
            if (!holdsReleasedCounts(boardId)) return;
            if (i === RECOUNT_AFTER_MS.length - 1) {
              recounts.delete(boardId);
              expireReleasedCounts(boardId);
            }
            refreshBoardCounts();
          }, ms),
        ),
      );
    };
  }, [boardId]);
}
