// @vitest-environment happy-dom
import { TOAST_ACTION_MS, TOAST_MS, Toast } from '@inkadra/ui';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { setFeedbackStatus } from '../feedback/state.ts';
import { DialogTexts } from './DialogTexts.tsx';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

// The app gives the toast its words and the report, as main.tsx does.
const show = (node: ReactNode) => root.render(<DialogTexts>{node}</DialogTexts>);

const button = (label: string) =>
  [...host.querySelectorAll('button')].find(
    (b) => b.textContent === label || b.getAttribute('aria-label') === label,
  );

it('leaves after its time, which hover and focus pause', async () => {
  const onClose = vi.fn();
  await act(async () => show(<Toast text="Done" onUndo={() => {}} onClose={onClose} />));
  const toast = host.querySelector('.ink-toast') as HTMLElement;
  await act(async () => vi.advanceTimersByTime(TOAST_ACTION_MS - 1000));
  await act(async () => toast.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })));
  await act(async () => vi.advanceTimersByTime(10_000));
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => toast.dispatchEvent(new PointerEvent('pointerout', { bubbles: true })));
  await act(async () => button('board.undo')?.focus());
  await act(async () => vi.advanceTimersByTime(10_000));
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => button('board.undo')?.blur());
  // Only the second that was left.
  await act(async () => vi.advanceTimersByTime(999));
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTime(1));
  expect(onClose).toHaveBeenCalledOnce();
});

it('stays longer when it offers an action than when it only says something', async () => {
  const plain = vi.fn();
  await act(async () => show(<Toast text="Saved" onClose={plain} />));
  await act(async () => vi.advanceTimersByTime(TOAST_MS));
  expect(plain).toHaveBeenCalledOnce();
  const withShow = vi.fn();
  await act(async () =>
    show(<Toast key="show" text="5 scenes imported" onShow={() => {}} onClose={withShow} />),
  );
  await act(async () => vi.advanceTimersByTime(TOAST_MS));
  expect(withShow).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTime(TOAST_ACTION_MS - TOAST_MS));
  expect(withShow).toHaveBeenCalledOnce();
});

it('undoes in one step, and drops Undo once the history moves on', async () => {
  const doc = new Y.Doc();
  const map = doc.getMap('m');
  const history = new Y.UndoManager(map);
  map.set('a', 1);
  history.stopCapturing();
  const onUndo = vi.fn(() => history.undo());
  const onShow = vi.fn();
  const onClose = vi.fn();
  const render = () =>
    show(
      <Toast text="Added" ok onShow={onShow} onUndo={onUndo} history={history} onClose={onClose} />,
    );
  await act(async () => render());
  await act(async () => button('board.show')?.click());
  expect(onShow).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => button('board.undo')?.click());
  expect(onUndo).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
  expect(map.get('a')).toBeUndefined();

  await act(async () => show(<div />));
  await act(async () => render());
  expect(button('board.undo')).toBeDefined();
  // Another edit: Undo would take back that one instead, so only ⌘Z is left.
  await act(async () => map.set('b', 2));
  expect(button('board.undo')).toBeUndefined();
  expect(button('board.show')).toBeDefined();
  expect(button('board.toastClose')).toBeDefined();
});

it('offers to report a failure, and only a failure, while reporting is on', async () => {
  const open = vi.fn();
  window.addEventListener('inkadra:feedback', open);
  await act(async () => show(<Toast text="Failed" error onClose={() => {}} />));
  expect(button('feedback.report')).toBeUndefined();
  await act(async () =>
    setFeedbackStatus({
      enabled: true,
      guest: false,
      destination: 'inbox',
      retentionDays: 90,
      deviceVideos: true,
    }),
  );
  await act(async () => show(<Toast text="Saved" ok onClose={() => {}} />));
  expect(button('feedback.report')).toBeUndefined();
  await act(async () => show(<Toast text="Failed" error onClose={() => {}} />));
  await act(async () => button('feedback.report')?.click());
  expect((open.mock.calls[0]?.[0] as CustomEvent | undefined)?.detail).toEqual({ title: 'Failed' });
  window.removeEventListener('inkadra:feedback', open);
  await act(async () => setFeedbackStatus(null));
});

it('restarts the timer when message or action changes, but not on unrelated re-renders', async () => {
  const onClose = vi.fn();
  await act(async () => show(<Toast text="First" ok onClose={() => onClose()} />));
  await act(async () => vi.advanceTimersByTime(TOAST_MS - 1000));
  // Unrelated re-render with a new onClose closure keeps the remaining 1s.
  await act(async () => show(<Toast text="First" ok onClose={() => onClose()} />));
  await act(async () => vi.advanceTimersByTime(500));
  expect(onClose).not.toHaveBeenCalled();

  // Changing the text or adding an action restarts the full countdown.
  await act(async () =>
    show(<Toast text="Second" error onShow={() => {}} onClose={() => onClose()} />),
  );
  await act(async () => vi.advanceTimersByTime(TOAST_ACTION_MS - 1));
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTime(1));
  expect(onClose).toHaveBeenCalledOnce();
});
