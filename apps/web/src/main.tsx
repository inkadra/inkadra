import './zod-jitless.ts';
import '@inkadra/ui/styles.css';
import { TooltipProvider } from '@inkadra/ui';
import { type ComponentType, type ReactNode, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Outlet, type RouteObject, RouterProvider } from 'react-router';
import { sweepLocalBoards } from './board/local-copies.ts';
import { installFeedbackDiagnostics } from './feedback/diagnostics.ts';
import { i18nReady } from './i18n/index.ts';
import { lazyRoute, navigationLeft, reloadOnPreloadError } from './lib/chunks.ts';
import { DialogTexts } from './lib/DialogTexts.tsx';
import { lazyPart } from './lib/lazy-part.tsx';
import { Loading, PartBoundary, PartError } from './lib/Part.tsx';
import { prefetchSession, SessionProvider, useSession } from './lib/session.tsx';
import { AppContextMenu } from './menus/AppContextMenu.tsx';
import { followTyping } from './pwa/busy.ts';
import { registerServiceWorker } from './pwa/register.ts';
import { UpdatePrompt } from './pwa/UpdatePrompt.tsx';
import { AdminEnrollment } from './routes/AdminEnrollment.tsx';
import { AppLayout } from './routes/AppLayout.tsx';
import { ErrorPage, PageError, ServerUnreachable } from './routes/ErrorPage.tsx';
import { Home } from './routes/Home.tsx';
import { Login } from './routes/Login.tsx';
import { NotFound } from './routes/NotFound.tsx';
import { PendingPage } from './routes/PendingPage.tsx';

installFeedbackDiagnostics();
reloadOnPreloadError();
followTyping();

const TwoFactor = lazyPart(async () => ({
  default: (await import('./routes/Settings.tsx')).TwoFactor,
}));

function Root() {
  const { loading, unreachable, retry } = useSession();
  if (loading) return unreachable && retry ? <ServerUnreachable onRetry={retry} /> : null;
  return (
    <AdminEnrollment
      setup={
        <PartBoundary fallback={(retryPart) => <PartError onRetry={retryPart} />}>
          <Suspense fallback={<Loading />}>
            <TwoFactor mandatory onDone={() => {}} />
          </Suspense>
        </PartBoundary>
      }
    >
      <Outlet />
    </AdminEnrollment>
  );
}

/** A page loaded when it is first opened: the first screen is Home, sign-in or a board. */
const page = (load: () => Promise<ComponentType>) => async () => {
  // The first page is asked for while the router is still being created.
  await null;
  return lazyRoute(async () => ({ Component: await load() }), navigationLeft(router));
};
const loadBoard = page(async () => (await import('./board/BoardPage.tsx')).BoardPage);
/** With the window Settings open in, which AppLayout loads on its own. */
const settingsPage = (load: () => Promise<ComponentType>) =>
  page(async () => (await Promise.all([load(), import('./routes/SettingsWindow.tsx')]))[0]);
const loadGuest = page(async () => (await import('./guest/GuestPage.tsx')).GuestPage);

/** A page that fails to load says so inside what is around it. */
const inPlace = (errorElement: ReactNode, children: RouteObject[]): RouteObject[] => [
  { errorElement, children },
];

const router: ReturnType<typeof createBrowserRouter> = createBrowserRouter([
  // The guest page of a share link (decision 0013): outside the account session, which it
  // never loads. The path is the one the server puts in ShareLink.url.
  // A page that fails to load shows its error in a route above it: the router leaves its own blank.
  {
    errorElement: <ErrorPage />,
    hydrateFallbackElement: <Loading />,
    children: [{ path: '/s/:token', lazy: loadGuest }],
  },
  {
    element: (
      <SessionProvider>
        <Root />
      </SessionProvider>
    ),
    errorElement: <ErrorPage />,
    hydrateFallbackElement: <Loading />,
    children: [
      {
        element: (
          <PendingPage>
            <Outlet />
          </PendingPage>
        ),
        children: inPlace(<PageError />, [
          { path: '/login', element: <Login /> },
          {
            path: '/diagnostics',
            lazy: page(async () => (await import('./routes/Diagnostics.tsx')).Diagnostics),
          },
          {
            path: '/join/:token',
            lazy: page(async () => (await import('./routes/Join.tsx')).Join),
          },
          {
            path: '/authorize',
            lazy: page(async () => (await import('./routes/Authorize.tsx')).Authorize),
          },
          {
            path: '/reset-password',
            lazy: page(async () => (await import('./routes/ResetPassword.tsx')).ResetPassword),
          },
        ]),
      },
      {
        // Settings open as a window over the current page, or over Home on a direct load.
        element: <AppLayout home={<Home />} />,
        children: inPlace(<PageError launcher={false} />, [
          { index: true, element: <Home /> },
          {
            path: 'projects',
            lazy: page(async () => (await import('./routes/Projects.tsx')).Projects),
          },
          {
            path: 'onboarding',
            lazy: page(async () => (await import('./routes/Onboarding.tsx')).Onboarding),
          },
          {
            path: 'settings',
            lazy: settingsPage(async () => (await import('./routes/Settings.tsx')).Settings),
          },
          {
            path: 'settings/team',
            lazy: settingsPage(async () => (await import('./routes/Team.tsx')).Team),
          },
          // The board editor (Yjs, Tiptap, uploads) loads with the first board opened.
          { path: 'p/:projectId', lazy: loadBoard },
          { path: 'p/:projectId/b/:boardId', lazy: loadBoard },
          { path: '*', element: <NotFound /> },
        ]),
      },
    ],
  },
]);

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
// Start the session requests in parallel with the interface language, except on guest share links.
if (!window.location.pathname.startsWith('/s/')) prefetchSession();
// After the interface language has loaded, so nobody sees the English fallback flash by.
void i18nReady.then(() => {
  createRoot(root).render(
    <StrictMode>
      <TooltipProvider>
        <DialogTexts>
          <AppContextMenu>
            <RouterProvider router={router} />
          </AppContextMenu>
        </DialogTexts>
        <UpdatePrompt />
      </TooltipProvider>
    </StrictMode>,
  );
});
registerServiceWorker();
// Copies of boards with nothing unsaved, that no tab has open, leave the device (#791).
void sweepLocalBoards().catch(() => {});
