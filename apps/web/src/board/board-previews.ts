// SPDX-License-Identifier: AGPL-3.0-only
import type { BoardPreview } from '@inkadra/shared';
import { useCallback, useEffect, useReducer, useSyncExternalStore } from 'react';
import { api, RequestError } from '../lib/api.ts';

/**
 * What the card of a sub-board shows (decision 0121): the server's bounded projection of the
 * board, never its document. Shared by every card of the same board and fetched only while a
 * card of it is drawn, like the metadata of files (assets.ts). `version` is what the canvas
 * already knows of the board (when it was edited, its counts): when it changes, or when a card
 * of it is drawn a minute after the last answer (reviews do not edit the board), the preview is
 * asked again; the browser revalidates it and the server answers 304 when nothing changed.
 * A card that stays drawn is refreshed when its preview goes stale, once per board.
 */
export type PreviewEntry =
  | { status: 'loading'; version: string; preview?: BoardPreview }
  | { status: 'ready'; version: string; preview: BoardPreview }
  /** The person cannot open the board: the card shows its name only. */
  | { status: 'denied'; version: string }
  | { status: 'error'; version: string; preview?: BoardPreview };

export const PREVIEW_CACHE_MAX = 400;
const cache = new Map<string, PreviewEntry>();
const loadedAt = new Map<string, number>();
const FRESH_MS = 60_000;
const listeners = new Map<string, Set<() => void>>();
/** One timer per drawn board, not per card: its preview is asked again when it goes stale. */
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function touchCached(boardId: string) {
  const value = cache.get(boardId);
  if (value === undefined) return;
  cache.delete(boardId);
  cache.set(boardId, value);
}

function evictExcess(keepId: string) {
  if (cache.size <= PREVIEW_CACHE_MAX) return;
  for (const key of cache.keys()) {
    if (cache.size <= PREVIEW_CACHE_MAX) break;
    if (key !== keepId && !listeners.has(key)) {
      cache.delete(key);
      loadedAt.delete(key);
      stayedEmpty.delete(key);
      stop(key);
    }
  }
}

function stop(boardId: string) {
  clearTimeout(timers.get(boardId));
  timers.delete(boardId);
}

/** Reloads a board still drawn when its preview goes stale; nothing while the tab is hidden. */
function refreshLater(boardId: string) {
  stop(boardId);
  timers.set(
    boardId,
    setTimeout(
      () => {
        timers.delete(boardId);
        const version = cache.get(boardId)?.version;
        // Hidden: the visibility listener below asks again when the tab comes back.
        if (!listeners.has(boardId) || version === undefined || document.hidden) return;
        load(boardId, version);
      },
      Math.max(0, FRESH_MS - (Date.now() - (loadedAt.get(boardId) ?? 0))),
    ),
  );
}

if (typeof document !== 'undefined')
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    for (const boardId of listeners.keys()) {
      const version = cache.get(boardId)?.version;
      if (version !== undefined) load(boardId, version);
    }
  });

function set(boardId: string, entry: PreviewEntry) {
  cache.delete(boardId);
  cache.set(boardId, entry);
  evictExcess(boardId);
  for (const l of listeners.get(boardId) ?? []) l();
}

function load(boardId: string, version: string) {
  const known = cache.get(boardId);
  const fresh = Date.now() - (loadedAt.get(boardId) ?? 0) < FRESH_MS;
  if (
    known &&
    known.version === version &&
    (known.status === 'loading' || (fresh && known.status !== 'error'))
  )
    return;
  loadedAt.set(boardId, Date.now());
  if (listeners.has(boardId)) refreshLater(boardId);
  const kept = known && 'preview' in known ? known.preview : undefined;
  set(boardId, { status: 'loading', version, ...(kept ? { preview: kept } : {}) });
  api.get<BoardPreview>(`/boards/${boardId}/preview`).then(
    (preview) => {
      if (cache.get(boardId)?.version === version)
        set(boardId, { status: 'ready', version, preview });
    },
    (error: unknown) => {
      if (cache.get(boardId)?.version !== version) return;
      const denied =
        error instanceof RequestError && (error.status === 403 || error.status === 404);
      set(
        boardId,
        denied
          ? { status: 'denied', version }
          : { status: 'error', version, ...(kept ? { preview: kept } : {}) },
      );
    },
  );
}

function subscribe(boardId: string, version: string, listener: () => void) {
  let ids = listeners.get(boardId);
  if (!ids) {
    ids = new Set();
    listeners.set(boardId, ids);
  }
  ids.add(listener);
  touchCached(boardId);
  load(boardId, version);
  // A card drawn again while the preview is fresh: refreshed when it goes stale.
  if (!timers.has(boardId)) refreshLater(boardId);
  return () => {
    ids.delete(listener);
    if (ids.size > 0) return;
    listeners.delete(boardId);
    stop(boardId);
  };
}

/** The preview of a board, loaded while a card shows it; undefined while `boardId` is null. */
export function useBoardPreview(boardId: string | null, version: string): PreviewEntry | undefined {
  return useSyncExternalStore(
    useCallback(
      (listener) => (boardId ? subscribe(boardId, version, listener) : () => {}),
      [boardId, version],
    ),
    () => (boardId ? cache.get(boardId) : undefined),
  );
}

/**
 * After an import the counts know the new frames before the server has stored them, so the
 * preview still comes back empty: it is asked again after these waits, then taken as it is
 * (every frame can sit in an omitted scene, which the preview leaves out).
 */
const EMPTY_RETRY_MS = [3000, 6000, 12_000];
/** The version of each board whose preview stayed empty through every retry. */
const stayedEmpty = new Map<string, string>();

/** Whether a preview that is `empty` against its count may still fill, asking for it again. */
export function useEmptyPreviewRetry(boardId: string, version: string, empty: boolean): boolean {
  const [, render] = useReducer((n: number) => n + 1, 0);
  const waiting = empty && stayedEmpty.get(boardId) !== version;
  useEffect(() => {
    if (!waiting) return;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      timer = setTimeout(() => {
        if (tries < EMPTY_RETRY_MS.length) {
          // Not younger than the first wait: another card of the board has just asked.
          if (Date.now() - (loadedAt.get(boardId) ?? 0) >= (EMPTY_RETRY_MS[0] ?? 0)) {
            loadedAt.delete(boardId);
            load(boardId, version);
          }
          tries++;
          next();
        } else {
          stayedEmpty.set(boardId, version);
          render();
        }
      }, EMPTY_RETRY_MS[tries] ?? EMPTY_RETRY_MS[0]);
    };
    next();
    return () => clearTimeout(timer);
  }, [waiting, boardId, version]);
  return waiting;
}

/** Forgets every preview, for tests: signing out reloads the page (#831). */
export function resetBoardPreviews() {
  cache.clear();
  loadedAt.clear();
  stayedEmpty.clear();
  for (const boardId of [...timers.keys()]) stop(boardId);
}
