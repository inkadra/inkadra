// SPDX-License-Identifier: AGPL-3.0-only
import type { InstanceSettings as Settings } from '@inkadra/shared';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { trackSave } from './settings-save.ts';

/** Instance name and registration mode, saved as soon as they change. */
export function useInstanceSettings() {
  const { refresh } = useSession();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      if (alive) setError(true);
    }, 15_000);
    api
      .get<Settings>('/instance/settings', controller.signal)
      .then((data) => alive && !controller.signal.aborted && setSettings(data))
      .catch(() => alive && setError(true))
      .finally(() => clearTimeout(timer));
    return () => {
      alive = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, []);
  const save = useCallback(
    async (patch: Partial<Settings>) => {
      const previous = settings;
      if (settings) setSettings({ ...settings, ...patch });
      try {
        const next = await trackSave(api.patch<Settings>('/instance/settings', patch));
        setSettings(next);
        await refresh();
      } catch (err) {
        setSettings(previous);
        throw err;
      }
    },
    [settings, refresh],
  );
  return { settings, error, save };
}
