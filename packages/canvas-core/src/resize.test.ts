// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { boundsOf } from './geometry.ts';
import {
  type GroupResizeItem,
  minCardSize,
  minGroupScale,
  type ResizeCorner,
  resizeFromCorner,
  resizeGroup,
} from './resize.ts';
import { snapResize } from './snap.ts';

const rect = { x: 100, y: 200, w: 240, h: 180 };
const corners: ResizeCorner[] = ['nw', 'ne', 'sw', 'se'];

function opposite(r: typeof rect, corner: ResizeCorner) {
  return {
    x: corner.endsWith('w') ? r.x + r.w : r.x,
    y: corner.startsWith('n') ? r.y + r.h : r.y,
  };
}

describe('corner resize', () => {
  for (const corner of corners) {
    it(`resizes both axes from ${corner} and keeps the opposite corner fixed`, () => {
      const delta = {
        x: corner.endsWith('w') ? -60 : 60,
        y: corner.startsWith('n') ? -30 : 30,
      };
      const next = resizeFromCorner(rect, corner, delta);
      expect(next.w).toBe(300);
      expect(next.h).toBe(210);
      expect(opposite(next, corner)).toEqual(opposite(rect, corner));
    });

    it(`clamps ${corner} at minimum size without flipping or moving the anchor`, () => {
      const next = resizeFromCorner(rect, corner, {
        x: corner.endsWith('w') ? 1000 : -1000,
        y: corner.startsWith('n') ? 1000 : -1000,
      });
      expect(next.w).toBe(80);
      expect(next.h).toBe(40);
      expect(opposite(next, corner)).toEqual(opposite(rect, corner));
    });

    it(`preserves image ratio and caption height when dragging ${corner}`, () => {
      const image = { ...rect, h: 210 };
      const next = resizeFromCorner(
        image,
        corner,
        {
          x: corner.endsWith('w') ? -80 : 80,
          y: corner.startsWith('n') ? -60 : 60,
        },
        { aspectRatio: 4 / 3, fixedHeight: 30 },
      );
      expect(next.w).toBeCloseTo(320);
      expect(next.h).toBeCloseTo(270);
      expect(next.w / (next.h - 30)).toBeCloseTo(4 / 3);
      expect(opposite(next, corner)).toEqual(opposite(image, corner));
    });
  }

  it('responds to either pointer axis for constrained images', () => {
    const options = { aspectRatio: 4 / 3 };
    expect(resizeFromCorner(rect, 'se', { x: 60, y: 0 }, options).w).toBeGreaterThan(rect.w);
    expect(resizeFromCorner(rect, 'se', { x: 0, y: 60 }, options).h).toBeGreaterThan(rect.h);
  });

  it('preserves ratio and minimum content height even past the anchor', () => {
    const next = resizeFromCorner(
      rect,
      'nw',
      { x: 1000, y: 1000 },
      { aspectRatio: 4, fixedHeight: 20 },
    );
    expect(next.w).toBe(160);
    expect(next.h).toBe(60);
    expect(opposite(next, 'nw')).toEqual(opposite(rect, 'nw'));
  });

  it('does not accumulate drift across repeated pointer moves', () => {
    const options = { aspectRatio: 1.5, fixedHeight: 20 };
    const start = { ...rect, h: 180 };
    const next = resizeFromCorner(start, 'nw', { x: -37.25, y: 18.75 }, options);
    expect(next.x + next.w).toBeCloseTo(start.x + start.w);
    expect(next.y + next.h).toBeCloseTo(start.y + start.h);
    expect(resizeFromCorner(start, 'nw', { x: 0, y: 0 }, options)).toEqual(start);
  });
});

it.each(['nw', 'ne', 'sw', 'se'] as const)(
  'keeps a width-only card top fixed from %s',
  (corner) => {
    const rect = { x: 20, y: 30, w: 320, h: 180 };
    const next = resizeFromCorner(rect, corner, { x: 50, y: -200 }, { widthOnly: true });
    expect(next.y).toBe(30);
    expect(next.h).toBe(180);
    expect(next.w).toBe(corner.endsWith('w') ? 270 : 370);
    expect(next.x + next.w).toBe(corner.endsWith('w') ? 340 : 390);
  },
);

it('keeps a card at the minimum width it asks for', () => {
  const card = { x: 100, y: 0, w: 240, h: 70 };
  const options = { widthOnly: true, minWidth: 160 };
  expect(resizeFromCorner(card, 'se', { x: -200, y: 500 }, options)).toEqual({
    x: 100,
    y: 0,
    w: 160,
    h: 70,
  });
  expect(snapResize({ ...card, w: 100 }, 'se', 20, options).w).toBe(160);
  expect(snapResize({ ...card, w: 100 }, 'sw', 20, options).w).toBeGreaterThanOrEqual(160);
});

describe('minimum size by card type (#27)', () => {
  it('keeps names readable: 160 wide except pictures and colours', () => {
    expect(minCardSize('image').w).toBe(80);
    expect(minCardSize('color').w).toBe(80);
    for (const type of ['file', 'note', 'link', 'column', 'board', 'map', 'plan'] as const)
      expect(minCardSize(type).w).toBe(160);
  });

  it('keeps the header and a row of a table', () => {
    const table = minCardSize('table');
    const options = { minWidth: table.w, minHeight: table.h };
    expect(resizeFromCorner(rect, 'se', { x: -1000, y: -1000 }, options)).toEqual({
      ...rect,
      w: 160,
      h: 64,
    });
    const snapped = snapResize({ x: 0, y: 0, w: 161, h: 65 }, 'nw', 22, options);
    expect(snapped.w).toBeGreaterThanOrEqual(160);
    expect(snapped.h).toBeGreaterThanOrEqual(64);
  });

  it('holds the minimum width on ratio-locked cards', () => {
    const next = resizeFromCorner(
      rect,
      'se',
      { x: -1000, y: -1000 },
      { aspectRatio: 4 / 3, fixedHeight: 60, minWidth: 160 },
    );
    expect(next.w).toBe(160);
    expect(next.h).toBe(180);
  });
});

describe('group resize', () => {
  const grid: GroupResizeItem[] = [
    { id: 'a', rect: { x: 100, y: 100, w: 200, h: 120 }, options: { aspectRatio: 5 / 3 } },
    { id: 'b', rect: { x: 320, y: 100, w: 200, h: 120 }, options: { aspectRatio: 5 / 3 } },
    { id: 'c', rect: { x: 100, y: 240, w: 200, h: 120 }, options: { aspectRatio: 5 / 3 } },
    { id: 'd', rect: { x: 320, y: 240, w: 200, h: 120 }, options: { aspectRatio: 5 / 3 } },
  ];
  const groupBounds = boundsOf(grid.map((item) => item.rect))!;

  for (const corner of corners) {
    it(`scales every card and gap uniformly from ${corner} keeping the opposite corner fixed`, () => {
      const delta = {
        x: corner.endsWith('w') ? -210 : 210,
        y: corner.startsWith('n') ? -130 : 130,
      };
      const out = resizeGroup(groupBounds, grid, corner, delta);
      const nextBounds = boundsOf([...out.values()])!;
      expect(nextBounds.w).toBeCloseTo(groupBounds.w * 1.5);
      expect(nextBounds.h).toBeCloseTo(groupBounds.h * 1.5);
      expect(opposite(nextBounds, corner).x).toBeCloseTo(opposite(groupBounds, corner).x);
      expect(opposite(nextBounds, corner).y).toBeCloseTo(opposite(groupBounds, corner).y);
      const a = out.get('a')!;
      const b = out.get('b')!;
      expect(a.w).toBeCloseTo(300);
      expect(a.h).toBeCloseTo(180);
      // The 20px gap between a and b scales by 1.5x to 30px.
      expect(b.x - (a.x + a.w)).toBeCloseTo(30);
    });

    it(`stops shrinking from ${corner} when the tightest card hits its minimum`, () => {
      const mixed: GroupResizeItem[] = [
        {
          id: 'img',
          rect: { x: 0, y: 0, w: 200, h: 120 },
          options: { minWidth: 80, aspectRatio: 5 / 3 },
        },
        {
          id: 'note',
          rect: { x: 220, y: 0, w: 240, h: 120 },
          options: { minWidth: 160, minHeight: 40 },
        },
      ];
      const b = boundsOf(mixed.map((item) => item.rect))!;
      const out = resizeGroup(b, mixed, corner, {
        x: corner.endsWith('w') ? 2000 : -2000,
        y: corner.startsWith('n') ? 2000 : -2000,
      });
      expect(out.get('note')!.w).toBeCloseTo(160);
      expect(out.get('img')!.w).toBeCloseTo(200 * (160 / 240));
      const nextB = boundsOf([...out.values()])!;
      expect(opposite(nextB, corner).x).toBeCloseTo(opposite(b, corner).x);
      expect(opposite(nextB, corner).y).toBeCloseTo(opposite(b, corner).y);
    });
  }

  it('preserves caption fixedHeight and widthOnly height while scaling positions', () => {
    const items: GroupResizeItem[] = [
      {
        id: 'captioned',
        rect: { x: 0, y: 0, w: 200, h: 230 },
        options: { aspectRatio: 1, fixedHeight: 30, minWidth: 80 },
      },
      {
        id: 'link',
        rect: { x: 0, y: 250, w: 200, h: 70 },
        options: { widthOnly: true, minWidth: 160 },
      },
    ];
    const b = boundsOf(items.map((item) => item.rect))!;
    const out = resizeGroup(b, items, 'se', { x: 200, y: 320 });
    expect(out.get('captioned')!.w).toBeCloseTo(400);
    expect(out.get('captioned')!.h).toBeCloseTo(430);
    expect(out.get('link')!.w).toBeCloseTo(400);
    expect(out.get('link')!.h).toBe(70);
    expect(out.get('link')!.y).toBeCloseTo(500);
  });

  it('snaps the dragged group edge to the grid while keeping minimum size', () => {
    const out = resizeGroup(groupBounds, grid, 'se', { x: 33, y: 20 }, { grid: 20 });
    const nextBounds = boundsOf([...out.values()])!;
    expect((nextBounds.x + nextBounds.w) % 20).toBeCloseTo(0);
    const clamped = resizeGroup(groupBounds, grid, 'nw', { x: 2000, y: 2000 }, { grid: 20 });
    expect(clamped.get('a')!.w).toBeGreaterThanOrEqual(80);
  });

  it('never jumps larger when a card is already narrower than its minimum', () => {
    const items: GroupResizeItem[] = [
      { id: 'narrow', rect: { x: 0, y: 0, w: 120, h: 80 }, options: { minWidth: 160 } },
      { id: 'normal', rect: { x: 140, y: 0, w: 240, h: 80 }, options: { minWidth: 160 } },
    ];
    expect(minGroupScale(items)).toBe(1);
    const b = boundsOf(items.map((item) => item.rect))!;
    const out = resizeGroup(b, items, 'se', { x: 0, y: 0 });
    expect(out.get('narrow')).toEqual(items[0]!.rect);
    expect(out.get('normal')).toEqual(items[1]!.rect);
  });
});
