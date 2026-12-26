// SPDX-License-Identifier: AGPL-3.0-only
import { type ComponentProps, lazy, Suspense } from 'react';
import type { FeedbackLauncher as Launcher } from './Feedback.tsx';

// Reporting a problem never stands in the way of the page: without its code there is no launcher.
const Loaded = lazy(() =>
  import('./Feedback.tsx').then(
    (m) => ({ default: m.FeedbackLauncher }),
    () => ({ default: (() => null) as typeof Launcher }),
  ),
);

/** `FeedbackLauncher`, loaded after the page that mounts it. */
export function FeedbackLauncher(props: ComponentProps<typeof Launcher>) {
  return (
    <Suspense fallback={null}>
      <Loaded {...props} />
    </Suspense>
  );
}
