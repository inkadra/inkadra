import { useEffect, useState } from 'react';

/** Grows when the network comes back while `failed`: an effect that reads it loads again. */
export function useRetryOnline(failed: boolean): number {
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!failed) return;
    const retry = () => setTries((n) => n + 1);
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [failed]);
  return tries;
}
