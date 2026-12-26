// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useRevalidator } from 'react-router';
import { serverAnswers } from './chunks.ts';

/**
 * Why a part of the app is missing: null while the server is asked, for each new `error`; without
 * an answer the part is tried again when the network is back. No error, no question.
 */
export function useMissingPart(error: unknown, retry: () => void): 'update' | 'unreachable' | null {
  const [asked, setAsked] = useState<{ error: unknown; answers: boolean } | null>(null);
  useEffect(() => {
    if (!error) return;
    let left = false;
    void serverAnswers().then((answers) => !left && setAsked({ error, answers }));
    return () => {
      left = true;
    };
  }, [error]);
  // Until the server is asked about a new error the last "unreachable" stays, with its button.
  const unreachable = !!error && asked?.answers === false;
  useEffect(() => {
    if (!unreachable) return;
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [unreachable, retry]);
  if (unreachable) return 'unreachable';
  return asked && asked.error === error ? 'update' : null;
}

/** Asks for the page at this address again, in place: around it nothing is lost. */
export function useRetryPage(): () => void {
  const navigate = useNavigate();
  const { revalidate } = useRevalidator();
  const { pathname, search, hash, state } = useLocation();
  return useCallback(() => {
    // Alone, going to the same address with a hash loads nothing, and a revalidation keeps the
    // error of a page that failed while it was drawn.
    void revalidate();
    void navigate({ pathname, search, hash }, { replace: true, state });
  }, [navigate, revalidate, pathname, search, hash, state]);
}
