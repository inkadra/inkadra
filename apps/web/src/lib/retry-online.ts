import { useEffect, useState } from 'react';

/**
 * Grows when the network comes back while `missing`, also during a load that may yet fail, and
 * each time `reachable` becomes true: an effect that reads it loads again.
 */
export function useRetryOnline(missing: boolean, reachable = false): number {
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!missing) return;
    const retry = () => setTries((n) => n + 1);
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [missing]);
  useEffect(() => {
    if (reachable) setTries((n) => n + 1);
  }, [reachable]);
  return tries;
}
