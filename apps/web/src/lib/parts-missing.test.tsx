// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom
// Parts of the app that are not on the device and cannot be loaded (decision 0155): each says so
// in its place, and what is around it stays.
import { act, lazy, type ReactNode, Suspense } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LiveMap } from '../board/MapExplore.tsx';
import { PageError } from '../routes/ErrorPage.tsx';
import { PendingPage } from '../routes/PendingPage.tsx';
import { PartBoundary, PartError } from './Part.tsx';

const leaflet = vi.hoisted(() => ({
  missing: true,
  map: vi.fn((element: HTMLElement) => ({ getContainer: () => element, remove: () => {} })),
}));
const t = vi.hoisted(() => (key: string) => key);
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t }) }));
vi.mock('../board/context.ts', () => ({ useBoard: () => ({ mapTiles: '/tiles/{z}/{x}/{y}' }) }));
vi.mock('../feedback/state.ts', () => ({ useFeedbackStatus: () => null, openFeedback: vi.fn() }));
vi.mock('../feedback/LazyFeedback.tsx', () => ({ FeedbackLauncher: () => null }));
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
        <PartBoundary fallback={<PartError />}>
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
          errorElement: <PageError />,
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

  await act(async () => void router.navigate('/gone'));
  await act(async () => answer?.reject(new TypeError('Importing a module script failed.')));
  expect(alert()).toBe('appError.updateBody');
  expect(host.querySelector('nav')).not.toBeNull();
  expect([...host.querySelectorAll('button')].map((b) => b.textContent)).toContain(
    'catalogs.reload',
  );
  router.dispose();
});
