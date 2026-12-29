// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { resetSaveState, type SaveState, trackSave, useSaveState } from './settings-save.ts';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => resetSaveState());

function SaveProbe({ onState }: { onState: (value: SaveState) => void }) {
  onState(useSaveState());
  return null;
}

describe('settings-save', () => {
  it('never leaves the header stuck on saving when leaving a page mid-save', async () => {
    let state: SaveState = 'idle';
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(<SaveProbe onState={(s) => (state = s)} />));

      const slow = deferred<void>();
      let first!: Promise<void>;
      act(() => {
        first = trackSave(slow.promise);
      });
      expect(state).toBe('saving');

      act(() => resetSaveState());
      expect(state).toBe('idle');

      await act(async () => {
        slow.resolve();
        await first;
      });
      expect(state).toBe('idle');

      await act(async () => {
        await trackSave(Promise.resolve());
      });
      expect(state).toBe('saved');
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('keeps error state when one of two concurrent saves fails and the other succeeds', async () => {
    let state: SaveState = 'idle';
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(<SaveProbe onState={(s) => (state = s)} />));

      const first = deferred<void>();
      const second = deferred<void>();
      let p1!: Promise<void>;
      let p2!: Promise<void>;
      act(() => {
        p1 = trackSave(first.promise);
        p2 = trackSave(second.promise);
      });

      await act(async () => {
        first.reject(new Error('fail'));
        await p1.catch(() => {});
      });
      expect(state).toBe('error');

      await act(async () => {
        second.resolve();
        await p2;
      });
      expect(state).toBe('error');
    } finally {
      await act(async () => root.unmount());
    }
  });
});
