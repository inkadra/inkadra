// SPDX-License-Identifier: MPL-2.0

/** What a lens sees on a camera (decision 0158): angles in degrees, sizes in millimetres. */
export interface Size {
  width: number;
  height: number;
}
export interface LensSetup {
  /** The recorded area of the sensor (`CameraMode`). */
  sensor: Size;
  /** As written on the lens; for an anamorphic one, its focal length across the height. */
  focal: number;
  /** 1 for a spherical lens, 2 for a 2x anamorphic one. */
  squeeze?: number;
  /** 0.71 for a 0.71x focal reducer, 1 without one. */
  reducer?: number;
  /** Width over height of the finished picture, e.g. 2.39; null for the whole recorded area. */
  frameLine?: number | null;
}
export interface ViewAngles {
  horizontal: number;
  vertical: number;
  diagonal: number;
}

const FULL_FRAME_WIDTH = 36;
const degrees = (size: number, focal: number) =>
  (2 * Math.atan(size / (2 * focal)) * 180) / Math.PI;

/** The part of the picture inside the frame line, after the desqueeze. */
function picture({ sensor, squeeze = 1, frameLine }: Omit<LensSetup, 'focal'>): Size {
  const width = sensor.width * squeeze;
  if (!frameLine) return { width, height: sensor.height };
  return {
    width: Math.min(width, sensor.height * frameLine),
    height: Math.min(sensor.height, width / frameLine),
  };
}

/** The part of the sensor inside the frame line: the largest one of that shape, centred. */
export function usedSensor(setup: Omit<LensSetup, 'focal' | 'reducer'>): Size {
  const { width, height } = picture(setup);
  return { width: width / (setup.squeeze ?? 1), height };
}

/** Angles of view inside the frame line, for a rectilinear lens focused at infinity. */
export function viewAngles(setup: LensSetup): ViewAngles {
  const { width, height } = picture(setup);
  const focal = setup.focal * (setup.reducer ?? 1);
  return {
    horizontal: degrees(width, focal),
    vertical: degrees(height, focal),
    diagonal: degrees(Math.hypot(width, height), focal),
  };
}

/** The spherical lens that sees the same width on a 36 mm wide full frame. */
export function fullFrameFocal(setup: LensSetup): number {
  return (setup.focal * (setup.reducer ?? 1) * FULL_FRAME_WIDTH) / picture(setup).width;
}

/** A value for a phone camera needs the checks of at least this many other people... */
export const LENS_CHECK_MIN_PEOPLE = 3;
/** ...whose lowest and highest angle are this close, as a share of the median. */
export const LENS_CHECK_SPREAD = 0.02;
/**
 * The angle to offer for a phone camera from one check each of other people: their median, or
 * null when they are too few or do not agree.
 */
export function sharedFieldOfView(angles: readonly number[]): number | null {
  if (angles.length < LENS_CHECK_MIN_PEOPLE) return null;
  const sorted = [...angles].sort((a, b) => a - b);
  const at = (index: number) => sorted[index] as number;
  const last = sorted.length - 1;
  const median = (at(Math.floor(last / 2)) + at(Math.ceil(last / 2))) / 2;
  return at(last) - at(0) <= median * LENS_CHECK_SPREAD ? median : null;
}
/** Others' checks are used only this close to the angle the phone itself states. */
export const LENS_CHECK_TOLERANCE = 0.05;
/**
 * The horizontal angle to use for a phone camera: the person's own check, else the median of
 * others' checks when it is within 5% of what the phone states, else what the phone states.
 */
export function phoneFieldOfView(
  stated: number,
  own: number | null,
  shared: number | null,
): { fieldOfView: number; from: 'own' | 'shared' | 'stated' } {
  if (own !== null) return { fieldOfView: own, from: 'own' };
  if (shared !== null && Math.abs(shared - stated) <= stated * LENS_CHECK_TOLERANCE)
    return { fieldOfView: shared, from: 'shared' };
  return { fieldOfView: stated, from: 'stated' };
}
