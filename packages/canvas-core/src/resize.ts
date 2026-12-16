// SPDX-License-Identifier: MPL-2.0
import type { ElementType } from '@inkadra/doc-schema';
import { MIN_WIDTH, TEXT_MIN_WIDTH } from './board.ts';
import { type Point, type Rect, snap } from './geometry.ts';

export type ResizeCorner = 'nw' | 'ne' | 'sw' | 'se';

export interface ResizeOptions {
  /** Width / height of the scalable content (images); omitted for free resizing. */
  aspectRatio?: number;
  widthOnly?: boolean;
  /** Caption/border height outside the aspect-constrained content. */
  fixedHeight?: number;
  /** Narrowest width where the card's content still reads; default MIN_WIDTH. */
  minWidth?: number;
  /** Lowest height of a freely resized card; default MIN_HEIGHT. */
  minHeight?: number;
}

export const MIN_HEIGHT = 40;

/**
 * The smallest a resize leaves a card (#27), in world units: wide enough for its name to break
 * between words (pictures and colours keep 80), and a table tall enough for its header and a
 * row. Cards with a stored height whose content has a fixed size (files, maps, board cards,
 * locations, colours) also never get shorter than that content, which only the client that
 * draws them can measure.
 */
export function minCardSize(type: ElementType): { w: number; h: number } {
  return {
    w: type === 'image' || type === 'color' ? MIN_WIDTH : TEXT_MIN_WIDTH,
    h: type === 'table' ? 64 : MIN_HEIGHT,
  };
}

/** Resize in world coordinates, keeping the opposite corner stationary even at minimum size. */
export function resizeFromCorner(
  rect: Rect,
  corner: ResizeCorner,
  delta: Point,
  {
    aspectRatio,
    fixedHeight = 0,
    widthOnly = false,
    minWidth = MIN_WIDTH,
    minHeight = MIN_HEIGHT,
  }: ResizeOptions = {},
): Rect {
  const west = corner.endsWith('w');
  const north = corner.startsWith('n');
  const desiredW = rect.w + (west ? -delta.x : delta.x);
  const desiredH = rect.h + (north ? -delta.y : delta.y);
  let w: number;
  let h: number;
  if (aspectRatio && Number.isFinite(aspectRatio) && aspectRatio > 0) {
    // Project the pointer onto the constrained diagonal: either pointer axis can resize.
    const projected =
      (desiredW * aspectRatio ** 2 + (desiredH - fixedHeight) * aspectRatio) /
      (aspectRatio ** 2 + 1);
    w = Math.max(minWidth, 40 * aspectRatio, projected);
    h = w / aspectRatio + fixedHeight;
  } else {
    w = Math.max(minWidth, Math.round(desiredW));
    h = widthOnly ? rect.h : Math.max(minHeight, Math.round(desiredH));
  }
  return {
    x: west ? rect.x + rect.w - w : rect.x,
    y: north && !widthOnly ? rect.y + rect.h - h : rect.y,
    w,
    h,
  };
}

export interface GroupResizeItem {
  id: string;
  rect: Rect;
  options?: ResizeOptions;
}

/**
 * Smallest uniform scale that keeps every card in the group at or above its minimum size,
 * capped at 1 so a card already smaller than its minimum never jumps larger when a drag starts.
 */
export function minGroupScale(items: readonly GroupResizeItem[]): number {
  let min = 0;
  for (const { rect, options = {} } of items) {
    const minW = options.minWidth ?? MIN_WIDTH;
    const minH = options.minHeight ?? MIN_HEIGHT;
    const hasRatio =
      options.aspectRatio !== undefined &&
      Number.isFinite(options.aspectRatio) &&
      options.aspectRatio > 0;
    let itemMin = 0;
    if (rect.w > 0) {
      const effectiveMinW = hasRatio
        ? Math.max(minW, MIN_HEIGHT * (options.aspectRatio as number))
        : minW;
      itemMin = Math.max(itemMin, effectiveMinW / rect.w);
    }
    if (rect.h > 0 && !options.widthOnly && !hasRatio) {
      itemMin = Math.max(itemMin, minH / rect.h);
    }
    min = Math.max(min, Math.min(1, itemMin));
  }
  return min;
}

/**
 * Uniformly scales a group of cards from one corner of their bounding box, keeping the opposite
 * corner stationary. Each card preserves its own aspect ratio, fixed height or width-only rule,
 * and shrinking stops as soon as any card reaches its minimum size.
 */
export function resizeGroup(
  bounds: Rect,
  items: readonly GroupResizeItem[],
  corner: ResizeCorner,
  delta: Point,
  { grid = null }: { grid?: number | null } = {},
): Map<string, Rect> {
  const out = new Map<string, Rect>();
  if (items.length === 0) return out;
  if (bounds.w <= 0 || bounds.h <= 0) {
    for (const item of items) out.set(item.id, item.rect);
    return out;
  }
  const minScale = minGroupScale(items);
  const aspectRatio = bounds.w / bounds.h;
  const west = corner.endsWith('w');
  const north = corner.startsWith('n');
  const desiredW = bounds.w + (west ? -delta.x : delta.x);
  const desiredH = bounds.h + (north ? -delta.y : delta.y);
  const projected = (desiredW * aspectRatio ** 2 + desiredH * aspectRatio) / (aspectRatio ** 2 + 1);
  const minW = Math.max(1, bounds.w * minScale);
  let nextW = Math.max(minW, projected);
  if (grid && grid > 0) {
    const right = bounds.x + bounds.w;
    if (west) {
      let x = snap(right - nextW, grid);
      while (right - x < minW) x -= grid;
      nextW = right - x;
    } else {
      let r = snap(bounds.x + nextW, grid);
      while (r - bounds.x < minW) r += grid;
      nextW = r - bounds.x;
    }
  }
  const scale = nextW / bounds.w;
  const anchorX = west ? bounds.x + bounds.w : bounds.x;
  const anchorY = north ? bounds.y + bounds.h : bounds.y;
  for (const { id, rect, options = {} } of items) {
    const x = anchorX + (rect.x - anchorX) * scale;
    const y = anchorY + (rect.y - anchorY) * scale;
    const w = rect.w * scale;
    let h: number;
    if (options.aspectRatio && Number.isFinite(options.aspectRatio) && options.aspectRatio > 0) {
      h = w / options.aspectRatio + (options.fixedHeight ?? 0);
    } else if (options.widthOnly) {
      h = rect.h;
    } else {
      h = rect.h * scale;
    }
    out.set(id, { x, y, w, h });
  }
  return out;
}
