// SPDX-License-Identifier: AGPL-3.0-only
import { type ReactNode, useContext } from 'react';
import { UNSAFE_DataRouterNavigationContext as NavigationContext } from 'react-router';
import { Loading } from '../lib/Part.tsx';
import { useLate } from '../lib/use-late.ts';

/** The path of a page asked for that is still loading, once that takes more than a moment. */
export function usePendingPage(): string | null {
  const navigation = useContext(NavigationContext)?.navigation;
  const late = useLate(navigation?.state === 'loading');
  return (late && navigation?.location?.pathname) || null;
}

/** A page opened for the first time takes the place of the one before it while it loads. */
export function PendingPage({ children }: { children: ReactNode }) {
  const pending = usePendingPage() !== null;
  return (
    <>
      {pending && <Loading late />}
      {/* Hidden, not gone: a page that does not open leaves this one as it was. */}
      <div style={{ display: pending ? 'none' : 'contents' }}>{children}</div>
    </>
  );
}
