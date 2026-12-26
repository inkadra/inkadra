import { useSyncExternalStore } from 'react';

/** Settings save on change; the header reports the latest outcome. */
export type SaveState = 'idle' | 'saving' | 'saved' | 'error';

let state: SaveState = 'idle';
let pending = 0;
let generation = 0;
let batchFailed = false;
const listeners = new Set<() => void>();

function set(next: SaveState) {
  state = next;
  for (const listener of listeners) listener();
}

export function useSaveState(): SaveState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => state,
  );
}

/** Runs one autosave and reflects it in the header; rethrows so callers can roll back. */
export async function trackSave<T>(work: Promise<T>): Promise<T> {
  const gen = generation;
  if (pending === 0) batchFailed = false;
  pending += 1;
  set('saving');
  try {
    const result = await work;
    if (gen !== generation) return result;
    pending = Math.max(0, pending - 1);
    if (pending === 0) set(batchFailed ? 'error' : 'saved');
    return result;
  } catch (err) {
    if (gen !== generation) throw err;
    pending = Math.max(0, pending - 1);
    batchFailed = true;
    set('error');
    throw err;
  }
}

export function resetSaveState() {
  generation += 1;
  pending = 0;
  batchFailed = false;
  set('idle');
}
