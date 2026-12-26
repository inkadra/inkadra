// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type FeedbackPrefill, onOpenFeedback, openFeedback } from './state.ts';

const opened = vi.fn<(prefill?: FeedbackPrefill) => void>();
function Launcher() {
  useEffect(() => onOpenFeedback(opened), []);
  return null;
}
let load: () => void;
let root: Root;

beforeEach(async () => {
  opened.mockClear();
  vi.resetModules();
  const loading = new Promise<void>((resolve) => {
    load = resolve;
  });
  vi.doMock('./Feedback.tsx', async () => {
    await loading;
    return { FeedbackLauncher: Launcher };
  });
  const { FeedbackLauncher } = await import('./LazyFeedback.tsx');
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<FeedbackLauncher />));
});
afterEach(() => act(() => root.unmount()));

const loaded = () =>
  act(async () => {
    load();
    await vi.dynamicImportSettled();
  });

it('opens once loaded when the shortcut was pressed before', async () => {
  const event = new KeyboardEvent('keydown', {
    key: 'B',
    ctrlKey: true,
    shiftKey: true,
    cancelable: true,
  });
  window.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(opened).not.toHaveBeenCalled();
  await loaded();
  expect(opened.mock.calls).toEqual([[{}]]);
});

it('keeps what a button asked for, and opens nothing by itself', async () => {
  openFeedback({ title: 'Broken' });
  await loaded();
  expect(opened.mock.calls).toEqual([[{ title: 'Broken' }]]);
  openFeedback();
  expect(opened).toHaveBeenCalledTimes(2);
});

it('stays closed when nobody asked', async () => {
  await loaded();
  expect(opened).not.toHaveBeenCalled();
});
