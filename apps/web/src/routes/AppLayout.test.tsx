// @vitest-environment happy-dom
import { act, StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import {
  createMemoryRouter,
  MemoryRouter,
  Route,
  RouterProvider,
  Routes,
  useLocation,
  useNavigate,
  useSearchParams,
} from 'react-router';
import { beforeAll, expect, it, vi } from 'vitest';
import { insideDialog } from '../board/shortcuts.ts';
import { AppLayout } from './AppLayout.tsx';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
const sessionState = vi.hoisted(() => ({
  user: { id: 'u', name: 'Matteo', role: 'owner', email: 'm@example.test' } as {
    id: string;
    name: string;
    role: string;
    email: string;
  } | null,
  instance: { name: 'Inkadra', setupComplete: true },
  refresh: vi.fn(),
}));
vi.mock('../lib/session.tsx', () => ({
  useSession: () => sessionState,
}));
vi.mock('../lib/theme.ts', () => ({ useTheme: () => ({ theme: 'light', toggle: vi.fn() }) }));
vi.mock('../lib/api.ts', () => ({
  api: { get: vi.fn(async () => ({ items: [], nextCursor: null })), post: vi.fn() },
  authApi: { signOut: vi.fn(async () => {}) },
  RequestError: class extends Error {},
}));
const signOut = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../lib/sign-out.ts', () => ({ signOut }));
vi.mock('./InstanceSetup.tsx', () => ({
  useInstanceSetup: () => ({ checks: null, error: false }),
}));
const unreadSpy = vi.hoisted(() => vi.fn(() => [0, vi.fn()] as const));
vi.mock('../notifications/Notifications.tsx', () => ({
  useUnreadCount: () => unreadSpy(),
  useNotificationFeed: () => ({}),
  NotificationBell: ({ onOpenInbox }: { onOpenInbox: (opener: HTMLElement) => void }) => (
    <button type="button" onClick={(e) => onOpenInbox(e.currentTarget)}>
      Bell
    </button>
  ),
  NotificationList: ({ onClose }: { onClose: () => void }) => (
    <button type="button" onClick={onClose}>
      Close inbox
    </button>
  ),
}));

// The settings pages bring it along (main.tsx): it is there when AppLayout asks for it.
beforeAll(() => import('./SettingsWindow.tsx'));

it.each(['/projects', '/'])(
  'preserves the outlet layout and restores sidebar Inbox focus at %s',
  async (path) => {
    localStorage.clear();
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route element={<AppLayout />}>
                <Route path="*" element={<div data-testid="outlet" style={{ height: '100%' }} />} />
              </Route>
            </Routes>
          </MemoryRouter>,
        ),
      );
      expect(document.title).toBe(
        `${path === '/projects' ? 'nav.projects' : 'nav.home'} · Inkadra`,
      );
      const wrapper = host.querySelector('[data-testid="outlet"]')?.parentElement;
      expect(wrapper?.style.visibility).toBe('visible');
      expect(wrapper?.style.position).toBe('relative');
      expect(wrapper?.style.height).toBe('100%');
      expect(wrapper?.hidden).toBe(false);
      const bell = [...host.querySelectorAll<HTMLElement>('a, button')].find((b) =>
        b.textContent?.includes('nav.inbox'),
      );
      await act(async () => bell?.click());
      expect(wrapper?.style.visibility).toBe('hidden');
      expect(wrapper?.hasAttribute('inert')).toBe(true);
      expect(wrapper?.getAttribute('aria-hidden')).toBe('true');
      // The Inbox is a page of the shell: the navigation stays where it is.
      const shell = host.querySelector('.ink-shell');
      expect(shell?.classList.contains('ink-shell--collapsed')).toBe(false);
      const toggle = host.querySelector<HTMLButtonElement>('.ink-sidebar__toggle');
      expect(toggle?.getAttribute('aria-expanded')).toBe('true');
      expect(toggle?.disabled).toBe(false);
      expect(bell?.getAttribute('aria-pressed')).toBe('true');
      expect(host.querySelector('.inbox-header #notifications-title')?.textContent).toBe(
        'nav.inbox',
      );
      await act(async () =>
        [...host.querySelectorAll('button')].find((b) => b.textContent === 'Close inbox')?.click(),
      );
      expect(wrapper?.style.visibility).toBe('visible');
      expect(wrapper?.style.position).toBe('relative');
      expect(wrapper?.style.height).toBe('100%');
      expect(document.activeElement).toBe(bell);
      // Escape closes it with the focus outside the panel too.
      await act(async () => bell?.click());
      toggle?.focus();
      await act(async () => {
        toggle?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(host.querySelector('.inbox-header')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  },
);

it('leaves the Inbox from a row of the navigation and keeps keys away from the covered page', async () => {
  localStorage.clear();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={['/projects']}>
          <Routes>
            <Route element={<AppLayout />}>
              <Route path="*" element={<div data-testid="outlet" />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      ),
    );
    const row = (label: string) =>
      [...host.querySelectorAll<HTMLElement>('.ink-sidebar .ink-nav')].find((b) =>
        b.textContent?.includes(label),
      );
    expect(insideDialog()).toBe(false);
    await act(async () => row('nav.inbox')?.click());
    expect(host.querySelector('.inbox-header')).not.toBeNull();
    expect(insideDialog()).toBe(true);
    // Only the Inbox is current while it is open.
    expect(row('nav.projects')?.getAttribute('aria-current')).toBeNull();
    // The page already underneath: the path does not change, the Inbox still closes.
    await act(async () => row('nav.projects')?.click());
    expect(host.querySelector('.inbox-header')).toBeNull();
    expect(row('nav.projects')?.getAttribute('aria-current')).toBe('page');
    expect(document.activeElement).not.toBe(row('nav.inbox'));
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

const mounts = vi.hoisted(() => ({ page: 0 }));
function Page() {
  const { pathname } = useLocation();
  useEffect(() => {
    mounts.page += 1;
  }, []);
  return <output data-page>{pathname}</output>;
}
function Where() {
  const { pathname, search } = useLocation();
  return <output data-settings>{pathname + search}</output>;
}

async function mount(path: string) {
  localStorage.clear();
  mounts.page = 0;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    // Strict mode, as in the app: the window must survive its effects running twice.
    root.render(
      <StrictMode>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<AppLayout home={<output data-home>home</output>} />}>
              <Route index element={<output data-index />} />
              <Route path="projects" element={<Page />} />
              <Route path="settings" element={<Where />} />
              <Route path="p/*" element={<Page />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </StrictMode>,
    ),
  );
  const button = (label: string) =>
    [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label);
  return {
    host,
    button,
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

it('opens settings as a window over the page, which stays mounted, and closes back to it', async () => {
  const { host, button, unmount } = await mount('/projects');
  try {
    const trigger = button('nav.settings');
    trigger?.focus();
    await act(async () => trigger?.click());
    const dialog = host.querySelector<HTMLDialogElement>('dialog.settings-window');
    expect(dialog?.open).toBe(true);
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(dialog?.querySelector('[data-settings]')?.textContent).toBe('/settings');
    // The page underneath keeps its own URL and is not remounted.
    expect(host.querySelector('[data-page]')?.textContent).toBe('/projects');
    expect(mounts.page).toBe(2);
    await act(async () => button('settingsUi.close')?.click());
    expect(host.querySelector('dialog.settings-window')).toBeNull();
    expect(host.querySelector('[data-page]')?.textContent).toBe('/projects');
    // Strict mode mounts twice up front; opening and closing settings adds nothing.
    expect(mounts.page).toBe(2);
    expect(document.activeElement).toBe(trigger);
  } finally {
    await unmount();
  }
});

it('shows Home under a settings URL loaded directly and closes with Escape', async () => {
  const { host, unmount } = await mount('/settings?section=preferences');
  try {
    const dialog = host.querySelector<HTMLDialogElement>('dialog.settings-window');
    expect(host.querySelector('[data-home]')).not.toBeNull();
    expect(dialog?.querySelector('[data-settings]')?.textContent).toBe(
      '/settings?section=preferences',
    );
    expect(dialog?.querySelector('h2')?.textContent).toBe('settingsUi.pages.appearance');
    await act(async () => {
      dialog?.dispatchEvent(new Event('cancel', { cancelable: true }));
    });
    expect(host.querySelector('dialog.settings-window')).toBeNull();
    expect(host.querySelector('[data-index]')).not.toBeNull();
  } finally {
    await unmount();
  }
});

// Capture callbacks before settings opens, just like delayed board sync / ?el= cleanup.
let backgroundNavigate: ReturnType<typeof useNavigate>;
let backgroundSetParams: ReturnType<typeof useSearchParams>[1];
let disconnects = 0;
function DataPage() {
  const location = useLocation();
  backgroundNavigate = useNavigate();
  [, backgroundSetParams] = useSearchParams();
  useEffect(() => {
    mounts.page += 1;
    return () => {
      disconnects += 1;
    };
  }, []);
  return <output data-page>{location.pathname + location.search}</output>;
}

async function mountData(path = '/projects?el=pending') {
  localStorage.clear();
  mounts.page = 0;
  disconnects = 0;
  const router = createMemoryRouter(
    [
      {
        element: <AppLayout />,
        children: [
          { path: 'projects', element: <DataPage /> },
          { path: 'settings', element: <Where /> },
          { path: 'diagnostics', element: <output data-diagnostics /> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<RouterProvider router={router} />));
  const close = () =>
    act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="settingsUi.close"]')?.click(),
    );
  return {
    router,
    host,
    close,
    unmount: async () => {
      await act(async () => root.unmount());
      router.dispose();
      host.remove();
    },
  };
}

it('replays the welcome tour from Settings without leaving the board underneath', async () => {
  const { setCachedProjects } = await import('./projects.ts');
  const { requestTour } = await import('../tutorial/state.ts');
  setCachedProjects([
    { id: 'first', name: 'First', rootBoardId: 'b1' } as never,
    { id: 'second', name: 'Second', rootBoardId: 'b2' } as never,
  ]);
  const router = createMemoryRouter(
    [
      {
        element: <AppLayout />,
        children: [
          {
            path: 'p/:projectId',
            element: (
              <div
                data-tour="dock"
                ref={(el) => {
                  if (el) el.getBoundingClientRect = () => new DOMRect(10, 10, 100, 40);
                }}
              >
                <DataPage />
              </div>
            ),
          },
          { path: 'settings', element: <Where /> },
        ],
      },
    ],
    { initialEntries: ['/p/second'] },
  );
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<RouterProvider router={router} />));
    await act(async () => router.navigate('/settings?section=tutorials'));
    await act(async () => requestTour('welcome'));
    // Already on a board: the tour starts immediately without waiting for `settle` on missing `card`.
    expect(host.querySelector('dialog.tour')).not.toBeNull();
    expect(router.state.location.pathname).toBe('/p/second');
  } finally {
    setCachedProjects(null);
    await act(async () => root.unmount());
    router.dispose();
    host.remove();
  }
});

it('isolates captured data-router navigation while keeping the background mounted', async () => {
  const { router, host, close, unmount } = await mountData();
  try {
    const navigate = backgroundNavigate;
    const setParams = backgroundSetParams;
    await act(async () => router.navigate('/settings?section=account'));
    for (const attempt of [
      () => setParams({}, { replace: true }),
      () => navigate('?view=shotlist', { replace: true }),
      () => navigate('.'),
      () => navigate(-1),
      () => navigate('/diagnostics'),
    ]) {
      await act(async () => {
        await attempt();
      });
      expect(router.state.location.pathname + router.state.location.search).toBe(
        '/settings?section=account',
      );
    }
    expect(host.querySelector('[data-page]')?.textContent).toBe('/projects?el=pending');
    expect(mounts.page).toBe(1);
    expect(disconnects).toBe(0);
    await close();
    expect(router.state.location.pathname + router.state.location.search).toBe(
      '/projects?el=pending',
    );
    expect(disconnects).toBe(0);
    await act(async () => backgroundNavigate('?view=shotlist', { replace: true }));
    expect(router.state.location.search).toBe('?view=shotlist');
  } finally {
    await unmount();
  }
});

it('closes after browser Back and Forward without replacing the settings entry', async () => {
  const { router, close, unmount } = await mountData();
  try {
    await act(async () => router.navigate('/settings'));
    await act(async () => router.navigate(-1));
    await act(async () => router.navigate(1));
    await close();
    expect(router.state.location.pathname).toBe('/projects');
    await act(async () => router.navigate(1));
    expect(router.state.location.pathname).toBe('/settings');
  } finally {
    await unmount();
  }
});

it('tracks phone list and section positions through Back, Forward and replacement', async () => {
  const { router, close, unmount } = await mountData();
  try {
    await act(async () => router.navigate('/settings'));
    await act(async () => router.navigate('/settings?section=account'));
    await act(async () => router.navigate(-1));
    await act(async () => router.navigate(1));
    await act(async () => router.navigate('/settings?section=preferences', { replace: true }));
    await close();
    expect(router.state.location.pathname).toBe('/projects');
    await act(async () => router.navigate(1));
    expect(router.state.location.pathname + router.state.location.search).toBe('/settings');
  } finally {
    await unmount();
  }
});

it.each([
  ['MacIntel', '⌘K'],
  ['Linux x86_64', 'Ctrl K'],
])('shows %s search shortcut label as %s', async (platform, expected) => {
  const spy = vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
  const { host, unmount } = await mount('/projects');
  try {
    expect(host.querySelector('.ink-sidebar__search .ink-kc')?.textContent).toBe(expected);
  } finally {
    await unmount();
    spy.mockRestore();
  }
});

it.each([
  ['/p/first', 'page'],
  // Notification links and search hits name the root board: still the project's own row.
  ['/p/first/b/b1', 'page'],
  ['/p/first/b/other', null],
])('marks the project row current at %s', async (path, current) => {
  const { api } = await import('../lib/api.ts');
  const { setCachedProjects } = await import('./projects.ts');
  const first = { id: 'first', name: 'First', rootBoardId: 'b1' } as never;
  const original = vi.mocked(api.get).getMockImplementation();
  vi.mocked(api.get).mockImplementation((async (url: string) =>
    url === '/projects'
      ? { items: [first], nextCursor: null }
      : { items: [], nextCursor: null }) as never);
  setCachedProjects([first]);
  const { host, unmount } = await mount(path);
  try {
    const row = [...host.querySelectorAll<HTMLElement>('.ink-sidebar .ink-nav')].find((b) =>
      b.textContent?.includes('First'),
    );
    expect(row).toBeTruthy();
    expect(row?.getAttribute('aria-current')).toBe(current);
  } finally {
    await unmount();
    setCachedProjects(null);
    vi.mocked(api.get).mockImplementation(original as never);
  }
});

it('signs out through the shared path and says when it fails (#831)', async () => {
  signOut.mockClear();
  signOut.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  const { host, button, unmount } = await mount('/projects');
  try {
    await act(async () => button('auth.signOut')?.click());
    expect(signOut).toHaveBeenCalledOnce();
    expect(host.querySelector('.shell-alert')?.textContent).toBe('auth.signOutFailed');
  } finally {
    await unmount();
  }
});

function LoginProbe({ onLand }: { onLand: (url: string) => void }) {
  const loc = useLocation();
  onLand(loc.pathname + loc.search);
  return null;
}

it('redirects signed-out deep links with search and hash without calling authenticated APIs', async () => {
  const { api } = await import('../lib/api.ts');
  const prevUser = sessionState.user;
  sessionState.user = null;
  vi.mocked(api.get).mockClear();
  unreadSpy.mockClear();
  let landed = '';
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={['/p/proj-1?view=schedule#card-9']}>
          <Routes>
            <Route path="/login" element={<LoginProbe onLand={(u) => (landed = u)} />} />
            <Route element={<AppLayout />}>
              <Route path="/p/:projectId" element={<div />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      ),
    );
    expect(landed).toBe(`/login?next=${encodeURIComponent('/p/proj-1?view=schedule#card-9')}`);
    expect(unreadSpy).not.toHaveBeenCalled();
    expect(api.get).not.toHaveBeenCalledWith('/projects/proj-1/boards');
  } finally {
    sessionState.user = prevUser;
    await act(async () => root.unmount());
  }
});

it('stays when the file of the tours is missing', async () => {
  vi.resetModules();
  vi.doMock('../tutorial/TutorialHost.tsx', () => {
    throw new TypeError('Failed to fetch dynamically imported module');
  });
  const { AppLayout: Layout } = await import('./AppLayout.tsx');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/projects']}>
        <Routes>
          <Route element={<Layout />}>
            <Route path="*" element={<div data-testid="outlet" />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    ),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(host.querySelector('[data-testid="outlet"]')).not.toBeNull();
  await act(async () => root.unmount());
  host.remove();
  vi.doUnmock('../tutorial/TutorialHost.tsx');
});

it('keeps the page underneath in sight while Settings load for the first time', async () => {
  let arrive = (_page: object) => {};
  const router = createMemoryRouter(
    [
      {
        element: <AppLayout />,
        children: [
          { path: 'projects', element: <DataPage /> },
          { path: 'settings', lazy: () => new Promise<object>((resolve) => (arrive = resolve)) },
          { path: 'slow', lazy: () => new Promise<object>(() => {}) },
        ],
      },
    ],
    { initialEntries: ['/projects'] },
  );
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const stage = () => host.querySelector<HTMLElement>('.view-stage')?.style.visibility;
  vi.useFakeTimers();
  try {
    await act(async () => root.render(<RouterProvider router={router} />));
    await act(async () => void router.navigate('/settings'));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(stage()).toBe('visible');
    expect(host.querySelector('p[role="status"]')?.textContent).toBe('comments.loading');
    await act(async () => arrive({ Component: Where }));
    expect(host.querySelector('dialog.settings-window')).not.toBeNull();
    // Another page still takes the place of this one.
    await act(async () => void router.navigate('/projects'));
    await act(async () => void router.navigate('/slow'));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(stage()).toBe('hidden');
  } finally {
    vi.useRealTimers();
    await act(async () => root.unmount());
    router.dispose();
    host.remove();
  }
});

it('ignores Ctrl+K and Ctrl+\\ when a modal dialog is open', async () => {
  localStorage.clear();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const modal = document.createElement('div');
  modal.setAttribute('aria-modal', 'true');
  document.body.append(modal);
  try {
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={['/projects']}>
          <Routes>
            <Route element={<AppLayout />}>
              <Route path="*" element={<div />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      ),
    );
    const shell = host.querySelector('.ink-shell');
    const wasCollapsed = shell?.classList.contains('ink-shell--collapsed');
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }),
      );
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: '\\',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(host.querySelector('dialog.search')).toBeNull();
    expect(shell?.classList.contains('ink-shell--collapsed')).toBe(wasCollapsed);
  } finally {
    modal.remove();
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each(['/', '/projects', '/p/p1?view=shotlist'])(
  'opens the commands with "/" at %s',
  async (path) => {
    localStorage.clear();
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const press = async (target: Element | null, init: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent('keydown', {
        key: '/',
        bubbles: true,
        cancelable: true,
        ...init,
      });
      await act(async () => target?.dispatchEvent(event));
      return event;
    };
    const field = () => host.querySelector<HTMLInputElement>('.search__input');
    let content = <input data-testid="field" />;
    const render = () =>
      act(async () =>
        root.render(
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route element={<AppLayout />}>
                <Route path="*" element={content} />
              </Route>
            </Routes>
          </MemoryRouter>,
        ),
      );
    try {
      await render();
      // Typed in a field, or with a modifier, it is not a command.
      await press(host.querySelector('[data-testid="field"]'));
      await press(document.body, { ctrlKey: true });
      // Nor when something else answered the key.
      const claimed = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });
      claimed.preventDefault();
      await act(async () => document.body.dispatchEvent(claimed));
      expect(field()).toBeNull();
      // The Italian keyboard types "/" with Shift+7.
      const event = await press(document.body, { shiftKey: true, code: 'Digit7' });
      expect(event.defaultPrevented).toBe(true);
      expect(field()?.value).toBe('>');
      await press(field(), { key: 'Escape' });
      expect(field()).toBeNull();
      // An editor over the page (the set plan searches an icon with it) keeps its own keys.
      content = <div role="dialog" aria-modal="true" />;
      await render();
      await press(document.body);
      expect(field()).toBeNull();
      // The canvas decides for itself: "/" may be the first character of a new note.
      content = <div className="canvas" />;
      await render();
      await press(document.body);
      expect(field()).toBeNull();
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  },
);

it('leaves "/" alone while something is open over the page, but not for a tooltip', async () => {
  localStorage.clear();
  const host = document.createElement('div');
  const layer = document.createElement('div');
  document.body.append(host, layer);
  const root = createRoot(host);
  // happy-dom has no top layer: an attribute stands for an open popover.
  const query = document.querySelector.bind(document);
  const spy = vi
    .spyOn(document, 'querySelector')
    .mockImplementation((selector: string) =>
      query(selector.replaceAll(':popover-open', '[data-popover-open]')),
    );
  const field = () => host.querySelector('.search__input');
  const slash = (html: string) => {
    layer.innerHTML = html;
    return act(async () =>
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true })),
    );
  };
  try {
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={['/projects']}>
          <Routes>
            <Route element={<AppLayout />}>
              <Route path="*" element={<div />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      ),
    );
    // The focus stays on the page, as after a click on an empty spot of the layer.
    for (const open of [
      '<div popover="manual" data-popover-open></div>',
      '<dialog open></dialog>',
      '<div class="schedule__popover" role="dialog"></div>',
      '<div role="menu"></div>',
    ]) {
      await slash(open);
      expect(field(), open).toBeNull();
    }
    // Neither a closed popover, a tooltip nor the notice of a new version is in the way.
    await slash(
      '<div popover="manual"></div>' +
        '<div id="ink-tooltip-layer" popover="manual" data-popover-open></div>' +
        '<section class="update-popup" role="dialog"></section>',
    );
    expect(field()).not.toBeNull();
  } finally {
    spy.mockRestore();
    await act(async () => root.unmount());
    host.remove();
    layer.remove();
  }
});

it.each([
  ['/', null],
  ['/projects', null],
  ['/p/p1?view=storyboard', 'film.views.storyboard shortcuts.here'],
  ['/p/p1?view=shotlist', 'film.views.shotlist shortcuts.here'],
  ['/p/p1?view=troupe', 'film.views.schedule'],
])('shows the keyboard shortcuts with "?" at %s, and from the palette', async (path, tab) => {
  localStorage.clear();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const press = (target: Element | null, key = '?') =>
    act(async () =>
      target?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })),
    );
  const sheet = () => host.querySelector('.shortcuts');
  const selected = () => sheet()?.querySelector('[aria-selected="true"]')?.textContent ?? null;
  let content = <input data-testid="field" />;
  const render = () =>
    act(async () =>
      root.render(
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<AppLayout />}>
              <Route path="*" element={content} />
            </Route>
          </Routes>
        </MemoryRouter>,
      ),
    );
  try {
    await render();
    await press(host.querySelector('[data-testid="field"]'));
    // The canvas answers for itself, and so does an open menu or editor.
    for (const html of [
      <div key="c" className="canvas" />,
      <div key="m" role="menu" />,
      <div key="d" role="dialog" aria-modal="true" />,
    ]) {
      content = html;
      await render();
      await press(document.body);
      expect(sheet()).toBeNull();
    }
    content = <div />;
    await render();
    await press(document.body);
    expect(sheet()).not.toBeNull();
    expect(selected()).toBe(tab);
    await act(async () => sheet()?.querySelector<HTMLElement>('.shortcuts__close')?.click());
    expect(sheet()).toBeNull();
    await press(document.body, '/');
    const option = [...host.querySelectorAll<HTMLElement>('[role="option"]')].find((o) =>
      o.textContent?.startsWith('shortcuts.title'),
    );
    expect(option?.querySelector('kbd')?.textContent).toBe('?');
    expect(option?.closest('[role="group"]')?.getAttribute('aria-label')).toBe(
      'search.groups.general',
    );
    await act(async () => option?.click());
    expect(host.querySelector('.search')).toBeNull();
    expect(selected()).toBe(tab);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
