import { ASSET_LOOKUP_MAX, type Asset, type AssetLookup, Id } from '@inkadra/shared';
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { createPoller, type Poller, type PollOutcome } from '../guest/poller.ts';
import { api, RequestError, retryAfterMs } from '../lib/api.ts';

/**
 * Asset metadata shared by every card that shows the same file. Assets still being processed
 * by the worker are polled until they are ready or failed.
 */
const cache = new Map<string, Asset | 'missing'>();
const ASSET_CACHE_MAX = 2000;
const listeners = new Map<string, Set<() => void>>();
const inflight = new Map<string, Promise<PollOutcome>>();
const pollers = new Map<string, Poller>();
const POLL_MS = 2000;

function touchCached(id: string) {
  const value = cache.get(id);
  if (value === undefined) return;
  cache.delete(id);
  cache.set(id, value);
}

function putCached(id: string, value: Asset | 'missing') {
  cache.delete(id);
  cache.set(id, value);
  if (cache.size <= ASSET_CACHE_MAX) return;
  for (const key of cache.keys()) {
    if (cache.size <= ASSET_CACHE_MAX) break;
    if (key !== id && !listeners.has(key) && !pollers.has(key)) cache.delete(key);
  }
}

function notify(id: string) {
  for (const l of listeners.get(id) ?? []) l();
}

type Loader = (id: string) => Promise<Asset | null>;
const singleLoader: Loader = (id) => api.get<Asset>(`/assets/${id}`);

/**
 * Whether the server answers `POST /assets/lookup` (capability `asset-lookup`). The session
 * sets it from `GET /instance/version` before any board mounts; older servers keep it false.
 */
let lookupAvailable = false;
export function setAssetLookup(available: boolean) {
  lookupAvailable = available;
}

// Cards mounted together (a board opening with hundreds of files) ask within a few ms: their
// requests go out as one lookup per ASSET_LOOKUP_MAX ids instead of one request per card.
const BATCH_MS = 8;
type Waiter = {
  id: string;
  resolve: (asset: Asset | null) => void;
  reject: (err: unknown) => void;
};
let queue: Waiter[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

async function lookup(waiters: Waiter[]) {
  const at = generation;
  const ids = [...new Set(waiters.map((w) => w.id))];
  let found: Map<string, Asset> | null = null;
  let failure: unknown;
  try {
    const { items } = await api.post<AssetLookup>('/assets/lookup', { ids });
    found = new Map(items.map((a) => [a.id.toLowerCase(), a]));
  } catch (err) {
    failure = err;
  }
  // The cache was reset meanwhile (a guest page took over): no account request from here on.
  if (at !== generation) {
    for (const w of waiters) w.reject(new Error('Asset cache reset'));
    return;
  }
  const status = failure instanceof RequestError ? failure.status : 0;
  // An older server without the route asks each file alone from now on; a refused body
  // (400, 413) asks these files alone this time. Other errors (network, 429, 5xx) leave the
  // cards unknown, and their pollers retry with backoff and ask together again.
  if (status === 404) lookupAvailable = false;
  else if (failure && status !== 400 && status !== 413) {
    for (const w of waiters) w.reject(failure);
    return;
  }
  for (const w of waiters) {
    const asset = found?.get(w.id.toLowerCase());
    // A file left out is asked alone, so it gets the single route's 404 or 403 as before.
    if (asset) w.resolve(asset);
    else singleLoader(w.id).then(w.resolve, w.reject);
  }
}

function flush() {
  timer = undefined;
  const waiters = queue;
  queue = [];
  // fetchOnce already shares one request per id, so a chunk of waiters is a chunk of ids.
  for (let i = 0; i < waiters.length; i += ASSET_LOOKUP_MAX)
    void lookup(waiters.slice(i, i + ASSET_LOOKUP_MAX));
}

/** Drops the files waiting for a lookup, for resetAssetCache. */
function dropQueue() {
  clearTimeout(timer);
  timer = undefined;
  const waiters = queue;
  queue = [];
  for (const w of waiters) w.reject(new Error('Asset cache reset'));
}

const accountLoader: Loader = (id) => {
  // Files already known (polled while processed, asked again after a notice) keep the
  // single route, as the lookup's contract says: only the first load of a card is batched.
  // Board documents accept any string as an asset id, and one id that is not a UUID would
  // make the server refuse the whole lookup: those go alone too.
  if (!lookupAvailable || cache.has(id) || !Id.safeParse(id).success) return singleLoader(id);
  return new Promise((resolve, reject) => {
    timer ??= setTimeout(flush, BATCH_MS);
    queue.push({ id, resolve, reject });
  });
};
let loader = accountLoader;

/**
 * Where metadata of files not primed yet comes from. The guest page of a share link primes
 * its files from the snapshot and must never call the account API, so it sets its own.
 */
export function setAssetLoader(next: Loader | null) {
  loader = next ?? accountLoader;
}

// Bumped by resetAssetCache, so answers of a loader set before do not land in the new cache.
let generation = 0;

/**
 * Forgets every file known so far, with the loader that fetched them. The guest page calls it
 * when it closes: its files have guest URLs and must not show up in the team's app.
 */
export function resetAssetCache() {
  generation += 1;
  dropQueue();
  cache.clear();
  inflight.clear();
  for (const poller of pollers.values()) poller.stop();
  pollers.clear();
  for (const id of listeners.keys()) notify(id);
  // A guest page resets during its cleanup, before its cards unsubscribe. Wait for those
  // cleanups so leaving a guest page cannot start account requests for its old asset IDs.
  const at = generation;
  queueMicrotask(() => {
    if (at !== generation) return;
    for (const id of listeners.keys()) startPolling(id);
  });
}

async function load(id: string): Promise<PollOutcome> {
  const at = generation;
  let result: Asset | null;
  try {
    result = await loader(id);
  } catch (err) {
    if (err instanceof RequestError && err.status === 404) {
      result = null;
    } else {
      if (at !== generation) return { kind: 'done' };
      // A 429 (a lookup refused for its rate) waits as long as the server asked.
      const after = err instanceof RequestError ? retryAfterMs(err.retryAfter) : undefined;
      return after === undefined ? { kind: 'retry' } : { kind: 'retry', after };
    }
  }
  if (at !== generation) return { kind: 'done' };
  const value = result ?? 'missing';
  putCached(id, value);
  notify(id);
  return { kind: needsPolling(id) ? 'ok' : 'done' };
}

function fetchOnce(id: string): Promise<PollOutcome> {
  const existing = inflight.get(id);
  if (existing) return existing;
  const p = load(id).finally(() => {
    if (inflight.get(id) === p) inflight.delete(id);
  });
  inflight.set(id, p);
  return p;
}

function needsPolling(id: string): boolean {
  const value = cache.get(id);
  if (!value) return true;
  if (value === 'missing') return false;
  // A video is ready with its poster while its playable copy is still being made.
  const proxy = value.proxy?.status;
  return (
    value.status === 'pending' ||
    value.status === 'processing' ||
    proxy === 'queued' ||
    proxy === 'processing' ||
    // Rungs of the ladder still being made (decision 0128): the others appear as they get ready.
    // A rung offered only live stays queued for good: no copy is coming.
    (value.playback?.renditions.some(
      (r) => !r.liveOnly && (r.status === 'queued' || r.status === 'processing'),
    ) ??
      false)
  );
}

function suspended(): boolean {
  return navigator.onLine === false || document.visibilityState === 'hidden';
}

/**
 * One poller per observed asset, even when several cards show the same file. `once` asks at
 * least once even about an asset that looks settled.
 */
function startPolling(id: string, once = false) {
  if (pollers.has(id) || (!once && !needsPolling(id))) return;
  let ask = once;
  const poller = createPoller({
    run: () => {
      if (!ask && !needsPolling(id)) return Promise.resolve({ kind: 'done' });
      return fetchOnce(id).then((outcome) => {
        if (outcome.kind !== 'retry') ask = false;
        return outcome;
      });
    },
    interval: POLL_MS,
    max: 60_000,
    hidden: suspended,
  });
  pollers.set(id, poller);
  // Unlike start(), poke also honours the offline/background gate on first mount.
  poller.poke();
}

export function refetchPendingOrUnknown() {
  for (const id of listeners.keys()) {
    if (needsPolling(id)) pollers.get(id)?.poke();
  }
}

/** A video without a playable copy, which a regeneration started since may be making now. */
function lacksCopy(value: Asset | 'missing' | undefined): boolean {
  if (!value || value === 'missing' || value.kind !== 'video') return false;
  return value.proxy?.status === 'skipped' || value.proxy?.status === 'failed';
}

/**
 * Asks again about a file: once now if a card shows it (then polled while its copies are made),
 * otherwise it is forgotten so its cards fetch it when they mount. Called for the `asset` notice
 * of an open board, sent when a regeneration starts making the file's copies (#787).
 */
export function refetchAsset(id: string) {
  if (!listeners.has(id)) {
    cache.delete(id);
    return;
  }
  pollers.get(id)?.stop();
  pollers.delete(id);
  startPolling(id, true);
}

/**
 * Asks again about the videos without a copy, as refetchAsset does. Called when this tab starts
 * a regeneration and when a board comes back into view, which covers servers without the
 * `asset` notice.
 */
export function refetchVideosWithoutCopy() {
  for (const [id, value] of cache) if (lacksCopy(value)) refetchAsset(id);
}

function onVisibilityChange() {
  refetchPendingOrUnknown();
  if (document.visibilityState === 'visible') refetchVideosWithoutCopy();
}

function subscribe(id: string, listener: () => void) {
  if (listeners.size === 0) {
    window.addEventListener('online', refetchPendingOrUnknown);
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  let set = listeners.get(id);
  if (!set) {
    set = new Set();
    listeners.set(id, set);
  }
  set.add(listener);
  touchCached(id);
  startPolling(id);
  return () => {
    set.delete(listener);
    if (set.size === 0) {
      listeners.delete(id);
      pollers.get(id)?.stop();
      pollers.delete(id);
    }
    if (listeners.size === 0) {
      window.removeEventListener('online', refetchPendingOrUnknown);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  };
}

export function primeAsset(asset: Asset) {
  putCached(asset.id, asset);
  notify(asset.id);
  pollers.get(asset.id)?.stop();
  pollers.delete(asset.id);
  if (listeners.has(asset.id)) startPolling(asset.id);
}

export function getCachedAsset(id: string): Asset | 'missing' | undefined {
  const value = cache.get(id);
  if (value !== undefined) touchCached(id);
  return value;
}

export { fetchOnce as fetchAsset, load as loadAsset };

export function useAsset(id: string | undefined): Asset | 'missing' | undefined {
  return useSyncExternalStore(
    useCallback((listener) => (id ? subscribe(id, listener) : () => {}), [id]),
    () => (id ? cache.get(id) : undefined),
  );
}

/**
 * Calls `then` once the server has made pictures of this asset, asking until it has; never for a
 * file that settles without any.
 */
export function whenPictured(id: string, then: () => void) {
  const check = () => {
    const asset = cache.get(id);
    const pictured =
      !!asset && asset !== 'missing' && asset.status === 'ready' && asset.variants.length > 0;
    if (pictured || !needsPolling(id)) stop();
    if (pictured) then();
  };
  const stop = subscribe(id, check);
  check();
}

/** Subscribes to every asset of a space-separated key, for the hooks over many assets. */
function useSubscribeAll(key: string) {
  return useCallback(
    (listener: () => void) => {
      const stops = (key ? key.split(' ') : []).map((id) => subscribe(id, listener));
      return () => {
        for (const stop of stops) stop();
      };
    },
    [key],
  );
}

/** Whether this asset's `animated` flag is already settled in cache and needs no subscription. */
function isAnimatedSettled(id: string): boolean {
  const value = cache.get(id);
  if (value === 'missing') return true;
  if (!value) return false;
  return !needsPolling(id);
}

/**
 * Which of these assets move (`Asset.animated`); an asset not loaded yet does not.
 * Maintains a differential subscription over unsettled IDs so panning images across the overscan
 * boundary does not tear down and re-subscribe every visible asset.
 */
export function useAnimatedAssets(ids: readonly string[]): ReadonlySet<string> {
  const uniqueIds = useMemo(() => [...new Set(ids)], [ids]);
  const subs = useRef(new Map<string, () => void>());
  const notifyRef = useRef<(() => void) | null>(null);
  const wantedRef = useRef<readonly string[]>(uniqueIds);

  const syncSubscriptions = useCallback((wanted: readonly string[]) => {
    wantedRef.current = wanted;
    const listener = notifyRef.current;
    if (!listener) return;
    const needed = new Set<string>();
    for (const id of wanted) {
      if (!isAnimatedSettled(id)) needed.add(id);
    }
    for (const [id, stop] of subs.current) {
      if (!needed.has(id)) {
        stop();
        subs.current.delete(id);
      }
    }
    for (const id of needed) {
      if (!subs.current.has(id)) {
        subs.current.set(
          id,
          subscribe(id, () => {
            if (isAnimatedSettled(id)) {
              const stop = subs.current.get(id);
              if (stop) {
                stop();
                subs.current.delete(id);
              }
            }
            notifyRef.current?.();
          }),
        );
      }
    }
    // Re-check snapshot in case any newly-wanted ID settled between render and effect.
    listener();
  }, []);

  const subscribeStore = useCallback(
    (listener: () => void) => {
      notifyRef.current = listener;
      syncSubscriptions(wantedRef.current);
      return () => {
        notifyRef.current = null;
        for (const stop of subs.current.values()) stop();
        subs.current.clear();
      };
    },
    [syncSubscriptions],
  );

  useEffect(() => {
    syncSubscriptions(uniqueIds);
  }, [uniqueIds, syncSubscriptions]);

  const getSnapshot = useCallback(() => {
    const animated: string[] = [];
    for (const id of uniqueIds) {
      const asset = cache.get(id);
      if (asset && asset !== 'missing' && asset.animated) animated.push(id);
    }
    animated.sort();
    return animated.join(' ');
  }, [uniqueIds]);

  const joined = useSyncExternalStore(subscribeStore, getSnapshot);
  return useMemo(() => new Set(joined ? joined.split(' ') : []), [joined]);
}

/** The file name of each of these assets, once loaded. */
export function useAssetNames(ids: readonly string[]): ReadonlyMap<string, string> {
  const key = [...new Set(ids)].join(' ');
  const joined = useSyncExternalStore(useSubscribeAll(key), () =>
    JSON.stringify(
      (key ? key.split(' ') : []).flatMap((id) => {
        const asset = cache.get(id);
        return asset && asset !== 'missing' ? [[id, asset.filename]] : [];
      }),
    ),
  );
  return useMemo(() => new Map(JSON.parse(joined) as Array<[string, string]>), [joined]);
}

/** The palette the media worker found in each of these pictures; empty until it has. */
export function useAssetPalettes(ids: readonly string[]): string[][] {
  const key = ids.join(' ');
  const joined = useSyncExternalStore(useSubscribeAll(key), () =>
    (key ? key.split(' ') : [])
      .map((id) => {
        const asset = cache.get(id);
        return asset && asset !== 'missing' ? (asset.palette ?? []).join(',') : '';
      })
      .join(' '),
  );
  return joined ? joined.split(' ').map((palette) => (palette ? palette.split(',') : [])) : [];
}

const BROWSER_IMAGES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
]);

const browserPlays = (mime: string) =>
  typeof document !== 'undefined' && document.createElement('audio').canPlayType(mime) !== '';

/**
 * What a media element plays: the playable copy the worker made of a format browsers do not
 * read (decision 0048), else the original; undefined for a video whose copy is not ready.
 * Audio (#327) keeps its original wherever this
 * browser plays it: the AAC copy is for the others (Ogg or WebM on Safari, AIFF on Chrome).
 */
export function playbackUrl(asset: Asset, canPlay = browserPlays): string | undefined {
  const copy = asset.proxy?.status === 'ready' ? asset.proxy.url : null;
  // A video the server copies (MKV with AC-3, say) has a picture Chrome decodes but sound it
  // drops: until the copy is ready there is nothing to play. No copy at all (null) means the
  // server judged the original playable.
  if (asset.kind === 'video' && asset.proxy) return copy ?? undefined;
  if (!copy || (asset.kind === 'audio' && canPlay(asset.mime))) return asset.url;
  return copy;
}

/**
 * Smallest variant at least `pixels` wide, else the largest there is. Before the worker has
 * made variants, the original when the browser can show it, else an empty string.
 */
export function pickVariant(asset: Asset, pixels: number): string {
  // A premature request can leave an img in error even after metadata becomes ready.
  if (asset.status !== 'ready') return '';
  const variants = [...asset.variants].sort((a, b) => a.width - b.width);
  const fit = variants.find((v) => v.width >= pixels) ?? variants.at(-1);
  if (fit) return fit.url;
  return BROWSER_IMAGES.has(asset.mime) ? asset.url : '';
}
