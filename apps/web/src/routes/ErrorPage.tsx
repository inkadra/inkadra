// SPDX-License-Identifier: AGPL-3.0-only
import { Button, Icon } from '@inkadra/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isRouteErrorResponse, useLocation, useNavigate, useRouteError } from 'react-router';
import { FeedbackLauncher } from '../feedback/LazyFeedback.tsx';
import { openFeedback, useFeedbackStatus } from '../feedback/state.ts';
import { isChunkError, serverAnswers } from '../lib/chunks.ts';
import { retryParts } from '../lib/lazy-part.tsx';
import { Loading } from '../lib/Part.tsx';
import { NoSessionProvider } from '../lib/session.tsx';
import '../lib/part.css';

/** Short reference for support: random per crash, not a hash of anything sensitive. */
function newErrorId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 4)}-${hex.slice(4)}`;
}

/**
 * The page reference for "Copy details": query string and hash are dropped (they can carry
 * a reset-password token) and the raw share/invitation token after /s/ or /join/ is
 * redacted, so a copied report can never leak credentials.
 */
function redactPage(href: string): string {
  const bare = href.split(/[#?]/)[0] ?? href;
  return bare.replace(/\/(s|join)\/[^/]+/g, '/$1/[redacted]');
}

/** What "Copy details" hands over: enough to report, nothing more. */
function errorDetails(error: unknown, id: string): string {
  const details: Record<string, unknown> = {
    errorId: id,
    at: new Date().toISOString(),
    page: redactPage(window.location.href),
    userAgent: navigator.userAgent,
  };
  if (isRouteErrorResponse(error)) {
    details.status = error.status;
    details.message = error.statusText;
  } else if (error instanceof Error) {
    details.message = error.message;
    details.stack = error.stack;
  } else {
    details.message = String(error);
  }
  return JSON.stringify(details, null, 2);
}

/**
 * Router-level error page (issue 109): every render error of the app lands here, calm message,
 * retry, copyable details and an error ID instead of the framework default page. A part of the app
 * that is missing is an update only when the server can be reached; otherwise that is what it says.
 */
export function ErrorPage({ launcher = true }: { launcher?: boolean }) {
  const part = isChunkError(useRouteError());
  const [answers, setAnswers] = useState<boolean | null>(null);
  useEffect(() => {
    if (!part) return;
    let left = false;
    void serverAnswers().then((value) => !left && setAnswers(value));
    return () => {
      left = true;
    };
  }, [part]);
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  /** The same page again, in place: around it nothing is lost. */
  const retry = useCallback(() => {
    retryParts();
    void navigate({ pathname, search }, { replace: true });
  }, [navigate, pathname, search]);
  const unreachable = part && answers === false;
  useEffect(() => {
    if (!unreachable) return;
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [unreachable, retry]);
  if (part && answers === null) return <Loading />;
  if (unreachable) return <ServerUnreachable onRetry={retry} />;
  return <Crash update={part} launcher={launcher} />;
}

function Crash({ update, launcher }: { update: boolean; launcher: boolean }) {
  const { t } = useTranslation();
  const error = useRouteError();
  const [copied, setCopied] = useState(false);
  // One ID per crash, created once: copies made from the same screen stay consistent.
  const [id] = useState(newErrorId);
  useEffect(() => {
    // Log with the ID so the on-screen reference matches what the console captured.
    console.error(`App error ${id}`, error);
  }, [error, id]);
  const details = useMemo(() => errorDetails(error, id), [error, id]);
  const reporting = !!useFeedbackStatus()?.enabled;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(details);
      setCopied(true);
    } catch {
      /* Without a clipboard the error ID on screen is still reportable. */
    }
  };
  return (
    <div className="app-error">
      <div className="ink-empty">
        <Icon name="warning" />
        <h1 className="app-error__title">
          {t(update ? 'appError.updateTitle' : 'appError.title')}
        </h1>
        <p className="app-error__msg" role="alert">
          {t(update ? 'appError.updateBody' : 'appError.body')}
        </p>
        <p className="app-error__hint">{t('appError.hint')}</p>
        <div className="ink-empty__actions">
          <Button variant="primary" onClick={() => window.location.reload()}>
            {t(update ? 'catalogs.reload' : 'appError.retry')}
          </Button>
          <Button variant="secondary" onClick={() => void copy()}>
            {copied ? t('appError.copied') : t('appError.copy')}
          </Button>
          {reporting && (
            <Button
              onClick={() =>
                openFeedback({ title: t('feedback.prefilledTitle'), details, errorId: id })
              }
            >
              {t('feedback.reportThis')}
            </Button>
          )}
        </div>
        {copied && (
          <p className="app-error__hint" role="status">
            {t('appError.copied')}
          </p>
        )}
      </div>
      <code className="app-error__id">{t('appError.id', { id })}</code>
      {/* Nobody signed in: the status request is refused and the button above stays hidden. */}
      {launcher && (
        <NoSessionProvider>
          <FeedbackLauncher />
        </NoSessionProvider>
      )}
    </div>
  );
}

/**
 * A page loaded when it is first opened whose file is missing: said in its place, so what is around
 * it stays (a board under Settings, with a comment being written). Other errors are the app's.
 * `launcher`: false where the page around it already has the form to report a problem.
 */
export function PageError({ launcher }: { launcher?: boolean }) {
  const error = useRouteError();
  if (!isChunkError(error)) throw error;
  return <ErrorPage launcher={launcher ?? true} />;
}

/**
 * The first load, or a part of the app, could not reach the server (#821): a deploy, a restart,
 * the network. Whoever shows it tries again by itself; Retry tries at once.
 */
export function ServerUnreachable({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="app-error">
      <div className="ink-empty">
        <Icon name="warning" />
        <h1 className="app-error__title">{t('appError.unreachableTitle')}</h1>
        <p className="app-error__msg" role="alert">
          {t('appError.unreachableBody')}
        </p>
        <div className="ink-empty__actions">
          <Button variant="primary" onClick={onRetry}>
            {t('appError.retry')}
          </Button>
        </div>
      </div>
    </div>
  );
}
