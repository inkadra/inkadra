// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, RequestError } from './api.ts';
import { createOptimisticObject } from './optimistic.ts';
import { getPreferences, loadPreferences, updatePreferences } from './preferences.ts';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createOptimisticObject', () => {
  it('restores the server-confirmed value when two updates to the same key race', () => {
    const tracker = createOptimisticObject({ a: 0, b: 0 });
    const first = tracker.stage({ a: 0, b: 0 }, { a: 1 });
    const second = tracker.stage(first.next, { a: 2 });
    // First succeeds, second fails -> reverts to 1 (what the server actually has).
    first.commit({ a: 1, b: 0 });
    expect(second.rollback()).toEqual({ a: 1, b: 0 });

    // First fails, second succeeds -> stays at 4.
    const third = tracker.stage({ a: 1, b: 0 }, { a: 3 });
    const fourth = tracker.stage(third.next, { a: 4 });
    fourth.commit({ a: 4, b: 0 });
    expect(third.rollback()).toEqual({ a: 4, b: 0 });
  });
});

describe('preferences optimistic updates', () => {
  it('does not undo a succeeded preference change when an earlier concurrent save fails', async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const base = getPreferences();
    vi.spyOn(api, 'patch')
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);

    const p1 = updatePreferences({ dotGrid: !base.dotGrid });
    const p2 = updatePreferences({ snapToGrid: !base.snapToGrid });

    second.resolve({ ...base, dotGrid: base.dotGrid, snapToGrid: !base.snapToGrid });
    await p2;
    expect(getPreferences().snapToGrid).toBe(!base.snapToGrid);

    first.reject(new RequestError(500, 'internal', 'fail'));
    await expect(p1).rejects.toThrow();
    expect(getPreferences().dotGrid).toBe(base.dotGrid);
    expect(getPreferences().snapToGrid).toBe(!base.snapToGrid);
  });

  it('ignores a stale loadPreferences response for keys changed while loading', async () => {
    const read = deferred<unknown>();
    const base = getPreferences();
    vi.spyOn(api, 'get').mockImplementationOnce(() => read.promise);
    vi.spyOn(api, 'patch').mockResolvedValueOnce({ ...base, dotGrid: !base.dotGrid });

    const loading = loadPreferences();
    await updatePreferences({ dotGrid: !base.dotGrid });
    read.resolve({ ...base, dotGrid: base.dotGrid, timeFormat: '12h' });
    await loading;

    expect(getPreferences().dotGrid).toBe(!base.dotGrid);
    expect(getPreferences().timeFormat).toBe('12h');
  });
});
