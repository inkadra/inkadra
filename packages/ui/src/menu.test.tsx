// SPDX-License-Identifier: MPL-2.0
// @vitest-environment happy-dom
import { act, createRef, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Menu } from './menu.tsx';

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

it('focuses the first usable item, supports arrow/home/end/typeahead, and restores focus on Escape', async () => {
  const onClose = vi.fn();
  const anchor = createRef<HTMLButtonElement>();
  await render(
    <div>
      <button ref={anchor} type="button">
        Actions
      </button>
      <Menu label="Card actions" anchor={anchor} onClose={onClose}>
        <button type="button" role="menuitem" disabled>
          Disabled
        </button>
        <button type="button" role="menuitem">
          Copy
        </button>
        <button type="button" role="menuitem">
          Duplicate
        </button>
        <fieldset>
          <button type="button" role="menuitem">
            Left
          </button>
          <button type="button" role="menuitem">
            Right
          </button>
        </fieldset>
      </Menu>
    </div>,
  );
  const items = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
  const [copy, duplicate, left, right] = items;
  expect(document.activeElement).toBe(copy);
  expect(copy?.tabIndex).toBe(0);
  expect(duplicate?.tabIndex).toBe(-1);

  const menu = host.querySelector<HTMLElement>('[role="menu"]')!;
  await act(async () => {
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  });
  expect(document.activeElement).toBe(duplicate);

  await act(async () => {
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  });
  expect(document.activeElement).toBe(right);

  // Left/Right wrap inside the group row.
  await act(async () => {
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  });
  expect(document.activeElement).toBe(left);

  // Typeahead jumps to Copy.
  await act(async () => {
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }));
  });
  expect(document.activeElement).toBe(copy);

  // Escape closes and returns focus to anchor.
  await act(async () => {
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(onClose).toHaveBeenCalledWith('escape');
  expect(document.activeElement).toBe(anchor.current);
});

it('closes with reason tab or outside on Tab and outside pointerdown', async () => {
  const onClose = vi.fn();
  const anchor = createRef<HTMLButtonElement>();
  await render(
    <div>
      <button ref={anchor} type="button">
        More
      </button>
      <div id="empty">Empty</div>
      <Menu label="More" anchor={anchor} onClose={onClose}>
        <button type="button" role="menuitem">
          Rename
        </button>
      </Menu>
    </div>,
  );
  const menu = host.querySelector<HTMLElement>('[role="menu"]')!;
  await act(async () => {
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  });
  expect(onClose).toHaveBeenCalledWith('tab');
  expect(document.activeElement).toBe(anchor.current);

  const empty = host.querySelector<HTMLElement>('#empty')!;
  await act(async () => {
    empty.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  });
  expect(onClose).toHaveBeenCalledWith('outside');
});
