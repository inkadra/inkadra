import { type ArrowElement, arrowGeometry } from '@inkadra/canvas-core';
import { expect, it } from 'vitest';
import { arrowInArea } from './viewport.ts';

const area = { x: 0, y: 0, w: 1000, h: 1000 };
const shown = (
  from: [number, number],
  to: [number, number],
  fields: Partial<Pick<ArrowElement, 'label' | 'path'>> = {},
) => {
  const arrow = {
    from: { x: from[0], y: from[1] },
    to: { x: to[0], y: to[1] },
    ...fields,
  } as ArrowElement;
  return arrowInArea(
    arrow,
    arrowGeometry(arrow, () => null),
    area,
  );
};

it('finds the arrows that show in an area: crossing it, bending or writing into it', () => {
  expect(shown([100, 100], [200, 200])).toBe(true);
  // Both ends outside, the line across.
  expect(shown([-500, 500], [1500, 500])).toBe(true);
  expect(shown([-500, 100], [-100, 900])).toBe(false);
  // One of the two ways of drawing it bends the curve into the area.
  const curved = { path: 'curved' } as const;
  expect(shown([-20, 100], [-20, 900], curved) || shown([-20, 900], [-20, 100], curved)).toBe(true);
  // A long label reaches in from an arrow outside.
  expect(shown([-100, 100], [-100, 200])).toBe(false);
  expect(shown([-100, 100], [-100, 200], { label: 'a long label of an arrow' })).toBe(true);
});
