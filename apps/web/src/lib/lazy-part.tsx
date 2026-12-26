// SPDX-License-Identifier: AGPL-3.0-only
import { type ComponentType, lazy } from 'react';

/** The parts whose file did not load, each with what makes it ask again. */
const lost = new Set<() => void>();

/** `React.lazy` keeps a failed import for good: this one asks again after `retryParts`. */
export function lazyPart<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>,
): ComponentType<P> {
  const ask = () =>
    lazy(() =>
      load().catch((error: unknown) => {
        lost.add(reset);
        throw error;
      }),
    ) as unknown as ComponentType<P>;
  const reset = () => {
    Part = ask();
  };
  let Part = ask();
  return (props) => <Part {...props} />;
}

/** The parts that did not load are asked for again when they are next shown. */
export function retryParts() {
  for (const reset of lost) reset();
  lost.clear();
}
