import './zod-jitless.ts';
import '@inkadra/ui/styles.css';
import { TooltipProvider } from '@inkadra/ui';
import { type ComponentType, lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Outlet, RouterProvider } from 'react-router';
import { sweepLocalBoards } from './board/local-copies.ts';
import { installFeedbackDiagnostics } from './feedback/diagnostics.ts';
import { i18nReady } from './i18n/index.ts';
import { lazyRoute, navigationLeft, reloadOnPreloadError } from './lib/chunks.ts';
import { DialogTexts } from './lib/DialogTexts.tsx';
import { Loading } from './lib/Part.tsx';
import { SessionProvider, useSession } from './lib/session.tsx';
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

const TwoFactor = lazy(async () => ({
  default: (await import('./routes/Settings.tsx')).TwoFactor,
}));

function Root() {
  const { loading, unreachable, retry } = useSession();
  if (loading) return unreachable && retry ? <ServerUnreachable onRetry={retry} /> : null;
  return (
    <AdminEnrollment
      setup={
        <Suspense fallback={<Loading />}>
          <TwoFactor mandatory onDone={() => {}} />
        </Suspense>
      }
    >
      <Outlet />
    </AdminEnrollment>
  );
}

/** A page loaded when it is first opened: the first screen is Home, sign-in or a board. */
const page = (load: () => Promise<ComponentType>) => ({
  lazy: async () => {
    // The first page is asked for while the router is still being created.
    await null;
    return lazyRoute(async () => ({ Component: await load() }), navigationLeft(router));
  },
  errorElement: <PageError />,
});
const loadBoard = page(async () => (await import('./board/BoardPage.tsx')).BoardPage);
/** With the window Settings open in, which AppLayout loads on its own. */
const settingsPage = (load: () => Promise<ComponentType>) =>
  page(async () => (await Promise.all([load(), import('./routes/SettingsWindow.tsx')]))[0]);
const loadGuest = page(async () => (await import('./guest/GuestPage.tsx')).GuestPage);

const router: ReturnType<typeof createBrowserRouter> = createBrowserRouter([
  // The guest page of a share link (decision 0013): outside the account session, which it
  // never loads. The path is the one the server puts in ShareLink.url.
  {
    path: '/s/:token',
    hydrateFallbackElement: <Loading />,
    ...loadGuest,
    errorElement: <ErrorPage />,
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
        children: [
          { path: '/login', element: <Login /> },
          {
            path: '/diagnostics',
            ...page(async () => (await import('./routes/Diagnostics.tsx')).Diagnostics),
          },
          { path: '/join/:token', ...page(async () => (await import('./routes/Join.tsx')).Join) },
          {
            path: '/authorize',
            ...page(async () => (await import('./routes/Authorize.tsx')).Authorize),
          },
          {
            path: '/reset-password',
            ...page(async () => (await import('./routes/ResetPassword.tsx')).ResetPassword),
          },
        ],
      },
      {
        // Settings open as a window over the current page, or over Home on a direct load.
        element: <AppLayout home={<Home />} />,
        children: [
          { index: true, element: <Home /> },
          {
            path: 'projects',
            ...page(async () => (await import('./routes/Projects.tsx')).Projects),
          },
          {
            path: 'onboarding',
            ...page(async () => (await import('./routes/Onboarding.tsx')).Onboarding),
          },
          {
            path: 'settings',
            ...settingsPage(async () => (await import('./routes/Settings.tsx')).Settings),
          },
          {
            path: 'settings/team',
            ...settingsPage(async () => (await import('./routes/Team.tsx')).Team),
          },
          // The board editor (Yjs, Tiptap, uploads) loads with the first board opened.
          { path: 'p/:projectId', ...loadBoard },
          { path: 'p/:projectId/b/:boardId', ...loadBoard },
          { path: '*', element: <NotFound /> },
        ],
      },
    ],
  },
]);

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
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
