// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { forgetSandbox, rememberSandbox, sandboxEnded, timeLeft, useNow } from './demo.ts';

function Clock({ until }: { until: number }) {
  return useNow(until);
}

describe('the demo clock (decision 0084)', () => {
  it('counts minutes, rounded up, and seconds in the last minute', () => {
    expect(timeLeft(42 * 60_000)).toEqual({ unit: 'min', value: 42 });
    expect(timeLeft(4 * 60_000 + 1)).toEqual({ unit: 'min', value: 5 });
    expect(timeLeft(61_000)).toEqual({ unit: 'min', value: 2 });
    expect(timeLeft(60_000)).toEqual({ unit: 's', value: 60 });
    expect(timeLeft(1500)).toEqual({ unit: 's', value: 2 });
    expect(timeLeft(-5000)).toEqual({ unit: 's', value: 0 });
  });

  it('ticks to the end of the sandbox, then rests', async () => {
    vi.useFakeTimers();
    const root = createRoot(document.createElement('div'));
    const until = Date.now() + 2000;
    await act(async () => root.render(<Clock until={until} />));
    for (let i = 0; i < 3; i++) await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(vi.getTimerCount()).toBe(0);
    act(() => root.unmount());
    vi.useRealTimers();
  });
});

describe('the end of a sandbox, as this browser remembers it', () => {
  afterEach(() => forgetSandbox());
  it('is over only once a remembered sandbox is past its time', () => {
    expect(sandboxEnded()).toBe(false);
    rememberSandbox({ expiresAt: new Date(Date.now() + 60_000).toISOString() });
    expect(sandboxEnded()).toBe(false);
    expect(sandboxEnded(Date.now() + 61_000)).toBe(true);
    forgetSandbox();
    expect(sandboxEnded(Date.now() + 61_000)).toBe(false);
  });
});
