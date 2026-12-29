import { contentCounts } from '@inkadra/doc-schema';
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
    const count = () => setLiveCounts(boardId, contentCounts(store.getSnapshot().byId.values()));
    count();
    const stop = store.subscribe(count);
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
