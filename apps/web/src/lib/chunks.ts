// SPDX-License-Identifier: AGPL-3.0-only

import { hasTyped, hasUnsaved } from '../pwa/busy.ts';
import { offerReload } from '../pwa/register.ts';
import { isChunkError } from './chunk-error.ts';

export { isChunkError };

const RELOADED = 'inkadra:update-reload';
/** Past this the page is not going away: a reload the browser gave up on, or the person stopped. */
const RELOAD_MS = 10_000;

let attempt: Promise<boolean> | null = null;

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
 * Checks whether the failed build file is still served. Only a positive answer (2xx and not an
 * HTML fallback) means the file is there; a rejected fetch means the page is leaving or the
 * network failed; any other status (404, 405, 503, HTML) falls through to the health check.
 */
async function probeAsset(error: unknown): Promise<'present' | 'aborted' | 'reload'> {
  const path = failedAssetPath(error);
  if (!path) return 'reload';
  if (!navigator.onLine) return 'aborted';
  return fetch(path, { method: 'HEAD', cache: 'no-store' }).then(
    (response) =>
      response.ok && !(response.headers.get('content-type') ?? '').includes('text/html')
        ? 'present'
        : 'reload',
    () => 'aborted',
  );
}

function startReload(): Promise<boolean> {
  attempt ??= tryReload().then((going) => {
    if (going) setTimeout(() => (attempt = null), RELOAD_MS);
    else attempt = null;
    return going;
  });
  return attempt;
}

/**
 * Reloads the page to pick up the new build, at most once a minute: if the reload does not
 * help, the error page says what happened instead of reloading in a loop. Answers whether the
 * page is going away. Never when a reload would lose something: without a server to answer it,
 * or with work or text that exists only on this page. Then the "new version" prompt offers it.
 */
export async function reloadForUpdate(error?: unknown): Promise<boolean> {
  if ((await probeAsset(error)) !== 'reload') return false;
  return startReload();
}

/** Whether the server can be reached now. */
export async function serverAnswers(): Promise<boolean> {
  if (!navigator.onLine) return false;
  return fetch('/api/v1/health', { cache: 'no-store' }).then(
    (response) => response.ok,
    () => false,
  );
}

async function tryReload(): Promise<boolean> {
  if (!(await serverAnswers())) return false;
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
  let retried = false;
  for (;;) {
    try {
      return await load();
    } catch (error) {
      if (!isChunkError(error)) throw error;
      // Safari and generic Firefox module errors do not name the asset path, so probeAsset
      // cannot verify whether the file is still served: retry once while online first.
      if (failedAssetPath(error) === null && !retried && !left.aborted && navigator.onLine) {
        retried = true;
        continue;
      }
      const state = await probeAsset(error);
      if (state === 'present' && !retried && !left.aborted) {
        retried = true;
        continue;
      }
      if (state === 'reload' && !left.aborted && (await startReload()))
        await new Promise((resolve) => setTimeout(resolve, RELOAD_MS));
      else if (!navigator.onLine && (await backOnline(left))) continue;
      throw error;
    }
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
  window.addEventListener('vite:preloadError', (event) => {
    const payload = (event as Event & { payload?: unknown }).payload;
    if (isChunkError(payload)) void reloadForUpdate(payload);
  });
}
