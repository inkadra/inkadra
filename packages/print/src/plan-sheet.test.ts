// SPDX-License-Identifier: MPL-2.0
import type { PlanElement, Words } from '@inkadra/canvas-core';
import { expect, it } from 'vitest';
import type { Op } from './ops.ts';
import type { Palette } from './plan-ops.ts';
import { PLAN_SHEET_INCLUDE, type PlanSheetInput, planSheetPages } from './plan-sheet.ts';

type Text = Extract<Op, { kind: 'text' }>;
const measure = (text: string, size: number) => [...text].length * size * 0.5;
const t = ((key: string, o?: Record<string, unknown>) =>
  [key.split('.').at(-1), ...Object.values(o ?? {})].join(' ')) as unknown as Words;
const colors = new Proxy({}, { get: () => '#808080' }) as Palette;
const RIGHT = 841.89 - 24;

const planWith = (icons: object[], circuits: object[] = []) =>
  ({
    id: 'planAAAAAAAAA',
    type: 'plan',
    x: 0,
    y: 0,
    w: 400,
    z: 'a0',
    parent: null,
    createdBy: null,
    createdAt: 1,
    scale: 100,
    circuits,
    icons,
  }) as unknown as PlanElement;
const actor = (i: number, label: string, note?: string) => ({
  id: `actor${i}`,
  kind: 'actor',
  color: '#F79B54',
  x: 500,
  y: 500,
  label,
  note,
});
const lamp = (i: number) => ({
  id: `lamp${i}`,
  kind: 'fresnel',
  color: '#EDD963',
  x: 900,
  y: 900,
  label: `Lamp ${i}`,
  watts: 1000,
  circuit: `c${i}`,
});

/** The texts of the page itself, without those of the drawing. */
function sheet(plan: PlanElement, extra: Partial<PlanSheetInput> = {}, name = 'S', shots = ['1A']) {
  const [page] = planSheetPages(
    {
      setups: [{ plan, name, shots }],
      scene: '',
      place: '',
      area: null,
      include: PLAN_SHEET_INCLUDE,
      t,
      locale: 'en',
      ...extra,
    },
    { measure, colors, language: 'en', cards: undefined } as unknown as Parameters<
      typeof planSheetPages
    >[1],
  );
  return (page?.ops ?? []).filter((op): op is Text => op.kind === 'text');
}
const end = (op: Text | undefined) => (op ? op.x + measure(op.text, op.size) : Number.NaN);

it('keeps the title clear of the shots, and the place clear of the page number', () => {
  const shots = Array.from({ length: 20 }, (_, i) => `12A-${i}`);
  const texts = sheet(
    planWith([]),
    { scene: 'Abandoned train station '.repeat(5), place: 'North platform '.repeat(20) },
    'Setup 2B · Steadicam wide push-in along the wet railway tracks',
    shots,
  );
  const find = (start: string) => texts.find((op) => op.text.startsWith(start));
  const left = find('12A-0')?.x ?? 0;
  expect(left).toBeGreaterThan(24);
  expect(end(find('Setup 2B'))).toBeLessThan(left);
  expect(end(find('NAME'))).toBeLessThan(left);
  expect(end(find('North'))).toBeLessThan(find('foot')?.x ?? 0);
  // With a short title the same shots have room, and none is cut.
  const short = sheet(planWith([]), {}, 'Setup 1', shots.slice(0, 12));
  expect(short.map((op) => op.text)).toContain(shots.slice(0, 12).join(', '));
});

it('cuts a long cast name at the margin and counts the names left out', () => {
  const long = 'Professor Massimiliano Alessandro Giovannini '.repeat(2);
  for (const op of sheet(planWith([actor(0, long)])))
    expect(end(op)).toBeLessThanOrEqual(RIGHT + 0.01);
  const many = Array.from({ length: 60 }, (_, i) => actor(i, `${i} ${long}`));
  const texts = sheet(planWith(many)).map((op) => op.text);
  const drawn = texts.filter((text) => /^\d+ Prof/.test(text)).length;
  expect(texts).toContain(`more ${60 - drawn}`);
});

it('counts the power rows left out, and leaves none out when they all fit', () => {
  const include = { ...PLAN_SHEET_INCLUDE, legend: false, kit: false };
  for (const n of [5, 27, 28, 29, 30, 31, 45]) {
    const plan = planWith(
      Array.from({ length: n }, (_, i) => lamp(i)),
      Array.from({ length: n }, (_, i) => ({ id: `c${i}`, name: `C${i}`, amps: 16 })),
    );
    const texts = sheet(plan, { include }).map((op) => op.text);
    const drawn = texts.filter((text) => /Lamp \d/.test(text)).length;
    const more = texts.filter((text) => text.startsWith('more '));
    expect(more).toEqual(drawn < n ? [`more ${n - drawn}`] : []);
    if (n <= 29) expect(drawn).toBe(n);
  }
});

it('draws the last light rather than "1 more" where the row fits', () => {
  const include = { ...PLAN_SHEET_INCLUDE, kit: false, power: false };
  for (let n = 25; n <= 45; n++) {
    const plan = planWith(Array.from({ length: n }, (_, i) => lamp(i)));
    const texts = sheet(plan, { include }).map((op) => op.text);
    const drawn = texts.filter((text) => /^Lamp \d/.test(text)).length;
    const more = texts.filter((text) => text.startsWith('more '));
    expect(more).toEqual(drawn < n ? [`more ${n - drawn}`] : []);
    expect(more).not.toContain('more 1');
  }
});

it('never leaves the heading of the notes alone at the foot of the column', () => {
  for (let n = 1; n < 40; n++) {
    const icons = Array.from({ length: n }, (_, i) =>
      actor(i, `Name number ${i} that takes a whole line of it`, i ? undefined : 'waits here'),
    );
    const texts = sheet(planWith(icons)).map((op) => op.text);
    const at = texts.indexOf('NOTES');
    if (at >= 0) expect(texts[at + 1]).toMatch(/^Name number 0/);
  }
});
