/**
 * Tracks optimistic partial updates to one server-backed object so concurrent saves do not
 * clobber each other: a failed write restores only the keys it touched (when no newer write
 * superseded them) to the last server-confirmed value, and late responses never overwrite newer
 * local writes.
 */
export function createOptimisticObject<T extends object>(initial?: T) {
  let seq = 0;
  let confirmed: T | undefined = initial;
  let view: T | undefined = initial;
  /** Latest local write version per key (optimistic or confirmed). */
  const written = new Map<keyof T, number>();
  /** Latest server-confirmed version per key. */
  const settled = new Map<keyof T, number>();
  /** Latest in-flight write version per key, present while a write for that key is pending. */
  const pending = new Map<keyof T, number>();

  const keysOf = (obj: Partial<T>) =>
    (Object.keys(obj) as (keyof T)[]).filter((k) => obj[k] !== undefined);

  return {
    version: () => seq,

    reset(next?: T) {
      seq += 1;
      confirmed = next;
      view = next;
      written.clear();
      settled.clear();
      pending.clear();
    },

    /** Applies a full object read from the server (started at `since`). */
    sync(server: T, since = seq): T {
      const nextConfirmed: T = confirmed ? { ...confirmed } : { ...server };
      const nextView: T = view ? { ...view } : { ...server };
      for (const key of Object.keys(server) as (keyof T)[]) {
        if ((settled.get(key) ?? 0) <= since && !pending.has(key)) {
          nextConfirmed[key] = server[key];
          settled.set(key, since);
        }
        if ((written.get(key) ?? 0) <= since) {
          nextView[key] = server[key];
        }
      }
      confirmed = nextConfirmed;
      view = nextView;
      return view;
    },

    /** Records a local patch without waiting for a server response (e.g. keepalive on leave). */
    applyLocal(base: T, patch: Partial<T>): T {
      const ver = ++seq;
      const nextConfirmed = { ...(confirmed ?? base) };
      const nextView = { ...(view ?? base) };
      for (const key of keysOf(patch)) {
        written.set(key, ver);
        settled.set(key, ver);
        pending.delete(key);
        nextConfirmed[key] = patch[key] as T[keyof T];
        nextView[key] = patch[key] as T[keyof T];
      }
      confirmed = nextConfirmed;
      view = nextView;
      return view;
    },

    /** Stages an optimistic patch and returns commit/rollback callbacks for that write. */
    stage(base: T, patch: Partial<T>) {
      const ver = ++seq;
      const keys = keysOf(patch);
      if (!confirmed) confirmed = { ...base };
      const nextView = { ...(view ?? base) };
      for (const key of keys) {
        written.set(key, ver);
        pending.set(key, ver);
        nextView[key] = patch[key] as T[keyof T];
      }
      view = nextView;
      return {
        next: view,
        commit(server?: T): T {
          const nextConfirmed = { ...(confirmed ?? base) };
          const out = { ...(view ?? base) };
          if (server) {
            for (const key of Object.keys(server) as (keyof T)[]) {
              const isPatched = keys.includes(key);
              if (isPatched && pending.get(key) === ver) pending.delete(key);
              if (isPatched && (settled.get(key) ?? 0) <= ver) {
                nextConfirmed[key] = server[key];
                settled.set(key, ver);
              } else if (!isPatched && !pending.has(key) && (settled.get(key) ?? 0) <= ver) {
                nextConfirmed[key] = server[key];
                settled.set(key, ver);
              }
              if ((written.get(key) ?? 0) <= ver && !pending.has(key)) {
                out[key] = server[key];
              }
            }
          } else {
            for (const key of keys) {
              if (pending.get(key) === ver) pending.delete(key);
              if ((settled.get(key) ?? 0) <= ver) {
                nextConfirmed[key] = patch[key] as T[keyof T];
                settled.set(key, ver);
              }
            }
          }
          confirmed = nextConfirmed;
          view = out;
          return view;
        },
        rollback(): T {
          const out = { ...(view ?? base) };
          const server = confirmed ?? base;
          for (const key of keys) {
            if (pending.get(key) === ver) pending.delete(key);
            if (written.get(key) === ver) {
              out[key] = server[key];
            }
          }
          view = out;
          return view;
        },
      };
    },
  };
}
