import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The worker's event handlers, run against small fakes of the service worker globals.
type Handler = (event: unknown) => void;
const handlers = new Map<string, Handler>();
const worker = {
  location: new URL('https://inkadra.example.com/'),
  skipWaiting: vi.fn(async () => {}),
  clients: { claim: vi.fn(async () => {}) },
  addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
};

const stores = new Map<string, Map<string, Response>>();
const cacheStorage = {
  open: async (name: string) => {
    const store = stores.get(name) ?? new Map<string, Response>();
    stores.set(name, store);
    const key = (r: Request | string) =>
      new URL(typeof r === 'string' ? r : r.url, worker.location).pathname;
    return {
      put: async (r: Request | string, response: Response) => void store.set(key(r), response),
      match: async (r: Request | string) => store.get(key(r))?.clone(),
      keys: async () =>
        [...store.keys()].map((url) => ({ url: new URL(url, worker.location).href })),
      delete: async (r: { url: string }) => store.delete(key(r as Request)),
    };
  },
  has: async (name: string) => stores.has(name),
  keys: async () => [...stores.keys()],
  delete: async (name: string) => stores.delete(name),
};
const TYPES: Record<string, string> = {
  js: 'text/javascript',
  mjs: 'text/javascript',
  ttf: 'font/ttf',
  woff: 'font/woff',
};
/** An answer of the server; Node's own responses have no origin, a browser's are `basic`. */
const answer = (body: string, type = 'text/html', status = 200) =>
  Object.defineProperty(new Response(body, { status, headers: { 'content-type': type } }), 'type', {
    value: 'basic',
  });
const pathOf = (r: Request | string) =>
  new URL(typeof r === 'string' ? r : r.url, worker.location).pathname;
const fromNetwork = async (r: Request | string) =>
  answer(`file ${pathOf(r)}`, TYPES[pathOf(r).split('.').at(-1) ?? '']);
/** What a proxy or a sign-in portal answers, whatever was asked. */
const portal = async () => answer('<h1>Sign in</h1>');
const used = () => [...(stores.get('inkadra-used')?.keys() ?? [])];
const network = vi.fn(fromNetwork);

async function dispatch(type: string, data: Record<string, unknown> = {}) {
  // A worker may extend an event more than once (install does); the event waits for all.
  const waited: Promise<unknown>[] = [];
  let response: Promise<Response> | undefined;
  handlers.get(type)?.({
    ...data,
    waitUntil: (p: Promise<unknown>) => {
      waited.push(p);
    },
    respondWith: (p: Promise<Response>) => {
      response = p;
    },
  });
  await Promise.all(waited);
  return response;
}

const get = (path: string, mode: RequestMode = 'cors') => {
  const request = new Request(`https://inkadra.example.com${path}`);
  // Node's Request does not allow mode "navigate"; the worker only reads it.
  Object.defineProperty(request, 'mode', { value: mode });
  return dispatch('fetch', { request });
};

// A fresh worker for each test: its handlers, its caches and the fakes' call history are
// state, and a test must not rely on an earlier one having installed the worker.
beforeEach(async () => {
  handlers.clear();
  stores.clear();
  worker.skipWaiting.mockClear();
  worker.clients.claim.mockClear();
  network.mockReset();
  network.mockImplementation(fromNetwork);
  vi.resetModules();
  vi.stubGlobal('self', worker);
  vi.stubGlobal('caches', cacheStorage);
  vi.stubGlobal('fetch', network);
  vi.stubGlobal('__PRECACHE__', ['/offline.html', '/assets/index-abc.js']);
  vi.stubGlobal('__ON_DEMAND__', [
    '/assets/it-new00000.js',
    '/assets/pdf-new00000.js',
    '/assets/pdf.worker.min-new00000.mjs',
    '/assets/Inter_400Regular-new00000.ttf',
    '/assets/fraunces-latin-600-normal-new00000.woff',
  ]);
  vi.stubGlobal('__CACHE_VERSION__', 'v2');
  await import('./sw.ts');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('service worker', () => {
  it('precaches the build and removes the caches of older versions', async () => {
    stores.set('inkadra-v1', new Map());
    stores.set('someone-else', new Map());
    await dispatch('install');
    expect([...(stores.get('inkadra-v2')?.keys() ?? [])]).toEqual([
      '/offline.html',
      '/assets/index-abc.js',
    ]);
    // A new version waits for the page to ask.
    expect(worker.skipWaiting).not.toHaveBeenCalled();
    await dispatch('activate');
    expect([...stores.keys()].sort()).toEqual(['inkadra-used', 'inkadra-v2', 'someone-else']);
  });

  it('answers build files from the cache', async () => {
    await dispatch('install');
    network.mockClear();
    const response = await get('/assets/index-abc.js');
    expect(await response?.text()).toBe('file /assets/index-abc.js');
    expect(network).not.toHaveBeenCalled();
  });

  it('keeps the other build files as they pass, a web worker’s and a font too', async () => {
    await dispatch('install');
    const paths = [
      '/assets/it-new00000.js',
      '/assets/pdf.worker.min-new00000.mjs',
      '/assets/Inter_400Regular-new00000.ttf',
      '/assets/fraunces-latin-600-normal-new00000.woff',
    ];
    for (const path of paths) await get(path);
    await get('/x.js');
    expect(used()).toEqual(paths);
    network.mockRejectedValue(new TypeError('Failed to fetch'));
    for (const path of paths) expect(await (await get(path))?.text()).toBe(`file ${path}`);
  });

  it('keeps a file whose first try failed', async () => {
    await dispatch('install');
    network.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(get('/assets/it-new00000.js')).rejects.toThrow('Failed to fetch');
    expect(used()).toEqual([]);
    await get('/assets/it-new00000.js');
    expect(used()).toEqual(['/assets/it-new00000.js']);
  });

  it('keeps what a page loaded before it, and only files of its build', async () => {
    await dispatch('install');
    await dispatch('message', {
      data: { type: 'used', paths: ['/assets/it-new00000.js', '/assets/index-abc.js', '/x.js', 1] },
    });
    expect(used()).toEqual(['/assets/it-new00000.js']);
    // The page of a first visit is taken over, so what it loads next passes through here.
    await dispatch('activate');
    expect(worker.clients.claim).toHaveBeenCalledOnce();
  });

  it('never keeps an answer that is not the file', async () => {
    await dispatch('install');
    const path = '/assets/it-new00000.js';
    for (const wrong of [
      portal,
      async () => answer('gone', 'text/javascript', 404),
      async () => answer('part', 'text/javascript', 206),
      async () =>
        Object.defineProperty(answer('x', 'text/javascript'), 'redirected', { value: true }),
      async () => new Response('x', { headers: { 'content-type': 'text/javascript' } }),
    ]) {
      network.mockImplementation(wrong);
      await get(path);
      await dispatch('message', { data: { type: 'used', paths: [path] } });
      expect(used()).toEqual([]);
    }
  });

  it('does not install with a wrong file, and leaves the old version as it was', async () => {
    const old = new Map([['/assets/index-old.js', answer('old', 'text/javascript')]]);
    const parts = new Map([['/assets/it-old00000.js', answer('old', 'text/javascript')]]);
    stores.set('inkadra-v1', old);
    stores.set('inkadra-used', parts);
    network.mockImplementation(async (r) =>
      pathOf(r) === '/assets/index-abc.js' ? portal() : fromNetwork(r),
    );
    await expect(dispatch('install')).rejects.toThrow('/assets/index-abc.js');
    expect([...stores.keys()]).toEqual(['inkadra-v1', 'inkadra-used']);
    expect([...old.keys()]).toEqual(['/assets/index-old.js']);
    expect([...parts.keys()]).toEqual(['/assets/it-old00000.js']);
  });

  it('answers from its own caches only', async () => {
    await dispatch('install');
    stores.set('someone-else', new Map([['/assets/it-new00000.js', answer('not ours')]]));
    expect(await (await get('/assets/it-new00000.js'))?.text()).toBe('file /assets/it-new00000.js');
  });

  it('an update brings the parts in use, and leaves the old ones until it takes over', async () => {
    const used = new Map([
      ['/assets/it-old00000.js', new Response('old')],
      ['/assets/other-old00000.js', new Response('old')],
    ]);
    stores.set('inkadra-used', used);
    await dispatch('install');
    expect([...used.keys()]).toEqual([
      '/assets/it-old00000.js',
      '/assets/other-old00000.js',
      '/assets/it-new00000.js',
    ]);
    await dispatch('activate');
    expect([...used.keys()]).toEqual(['/assets/it-new00000.js']);
  });

  it('installs even if a part in use cannot be downloaded', async () => {
    vi.stubGlobal('__ON_DEMAND__', ['/assets/gone-old00000.js']);
    vi.resetModules();
    await import('./sw.ts');
    stores.set('inkadra-used', new Map([['/assets/gone-older000.js', new Response('old')]]));
    network.mockImplementation(async (r) =>
      pathOf(r).includes('gone') ? portal() : fromNetwork(r),
    );
    await dispatch('install');
    expect(stores.get('inkadra-v2')?.size).toBe(2);
  });

  it('does not answer API requests at all', async () => {
    expect(await get('/api/v1/me')).toBeUndefined();
    expect(await get('/api/auth/callback/google?code=x', 'navigate')).toBeUndefined();
  });

  it('fetches navigations from the network, never from the cache', async () => {
    await dispatch('install');
    const response = await get('/p/1', 'navigate');
    expect(await response?.text()).toBe('file /p/1');
  });

  it('shows the offline page when a navigation cannot reach the server', async () => {
    await dispatch('install');
    network.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const response = await get('/p/1', 'navigate');
    expect(await response?.text()).toBe('file /offline.html');
  });

  it('passes a server error on a navigation through, without the offline page', async () => {
    await dispatch('install');
    network.mockResolvedValueOnce(new Response('down', { status: 503 }));
    const response = await get('/p/1', 'navigate');
    expect(response?.status).toBe(503);
    expect(await response?.text()).toBe('down');
  });

  it('falls back to the network when the cache cannot be read', async () => {
    await dispatch('install');
    vi.spyOn(cacheStorage, 'open').mockRejectedValueOnce(new Error('quota'));
    network.mockResolvedValueOnce(answer('from network', 'text/javascript'));
    const response = await get('/assets/index-abc.js');
    expect(await response?.text()).toBe('from network');
  });

  it('sends the API and the socket straight to the network where routes are supported', async () => {
    const addRoutes = vi.fn(async () => {});
    await dispatch('install', { addRoutes });
    // The routes come on top of the precache, not instead of it.
    expect(stores.get('inkadra-v2')?.size).toBe(2);
    expect(addRoutes).toHaveBeenCalledOnce();
    const patterns = (
      addRoutes.mock.calls[0] as unknown as [{ condition: { urlPattern: string } }[]]
    )[0].map((r) => r.condition.urlPattern);
    expect(patterns).toEqual(['/api', '/api/*', '/collab', '/collab/*']);
  });

  it('tells a page whether it already runs this version', async () => {
    const ask = (paths: unknown) =>
      new Promise((resolve) => {
        handlers.get('message')?.({
          data: { type: 'has', paths },
          ports: [{ postMessage: resolve }],
        });
      });
    expect(await ask(['/assets/index-abc.js'])).toBe(true);
    expect(await ask(['/assets/index-abc.js', '/assets/it-new00000.js'])).toBe(true);
    expect(await ask(['/assets/index-abc.js', '/assets/index-old.css'])).toBe(false);
    expect(await ask('/assets/index-abc.js')).toBe(false);
  });

  it('activates a waiting version only when the page asks', async () => {
    handlers.get('message')?.({ data: { type: 'other' } });
    expect(worker.skipWaiting).not.toHaveBeenCalled();
    handlers.get('message')?.({ data: { type: 'skip-waiting' } });
    expect(worker.skipWaiting).toHaveBeenCalledOnce();
  });
});
