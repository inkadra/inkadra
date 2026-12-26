// SPDX-License-Identifier: AGPL-3.0-only
import { Button, Icon } from '@inkadra/ui';
import { Component, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isChunkError, partErrorKey } from './chunks.ts';
import { retryParts } from './lazy-part.tsx';
import { useLate } from './use-late.ts';
import './part.css';

/**
 * A page or a part of the app is loading. Nothing for a moment, so a quick one does not flash;
 * `late` when that moment has passed.
 */
export function Loading({ late = false }: { late?: boolean }) {
  const { t } = useTranslation();
  const waited = useLate(!late);
  return (
    <div className="app-error">
      <p role="status">{(late || waited) && t('comments.loading')}</p>
    </div>
  );
}

/** A part that did not load, in its place: `onRetry` asks for it again, otherwise a reload does. */
export function PartError({
  onRetry,
  why,
}: {
  onRetry?: () => void;
  /** When the server was asked (`useMissingPart`); otherwise it is told from the network. */
  why?: 'update' | 'unreachable';
}) {
  const { t } = useTranslation();
  // As it was when the part failed: the network coming back does not change what to do.
  const [failed] = useState(partErrorKey);
  const message = !why
    ? failed
    : why === 'unreachable'
      ? 'appError.unreachableTitle'
      : 'home.loadError';
  const again = onRetry && message !== 'home.loadError';
  return (
    <div className="app-error">
      <div className="ink-empty">
        <Icon name="warning" />
        <p className="app-error__msg" role="alert">
          {t(message)}
        </p>
        <div className="ink-empty__actions">
          <Button variant="secondary" onClick={again ? onRetry : () => window.location.reload()}>
            {t(again ? 'appError.retry' : 'catalogs.reload')}
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * Around a part loaded on its own: if its file is missing, `fallback` takes its place and the rest
 * of the page stays, with what is being typed in it. Any other error goes on to the error page.
 * Its `retry` asks for the file again; so does showing the part anew once this has gone.
 */
export class PartBoundary extends Component<
  { fallback: (retry: () => void) => ReactNode; children: ReactNode },
  { error: unknown }
> {
  override state: { error: unknown } = { error: null };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  override componentDidCatch() {
    retryParts();
  }
  retry = () => this.setState({ error: null });
  override render() {
    if (!this.state.error) return this.props.children;
    if (!isChunkError(this.state.error)) throw this.state.error;
    return this.props.fallback(this.retry);
  }
}
