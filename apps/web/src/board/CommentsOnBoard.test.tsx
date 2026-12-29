// @vitest-environment happy-dom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CommentsOnBoard } from './CommentsOnBoard.tsx';
import { Thread, useCardLabel } from './CommentsPanel.tsx';
import { resetReviews, setReviews } from './review-store.ts';

vi.mock('react-i18next', async (actual) => ({
  ...(await actual<object>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  resetReviews();
  document.body.innerHTML = `
    <div data-testid="canvas">
      <div class="card card--free" data-el="card-1"></div>
    </div>`;
  const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')!;
  const card = document.querySelector<HTMLElement>('[data-el="card-1"]')!;
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
  card.getBoundingClientRect = () => new DOMRect(100, 50, 200, 100);
  Object.defineProperty(card, 'offsetWidth', { value: 200 });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  resetReviews();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('positions hover reaction picker without starting MutationObserver or rAF when no comments or reactions exist', () => {
  const observeSpy = vi.fn();
  const NativeMO = globalThis.MutationObserver;
  class SpyMO extends NativeMO {
    override observe(target: Node, options?: MutationObserverInit) {
      observeSpy(target, options);
      return super.observe(target, options);
    }
  }
  const rafSpy = vi.fn(() => 1);
  vi.stubGlobal('MutationObserver', SpyMO);
  vi.stubGlobal('requestAnimationFrame', rafSpy);

  setReviews({ onBoard: true, role: 'editor', boardId: 'b1' });
  act(() => root.render(<CommentsOnBoard Thread={Thread} useCardLabel={useCardLabel} />));

  const card = document.querySelector<HTMLElement>('[data-el="card-1"]')!;
  act(() => {
    card.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
  });

  const bar = document.querySelector<HTMLElement>('[data-reactions="card-1"]');
  expect(bar).not.toBeNull();
  expect(bar?.hidden).toBe(false);
  expect(bar?.style.transform).toContain('translate(100px, 156px)');
  expect(observeSpy).not.toHaveBeenCalled();
  expect(rafSpy).not.toHaveBeenCalled();

  // Panning/zooming/scrolling/resizing clears the hover-only picker cleanly.
  act(() => {
    window.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
  });
  expect(document.querySelector('[data-reactions="card-1"]')).toBeNull();

  act(() => {
    card.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
  });
  expect(document.querySelector('[data-reactions="card-1"]')).not.toBeNull();
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });
  expect(document.querySelector('[data-reactions="card-1"]')).toBeNull();
});
