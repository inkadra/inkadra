// SPDX-License-Identifier: AGPL-3.0-only
import { type ComponentProps, lazy, type RefObject, Suspense, useEffect, useRef } from 'react';
import type { FeedbackLauncher as Launcher } from './Feedback.tsx';
import { type FeedbackPrefill, isFeedbackKey, onOpenFeedback, openFeedback } from './state.ts';

// Reporting a problem never stands in the way of the page: without its code there is no launcher.
const Loaded = lazy(() =>
  import('./Feedback.tsx').then(
    (m) => ({ default: m.FeedbackLauncher }),
    () => ({ default: (() => null) as typeof Launcher }),
  ),
);

type Asked = RefObject<FeedbackPrefill | null>;

/** Asked for while the launcher is still loading: kept for `Answer`. */
function Waiting({ asked }: { asked: Asked }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!isFeedbackKey(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      asked.current ??= {};
    };
    window.addEventListener('keydown', key, true);
    const off = onOpenFeedback((prefill) => {
      asked.current = prefill ?? {};
    });
    return () => {
      window.removeEventListener('keydown', key, true);
      off();
    };
  }, [asked]);
  return null;
}

/** After the launcher, so that it already listens when this mounts. */
function Answer({ asked }: { asked: Asked }) {
  useEffect(() => {
    const prefill = asked.current;
    asked.current = null;
    if (prefill) openFeedback(prefill);
  }, [asked]);
  return null;
}

/** `FeedbackLauncher`, loaded after the page that mounts it. */
export function FeedbackLauncher(props: ComponentProps<typeof Launcher>) {
  const asked = useRef<FeedbackPrefill | null>(null);
  return (
    <Suspense fallback={<Waiting asked={asked} />}>
      <Loaded {...props} />
      <Answer asked={asked} />
    </Suspense>
  );
}
