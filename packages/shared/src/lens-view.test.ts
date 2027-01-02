// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import {
  fullFrameFocal,
  phoneFieldOfView,
  sharedFieldOfView,
  usedSensor,
  viewAngles,
} from './lens-view.ts';

const fullFrame = { width: 36, height: 24 };
const openGate = { width: 27.99, height: 19.22 };

describe('angle of view', () => {
  it('matches the known angles of a 50 mm lens on full frame', () => {
    const view = viewAngles({ sensor: fullFrame, focal: 50 });
    expect(view.horizontal).toBeCloseTo(39.6, 1);
    expect(view.vertical).toBeCloseTo(26.99, 1);
    expect(view.diagonal).toBeCloseTo(46.79, 1);
  });
  it('sees twice the width, and the same height, through a 2x anamorphic lens', () => {
    const sensor = { width: 20.22, height: 16.95 };
    const view = viewAngles({ sensor, focal: 50, squeeze: 2 });
    expect(view.horizontal).toBeCloseTo(
      viewAngles({ sensor: { width: 40.44, height: 16.95 }, focal: 50 }).horizontal,
    );
    expect(view.vertical).toBeCloseTo(viewAngles({ sensor, focal: 50 }).vertical);
  });
  it('treats a focal reducer as a shorter lens', () => {
    expect(viewAngles({ sensor: openGate, focal: 50, reducer: 0.71 })).toEqual(
      viewAngles({ sensor: openGate, focal: 35.5 }),
    );
  });
  it('crops to the frame line, by height or by width', () => {
    const wide = usedSensor({ sensor: openGate, frameLine: 2.39 });
    expect(wide.width).toBe(27.99);
    expect(wide.height).toBeCloseTo(11.711, 3);
    const tall = usedSensor({ sensor: openGate, frameLine: 1 });
    expect(tall).toEqual({ width: 19.22, height: 19.22 });
    expect(usedSensor({ sensor: openGate, frameLine: null })).toEqual(openGate);
  });
  it('draws the frame line on the desqueezed picture', () => {
    // 2.39 out of a 2x 6:5 area of 20.22 × 16.95: a sliver of the height is cropped.
    const used = usedSensor({
      sensor: { width: 20.22, height: 16.95 },
      squeeze: 2,
      frameLine: 2.39,
    });
    expect(used.width).toBe(20.22);
    expect(used.height).toBeCloseTo(16.921, 3);
    const square = usedSensor({ sensor: { width: 20, height: 16 }, squeeze: 2, frameLine: 2 });
    expect(square).toEqual({ width: 16, height: 16 });
  });
});

describe('full-frame equivalent', () => {
  it('is the lens that sees the same width on 36 mm', () => {
    expect(fullFrameFocal({ sensor: fullFrame, focal: 50 })).toBe(50);
    const setup = { sensor: openGate, focal: 32, squeeze: 1.5, reducer: 0.8, frameLine: 1.85 };
    const same = viewAngles({ sensor: fullFrame, focal: fullFrameFocal(setup) });
    expect(same.horizontal).toBeCloseTo(viewAngles(setup).horizontal);
  });
});

describe('the angle of a phone camera', () => {
  it('prefers the own check, then others within 5%, then the phone', () => {
    expect(phoneFieldOfView(70, 80, 71)).toEqual({ fieldOfView: 80, from: 'own' });
    expect(phoneFieldOfView(70, null, 73.5)).toEqual({ fieldOfView: 73.5, from: 'shared' });
    expect(phoneFieldOfView(70, null, 73.6)).toEqual({ fieldOfView: 70, from: 'stated' });
    expect(phoneFieldOfView(70, null, null)).toEqual({ fieldOfView: 70, from: 'stated' });
  });
  it('offers the median of three people or more who agree within 2%', () => {
    expect(sharedFieldOfView([])).toBeNull();
    expect(sharedFieldOfView([70, 70])).toBeNull();
    expect(sharedFieldOfView([71, 70, 70.2])).toBe(70.2);
    expect(sharedFieldOfView([71, 70, 70.2, 70.4])).toBeCloseTo(70.3);
    // One bad measure is enough to offer nothing.
    expect(sharedFieldOfView([65, 70, 70.2, 70.4])).toBeNull();
  });
});
