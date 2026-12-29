// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom
// Parts of the app that are not on the device and cannot be loaded (decision 0155): each says so
// in its place, and what is around it stays.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, lazy, type ReactNode, Suspense } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, Outlet, type RouteObject, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LiveMap } from '../board/MapExplore.tsx';
import { PageError } from '../routes/ErrorPage.tsx';
import { PendingPage } from '../routes/PendingPage.tsx';
import { lazyPart } from './lazy-part.tsx';
import { PartBoundary, PartError } from './Part.tsx';

const launcher = vi.hoisted(() => vi.fn(() => null));
const leaflet = vi.hoisted(() => ({
  missing: true,
  map: vi.fn((element: HTMLElement) => ({ getContainer: () => element, remove: () => {} })),
}));
const t = vi.hoisted(() => (key: string) => key);
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t }) }));
vi.mock('../board/context.ts', () => ({ useBoard: () => ({ mapTiles: '/tiles/{z}/{x}/{y}' }) }));
vi.mock('../feedback/state.ts', () => ({ useFeedbackStatus: () => null, openFeedback: vi.fn() }));
vi.mock('../feedback/LazyFeedback.tsx', () => ({ FeedbackLauncher: launcher }));
vi.mock('./session.tsx', () => ({
  NoSessionProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('leaflet/dist/leaflet.css', () => ({}));
vi.mock('leaflet', () => {
  if (leaflet.missing) throw new TypeError('Failed to fetch');
  return {
    map: leaflet.map,
    tileLayer: () => ({ addTo: () => ({}) }),
    control: { zoom: () => ({ addTo: () => {} }) },
  };
});

const Slow = () => <p>Slow</p>;
const missing = () => Promise.reject(new TypeError('Importing a module script failed.'));
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const alert = () => host.querySelector('[role="alert"]')?.textContent;

it('a map that cannot load says so, and is asked for again', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  await act(async () => root.render(<LiveMap id="m" name="Milano" />));
  await vi.waitFor(() => expect(alert()).toBe('appError.unreachableTitle'));
  expect(host.querySelector('[data-explored]')?.hasAttribute('hidden')).toBe(true);
  // The picture of a card lets clicks through to the card, except for the button that asks again.
  const css = document.createElement('style');
  css.textContent = readFileSync(join(import.meta.dirname, '../board/board.css'), 'utf8')
    .match(/^\.mcard__static[^{]*\{[^}]*\}/gm)
    ?.join('\n') as string;
  document.head.append(css);
  host.querySelector('.mcard__live')?.classList.add('mcard__static');
  const pointer = (selector: string) =>
    getComputedStyle(host.querySelector(selector) as Element).pointerEvents;
  expect(pointer('.mcard__live')).toBe('none');
  expect(pointer('.mcard__failed button')).toBe('auto');
  css.remove();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  leaflet.missing = false;
  await act(async () => host.querySelector('button')?.click());
  expect(alert()).toBeUndefined();
  expect(host.querySelector('[data-explored]')?.hasAttribute('hidden')).toBe(false);
  await vi.waitFor(() => expect(leaflet.map).toHaveBeenCalledOnce());
});

it('a missing part leaves the text typed beside it', async () => {
  const Part = lazy<() => ReactNode>(missing);
  await act(async () =>
    root.render(
      <>
        <textarea defaultValue="Typed" />
        <PartBoundary fallback={() => <PartError />}>
          <Suspense fallback={null}>
            <Part />
          </Suspense>
        </PartBoundary>
      </>,
    ),
  );
  expect(alert()).toBe('home.loadError');
  expect(host.querySelector('button')?.textContent).toBe('catalogs.reload');
  expect(host.querySelector('textarea')?.value).toBe('Typed');
});

it('asks again for a part that failed, and for one shown anew', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const load = vi.fn(missing);
  const Part = lazyPart<object>(load as unknown as () => Promise<{ default: () => ReactNode }>);
  const show = (open: boolean) =>
    act(async () =>
      root.render(
        open && (
          <PartBoundary fallback={(retry) => <PartError onRetry={retry} />}>
            <Suspense fallback={null}>
              <Part />
            </Suspense>
          </PartBoundary>
        ),
      ),
    );
  await show(true);
  expect(alert()).toBe('appError.unreachableTitle');
  await act(async () => host.querySelector('button')?.click());
  expect(load).toHaveBeenCalledTimes(2);
  expect(alert()).toBe('appError.unreachableTitle');
  await show(false);
  load.mockResolvedValue({ default: Slow } as never);
  await show(true);
  expect(host.textContent).toBe('Slow');
});

it('says the server cannot be reached, and opens the page in place when it can', async () => {
  let up = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      if (up) return new Response('ok');
      throw new TypeError('Failed to fetch');
    }),
  );
  let page = missing as () => Promise<object>;
  const router = createMemoryRouter(
    [
      {
        element: (
          <>
            <nav>Shell</nav>
            <Outlet />
          </>
        ),
        children: [
          {
            errorElement: <PageError launcher={false} />,
            children: [{ path: '/part', lazy: () => page() }],
          },
        ],
      },
    ],
    { initialEntries: ['/part#here'] },
  );
  await act(async () => root.render(<RouterProvider router={router} />));
  await vi.waitFor(() => expect(alert()).toBe('appError.unreachableBody'));
  expect(host.textContent).not.toContain('appError.update');
  // Still down: the same words again. Then up: the page, without a reload.
  await act(async () => host.querySelector('button')?.click());
  await vi.waitFor(() => expect(alert()).toBe('appError.unreachableBody'));
  up = true;
  page = async () => ({ Component: Slow });
  await act(async () => void window.dispatchEvent(new Event('online')));
  await vi.waitFor(() => expect(host.textContent).toBe('ShellSlow'));
  router.dispose();
});

/** Pages at these paths, under an error page, with a server that can be `up` or not. */
async function pages(children: RouteObject[], first: string | { pathname: string; hash: string }) {
  const server = { up: false };
  vi.stubGlobal('fetch', async () => {
    if (server.up) return new Response('ok');
    throw new TypeError('Failed to fetch');
  });
  const router = createMemoryRouter(
    [
      {
        element: <Outlet />,
        children: [{ errorElement: <PageError launcher={false} />, children }],
      },
    ],
    { initialEntries: [first] },
  );
  await act(async () => root.render(<RouterProvider router={router} />));
  const settled = (words: string) => vi.waitFor(() => expect(alert()).toBe(words));
  return { server, router, settled };
}
const online = () => act(async () => void window.dispatchEvent(new Event('online')));

it('asks the server again for each part that fails', async () => {
  const { server, router, settled } = await pages(
    [
      { path: '/one', lazy: missing },
      { path: '/two', lazy: missing },
    ],
    '/one',
  );
  await settled('appError.unreachableBody');
  // Back, with a new version that no longer has the file.
  server.up = true;
  await act(async () => host.querySelector('button')?.click());
  await settled('appError.updateBody');
  server.up = false;
  await act(async () => void router.navigate('/two'));
  await settled('appError.unreachableBody');
  router.dispose();
});

it('asks for a failed part again after leaving the page, and once each time', async () => {
  const load = vi.fn(missing as () => Promise<{ default: () => ReactNode }>);
  const Part = lazyPart<object>(load);
  const part = (
    <Suspense fallback={null}>
      <Part />
    </Suspense>
  );
  const { server, router, settled } = await pages(
    [
      { path: '/', element: <p>Home</p> },
      { path: '/board', element: part },
      { path: '/other', element: part },
    ],
    '/board',
  );
  await settled('appError.unreachableBody');
  expect(load).toHaveBeenCalledTimes(1);
  // The network is back but not the server: one more request, not a loop.
  await online();
  await settled('appError.unreachableBody');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(load).toHaveBeenCalledTimes(2);
  // Another page with the same part asks for it too.
  await act(async () => void router.navigate('/other'));
  await settled('appError.unreachableBody');
  expect(load).toHaveBeenCalledTimes(3);
  // Gone from a server that answers: a new version.
  await act(async () => void router.navigate('/'));
  server.up = true;
  await act(async () => void router.navigate('/board'));
  await settled('appError.updateBody');
  await online();
  expect(load).toHaveBeenCalledTimes(4);
  await act(async () => void router.navigate('/'));
  load.mockResolvedValue({ default: Slow });
  await act(async () => void router.navigate('/board'));
  await vi.waitFor(() => expect(host.textContent).toBe('Slow'));
  router.dispose();
});

it('tries the same page again with its hash and state', async () => {
  let page = missing as () => Promise<object>;
  const first = { pathname: '/part', hash: '#here', state: { from: 'board' } };
  const { router, settled } = await pages([{ path: '/part', lazy: () => page() }], first);
  await settled('appError.unreachableBody');
  page = async () => ({ Component: Slow });
  await act(async () => host.querySelector('button')?.click());
  await vi.waitFor(() => expect(host.textContent).toBe('Slow'));
  expect(router.state.location).toMatchObject(first);
  router.dispose();
});

it('announces a page that takes a while, then shows it or its failure in its place', async () => {
  vi.useFakeTimers();
  let answer: { resolve(page: object): void; reject(error: unknown): void } | undefined;
  const page = () => ({
    lazy: () => new Promise<object>((resolve, reject) => (answer = { resolve, reject })),
  });
  const router = createMemoryRouter([
    {
      element: (
        <PendingPage>
          <nav>Shell</nav>
          <Outlet />
        </PendingPage>
      ),
      children: [
        {
          errorElement: <PageError launcher={false} />,
          children: [
            { path: '/', element: <p>First</p> },
            { path: '/slow', ...page() },
            { path: '/gone', ...page() },
          ],
        },
      ],
    },
  ]);
  await act(async () => root.render(<RouterProvider router={router} />));
  await act(async () => void router.navigate('/slow'));
  const status = () => host.querySelector('[role="status"]')?.textContent;
  await act(async () => vi.advanceTimersByTimeAsync(250));
  expect(status()).toBeUndefined();
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(status()).toBe('comments.loading');
  await act(async () => answer?.resolve({ Component: Slow }));
  expect(status()).toBeUndefined();
  expect(host.textContent).toBe('ShellSlow');

  // Only an update when the server answers and the file is gone from it.
  vi.stubGlobal('fetch', async () => new Response('ok'));
  await act(async () => void router.navigate('/gone'));
  await act(async () => answer?.reject(new TypeError('Importing a module script failed.')));
  expect(alert()).toBe('appError.updateBody');
  expect(host.querySelector('nav')).not.toBeNull();
  expect([...host.querySelectorAll('button')].map((b) => b.textContent)).toContain(
    'catalogs.reload',
  );
  // The app around it has the form to report a problem already.
  expect(launcher).not.toHaveBeenCalled();
  router.dispose();
});
