// SPDX-License-Identifier: AGPL-3.0-only

import { hasTyped, hasUnsaved } from '../pwa/busy.ts';
import { offerReload } from '../pwa/register.ts';
import { isChunkError } from './chunk-error.ts';

export { isChunkError };

const RELOADED = 'inkadra:update-reload';
/** Past this the page is not going away: a reload the browser gave up on, or the person stopped. */
const RELOAD_MS = 10_000;

let attempt: Promise<boolean> | null = null;
let leaving = false;

/** The same-origin build file named in a chunk error, if the browser gave one. */
function failedAssetPath(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  const match = error.message.match(/(?:https?:\/\/[^\s'"]+|)\/assets\/[^\s'"]+/);
  if (!match) return null;
  try {
    const url = new URL(match[0].replace(/[).,;:]+$/, ''), window.location.origin);
    return url.origin === window.location.origin && url.pathname.startsWith('/assets/')
      ? url.pathname
      : null;
  } catch {
    return null;
  }
}

/**
 * Whether a build file that failed to load is actually gone from the server, as after a deploy,
 * rather than aborted mid-flight (e.g. Firefox cancelling subresources on navigation).
 */
async function assetMissing(path: string): Promise<boolean> {
  if (!navigator.onLine) return false;
  return fetch(path, { method: 'HEAD', cache: 'no-store' }).then(
    (response) =>
      response.status === 404 ||
      response.status === 410 ||
      (response.ok && (response.headers.get('content-type') ?? '').includes('text/html')),
    () => false,
  );
}

/**
 * Reloads the page to pick up the new build, at most once a minute: if the reload does not
 * help, the error page says what happened instead of reloading in a loop. Answers whether the
 * page is going away. Never when a reload would lose something: without a server to answer it,
 * or with work or text that exists only on this page. Then the "new version" prompt offers it.
 */
export function reloadForUpdate(error?: unknown): Promise<boolean> {
  attempt ??= tryReload(error).then((going) => {
    if (going) setTimeout(() => (attempt = null), RELOAD_MS);
    else attempt = null;
    return going;
  });
  return attempt;
}

/** Whether the server can be reached now. */
export async function serverAnswers(): Promise<boolean> {
  if (!navigator.onLine) return false;
  return fetch('/api/v1/health', { cache: 'no-store' }).then(
    (response) => response.ok,
    () => false,
  );
}

async function tryReload(error?: unknown): Promise<boolean> {
  if (leaving) return false;
  const path = failedAssetPath(error);
  if (path && !(await assetMissing(path))) return false;
  if (!(await serverAnswers())) return false;
  if (leaving) return false;
  try {
    if (Date.now() - Number(sessionStorage.getItem(RELOADED)) < 60_000) return false;
    if (hasUnsaved() || hasTyped()) {
      offerReload();
      return false;
    }
    sessionStorage.setItem(RELOADED, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

/** The network is back (true), or whoever waited has gone elsewhere (false). */
function backOnline(left: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const done = () => {
      window.removeEventListener('online', done);
      left.removeEventListener('abort', done);
      resolve(!left.aborted);
    };
    window.addEventListener('online', done);
    left.addEventListener('abort', done);
    if (left.aborted) done();
  });
}

/**
 * A route's lazy module; one missing after a deploy reloads the page once, and one that cannot be
 * reached without a network opens when it is back, unless the person went elsewhere (`left`).
 */
export async function lazyRoute<T>(load: () => Promise<T>, left: AbortSignal): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (!isChunkError(error)) throw error;
    if (await reloadForUpdate(error))
      await new Promise((resolve) => setTimeout(resolve, RELOAD_MS));
    else if (!navigator.onLine && (await backOnline(left))) return lazyRoute(load, left);
    throw error;
  }
}

/** Aborts when the navigation now starting gives way to another. */
export function navigationLeft(router: {
  state: { navigation: { location?: { key: string } | undefined } };
  subscribe(listener: (state: typeof router.state) => void): () => void;
}): AbortSignal {
  const controller = new AbortController();
  let mine = router.state.navigation.location?.key;
  const stop = router.subscribe(({ navigation }) => {
    mine ??= navigation.location?.key;
    if (navigation.location?.key === mine) return;
    controller.abort();
    stop();
  });
  return controller.signal;
}

/**
 * What a part of the app that did not load says where there is room for one line: a catalogue key.
 */
export const partErrorKey = () =>
  navigator.onLine ? 'home.loadError' : 'appError.unreachableTitle';

/**
 * Vite's own signal that a part of the app could not be loaded. The error still reaches whoever
 * asked for the part, which shows it if the page stays.
 */
export function reloadOnPreloadError() {
  const onError = (event: Event) => {
    const payload = (event as Event & { payload?: unknown }).payload;
    if (isChunkError(payload)) void reloadForUpdate(payload);
  };
  const onLeave = () => {
    leaving = true;
  };
  const onShow = () => {
    leaving = false;
  };
  window.addEventListener('vite:preloadError', onError);
  window.addEventListener('pagehide', onLeave);
  window.addEventListener('pageshow', onShow);
  return () => {
    window.removeEventListener('vite:preloadError', onError);
    window.removeEventListener('pagehide', onLeave);
    window.removeEventListener('pageshow', onShow);
  };
}
