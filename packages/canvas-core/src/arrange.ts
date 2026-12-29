// SPDX-License-Identifier: MPL-2.0
/**
 * Tidying a selection (#320): packing cards into rows or a mosaic of columns with an even gap.
 * Pure geometry; the canvas decides which cards take part and writes the result.
 */
import { boundsOf, containsRect, inflate, intersects, type Point, type Rect } from './geometry.ts';

export interface ArrangeItem extends Rect {
  /**
   * How the card's height follows a new width: `ratio` keeps the aspect of everything above
   * `fixed` (an image and its caption), `content` reflows like a note (its area is kept, as an
   * estimate until the card is measured again).
   */
  fit: 'ratio' | 'content';
  /** Height that does not scale with the width (an image's caption). */
  fixed?: number;
}

export interface TidyResult {
  /** New rect of each item, in the input order. */
  rects: Rect[];
  /** Indices of the items in each column (mosaic) or row (rows), top to bottom or left to right. */
  groups: number[][];
}

/** Gap sizes of the Arrange menu, in world units: the 8, 16 and 24 spacing tokens. */
export const TIDY_GAPS = { s: 8, m: 16, l: 24 } as const;
export type TidyGap = keyof typeof TIDY_GAPS;

const MIN_HEIGHT = 40;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

/** The height `item` takes at width `w`. */
export function heightAtWidth(item: ArrangeItem, w: number): number {
  if (item.w <= 0 || w <= 0) return item.h;
  if (item.fit === 'ratio') {
    const fixed = Math.min(item.fixed ?? 0, item.h);
    return fixed + ((item.h - fixed) * w) / item.w;
  }
  return Math.max(MIN_HEIGHT, (item.h * item.w) / w);
}

/** The width a ratio-locked `item` takes at height `h`; other cards keep their width. */
function widthAtHeight(item: ArrangeItem, h: number): number {
  const fixed = Math.min(item.fixed ?? 0, item.h);
  if (item.fit !== 'ratio' || item.h - fixed <= 0) return item.w;
  return (item.w * (h - fixed)) / (item.h - fixed);
}

/**
 * Indices in reading order: bands from top to bottom, left to right inside a band. A card joins
 * the band above when its top is above the middle of the band's first card.
 */
export function readingOrder(rects: Rect[]): number[] {
  const byTop = rects.map((r, i) => ({ r, i })).sort((a, b) => a.r.y - b.r.y || a.r.x - b.r.x);
  const out: number[] = [];
  let band: typeof byTop = [];
  let limit = Number.NEGATIVE_INFINITY;
  const flush = () => {
    out.push(...band.sort((a, b) => a.r.x - b.r.x).map(({ i }) => i));
    band = [];
  };
  for (const entry of byTop) {
    if (band.length > 0 && entry.r.y >= limit) flush();
    if (band.length === 0) limit = entry.r.y + entry.r.h / 2;
    band.push(entry);
  }
  flush();
  return out;
}

/** Columns of a mosaic of `n` cards: as many as rows, a little wider when they do not divide. */
export function mosaicColumns(n: number): number {
  return Math.max(1, Math.min(n, Math.ceil(Math.sqrt(n))));
}

/**
 * Top-left corners that lay out items of these sizes in a grid centred on `center`, in order,
 * row by row, with `mosaicColumns` columns. Sizes are kept: a column is as wide as its widest
 * item and a row as tall as its tallest.
 */
export function gridAround(
  sizes: ReadonlyArray<{ w: number; h: number }>,
  center: Point,
  gap: number,
): Point[] {
  const columns = mosaicColumns(sizes.length);
  const widths: number[] = [];
  const heights: number[] = [];
  sizes.forEach((s, i) => {
    const c = i % columns;
    const r = Math.floor(i / columns);
    widths[c] = Math.max(widths[c] ?? 0, s.w);
    heights[r] = Math.max(heights[r] ?? 0, s.h);
  });
  const starts = (list: number[], middle: number) => {
    const total = list.reduce((sum, v) => sum + v, 0) + gap * Math.max(0, list.length - 1);
    let at = middle - total / 2;
    return list.map((v) => {
      const start = at;
      at += v + gap;
      return start;
    });
  };
  const xs = starts(widths, center.x);
  const ys = starts(heights, center.y);
  return sizes.map((_, i) => ({
    x: Math.round(xs[i % columns] ?? center.x),
    y: Math.round(ys[Math.floor(i / columns)] ?? center.y),
  }));
}

/**
 * Packs the items into a mosaic (masonry) of `columns` columns of the same width, the median
 * width of the items, starting at the top-left of their bounds (or `origin`). Each card goes,
 * in reading order, to the shortest column; images keep their aspect ratio.
 */
export function tidyMosaic(
  items: ArrangeItem[],
  gap: number,
  { columns = mosaicColumns(items.length), origin }: { columns?: number; origin?: Point } = {},
): TidyResult {
  const start = origin ?? boundsOf(items);
  if (!start || items.length === 0) return { rects: [], groups: [] };
  const n = Math.max(1, Math.min(columns, items.length));
  const w = Math.round(median(items.map((i) => i.w)));
  const heights = new Array<number>(n).fill(0);
  const groups: number[][] = Array.from({ length: n }, () => []);
  const rects: Rect[] = items.map((i) => ({ x: i.x, y: i.y, w: i.w, h: i.h }));
  for (const index of readingOrder(items)) {
    const item = items[index];
    if (!item) continue;
    let column = 0;
    for (let c = 1; c < n; c++) if ((heights[c] ?? 0) < (heights[column] ?? 0)) column = c;
    const h = Math.round(heightAtWidth(item, w));
    rects[index] = {
      x: Math.round(start.x) + column * (w + gap),
      y: Math.round(start.y) + (heights[column] ?? 0),
      w,
      h,
    };
    heights[column] = (heights[column] ?? 0) + h + gap;
    groups[column]?.push(index);
  }
  return { rects, groups: groups.filter((g) => g.length > 0) };
}

/**
 * Packs the items into rows with an even gap: images are scaled to a common row height (the
 * median height of the items) keeping their aspect ratio, other cards keep their size. Rows wrap
 * at about the width that makes the block 4:3, starting at the top-left of the items' bounds.
 */
export function tidyRows(
  items: ArrangeItem[],
  gap: number,
  { origin }: { origin?: Point } = {},
): TidyResult {
  const start = origin ?? boundsOf(items);
  if (!start || items.length === 0) return { rects: [], groups: [] };
  const rowHeight = Math.round(median(items.map((i) => i.h)));
  const sized = items.map((i) =>
    i.fit === 'ratio'
      ? { w: Math.round(widthAtHeight(i, rowHeight)), h: rowHeight }
      : { w: Math.round(i.w), h: Math.round(i.h) },
  );
  const area = sized.reduce((sum, s) => sum + (s.w + gap) * (s.h + gap), 0);
  const limit = Math.max(...sized.map((s) => s.w), Math.sqrt((area * 4) / 3));
  const rects: Rect[] = items.map((i) => ({ x: i.x, y: i.y, w: i.w, h: i.h }));
  const groups: number[][] = [];
  let row: number[] = [];
  let x = 0;
  let y = Math.round(start.y);
  let tallest = 0;
  for (const index of readingOrder(items)) {
    const s = sized[index];
    if (!s) continue;
    // A card starts a new row when less than half of it would fit in this one.
    if (row.length > 0 && x + s.w / 2 > limit) {
      groups.push(row);
      y += tallest + gap;
      row = [];
      x = 0;
      tallest = 0;
    }
    rects[index] = { x: Math.round(start.x) + x, y, w: s.w, h: s.h };
    row.push(index);
    x += s.w + gap;
    tallest = Math.max(tallest, s.h);
  }
  if (row.length > 0) groups.push(row);
  return { rects, groups };
}

/**
 * Tops of the cards of each column stacked with `gap` from `top`, once their real heights are
 * known (a note reflows after the mosaic changed its width). Indices outside the groups keep NaN.
 */
export function stackColumns(
  groups: number[][],
  heights: readonly number[],
  top: number,
  gap: number,
): number[] {
  const out = heights.map(() => Number.NaN);
  for (const group of groups) {
    let y = top;
    for (const index of group) {
      out[index] = y;
      y += Math.round(heights[index] ?? 0) + gap;
    }
  }
  return out;
}

const SPOT_GAP = 12;
const SPOT_STEP = 32;
const SPOT_RINGS = 40;
const SPOT_CELL = 256;

interface SpotGrid {
  window: Rect;
  cells: Map<string, Rect[]>;
}

function spotCellRange(from: number, to: number, min: number, max: number): [number, number] {
  return [Math.floor(Math.max(from, min) / SPOT_CELL), Math.floor(Math.min(to, max) / SPOT_CELL)];
}

function addToSpotGrid(grid: SpotGrid, rect: Rect): void {
  const box = inflate(rect, SPOT_GAP);
  if (!intersects(box, grid.window)) return;
  const [x0, x1] = spotCellRange(
    box.x,
    box.x + box.w,
    grid.window.x,
    grid.window.x + grid.window.w,
  );
  const [y0, y1] = spotCellRange(
    box.y,
    box.y + box.h,
    grid.window.y,
    grid.window.y + grid.window.h,
  );
  for (let cx = x0; cx <= x1; cx++)
    for (let cy = y0; cy <= y1; cy++) {
      const key = `${cx},${cy}`;
      const list = grid.cells.get(key);
      if (list) list.push(box);
      else grid.cells.set(key, [box]);
    }
}

function buildSpotGrid(
  start: Point,
  maxSize: { w: number; h: number },
  taken: readonly Rect[],
): SpotGrid {
  // Only the cards the search can reach, in cells of the board: each spot is checked against the
  // few cards around it, not all of a board of thousands (20 files took seconds before).
  const reach = (SPOT_RINGS + 1) * SPOT_STEP + SPOT_GAP;
  const grid: SpotGrid = {
    window: {
      x: start.x - reach,
      y: start.y - reach,
      w: maxSize.w + 2 * reach,
      h: maxSize.h + 2 * reach,
    },
    cells: new Map(),
  };
  // A card goes in the cells it covers inside the window only (every spot searched lies there):
  // a valid card can be a million units wide, and must not fill a million cells.
  for (const r of taken) addToSpotGrid(grid, r);
  return grid;
}

function findSpotInGrid(
  start: Point,
  size: { w: number; h: number },
  grid: SpotGrid,
  area?: Rect,
): Point {
  const free = (p: Point) => {
    const box = { ...p, ...size };
    for (
      let cx = Math.floor(box.x / SPOT_CELL);
      cx <= Math.floor((box.x + box.w) / SPOT_CELL);
      cx++
    )
      for (
        let cy = Math.floor(box.y / SPOT_CELL);
        cy <= Math.floor((box.y + box.h) / SPOT_CELL);
        cy++
      )
        if (grid.cells.get(`${cx},${cy}`)?.some((r) => intersects(r, box))) return false;
    return true;
  };
  const search = (inside: (p: Point) => boolean): Point | undefined => {
    for (let i = 0; i < 12; i++) {
      const at = { x: start.x + i * SPOT_STEP, y: start.y + i * SPOT_STEP };
      if (inside(at) && free(at)) return at;
    }
    for (let ring = 1; ring <= SPOT_RINGS; ring++) {
      let best: Point | undefined;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (let i = -ring; i <= ring; i++) {
        for (const [dx, dy] of [
          [i, -ring],
          [i, ring],
          [-ring, i],
          [ring, i],
        ] as const) {
          const at = { x: start.x + dx * SPOT_STEP, y: start.y + dy * SPOT_STEP };
          const distance = dx * dx + dy * dy;
          if (distance < bestDistance && inside(at) && free(at)) {
            best = at;
            bestDistance = distance;
          }
        }
      }
      if (best) return best;
    }
    return undefined;
  };
  return (
    (area && search((p) => containsRect(area, { ...p, ...size }))) ?? search(() => true) ?? start
  );
}

/**
 * Where a new card of `size` goes so that it lands on none of the `taken` rects, kept 12 apart:
 * `start` when it is free, else down and to the right as cards cascade, else the nearest free spot
 * in growing rings of 32. With an `area` (the part of the board on screen), a spot inside it wins
 * over a nearer one outside. `start` when nothing within 40 rings is free.
 */
export function freeSpot(
  start: Point,
  size: { w: number; h: number },
  taken: readonly Rect[],
  area?: Rect,
): Point {
  return findSpotInGrid(start, size, buildSpotGrid(start, size, taken), area);
}

/** `freeSpot` for several new cards at once: each also stays clear of the ones before it. */
export function freeSpots(
  start: Point,
  sizes: ReadonlyArray<{ w: number; h: number }>,
  taken: readonly Rect[],
  area?: Rect,
): Point[] {
  if (sizes.length === 0) return [];
  let maxW = 0;
  let maxH = 0;
  for (const s of sizes) {
    if (s.w > maxW) maxW = s.w;
    if (s.h > maxH) maxH = s.h;
  }
  const grid = buildSpotGrid(start, { w: maxW, h: maxH }, taken);
  return sizes.map((size) => {
    const at = findSpotInGrid(start, size, grid, area);
    addToSpotGrid(grid, { ...at, ...size });
    return at;
  });
}

/**
 * A spot planned for a new card, checked again when the card is made (an upload ends later): it
 * stays unless a card that was not on the board when it was planned (`before`: their ids) now
 * covers it, from another upload or a collaborator; then the nearest free spot from there.
 * It checks the board as this client has it: two people whose uploads end before their changes
 * reach each other can still pick the same spot.
 */
export function claimSpot(
  planned: Point,
  size: { w: number; h: number },
  cards: ReadonlyArray<Rect & { id: string }>,
  before: ReadonlySet<string>,
  area?: Rect,
): Point {
  const box = { ...planned, ...size };
  if (!cards.some((card) => !before.has(card.id) && intersects(card, box))) return planned;
  return freeSpot(planned, size, cards, area);
}
