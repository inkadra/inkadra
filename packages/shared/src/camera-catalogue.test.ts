// SPDX-License-Identifier: MPL-2.0
import { expect, it } from 'vitest';
import { CAMERAS, LENS_SERIES } from './camera-catalogue.ts';
import { CameraChoice } from './viewfinder.ts';

/** The manufacturers' own sites: a shop or an encyclopedia is never a source. */
const MAKERS =
  /^https:\/\/(www\.arri\.com|docs\.red\.com|www\.blackmagicdesign\.com|www\.sigma-global\.com)\//;

it('gives every camera and lens series a source and an id of its own', () => {
  const entries = [...CAMERAS, ...LENS_SERIES];
  for (const entry of entries) expect(entry.source, entry.id).toMatch(MAKERS);
  expect(new Set(entries.map((entry) => entry.id)).size).toBe(entries.length);
});
it('lists recording areas a package accepts, the widest first', () => {
  for (const { id, name, modes } of CAMERAS) {
    expect(new Set(modes.map((mode) => mode.name)).size, id).toBe(modes.length);
    for (const mode of modes) {
      expect(CameraChoice.safeParse({ id, name, mode }).success, `${id} ${mode.name}`).toBe(true);
      expect(mode.width, `${id} ${mode.name}`).toBeLessThanOrEqual(modes[0]?.width ?? 0);
    }
  }
});
/** Catches a slip in copying: a mode named after a shape has that shape, desqueezed or not. */
it('has sizes of the shape their mode is named after', () => {
  for (const { id, modes } of CAMERAS)
    for (const mode of modes) {
      const named = /(\d+(?:\.\d+)?):(\d+)/.exec(mode.name);
      // ARRI's "4:3 Cropped" is the 6:5 middle of its 4:3 area.
      if (!named || mode.name.endsWith('Cropped')) continue;
      const shape = Number(named[1]) / Number(named[2]);
      // Makers round names: 17:9 is 1.90, ARRI's 3:2 up to 1.56.
      expect(Math.abs(mode.width / mode.height / shape - 1), `${id} ${mode.name}`).toBeLessThan(
        0.05,
      );
    }
});
it('lists focal lengths in order, once each', () => {
  for (const { id, focals } of LENS_SERIES)
    expect(focals, id).toEqual([...new Set(focals)].sort((a, b) => a - b));
});
