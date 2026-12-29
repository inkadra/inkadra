// SPDX-License-Identifier: MPL-2.0
// @vitest-environment happy-dom
import { act, createRef, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Dialog, DialogActions, type DialogHandle } from './dialog.tsx';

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
});

const render = (node: ReactNode) => act(async () => root.render(node));

it('opens as a modal dialog and closes on backdrop click only when pressed on the backdrop', async () => {
  const onClose = vi.fn();
  await render(
    <Dialog open title="Settings" onClose={onClose}>
      <p>Body</p>
    </Dialog>,
  );
  const dialog = host.querySelector<HTMLDialogElement>('dialog')!;
  expect(dialog.open).toBe(true);
  vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({
    left: 100,
    top: 100,
    right: 400,
    bottom: 300,
    width: 300,
    height: 200,
    x: 100,
    y: 100,
    toJSON: () => ({}),
  });

  // Press inside, release outside: must NOT close.
  await act(async () => {
    dialog.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, clientX: 200, clientY: 200 }),
    );
    dialog.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 10 }));
  });
  expect(onClose).not.toHaveBeenCalled();

  // Press outside AND release outside: closes.
  await act(async () => {
    dialog.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }),
    );
    dialog.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 10 }));
  });
  expect(onClose).toHaveBeenCalledOnce();
});

it('asks for confirmation when closing a dirty dialog and lets the user keep editing or discard', async () => {
  const onClose = vi.fn();
  const handle = createRef<DialogHandle>();
  await render(
    <Dialog ref={handle} open dirty title="Edit note" onClose={onClose}>
      <input aria-label="Title" defaultValue="Draft" />
      <DialogActions>
        <button type="button" onClick={() => handle.current?.requestClose()}>
          Cancel
        </button>
      </DialogActions>
    </Dialog>,
  );
  const dialog = host.querySelector<HTMLDialogElement>('dialog')!;

  // First Escape asks "Discard changes?" instead of closing.
  await act(async () => {
    dialog.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
  });
  expect(onClose).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();

  // Escape on the confirmation dismisses the question and keeps editing.
  await act(async () => {
    dialog.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
  });
  expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();

  // Request close via handle, then click Discard.
  await act(async () => handle.current?.requestClose());
  const discard = [...host.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(
    (b) => b.textContent === 'Discard',
  )!;
  await act(async () => discard.click());
  expect(onClose).toHaveBeenCalledOnce();
});
