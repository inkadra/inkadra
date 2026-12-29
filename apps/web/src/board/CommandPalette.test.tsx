// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import i18n from '../i18n/index.ts';
import { CommandPalette } from './chrome.tsx';

it('offers no templates when an Italian editor types "modello"', async () => {
  await i18n.changeLanguage('it');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <CommandPalette
          readOnly={false}
          onClose={vi.fn()}
          onAdd={vi.fn()}
          onZoom={vi.fn()}
          onUndo={vi.fn()}
          onRedo={vi.fn()}
          onToggleUnsorted={vi.fn()}
        />,
      ),
    );
    await act(async () => {
      const field = host.querySelector('input');
      if (!field) return;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        field,
        'modello',
      );
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const options = [...host.querySelectorAll('[role="option"]')].map((o) => o.textContent);
    expect(options).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('opens as a modal dialog, closes on Escape outside the input, and restores focus on close', async () => {
  const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal');
  const onClose = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = (open: boolean) =>
    act(async () =>
      root.render(
        <div>
          <button type="button" id="opener">
            Open
          </button>
          {open && (
            <CommandPalette
              readOnly={false}
              onClose={onClose}
              onAdd={vi.fn()}
              onZoom={vi.fn()}
              onUndo={vi.fn()}
              onRedo={vi.fn()}
              onToggleUnsorted={vi.fn()}
            />
          )}
        </div>,
      ),
    );
  try {
    await render(false);
    const opener = host.querySelector<HTMLButtonElement>('#opener')!;
    opener.focus();
    await render(true);
    const dialog = host.querySelector<HTMLDialogElement>('dialog.palette');
    expect(dialog?.open).toBe(true);
    expect(showModal).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(host.querySelector('input.palette__input'));
    await act(async () => {
      dialog?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(onClose).toHaveBeenCalledOnce();
    await render(false);
    expect(document.activeElement).toBe(opener);
  } finally {
    showModal.mockRestore();
    await act(async () => root.unmount());
    host.remove();
  }
});
