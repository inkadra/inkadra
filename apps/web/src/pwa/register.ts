import { useSyncExternalStore } from 'react';
import { isBusy, whenIdle } from './busy.ts';

/**
 * Registers /sw.js (production builds on secure contexts only) and tells the page when a new
 * version is ready. The new worker waits until the user chooses to update, and the reload
 * waits until the open board is saved and no upload can still run (busy.ts).
 */

/** A new version is available; `deferred`: the user asked, and it waits for busy.ts. */
export interface Update {
  deferred: boolean;
}

let update: Update | null = null;
let action: (() => void) | null = null;
let cancel: (() => void) | null = null;
const listeners = new Set<() => void>();

function set(next: Update | null) {
  update = next;
  for (const listener of listeners) listener();
}

function offer(next: () => void) {
  cancel?.();
  cancel = null;
  action = next;
  set({ deferred: false });
}

/** The new version on offer, or null when there is none. */
export function useUpdate(): Update | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => update,
  );
}

/** Switches to the new version now, or once the board is saved and uploads are done. */
export function applyUpdate() {
  const run = action;
  if (!run || update?.deferred) return;
  if (isBusy()) set({ deferred: true });
  cancel = whenIdle(run);
}

export function dismissUpdate() {
  cancel?.();
  cancel = null;
  action = null;
  set(null);
}

const reload = () => {
  if (isBusy()) set({ deferred: true });
  cancel?.();
  cancel = whenIdle(() => window.location.reload());
};

/** Offers the reload that a part of the app missing after a deploy needs (lib/chunks.ts). */
export function offerReload() {
  if (!update) offer(reload);
}

/**
 * Whether `worker` knows every build file this page loaded, that is whether the page
 * already runs that version (it was opened after the deploy). Script and style names change
 * with their content, and the entry script's name with the names of the chunks it loads.
 */
function runsVersionOf(worker: ServiceWorker): Promise<boolean> {
  const paths = [...document.querySelectorAll('script[src], link[rel="stylesheet"][href]')]
    .map((el) => new URL(el.getAttribute('src') ?? el.getAttribute('href') ?? '', location.href))
    .filter((url) => url.origin === location.origin && url.pathname.startsWith('/assets/'))
    .map((url) => url.pathname);
  if (paths.length === 0) return Promise.resolve(false);
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    // A worker that does not answer is treated as a different version: the prompt shows.
    const timer = setTimeout(() => resolve(false), 2000);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve(event.data === true);
    };
    worker.postMessage({ type: 'has', paths }, [channel.port2]);
  });
}

/**
 * Asks `waiting` to take over once the worker running this page has finished activating.
 * Chromium runs a worker's activate event a second after it takes over, and a skipWaiting()
 * that arrives during that event can leave the new worker waiting for minutes (#914).
 */
function skipWaiting(waiting: ServiceWorker) {
  const active = navigator.serviceWorker.controller;
  if (active?.state === 'activating') {
    active.addEventListener('statechange', () => skipWaiting(waiting), { once: true });
    return;
  }
  waiting.postMessage({ type: 'skip-waiting' });
}

/**
 * Tells the worker which build files this page loaded without it: on a first visit there is none
 * until the page is up. Those outside the precache are kept from their first use (decision 0155);
 * a worker that controls the page sees them pass and keeps them itself.
 */
function reportUsedFiles(sw: ServiceWorkerContainer) {
  let controlled = sw.controller ? 0 : Number.POSITIVE_INFINITY;
  sw.addEventListener('controllerchange', () => {
    controlled = Math.min(controlled, performance.now());
  });
  new PerformanceObserver((list) => {
    const paths = list
      .getEntries()
      .filter((entry) => entry.startTime < controlled)
      .map(({ name }) => new URL(name, location.href))
      .filter((url) => url.origin === location.origin && url.pathname.startsWith('/assets/'))
      .map((url) => url.pathname);
    // Each time it is loaded, not once: a first try can have failed.
    if (paths.length > 0)
      void sw.ready.then(({ active }) => active?.postMessage({ type: 'used', paths }));
  }).observe({ type: 'resource', buffered: true });
}

const HOUR = 60 * 60 * 1000;

export function registerServiceWorker() {
  if (!import.meta.env.PROD || !window.isSecureContext || !('serviceWorker' in navigator)) return;
  const sw = navigator.serviceWorker;
  /** This tab activated the new worker: `requested` to switch to it, `silent` as it runs it. */
  let requested = false;
  let silent: ServiceWorker | null = null;

  let controlled = !!sw.controller;

  sw.addEventListener('controllerchange', () => {
    // The first worker takes this page as it is: nothing to reload.
    const first = !controlled;
    controlled = true;
    if (first) return;
    const activatedSilently = sw.controller === silent;
    silent = null;
    if (activatedSilently) return;
    // Keep the user's choice even if another tab activates before this tab becomes idle.
    if (requested || update?.deferred) {
      reload();
      return;
    }
    // Another tab updated: this one still runs the old code, so offer a reload.
    offer(reload);
  });

  const offerWaiting = async (waiting: ServiceWorker) => {
    // Without a controller this is the first install, not an update.
    if (!sw.controller) return;
    if (await runsVersionOf(waiting)) {
      // Nothing to reload here; tabs on the old version get the prompt from controllerchange.
      silent = waiting;
      skipWaiting(waiting);
      return;
    }
    offer(() => {
      requested = true;
      skipWaiting(waiting);
    });
  };

  const followed = new WeakSet<ServiceWorker>();
  const follow = (installing: ServiceWorker) => {
    if (followed.has(installing)) return;
    followed.add(installing);
    let offered = false;
    const check = () => {
      if (installing.state !== 'installed' || offered) return;
      offered = true;
      void offerWaiting(installing);
    };
    installing.addEventListener('statechange', check);
    // register() can resolve after the installer reached this state. Events are not replayed.
    check();
  };

  const start = async () => {
    const registration = await sw.register('/sw.js', { scope: '/' });
    const observe = () => {
      // State may advance before updatefound is delivered: the installer can already
      // be waiting, and its installed statechange is not replayed to new listeners.
      if (registration.waiting) follow(registration.waiting);
      if (registration.installing) follow(registration.installing);
    };
    registration.addEventListener('updatefound', observe);
    observe();
    // A board can stay open for days without a navigation, which is when browsers check.
    setInterval(() => void registration.update().catch(() => {}), HOUR);
  };

  const run = () => {
    void start().catch(() => {});
    reportUsedFiles(sw);
  };
  if (document.readyState === 'complete') run();
  else window.addEventListener('load', run, { once: true });
}
