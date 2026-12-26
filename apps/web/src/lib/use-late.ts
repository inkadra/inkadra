// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react';

/** `waiting`, once it has lasted a moment: what loads at once does not flash a loading state. */
export function useLate(waiting: boolean): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setLate(true), 300);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [waiting]);
  return late && waiting;
}
