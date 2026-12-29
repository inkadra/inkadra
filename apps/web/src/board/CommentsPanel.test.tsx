// @vitest-environment happy-dom
import type { Comment } from '@inkadra/shared';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ThreadMenu } from './CommentsPanel.tsx';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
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

it('shows the top-layer popover before focusing the first menuitem so keyboard navigation works', async () => {
  const order: string[] = [];
  const origShow = HTMLElement.prototype.showPopover;
  const origHide = HTMLElement.prototype.hidePopover;
  const origFocus = HTMLElement.prototype.focus;
  HTMLElement.prototype.showPopover = function () {
    order.push('showPopover');
  };
  HTMLElement.prototype.hidePopover = () => {};
  const focusSpy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (
    this: HTMLElement,
    options?: FocusOptions,
  ) {
    if (this.getAttribute('role')?.startsWith('menuitem')) order.push('focusMenuItem');
    return origFocus.call(this, options);
  });

  const thread = {
    id: 'c1',
    elementId: null,
    parentId: null,
    body: 'Hello',
    createdAt: '2026-12-29T00:00:00Z',
    updatedAt: '2026-12-29T00:00:00Z',
    deletedAt: null,
    author: { id: 'u1', name: 'Alice', avatarUrl: null },
    unread: true,
    replyCount: 0,
  } as unknown as Comment;

  try {
    await act(async () =>
      root.render(<ThreadMenu thread={thread} items={[{ label: 'Delete', action: vi.fn() }]} />),
    );
    const trigger = host.querySelector<HTMLButtonElement>('.comment-thread__more')!;
    await act(async () => trigger.click());

    const firstItem = host.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
    expect(firstItem).not.toBeNull();
    expect(order.indexOf('showPopover')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('focusMenuItem')).toBeGreaterThan(order.indexOf('showPopover'));
    expect(document.activeElement).toBe(firstItem);

    // Escape closes the menu and restores focus to the trigger.
    const menu = host.querySelector<HTMLElement>('[role="menu"]')!;
    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  } finally {
    focusSpy.mockRestore();
    HTMLElement.prototype.showPopover = origShow;
    HTMLElement.prototype.hidePopover = origHide;
  }
});
