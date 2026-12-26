// @vitest-environment happy-dom
import { intersects, type Rect } from '@inkadra/canvas-core';
import { afterEach, expect, it, vi } from 'vitest';
import { cardHeights, groupSpots, NEW_HEIGHT } from './upload-spots.ts';

afterEach(() => vi.unstubAllGlobals());

const screen: Rect = { x: 0, y: 0, w: 1400, h: 1400 };
const heights = [160, 432, 133, 514, 240, 430];
const asIs = <T>(p: T) => p;
const cardsAt = (spots: Array<{ x: number; y: number }>) =>
  spots.map((p, i) => ({ ...p, w: 240, h: heights[i] ?? 0 }));

it('stacks files added together in columns, left to right, by their own heights', () => {
  const spots = groupSpots({ x: 100, y: 100 }, heights, [], screen, asIs);
  expect(spots).toEqual([
    { x: 100, y: 100 },
    { x: 356, y: 100 },
    { x: 612, y: 100 },
    { x: 100, y: 276 },
    { x: 356, y: 548 },
    { x: 612, y: 249 },
  ]);
});

it('brings the columns into view, and leaves them where they were dropped', () => {
  const at = { x: 700, y: 500 };
  expect(groupSpots(at, heights, [], undefined, asIs)[0]).toEqual(at);
  // 752 × 690: too wide from there, though the screen has the room.
  const [first] = groupSpots(at, heights, [], screen, asIs);
  expect(first?.x).toBeLessThanOrEqual(1400 - 752);
  expect(first?.y).toBeLessThanOrEqual(1400 - 690);
  // Taller and wider than a phone's screen: from its top left corner.
  const phone = groupSpots({ x: 60, y: 300 }, heights, [], { x: 0, y: 0, w: 358, h: 660 }, asIs)[0];
  expect(phone?.x).toBeGreaterThanOrEqual(0);
  expect(phone?.x).toBeLessThanOrEqual(32);
  expect(phone?.y).toBeGreaterThanOrEqual(0);
  expect(phone?.y).toBeLessThanOrEqual(32);
});

it('keeps the columns together next to the cards of the board', () => {
  const taken = [{ x: 500, y: 500, w: 240, h: 240 }];
  const spots = groupSpots({ x: 100, y: 100 }, heights, taken, screen, asIs);
  expect([...new Set(spots.map((p) => p.x - (spots[0]?.x ?? 0)))]).toEqual([0, 256, 512]);
  for (const card of cardsAt(spots)) expect(intersects(card, taken[0] as Rect)).toBe(false);
});

it('gives each file its own spot when a crowded board has no room for them together', () => {
  // Holes of 300 × 560 between the cards: room for one card, never for the columns.
  const taken: Rect[] = [];
  for (let x = -4000; x < 4000; x += 400) taken.push({ x, y: -4000, w: 100, h: 8000 });
  const cards = cardsAt(groupSpots({ x: 120, y: 100 }, heights, taken, screen, asIs));
  for (const [i, card] of cards.entries())
    for (const other of [...taken, ...cards.slice(i + 1)])
      expect(intersects(card, other)).toBe(false);
});

it('reads the size of pictures only, never of design files and camera RAW', async () => {
  const read = vi.fn();
  class Picture {
    naturalWidth = 0;
    naturalHeight = 0;
    onload = () => {};
    set src(url: string) {
      read(url);
      this.naturalWidth = 400;
      this.naturalHeight = 800;
      this.onload();
    }
  }
  vi.stubGlobal('Image', Picture);
  const file = (name: string, type: string) => new File(['x'], name, { type });
  expect(
    await cardHeights([
      file('a.jpg', 'image/jpeg'),
      file('poster.psd', 'image/vnd.adobe.photoshop'),
      file('shot.cr2', 'image/x-canon-cr2'),
      file('notes.pdf', 'application/pdf'),
    ]),
  ).toEqual([480, NEW_HEIGHT, NEW_HEIGHT, NEW_HEIGHT]);
  expect(read).toHaveBeenCalledTimes(1);
});
