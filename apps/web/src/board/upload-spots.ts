// SPDX-License-Identifier: AGPL-3.0-only
import {
  DEFAULT_WIDTH,
  freeSpot,
  freeSpots,
  intersects,
  mosaicColumns,
  type Point,
  type Rect,
  stackColumns,
  TIDY_GAPS,
} from '@inkadra/canvas-core';
import { isPicture } from './file-kinds.ts';

/** Room kept for a new card while its height is unknown: a link, an image or a map end up so tall. */
export const NEW_HEIGHT = 240;

/**
 * How tall the new cards of `files` will be: a picture as its card shows it once ready, any other
 * file NEW_HEIGHT. One at a time: many large pictures must not all be in memory.
 * shortcut: a video, or a picture this browser cannot read (HEIC outside Safari), counts as
 * NEW_HEIGHT too, so a tall one may still reach the card under it; read its size from the server
 * before placing it if that shows.
 */
export async function cardHeights(files: readonly File[]): Promise<number[]> {
  const heights: number[] = [];
  for (const file of files) {
    const img = new Image();
    if (isPicture(file)) {
      const url = URL.createObjectURL(file);
      await new Promise((done) => {
        img.onload = done;
        img.onerror = done;
        img.src = url;
      });
      URL.revokeObjectURL(url);
    }
    heights.push(
      img.naturalWidth > 0
        ? (DEFAULT_WIDTH.image * img.naturalHeight) / img.naturalWidth
        : NEW_HEIGHT,
    );
  }
  return heights;
}

/**
 * Where several files added together go: in columns, left to right, each card under the one above
 * it, as one block at the free spot nearest to `start` (`freeSpot`), inside `area` when given: a
 * block larger than it starts at its top or left edge. Without room for the block on a crowded
 * board, each card takes its own free spot.
 */
export function groupSpots(
  start: Point,
  heights: readonly number[],
  taken: readonly Rect[],
  area: Rect | undefined,
  place: (p: Point) => Point,
): Point[] {
  const w = DEFAULT_WIDTH.image;
  const columns = mosaicColumns(heights.length);
  const groups = Array.from({ length: columns }, (_, c) =>
    heights.map((_, i) => i).filter((i) => i % columns === c),
  );
  const tops = stackColumns(groups, heights, 0, TIDY_GAPS.m);
  const top = (i: number) => tops[i] ?? 0;
  const size = {
    w: columns * (w + TIDY_GAPS.m) - TIDY_GAPS.m,
    h: Math.max(...heights.map((h, i) => top(i) + h)),
  };
  // One step of the search (32) more than the block, so that some spot of it always fits.
  const room = area && {
    ...area,
    w: Math.max(area.w, size.w + 32),
    h: Math.max(area.h, size.h + 32),
  };
  const at = freeSpot(start, size, taken, room);
  if (taken.some((r) => intersects(r, { ...at, ...size }))) {
    const sizes = heights.map((h) => ({ w, h }));
    return freeSpots(start, sizes, taken, area).map(place);
  }
  const origin = place(at);
  return heights.map((_, i) => ({
    x: origin.x + (i % columns) * (w + TIDY_GAPS.m),
    y: origin.y + top(i),
  }));
}
