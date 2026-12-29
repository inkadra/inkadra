// SPDX-License-Identifier: MPL-2.0
// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TOAST_ACTION_MS, TOAST_MS, Toast, ToastTextsContext } from './toast.tsx';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  host.remove();
});

const render = (node: ReactNode) => act(async () => root.render(node));

it('auto-closes after TOAST_MS and pauses the countdown on pointer hover', async () => {
  vi.useFakeTimers();
  const onClose = vi.fn();
  await render(<Toast ok text="Saved" onClose={onClose} />);
  const toast = host.querySelector<HTMLElement>('.ink-toast')!;
  expect(toast.getAttribute('role')).toBe('status');

  await act(async () => {
    vi.advanceTimersByTime(3000);
  });
  expect(onClose).not.toHaveBeenCalled();

  // Hover pauses timer.
  await act(async () => {
    toast.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false }));
    toast.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    vi.advanceTimersByTime(TOAST_MS * 2);
  });
  // Unhover resumes remaining time.
  await act(async () => {
    toast.dispatchEvent(new PointerEvent('pointerleave', { bubbles: false }));
    toast.dispatchEvent(new MouseEvent('pointerout', { bubbles: true }));
    vi.advanceTimersByTime(TOAST_MS);
  });
  expect(onClose).toHaveBeenCalledOnce();
});

it('runs Show, Undo, Report and Close buttons and hides Undo when history moves', async () => {
  vi.useFakeTimers();
  const onClose = vi.fn();
  const onShow = vi.fn();
  const onUndo = vi.fn();
  const onReport = vi.fn();
  const listeners = new Set<() => void>();
  const history = {
    on: (_e: 'stack-item-added' | 'stack-item-popped', fn: () => void) => {
      listeners.add(fn);
    },
    off: (_e: 'stack-item-added' | 'stack-item-popped', fn: () => void) => {
      listeners.delete(fn);
    },
  };
  await render(
    <ToastTextsContext.Provider
      value={{ show: 'Show', undo: 'Undo', close: 'Close', report: 'Report', onReport }}
    >
      <Toast
        warning="danger"
        error
        text="Card deleted"
        onShow={onShow}
        onUndo={onUndo}
        history={history}
        onClose={onClose}
      />
    </ToastTextsContext.Provider>,
  );

  // Action toasts stay up for TOAST_ACTION_MS.
  await act(async () => {
    vi.advanceTimersByTime(TOAST_MS + 100);
  });
  expect(onClose).not.toHaveBeenCalled();

  const buttons = [...host.querySelectorAll<HTMLButtonElement>('button')];
  const find = (label: string) => buttons.find((b) => b.textContent === label)!;
  await act(async () => find('Show').click());
  expect(onShow).toHaveBeenCalledOnce();

  await act(async () => find('Undo').click());
  expect(onUndo).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();

  // History event invalidates the Undo button.
  await act(async () => {
    for (const fn of listeners) fn();
  });
  expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Undo')).toBe(false);

  // Report button calls onReport with the toast text.
  const reportBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent === 'Report',
  )!;
  await act(async () => reportBtn.click());
  expect(onReport).toHaveBeenCalledWith('Card deleted');

  // Close button works too.
  const closeBtn = host.querySelector<HTMLButtonElement>('.ink-toast__close')!;
  await act(async () => closeBtn.click());
  expect(onClose).toHaveBeenCalledTimes(3);
  expect(TOAST_ACTION_MS).toBeGreaterThan(TOAST_MS);
});
