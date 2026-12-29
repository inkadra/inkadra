// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const prompt = vi.hoisted(() => ({ offerReload: vi.fn() }));
vi.mock('../pwa/register.ts', () => prompt);

const missing = () => Promise.reject(new TypeError('Importing a module script failed.'));
const health = vi.fn();
const reload = vi.fn();
const staying = new AbortController().signal;
let chunks: typeof import('./chunks.ts');
let busy: typeof import('../pwa/busy.ts');

// A page load for each test: the reload under way is state of the page.
beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  sessionStorage.clear();
  document.body.replaceChildren();
  health.mockReset().mockResolvedValue(new Response('ok'));
  reload.mockReset();
  prompt.offerReload.mockReset();
  vi.stubGlobal('fetch', health);
  vi.spyOn(window.location, 'reload').mockImplementation(reload);
  chunks = await import('./chunks.ts');
  busy = await import('../pwa/busy.ts');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('recognises a module missing after a deploy in each browser', () => {
  const { isChunkError } = chunks;
  expect(isChunkError(new TypeError('Failed to fetch dynamically imported module: /a.js'))).toBe(
    true,
  );
  expect(isChunkError(new TypeError('error loading dynamically imported module: /a.js'))).toBe(
    true,
  );
  expect(isChunkError(new TypeError('Importing a module script failed.'))).toBe(true);
  expect(isChunkError(new Error('boom'))).toBe(false);
});

it('reloads once for a missing route module, then lets the error page explain', async () => {
  // Two parts missing at once are one reload.
  const first = expect(chunks.lazyRoute(missing, staying)).rejects.toThrow('Importing');
  const second = expect(chunks.lazyRoute(missing, staying)).rejects.toThrow('Importing');
  await vi.advanceTimersByTimeAsync(0);
  expect(reload).toHaveBeenCalledOnce();
  // The page is still there after a while: the browser or the person stopped the reload.
  await vi.advanceTimersByTimeAsync(10_000);
  await Promise.all([first, second]);
  await expect(chunks.lazyRoute(missing, staying)).rejects.toThrow('Importing');
  expect(reload).toHaveBeenCalledOnce();
  await expect(chunks.lazyRoute(() => Promise.reject(new Error('boom')), staying)).rejects.toThrow(
    'boom',
  );
});

it('does not loop when the part is still missing after the reload', async () => {
  expect(await chunks.reloadForUpdate()).toBe(true);
  // The page that the reload opened: new modules, the same tab.
  vi.resetModules();
  const next = await import('./chunks.ts');
  await expect(next.lazyRoute(missing, staying)).rejects.toThrow('Importing');
  expect(reload).toHaveBeenCalledOnce();
  expect(prompt.offerReload).not.toHaveBeenCalled();
});

it('offers the reload instead while something is unsaved or typed, and keeps the attempt', async () => {
  busy.followTyping();
  const field = document.createElement('textarea');
  document.body.append(field);
  field.value = 'A comment';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  await expect(chunks.lazyRoute(missing, staying)).rejects.toThrow('Importing');
  expect(reload).not.toHaveBeenCalled();
  expect(prompt.offerReload).toHaveBeenCalledOnce();

  field.value = '';
  busy.setUnsaved('board', true);
  expect(await chunks.reloadForUpdate()).toBe(false);
  expect(reload).not.toHaveBeenCalled();

  // Neither refusal has spent the one reload.
  busy.setUnsaved('board', false);
  expect(await chunks.reloadForUpdate()).toBe(true);
  expect(reload).toHaveBeenCalledOnce();
});

it('never reloads while the server does not answer', async () => {
  health.mockRejectedValue(new TypeError('Failed to fetch'));
  expect(await chunks.reloadForUpdate()).toBe(false);
  health.mockResolvedValue(new Response('down', { status: 502 }));
  expect(await chunks.reloadForUpdate()).toBe(false);
  expect(reload).not.toHaveBeenCalled();
});

it('keeps the page without a network, and opens the route when it is back', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const load = vi.fn().mockImplementationOnce(missing).mockResolvedValue('page');
  const opened = chunks.lazyRoute(load, staying);
  await vi.advanceTimersByTimeAsync(0);
  expect(load).toHaveBeenCalledOnce();
  online.mockReturnValue(true);
  window.dispatchEvent(new Event('online'));
  expect(await opened).toBe('page');
  expect(reload).not.toHaveBeenCalled();
});

it('stops waiting for the network when the person goes elsewhere', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const removed = vi.spyOn(window, 'removeEventListener');
  type State = Parameters<typeof chunks.navigationLeft>[0]['state'];
  const listeners = new Set<(state: State) => void>();
  const router = {
    state: { navigation: { location: { key: 'board' } } } as State,
    subscribe: (listener: (state: State) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const go = (key?: string) => {
    for (const listener of listeners)
      listener({ navigation: { location: key ? { key } : undefined } });
  };
  const load = vi.fn(missing);
  const opened = expect(chunks.lazyRoute(load, chunks.navigationLeft(router))).rejects.toThrow(
    'Importing',
  );
  await vi.advanceTimersByTimeAsync(0);
  go('board');
  expect(listeners.size).toBe(1);
  go('home');
  await opened;
  expect(listeners.size).toBe(0);
  expect(removed).toHaveBeenCalledWith('online', expect.any(Function));
  window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(0);
  expect(load).toHaveBeenCalledOnce();
});

it('retries a route once when its file is still on the server, without looping', async () => {
  const err = new TypeError(
    `Failed to fetch dynamically imported module: ${window.location.origin}/assets/BoardPage.js`,
  );
  health.mockImplementation(async (input: string) =>
    input.startsWith('/assets/')
      ? new Response('', { status: 200, headers: { 'content-type': 'text/javascript' } })
      : new Response('ok'),
  );
  const transient = vi.fn().mockRejectedValueOnce(err).mockResolvedValueOnce('board');
  expect(await chunks.lazyRoute(transient, staying)).toBe('board');
  expect(transient).toHaveBeenCalledTimes(2);
  expect(reload).not.toHaveBeenCalled();

  const stuck = vi.fn().mockRejectedValue(err);
  await expect(chunks.lazyRoute(stuck, staying)).rejects.toThrow('dynamically imported');
  expect(stuck).toHaveBeenCalledTimes(2);
  expect(reload).not.toHaveBeenCalled();
});

it('retries a Safari or generic Firefox chunk error once while online before reloading', async () => {
  for (const err of [
    new TypeError('Importing a module script failed.'),
    new TypeError('error loading dynamically imported module'),
  ]) {
    sessionStorage.clear();
    reload.mockClear();
    const transient = vi.fn().mockRejectedValueOnce(err).mockResolvedValueOnce('board');
    expect(await chunks.lazyRoute(transient, staying)).toBe('board');
    expect(transient).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();
    expect(prompt.offerReload).not.toHaveBeenCalled();

    // Persistent failure still falls through to a single reload after the retry.
    const persistent = vi.fn().mockRejectedValue(err);
    const failed = expect(chunks.lazyRoute(persistent, staying)).rejects.toThrow(err.message);
    await vi.advanceTimersByTimeAsync(10_000);
    await failed;
    expect(persistent).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledOnce();
  }

  // Already navigated elsewhere: skip the retry and the reload.
  sessionStorage.clear();
  reload.mockClear();
  const left = new AbortController();
  left.abort();
  const abandoned = vi.fn().mockRejectedValue(new TypeError('Importing a module script failed.'));
  await expect(chunks.lazyRoute(abandoned, left.signal)).rejects.toThrow('Importing');
  expect(abandoned).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();
});

it('still reloads when HEAD answers 405 or 503 and the health check succeeds', async () => {
  for (const status of [405, 503]) {
    sessionStorage.clear();
    await vi.advanceTimersByTimeAsync(10_000);
    health.mockImplementation(async (input: string) =>
      input.startsWith('/assets/') ? new Response('', { status }) : new Response('ok'),
    );
    expect(
      await chunks.reloadForUpdate(
        new Error(`Unable to preload CSS for ${window.location.origin}/assets/app-${status}.css`),
      ),
    ).toBe(true);
  }
  expect(reload).toHaveBeenCalledTimes(2);
});

it('does not let a present file hide a concurrent missing one', async () => {
  let finishPresent!: (res: Response) => void;
  health.mockImplementation((input: string) => {
    if (input === '/assets/present.js')
      return new Promise<Response>((resolve) => {
        finishPresent = resolve;
      });
    if (input === '/assets/gone.js') return Promise.resolve(new Response('', { status: 404 }));
    return Promise.resolve(new Response('ok'));
  });
  const present = chunks.reloadForUpdate(
    new TypeError(
      `Failed to fetch dynamically imported module: ${window.location.origin}/assets/present.js`,
    ),
  );
  const gone = chunks.reloadForUpdate(
    new TypeError(
      `Failed to fetch dynamically imported module: ${window.location.origin}/assets/gone.js`,
    ),
  );
  finishPresent(new Response('', { status: 200, headers: { 'content-type': 'text/javascript' } }));
  expect(await present).toBe(false);
  expect(await gone).toBe(true);
  expect(reload).toHaveBeenCalledOnce();
});

it('ignores aborted preloads of existing assets and reloads for missing ones', async () => {
  const add = vi.spyOn(window, 'addEventListener');
  chunks.reloadOnPreloadError();
  const listener = add.mock.calls.find(([type]) => type === 'vite:preloadError')?.[1];
  try {
    health.mockImplementation(async (input: string) =>
      input.startsWith('/assets/')
        ? new Response('', { status: 200, headers: { 'content-type': 'text/css' } })
        : new Response('ok'),
    );
    window.dispatchEvent(
      Object.assign(new Event('vite:preloadError'), {
        payload: new Error(`Unable to preload CSS for ${window.location.origin}/assets/tour.css`),
      }),
    );
    window.dispatchEvent(
      Object.assign(new Event('vite:preloadError'), {
        payload: new TypeError('NetworkError when attempting to fetch resource.'),
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).not.toHaveBeenCalled();

    // A rejected HEAD probe (page navigating away) skips the reload too.
    health.mockRejectedValueOnce(new TypeError('NetworkError when attempting to fetch resource.'));
    window.dispatchEvent(
      Object.assign(new Event('vite:preloadError'), {
        payload: new TypeError(
          `error loading dynamically imported module: ${window.location.origin}/assets/TutorialHost.js`,
        ),
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).not.toHaveBeenCalled();

    // Missing asset (404) or HTML fallback reloads once.
    health.mockImplementation(async (input: string) =>
      input === '/assets/engine-old.js' ? new Response('', { status: 404 }) : new Response('ok'),
    );
    window.dispatchEvent(
      Object.assign(new Event('vite:preloadError'), {
        payload: new TypeError(
          `Failed to fetch dynamically imported module: ${window.location.origin}/assets/engine-old.js`,
        ),
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).toHaveBeenCalledOnce();

    sessionStorage.clear();
    await vi.advanceTimersByTimeAsync(10_000);
    health.mockImplementation(async (input: string) =>
      input === '/assets/other-old.js'
        ? new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } })
        : new Response('ok'),
    );
    expect(
      await chunks.reloadForUpdate(new Error('Unable to preload CSS for /assets/other-old.js')),
    ).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  } finally {
    if (listener) window.removeEventListener('vite:preloadError', listener);
  }
});
