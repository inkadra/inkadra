/**
 * What the service worker does with each request. Kept apart from the worker so it can be
 * tested: anything not listed here goes to the network as if there were no worker.
 */

/** The page shown when a navigation cannot reach the server. */
export const OFFLINE_PAGE = '/offline.html';

/**
 * Build files worth keeping: scripts, styles and fonts, all fingerprinted by Vite. A PDF embeds
 * its heading font as WOFF; Inter's WOFF copies are for browsers without WOFF2, so nobody loads them.
 */
export function isKept(fileName: string): boolean {
  return (
    fileName === 'offline.js' ||
    /^assets\/([^/]+\.(m?js|css|woff2|ttf)|(?!inter-)[^/]+\.woff)$/.test(fileName)
  );
}

const TYPES: Record<string, RegExp> = {
  js: /javascript/,
  mjs: /javascript/,
  css: /^text\/css/,
  html: /^text\/html/,
  woff: /font|octet-stream/,
  woff2: /font|octet-stream/,
  ttf: /font|octet-stream/,
};

/**
 * Whether `response` really is the build file `path`: a proxy or a sign-in portal can answer 200
 * with a page of its own, which must never be kept under a fingerprinted name.
 */
export function isFile(path: string, response: Response): boolean {
  const type = TYPES[path.split('.').at(-1) ?? ''];
  return (
    response.status === 200 &&
    response.type === 'basic' &&
    !response.redirected &&
    !!type?.test(response.headers.get('content-type') ?? '')
  );
}

/** `/assets/it-B4r-3RCk.js` → `/assets/it.js`: the same part of the app in another build. */
export const part = (path: string) => path.replace(/-[\w-]{8}(?=\.\w+$)/, '');

export type Route =
  /** One of this build's files: from the caches, or the network if it is not there yet. */
  | 'build'
  /** Network first; the offline page if the network fails. Never cached. */
  | 'navigate'
  /** Not handled: the browser fetches it as usual. */
  | 'network';

export interface RequestLike {
  method: string;
  url: string;
  mode: string;
  headers: { has(name: string): boolean };
}

/** Paths the worker never touches: the API (and sign-in), files and real-time collaboration. */
const SERVER_PATHS = ['/api', '/collab'];

function isServerPath(path: string): boolean {
  return SERVER_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
}

/**
 * The same paths as static routes (the Service Worker Static Routing API): where the browser
 * supports it, these requests go to the network without starting the worker at all.
 * `route()` keeps the same rule for the browsers that do not.
 */
export const SERVER_ROUTES = SERVER_PATHS.flatMap((p) => [p, `${p}/*`]).map((urlPattern) => ({
  condition: { urlPattern },
  source: 'network' as const,
}));

export function route(request: RequestLike, origin: string, build: ReadonlySet<string>): Route {
  if (request.method !== 'GET') return 'network';
  const url = new URL(request.url);
  if (url.origin !== origin || isServerPath(url.pathname)) return 'network';
  // Byte ranges (media seeks) cannot be answered from a whole cached file, and a request that
  // carries its own credentials is never one of the build's public files.
  if (request.headers.has('range') || request.headers.has('authorization')) return 'network';
  if (request.mode === 'navigate')
    return url.pathname.startsWith('/assets/') ? 'network' : 'navigate';
  if (url.search === '' && build.has(url.pathname)) return 'build';
  return 'network';
}
