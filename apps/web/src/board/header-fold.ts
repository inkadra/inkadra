// SPDX-License-Identifier: AGPL-3.0-only
import { type RefObject, useLayoutEffect } from 'react';

/**
 * What a board's header gives up, first to last, so the board's title can be read. board.css
 * hides each step by its name in `data-fold`; what leaves the bar is in the ⋯ menu, in the
 * list of people or in the path menu.
 */
export const FOLD_STEPS = [
  'words',
  'people',
  'report',
  'present',
  'path',
  'versions',
  'export',
  'comments',
  'count',
  // Tablets with the navigation open, and the demo bar: names go, their buttons stay.
  'share',
  'demo',
  'tab',
  'time',
] as const;

/** The title is readable at this width, or whole when it is shorter. */
const TITLE_MIN = 160;

/** Whether the title is readable and nothing beside it is cut. */
function fits(header: HTMLElement): boolean {
  const path = header.querySelector<HTMLElement>('.ink-header__crumbs:has(.crumb--current)');
  const title = path?.querySelector<HTMLElement>('.crumb--current');
  // No board in the header, or the Inbox hides it: nothing to make room for.
  if (!path || !title || path.offsetWidth === 0) return true;
  const end = Math.min(title.offsetLeft + title.offsetWidth, path.offsetLeft + path.offsetWidth);
  // Widths are rounded: a pixel is not a cut.
  if (end - title.offsetLeft < Math.min(TITLE_MIN, title.scrollWidth - 1)) return false;
  const cut = (el: HTMLElement) => el.scrollWidth > el.clientWidth + 1;
  if ([...path.querySelectorAll<HTMLElement>('a.crumb')].some(cut)) return false;
  // The last tab, not the bar's scroll width: its sliding indicator follows a frame later.
  const tab = [...header.querySelectorAll<HTMLElement>('.view-tabs [role="tab"]')].at(-1);
  if (tab && tab.offsetLeft + tab.offsetWidth > (tab.parentElement?.clientWidth ?? 0) + 1)
    return false;
  // With a short title the panel itself may be the one squeezed: its last item then sticks out.
  const last = path.parentElement?.lastElementChild as HTMLElement;
  return last.offsetLeft + last.offsetWidth <= (last.offsetParent?.clientWidth ?? Infinity);
}

/** Focuses what stands in for `gone`, a control of the header that is no longer shown. */
export function focusStandIn(header: HTMLElement, gone: Element) {
  const shown = (selector: string) =>
    [...header.querySelectorAll<HTMLElement>(selector)].find((el) => el.offsetWidth > 0);
  const own = gone.closest('.demo-pill')
    ? // Install is in the demo's own menu.
      shown('.demo-pill .ink-iconbtn')
    : gone.closest('.ink-header__crumbs')
      ? // The path is either its links or the "…".
        shown('.crumbs__more, .ink-header__crumbs a.crumb')
      : undefined;
  // Readers may have no ⋯ menu.
  (own ?? shown('#board-header-menu') ?? shown('.comments-button') ?? shown('.board-share'))?.focus(
    { preventScroll: true },
  );
}

/** Folds from nothing, one step at a time, until the title is readable. */
export function foldHeader(header: HTMLElement) {
  if (window.matchMedia('(width < 768px)').matches) {
    header.removeAttribute('data-fold');
    return;
  }
  // Renaming, the field takes the title's place: the bar stays as it is until it closes.
  if (header.querySelector('.crumb__input')) return;
  const focused = header.contains(document.activeElement)
    ? (document.activeElement as HTMLElement)
    : null;
  for (let level = 0; level <= FOLD_STEPS.length; level++) {
    header.dataset.fold = FOLD_STEPS.slice(0, level).join(' ');
    if (fits(header)) break;
  }
  if (!focused) return;
  if (focused.offsetWidth === 0) focusStandIn(header, focused);
  // Hidden for a moment by the steps tried above, a browser may already have blurred it.
  else if (document.activeElement !== focused) focused.focus({ preventScroll: true });
}

/** Texts that change by themselves (the saved timer, who writes where, the demo's time left). */
const LIVE = '.sync, .board-header-editing, .demo-pill';

/** Menus and lists opened from the header: they take none of its room. */
const LAYER = '.header-layer, .menu';
const isLayer = (node: Node) => node instanceof Element && node.matches(LAYER);
function inLayer({ target, addedNodes, removedNodes }: MutationRecord): boolean {
  const el = target instanceof Element ? target : target.parentElement;
  if (el?.closest(LAYER)) return true;
  const nodes = [...addedNodes, ...removedNodes];
  return nodes.length > 0 && nodes.every(isLayer);
}

/**
 * Keeps the header around `path` folded as its room asks. The room depends on the navigation,
 * the title, the views, the people, the language and the demo bar, not on the window alone, so
 * it is measured: when the header is resized and when its content changes. Both observers run
 * before the browser paints, so no step in between is seen.
 */
export function useHeaderFold(path: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const header = path.current?.closest('header');
    if (!header) return;
    const fold = () => foldHeader(header);
    fold();
    // Only the header, whose size does not follow what is folded in it: no resize loop.
    const resize = new ResizeObserver(fold);
    resize.observe(header);
    const content = new MutationObserver((all) => {
      const changes = all.filter((c) => !inLayer(c));
      if (changes.length === 0) return;
      const live = changes.every(
        (c) => c.type === 'characterData' && c.target.parentElement?.closest(LIVE),
      );
      // A timer that ticks never unfolds anything, or the bar would move every few seconds.
      if (!live || !fits(header)) fold();
    });
    content.observe(header, {
      subtree: true,
      childList: true,
      characterData: true,
      // The open tab is the only one that keeps its name.
      attributeFilter: ['aria-selected'],
    });
    document.fonts?.addEventListener('loadingdone', fold);
    return () => {
      resize.disconnect();
      content.disconnect();
      document.fonts?.removeEventListener('loadingdone', fold);
      header.removeAttribute('data-fold');
    };
  }, [path]);
}
