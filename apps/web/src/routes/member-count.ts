import type { InstanceMember } from '@inkadra/shared';
import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../lib/api.ts';

let count: number | null = null;
const listeners = new Set<() => void>();

/** The members as the server just listed them: the count next to Members follows. */
export function countMembers(members: InstanceMember[]) {
  count = members.filter((m) => !m.deactivatedAt).length;
  for (const listener of listeners) listener();
}

/** Active members, shown next to Members in the navigation. */
export function useMemberCount(admin: boolean): number | null {
  useEffect(() => {
    if (!admin) return;
    api
      .get<{ items: InstanceMember[] }>('/instance/members')
      .then((r) => countMembers(r.items))
      .catch(() => {});
  }, [admin]);
  const shown = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => count,
  );
  return admin ? shown : null;
}
