// SPDX-License-Identifier: AGPL-3.0-only

import { bubbleLayout, popoverPosition, type Rect } from './comments-on-board-model.ts';

/** Frames in a row without a card moving after which the cards are taken to be still. */
const STILL_FRAMES = 3;

/**
 * Keeps the bubbles, reactions and popover of `CommentsOnBoard` on their cards as drawn, storing
 * no coordinates. It places them in the frame after something on the page changed, goes on while
 * a card still moves (one easing to its new place changes nothing in the DOM), then stops: a
 * board at rest costs nothing. `schedule` asks for a placement, for nodes just added to `root`.
 */
export function followCards(root: HTMLElement, openPopover: () => string | null) {
  let frame = 0;
  let still = 0;
  /** The first card drawn for each element, read again after nodes come or go. */
  let cards: Map<string, HTMLElement> | null = null;
  let seen = new Map<Element, DOMRect>();
  const written = new WeakMap<Element, string>();

  const schedule = () => {
    still = 0;
    if (!frame) frame = requestAnimationFrame(tick);
  };
  const tick = () => {
    still = place() ? 0 : still + 1;
    frame = still < STILL_FRAMES ? requestAnimationFrame(tick) : 0;
  };

  const sizes = new ResizeObserver(schedule);
  const changes = new MutationObserver((records) => {
    let moved = false;
    for (const { target, type } of records) {
      const el = target instanceof Element ? target : target.parentElement;
      // What is placed here, and the pointers of other people, which move no card.
      if (el?.closest('.comments-on-board, .peer-cursor')) continue;
      moved = true;
      if (type !== 'childList') continue;
      cards = null;
      break;
    }
    if (moved) schedule();
  });
  changes.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  window.addEventListener('resize', schedule);
  // A canvas scrolled by the browser to show what takes focus.
  window.addEventListener('scroll', schedule, { capture: true, passive: true });

  const cardOf = (id: string) => {
    if (!cards) {
      cards = new Map();
      for (const card of document.querySelectorAll<HTMLElement>('.card[data-el]')) {
        const key = card.dataset.el ?? '';
        if (!cards.has(key)) cards.set(key, card);
      }
    }
    return cards.get(id);
  };
  const move = (node: HTMLElement | SVGElement, transform: string) => {
    if (written.get(node) === transform) return;
    written.set(node, transform);
    node.style.transform = transform;
  };

  /** Reads everything, then writes: a read after a write would work the page out again. */
  function place(): boolean {
    const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]');
    if (!canvas) return false;
    const rects = new Map<Element, DOMRect>();
    const area = canvas.getBoundingClientRect();
    rects.set(canvas, area);
    const view = { w: area.width, h: area.height };
    const read = (node: HTMLElement, id: string) => {
      const card = cardOf(id);
      if (!card) return { node, rect: null, layout: null };
      const drawn = rects.get(card) ?? card.getBoundingClientRect();
      rects.set(card, drawn);
      // A card in a column moves when the column's other cards grow.
      const outer = card.closest('.card--free');
      if (outer && !rects.has(outer)) rects.set(outer, outer.getBoundingClientRect());
      const rect = toRect(drawn, area);
      return { node, rect, layout: bubbleLayout(rect, card.offsetWidth, view) };
    };
    const reactions = [...root.querySelectorAll<HTMLElement>('[data-reactions]')].map((node) =>
      read(node, node.dataset.reactions ?? ''),
    );
    const bubbles = [...root.querySelectorAll<HTMLElement>('[data-bubble]')].map((node) =>
      read(node, node.dataset.bubble ?? ''),
    );
    const pop = root.querySelector<HTMLElement>('[data-popover]');
    const popSize = pop && { w: pop.offsetWidth, h: pop.offsetHeight };
    if (pop) rects.set(pop, pop.getBoundingClientRect());

    root.style.left = `${area.left}px`;
    root.style.top = `${area.top}px`;
    root.style.width = `${area.width}px`;
    root.style.height = `${area.height}px`;
    for (const { node, rect, layout } of reactions) {
      if (node.hidden !== !layout) node.hidden = !layout;
      if (layout && rect)
        move(node, `translate(${rect.left}px, ${rect.bottom + 6}px) scale(${layout.scale})`);
    }
    const line = root.querySelector<SVGLineElement>('[data-link]');
    let linked = false;
    for (const { node, rect, layout } of bubbles) {
      if (node.hidden !== !layout) node.hidden = !layout;
      if (!layout) continue;
      move(
        node,
        `translate(${layout.x}px, ${layout.y}px) translate(-20%, -50%) scale(${layout.scale})`,
      );
      if (node.dataset.bubble !== openPopover() || !pop || !popSize || !rect) continue;
      const at = popoverPosition(rect, popSize, view);
      move(pop, `translate(${at.x}px, ${at.y}px)`);
      linked = true;
      line?.setAttribute('x1', String(layout.x));
      line?.setAttribute('y1', String(layout.y));
      line?.setAttribute('x2', String(at.side === 'right' ? at.x : at.x + popSize.w));
      line?.setAttribute('y2', String(at.y + Math.min(24, popSize.h / 2)));
    }
    line?.setAttribute('visibility', linked ? 'visible' : 'hidden');

    let moved = rects.size !== seen.size;
    for (const [node, rect] of rects) {
      const last = seen.get(node);
      if (!last) sizes.observe(node);
      moved ||= !last || !sameRect(last, rect);
    }
    for (const node of seen.keys()) if (!rects.has(node)) sizes.unobserve(node);
    seen = rects;
    return moved;
  }

  tick();
  return {
    schedule,
    stop: () => {
      cancelAnimationFrame(frame);
      changes.disconnect();
      sizes.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, { capture: true });
    },
  };
}

const sameRect = (a: DOMRect, b: DOMRect) =>
  a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;

const toRect = (r: DOMRect, area: DOMRect): Rect => ({
  left: r.left - area.left,
  right: r.right - area.left,
  top: r.top - area.top,
  bottom: r.bottom - area.top,
  width: r.width,
});
