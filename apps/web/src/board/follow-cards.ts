// SPDX-License-Identifier: AGPL-3.0-only

import { bubbleLayout, popoverPosition, type Rect } from './comments-on-board-model.ts';

/** Frames in a row without a card moving after which the cards are taken to be still. */
const STILL_FRAMES = 3;

const escapeAttr = (value: string) =>
  typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/["\\]/g, '\\$&');

const resolveCanvas = (container?: HTMLElement | null) =>
  container?.isConnected
    ? container
    : document.querySelector<HTMLElement>('[data-testid="canvas"]');

/**
 * Places a hover-only reaction picker directly under its card without starting a MutationObserver
 * or rAF loop over the canvas.
 */
export function placeHoverReactions(
  root: HTMLElement,
  card: HTMLElement | null,
  container?: HTMLElement | null,
) {
  const canvas = resolveCanvas(container);
  if (!canvas) return;
  const node = root.querySelector<HTMLElement>('[data-reactions]');
  if (!node) return;
  const id = node.dataset.reactions ?? '';
  const target =
    card && card.isConnected && canvas.contains(card) && card.dataset.el === id
      ? card
      : id
        ? canvas.querySelector<HTMLElement>(`.card[data-el="${escapeAttr(id)}"]`)
        : null;
  const area = canvas.getBoundingClientRect();
  root.style.left = `${area.left}px`;
  root.style.top = `${area.top}px`;
  root.style.width = `${area.width}px`;
  root.style.height = `${area.height}px`;
  if (!target) {
    node.hidden = true;
    return;
  }
  const drawn = target.getBoundingClientRect();
  const rect = toRect(drawn, area);
  const layout = bubbleLayout(rect, target.offsetWidth, { w: area.width, h: area.height });
  node.hidden = !layout;
  if (layout)
    node.style.transform = `translate(${rect.left}px, ${rect.bottom + 6}px) scale(${layout.scale})`;
}

/**
 * Keeps the bubbles, reactions and popover of `CommentsOnBoard` on their cards as drawn, storing
 * no coordinates. It places them in the frame after something in the canvas changed, goes on while
 * a card still moves (one easing to its new place changes nothing in the DOM), then stops: a
 * board at rest costs nothing. `schedule` asks for a placement, for nodes just added to `root`.
 */
export function followCards(
  root: HTMLElement,
  openPopover: () => string | null,
  container?: HTMLElement | null,
) {
  let frame = 0;
  let still = 0;
  /** The card node drawn for each active element id, looked up on demand instead of scanning the DOM. */
  const cards = new Map<string, HTMLElement>();
  let observed: HTMLElement | null = null;
  let waiting = false;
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
    for (const { target } of records) {
      const el = target instanceof Element ? target : target.parentElement;
      // What is placed here, and the pointers of other people, which move no card.
      if (el?.closest('.comments-on-board, .peer-cursor')) continue;
      schedule();
      return;
    }
  });
  // Temporary childList-only observer used only while the canvas is not yet mounted (or was
  // detached during a board switch); disconnects immediately once the canvas appears.
  const waiter = new MutationObserver(() => {
    const canvas = resolveCanvas(container);
    if (!canvas) return;
    observe(canvas);
    schedule();
  });
  const stopWaiting = () => {
    if (!waiting) return;
    waiting = false;
    waiter.disconnect();
  };
  const waitForCanvas = () => {
    if (observed && !observed.isConnected) {
      changes.disconnect();
      observed = null;
    }
    if (waiting || !document.body) return;
    waiting = true;
    waiter.observe(document.body, { subtree: true, childList: true });
  };
  const observe = (canvas: HTMLElement) => {
    stopWaiting();
    if (observed === canvas && observed.isConnected) return;
    changes.disconnect();
    observed = canvas;
    changes.observe(canvas, {
      subtree: true,
      childList: true,
      attributes: true,
    });
  };
  window.addEventListener('resize', schedule);
  // A canvas scrolled by the browser to show what takes focus.
  window.addEventListener('scroll', schedule, { capture: true, passive: true });

  const move = (node: HTMLElement | SVGElement, transform: string) => {
    if (written.get(node) === transform) return;
    written.set(node, transform);
    node.style.transform = transform;
  };

  /** Reads everything, then writes: a read after a write would work the page out again. */
  function place(): boolean {
    const canvas = resolveCanvas(container);
    if (!canvas) {
      waitForCanvas();
      return false;
    }
    observe(canvas);
    const activeIds = new Set<string>();
    const cardOf = (id: string) => {
      if (!id) return undefined;
      activeIds.add(id);
      const cached = cards.get(id);
      if (cached && cached.isConnected && canvas.contains(cached) && cached.dataset.el === id)
        return cached;
      const found = canvas.querySelector<HTMLElement>(`.card[data-el="${escapeAttr(id)}"]`);
      if (found) cards.set(id, found);
      else cards.delete(id);
      return found ?? undefined;
    };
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
    for (const id of cards.keys()) if (!activeIds.has(id)) cards.delete(id);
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
      stopWaiting();
      changes.disconnect();
      sizes.disconnect();
      cards.clear();
      observed = null;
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
