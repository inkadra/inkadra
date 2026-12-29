// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom
// Settings opened while the server is down, over a board with a text being written.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({
  up: false,
  gone: () => new TypeError('Importing a module script failed.'),
}));
vi.mock('./SettingsWindow.tsx', async (original) => {
  const real = await original<typeof import('./SettingsWindow.tsx')>();
  return {
    get SettingsWindow() {
      if (!server.up) throw server.gone();
      return real.SettingsWindow;
    },
  };
});
vi.mock('../feedback/LazyFeedback.tsx', () => ({ FeedbackLauncher: () => null }));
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

const Settings = () => <output data-settings>Settings</output>;

it.each([true, false])(
  'opens Settings in place once the server is back, with what is written underneath (network: %s)',
  async (network) => {
    server.up = false;
    // As a page just opened: no part has loaded yet.
    vi.resetModules();
    const { AppLayout } = await import('./AppLayout.tsx');
    const { PageError } = await import('./ErrorPage.tsx');
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => network || server.up);
    localStorage.clear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', async () => {
      if (server.up) return new Response('ok');
      throw new TypeError('Failed to fetch');
    });
    let arrive = () => {};
    const settings = async () => {
      if (!server.up) throw server.gone();
      await new Promise<void>((resolve) => (arrive = resolve));
      return { Component: Settings };
    };
    const router = createMemoryRouter(
      [
        {
          element: <AppLayout />,
          children: [
            {
              errorElement: <PageError launcher={false} />,
              children: [
                { path: 'projects', element: <textarea data-draft /> },
                { path: 'settings', lazy: settings },
              ],
            },
          ],
        },
      ],
      { initialEntries: ['/projects'] },
    );
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<RouterProvider router={router} />));
      const draft = host.querySelector<HTMLTextAreaElement>('[data-draft]');
      if (draft) draft.value = 'Half a comment';
      await act(async () => void router.navigate('/settings'));
      const alert = () => host.querySelector('dialog [role="alert"]')?.textContent;
      await vi.waitFor(() => expect(alert()).toBe('appError.unreachableTitle'));

      server.up = true;
      const retry = [...host.querySelectorAll('dialog button')].find(
        (b) => b.textContent === 'appError.retry',
      );
      await act(async () => (retry as HTMLButtonElement).click());
      // The page is on its way: its first failure is not taken for an update meanwhile.
      await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(host.textContent).not.toContain('appError.update');
      await act(async () => arrive());
      await vi.waitFor(() =>
        expect(host.querySelector('dialog.settings-window [data-settings]')).not.toBeNull(),
      );
      expect(host.querySelector('[data-draft]')).toBe(draft);
      expect(draft?.value).toBe('Half a comment');
      await act(async () => void router.navigate(-1));
      expect(router.state.location.pathname).toBe('/projects');
    } finally {
      await act(async () => root.unmount());
      router.dispose();
      host.remove();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  },
);
