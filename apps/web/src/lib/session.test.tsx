// @vitest-environment happy-dom
import type { Instance, User } from '@inkadra/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../i18n/index.ts';
import { api, RequestError } from './api.ts';
import { prefetchSession, SessionProvider, useSession } from './session.tsx';

const assets = vi.hoisted(() => ({ setAssetLookup: vi.fn() }));
vi.mock('../board/assets.ts', async (original) => ({
  ...(await original<typeof import('../board/assets.ts')>()),
  setAssetLookup: assets.setAssetLookup,
}));

const instance = {} as Instance;
const user = (locale: string | null) => ({ id: 'u1', locale }) as User;

function respond(me: User) {
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => (path === '/me' ? me : instance));
}

let latestRefresh: () => Promise<void> = async () => {};
let latestVersion: string | undefined;
let snapshot: ReturnType<typeof useSession>;
function Probe() {
  snapshot = useSession();
  latestVersion = useSession().version;
  latestRefresh = useSession().refresh;
  return null;
}

async function mount() {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<SessionProvider>{null}</SessionProvider>));
  return () => {
    act(() => root.unmount());
    host.remove();
  };
}

let unmount: (() => void) | undefined;
beforeEach(async () => {
  await i18n.changeLanguage('it');
});
afterEach(() => {
  unmount?.();
  vi.restoreAllMocks();
});

it('applies the language saved in the profile on load', async () => {
  respond(user('en-GB'));
  unmount = await mount();
  expect(i18n.language).toBe('en');
});

it('keeps the detected language when the profile has none or an unsupported one', async () => {
  vi.spyOn(api, 'patch').mockResolvedValue({});
  respond(user(null));
  unmount = await mount();
  expect(i18n.language).toBe('it');
  unmount();
  respond(user('xx'));
  unmount = await mount();
  expect(i18n.language).toBe('it');
});

it('saves the language in use only for an account with none, tolerating a failure', async () => {
  const patch = vi.spyOn(api, 'patch').mockRejectedValue(new Error('offline'));
  respond(user(null));
  unmount = await mount();
  expect(patch).toHaveBeenCalledExactlyOnceWith('/me', { locale: 'it' });
  unmount();
  patch.mockClear();
  respond(user('en-GB'));
  unmount = await mount();
  expect(patch).not.toHaveBeenCalled();
});

it('ignores an older refresh that finishes after a newer one', async () => {
  let resolveFirst: (me: User) => void = () => {};
  const first = new Promise<User>((resolve) => {
    resolveFirst = resolve;
  });
  let calls = 0;
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path !== '/me') return instance;
    calls += 1;
    return calls === 1 ? first : user('en');
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    ),
  );
  await act(async () => latestRefresh());
  expect(i18n.language).toBe('en');
  await act(async () => resolveFirst(user('it')));
  expect(i18n.language).toBe('en');
  unmount = () => {
    act(() => root.unmount());
    host.remove();
  };
});

it('asks for the version beside the account, not after it', async () => {
  const asked: string[] = [];
  vi.spyOn(api, 'get').mockImplementation((path) => {
    asked.push(path);
    return new Promise(() => {});
  });
  unmount = await mount();
  expect(asked).toEqual(['/instance', '/me', '/instance/version']);
});

it('loads software identity only from an authenticated source and clears it on sign-out', async () => {
  let signedIn = true;
  vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (path === '/instance') return { version: 'untrusted-public-version' };
    if (path === '/me') {
      if (!signedIn) throw new RequestError(401, 'unauthorized', 'Sign in');
      return user('it');
    }
    if (path === '/instance/version') {
      if (!signedIn) throw new RequestError(401, 'unauthorized', 'Sign in');
      return { version: '0.4.2' };
    }
    throw new Error(path);
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <SessionProvider>
          <Probe />
        </SessionProvider>,
      ),
    );
    expect(latestVersion).toBe('0.4.2');
    signedIn = false;
    await act(async () => latestRefresh());
    expect(latestVersion).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
  }
});

it.each([
  [
    'enrollment',
    new RequestError(403, 'forbidden', 'Enroll', { reason: 'admin_two_factor_required' }),
    true,
  ],
  ['server error', new RequestError(503, 'internal', 'Unavailable'), false],
  ['network error', new TypeError('Network unavailable'), false],
  ['expired authorization', new RequestError(401, 'unauthorized', 'Expired'), false],
  ['unrelated forbidden response', new RequestError(403, 'forbidden', 'Denied'), false],
] as const)(
  'finishes startup with a single version probe on %s',
  async (_label, error, enrollment) => {
    const me = { ...user('it'), role: 'admin', twoFactorEnabled: false };
    const get = vi.spyOn(api, 'get').mockImplementation(async (path) => {
      if (path === '/instance') return instance;
      if (path === '/me') return me;
      if (path === '/instance/version') throw error;
      throw new Error(`Unexpected request ${path}`);
    });
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <SessionProvider>
            <Probe />
          </SessionProvider>,
        ),
      );
      expect(snapshot.loading).toBe(false);
      expect(snapshot.user).toEqual(me);
      expect(snapshot.version).toBeUndefined();
      expect(snapshot.enrollmentRequired).toBe(enrollment);
      expect(get.mock.calls.map(([path]) => path)).toEqual([
        '/instance',
        '/me',
        '/instance/version',
        '/me/preferences',
      ]);
    } finally {
      await act(async () => root.unmount());
    }
  },
);

it('clears enrollment after the next successful version probe', async () => {
  let required = true;
  const get = vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (path === '/instance') return instance;
    if (path === '/me') return { ...user('it'), role: 'admin', twoFactorEnabled: !required };
    if (path === '/instance/version') {
      if (required)
        throw new RequestError(403, 'forbidden', 'Enroll', { reason: 'admin_two_factor_required' });
      return { version: '0.4.2' };
    }
    throw new Error(`Unexpected request ${path}`);
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <SessionProvider>
          <Probe />
        </SessionProvider>,
      ),
    );
    expect(snapshot.enrollmentRequired).toBe(true);
    required = false;
    get.mockClear();
    await act(async () => latestRefresh());
    expect(snapshot.enrollmentRequired).toBe(false);
    expect(snapshot.version).toBe('0.4.2');
    expect(get.mock.calls.map(([path]) => path)).toEqual([
      '/instance',
      '/me',
      '/instance/version',
      '/me/preferences',
    ]);
  } finally {
    await act(async () => root.unmount());
  }
});

it('says the server cannot be reached and loads once it answers again (#821)', async () => {
  let down = true;
  vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (down) throw new RequestError(502, 'unknown', 'Bad Gateway');
    if (path === '/me') throw new RequestError(401, 'unauthorized', 'Sign in');
    return instance;
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <SessionProvider>
          <Probe />
        </SessionProvider>,
      ),
    );
    expect(snapshot.loading).toBe(true);
    expect(snapshot.unreachable).toBe(true);
    down = false;
    await act(async () => window.dispatchEvent(new Event('online')));
    expect(snapshot.loading).toBe(false);
    expect(snapshot.unreachable).toBe(false);
  } finally {
    await act(async () => root.unmount());
  }
});

it('batches asset lookups only on servers that advertise them, and stops on sign-out', async () => {
  let signedIn = true;
  let version: () => unknown = () => ({ version: '1', capabilities: ['asset-lookup'] });
  vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (path === '/me') {
      if (!signedIn) throw new RequestError(401, 'unauthorized', 'Sign in');
      return user('it');
    }
    if (path === '/instance/version') return version();
    return instance;
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const last = () => assets.setAssetLookup.mock.lastCall?.[0];
  try {
    await act(async () =>
      root.render(
        <SessionProvider>
          <Probe />
        </SessionProvider>,
      ),
    );
    expect(last()).toBe(true);
    version = () => ({ version: '1', capabilities: ['future-feature'] });
    await act(async () => latestRefresh());
    expect(last()).toBe(false);
    version = () => ({ version: '1', capabilities: ['asset-lookup'] });
    await act(async () => latestRefresh());
    version = () => {
      throw new RequestError(500, 'internal', 'Down');
    };
    await act(async () => latestRefresh());
    expect(last()).toBe(false);
    version = () => ({ version: '1', capabilities: ['asset-lookup'] });
    await act(async () => latestRefresh());
    signedIn = false;
    await act(async () => latestRefresh());
    expect(last()).toBe(false);
  } finally {
    await act(async () => root.unmount());
  }
});

it('reuses a prefetched session without duplicating requests and starts preferences on /me', async () => {
  let resolveInstance: (value: Instance) => void = () => {};
  const instancePromise = new Promise<Instance>((resolve) => {
    resolveInstance = resolve;
  });
  const me = user('en-GB');
  const get = vi.spyOn(api, 'get').mockImplementation((path) => {
    if (path === '/instance') return instancePromise;
    if (path === '/me') return Promise.resolve(me);
    if (path === '/instance/version') return Promise.resolve({ version: '0.16.0' });
    if (path === '/me/preferences') return Promise.resolve({});
    throw new Error(`Unexpected request ${path}`);
  });

  prefetchSession();
  // Calling prefetchSession twice does not duplicate the requests.
  prefetchSession();
  // Let /me resolve while /instance is still pending: preferences start immediately.
  await Promise.resolve();
  expect(get.mock.calls.map(([path]) => path)).toEqual([
    '/instance',
    '/me',
    '/instance/version',
    '/me/preferences',
  ]);

  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <SessionProvider>
          <Probe />
        </SessionProvider>,
      );
      resolveInstance(instance);
    });
    expect(snapshot.loading).toBe(false);
    expect(snapshot.user).toEqual(me);
    expect(snapshot.version).toBe('0.16.0');
    expect(i18n.language).toBe('en');
    // SessionProvider consumed the prefetched probe instead of issuing a second set of requests.
    expect(get.mock.calls.map(([path]) => path)).toEqual([
      '/instance',
      '/me',
      '/instance/version',
      '/me/preferences',
    ]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('recovers cleanly when a prefetched session fails before mount', async () => {
  let down = true;
  vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (down) throw new RequestError(502, 'unknown', 'Bad Gateway');
    if (path === '/me') throw new RequestError(401, 'unauthorized', 'Sign in');
    return instance;
  });
  prefetchSession();
  await Promise.resolve();
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <SessionProvider>
          <Probe />
        </SessionProvider>,
      ),
    );
    expect(snapshot.loading).toBe(true);
    expect(snapshot.unreachable).toBe(true);
    down = false;
    await act(async () => window.dispatchEvent(new Event('online')));
    expect(snapshot.loading).toBe(false);
    expect(snapshot.unreachable).toBe(false);
  } finally {
    await act(async () => root.unmount());
  }
});
