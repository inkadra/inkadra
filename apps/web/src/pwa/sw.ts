/**
 * The service worker, built by pwa/plugin.ts into /sw.js with this build's file list.
 * It keeps the scripts, styles and fonts the app and a board need, the other ones of the build
 * once a page has used them (decision 0155), and an offline page for navigations; the
 * API, sign-in, uploads, user files and the collaboration socket never pass through it.
 * Rules in routing.ts; why it is written by hand in docs/decisions/0015-installable-web-app.md.
 */
import { OFFLINE_PAGE, route, SERVER_ROUTES } from './routing.ts';

declare const __PRECACHE__: string[];
/** The other files of the build: kept from their first use. */
declare const __ON_DEMAND__: string[];
declare const __CACHE_VERSION__: string;

// The DOM library has no service worker types; these are the few this file uses.
interface ExtendableEvent extends Event {
  waitUntil(promise: Promise<unknown>): void;
}
/** `addRoutes` is the Static Routing API (Chromium 123 and later). */
interface InstallEvent extends ExtendableEvent {
  addRoutes?(rules: typeof SERVER_ROUTES): Promise<void>;
}
interface FetchEvent extends ExtendableEvent {
  request: Request;
  respondWith(response: Promise<Response>): void;
}
interface Worker {
  location: Location;
  skipWaiting(): Promise<void>;
  addEventListener(type: 'install', listener: (event: InstallEvent) => void): void;
  addEventListener(type: 'activate', listener: (event: ExtendableEvent) => void): void;
  addEventListener(type: 'fetch', listener: (event: FetchEvent) => void): void;
  addEventListener(
    type: 'message',
    listener: (event: ExtendableEvent & MessageEvent) => void,
  ): void;
}

const worker = self as unknown as Worker;
const PREFIX = 'inkadra-';
const CACHE = `${PREFIX}${__CACHE_VERSION__}`;
/** One cache for every version: names are fingerprinted, and an update starts from what it holds. */
const USED = `${PREFIX}used`;
const precache = __PRECACHE__;
const onDemand = new Set(__ON_DEMAND__);
const build = new Set([...precache, ...onDemand]);

/** Keeps files a page has used. Best effort: one that fails is kept at its next use. */
async function keep(paths: string[]) {
  const used = await caches.open(USED);
  await Promise.all(
    paths.map(async (path) => {
      if (!(await used.match(path))) await used.add(path).catch(() => {});
    }),
  );
}

/** `/assets/it-B4r-3RCk.js` → `/assets/it.js`: the same part of the app in another build. */
const part = (path: string) => path.replace(/-[\w-]{8}(?=\.\w+$)/, '');

/** The parts used in the version before, in this one: the language, the PDF export… */
async function keepPartsInUse() {
  const requests = await (await caches.open(USED)).keys();
  const parts = new Set(requests.map((request) => part(new URL(request.url).pathname)));
  await keep([...onDemand].filter((path) => parts.has(part(path))));
}

worker.addEventListener('install', (event) => {
  // The browser sends the API and the collaboration socket straight to the network, without
  // waking the worker. Where it cannot, the fetch handler below leaves them alone.
  // A new version waits until the page asks for it (the "new version" prompt), so an open
  // board never switches code under the user's hands.
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(precache)));
  event.waitUntil(keepPartsInUse().catch(() => {}));
  // After the precache, so a browser that throws here still installs a complete worker.
  try {
    if (event.addRoutes) event.waitUntil(event.addRoutes(SERVER_ROUTES).catch(() => {}));
  } catch {
    // The fetch handler covers it.
  }
});

worker.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const old = (await caches.keys()).filter(
        (k) => k.startsWith(PREFIX) && k !== CACHE && k !== USED,
      );
      await Promise.all(old.map((k) => caches.delete(k)));
      const used = await caches.open(USED);
      const gone = (await used.keys()).filter((r) => !onDemand.has(new URL(r.url).pathname));
      await Promise.all(gone.map((r) => used.delete(r)));
    })(),
  );
});

worker.addEventListener('message', (event) => {
  if (event.data?.type === 'skip-waiting') void worker.skipWaiting();
  // Whether a page already runs this version: register.ts sends the build files it loaded.
  if (event.data?.type === 'has') {
    const paths: unknown = event.data.paths;
    const all = Array.isArray(paths) && paths.every((p) => build.has(p));
    event.ports[0]?.postMessage(all);
  }
  // The build files a page has loaded: a first visit loads them before there is a worker.
  if (event.data?.type === 'used' && Array.isArray(event.data.paths))
    event.waitUntil(keep(event.data.paths.filter((p: string) => onDemand.has(p))).catch(() => {}));
});

worker.addEventListener('fetch', (event) => {
  const request = event.request;
  const how = route(request, worker.location.origin, build);
  if (how === 'build') {
    event.respondWith(
      caches
        .match(request)
        .catch(() => undefined)
        .then((hit) => hit ?? fetch(request)),
    );
  } else if (how === 'navigate') {
    event.respondWith(
      fetch(request).catch(async () => {
        const page = await caches
          .open(CACHE)
          .then((cache) => cache.match(OFFLINE_PAGE))
          .catch(() => undefined);
        return page ?? Response.error();
      }),
    );
  }
  // Anything else: no respondWith, so the browser fetches it as if there were no worker.
});
