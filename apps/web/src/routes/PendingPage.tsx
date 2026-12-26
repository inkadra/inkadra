// SPDX-License-Identifier: AGPL-3.0-only
import { type ReactNode, useContext } from 'react';
import { UNSAFE_DataRouterNavigationContext as NavigationContext } from 'react-router';
import { Loading } from '../lib/Part.tsx';
import { useLate } from '../lib/use-late.ts';

/** Whether a page asked for is still loading, once that takes more than a moment. */
export function usePendingPage(): boolean {
  return useLate(useContext(NavigationContext)?.navigation.state === 'loading');
}

/** A page opened for the first time takes the place of the one before it while it loads. */
export function PendingPage({ children }: { children: ReactNode }) {
  const pending = usePendingPage();
  return (
    <>
      {pending && <Loading late />}
      {/* Hidden, not gone: a page that does not open leaves this one as it was. */}
      <div style={{ display: pending ? 'none' : 'contents' }}>{children}</div>
    </>
  );
}
