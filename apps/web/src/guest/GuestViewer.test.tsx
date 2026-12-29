// @vitest-environment happy-dom
import type { GuestElement } from '@inkadra/shared';
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type GuestActions, GuestActionsContext } from './actions.ts';
import { GuestViewer } from './GuestViewer.tsx';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const actions: GuestActions = {
  linkId: 'l1',
  boardId: 'b1',
  rights: {
    comments: false,
    review: false,
    pick: false,
    download: false,
  },
  guestName: null,
  version: '1',
  assets: new Map(),
  picks: new Map(),
  reviews: new Map(),
  counts: new Map(),
  pick: vi.fn(async () => {}),
  review: vi.fn(async () => true),
  withName: vi.fn(),
  refresh: vi.fn(),
  fail: vi.fn(() => null),
  select: vi.fn(),
  view: vi.fn(),
  notify: vi.fn(),
  notice: null,
};

const element: GuestElement = {
  id: 'e1',
  type: 'image',
  caption: 'Hero shot',
};

it('stays open under React StrictMode double-mount and closes only on a real backdrop click', async () => {
  const onClose = vi.fn();
  await act(async () =>
    root.render(
      <StrictMode>
        <GuestActionsContext.Provider value={actions}>
          <GuestViewer element={element} onClose={onClose} />
        </GuestActionsContext.Provider>
      </StrictMode>,
    ),
  );
  // Flush any queued close event from StrictMode's cleanup el.close() + remount el.showModal().
  await act(async () => {
    await Promise.resolve();
  });
  const dialog = host.querySelector<HTMLDialogElement>('dialog.guest-viewer')!;
  expect(dialog.open).toBe(true);
  expect(onClose).not.toHaveBeenCalled();

  vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 400, 300));

  // Press inside, release outside (e.g. video scrub / text selection): must NOT close.
  await act(async () => {
    dialog.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, clientX: 200, clientY: 200 }),
    );
    dialog.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 10 }));
  });
  expect(dialog.open).toBe(true);
  expect(onClose).not.toHaveBeenCalled();

  // Press and release on the backdrop: closes once.
  await act(async () => {
    dialog.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }),
    );
    dialog.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 10 }));
  });
  expect(dialog.open).toBe(false);
  expect(onClose).toHaveBeenCalledOnce();
});
