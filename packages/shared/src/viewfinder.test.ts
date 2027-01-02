// SPDX-License-Identifier: MPL-2.0
import { expect, it } from 'vitest';
import {
  CameraPackageInput,
  LensCheckInput,
  UpdateViewfinderSetting,
  ViewfinderPhotoInput,
} from './viewfinder.ts';

const id = '0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a10';
const optics = {
  camera: {
    id: 'arri-alexa-35',
    name: 'ALEXA 35',
    mode: { name: '4.6K 16:9', width: 27.99, height: 15.75 },
  },
  squeeze: 1,
  reducer: 1,
  frameLine: 2.39,
};
const pack = {
  name: ' Main unit ',
  settings: {
    ...optics,
    lenses: [{ name: 'Signature Prime', focal: 35 }],
    zooms: [{ name: '', min: 18, max: 35 }],
    guides: ['thirds'],
  },
};
const photo = {
  assetId: id,
  scene: { boardId: id, elementId: id },
  settings: {
    ...optics,
    focal: 35,
    angleOfView: { horizontal: 43.6, vertical: 19.1 },
    heading: 359.9,
    tilt: -4,
    phoneModel: 'Pixel 9',
    lensChecked: false,
    swept: false,
  },
  note: '',
  takenAt: '2027-01-02T10:00:00.000Z',
  location: { lat: 45.4, lon: 9.2, accuracy: null },
};

it('accepts a package and trims its name', () => {
  expect(CameraPackageInput.parse(pack).name).toBe('Main unit');
  const typed = { ...optics.camera, id: null };
  expect(
    CameraPackageInput.safeParse({ ...pack, settings: { ...pack.settings, camera: typed } })
      .success,
  ).toBe(true);
});
it('rejects package settings that make no picture', () => {
  for (const change of [
    { squeeze: 0 },
    { reducer: 0 },
    { frameLine: 0 },
    { lenses: [{ name: '', focal: 0 }] },
    { lenses: Array(101).fill({ name: '', focal: 35 }) },
    { zooms: [{ name: '', min: 35, max: 18 }] },
    { guides: ['golden'] },
    { camera: { ...optics.camera, mode: { name: 'x', width: 0, height: 10 } } },
    { unknown: true },
  ])
    expect(
      CameraPackageInput.safeParse({ ...pack, settings: { ...pack.settings, ...change } }).success,
      JSON.stringify(change).slice(0, 80),
    ).toBe(false);
});
it('accepts a photo with or without scene and position', () => {
  expect(ViewfinderPhotoInput.safeParse(photo).success).toBe(true);
  expect(ViewfinderPhotoInput.safeParse({ ...photo, scene: null, location: null }).success).toBe(
    true,
  );
});
it('rejects a photo with impossible values or a position outside its own field', () => {
  for (const change of [
    { settings: { ...photo.settings, heading: 360 } },
    { settings: { ...photo.settings, tilt: 91 } },
    { settings: { ...photo.settings, lat: 45.4 } },
    { location: { lat: 91, lon: 0, accuracy: 5 } },
    { lat: 45.4 },
    { note: 'x'.repeat(4001) },
  ])
    expect(ViewfinderPhotoInput.safeParse({ ...photo, ...change }).success).toBe(false);
});
it('erases positions only while turning location off', () => {
  const erase = { revision: 0, eraseLocations: true };
  expect(UpdateViewfinderSetting.safeParse({ ...erase, location: false }).success).toBe(true);
  expect(UpdateViewfinderSetting.safeParse({ ...erase, location: true }).success).toBe(false);
});
it('bounds a lens check', () => {
  const check = { camera: 'wide', fieldOfView: 73.2, error: 0.01 };
  expect(LensCheckInput.safeParse(check).success).toBe(true);
  for (const change of [{ fieldOfView: 176 }, { fieldOfView: 4 }, { error: 0.06 }, { camera: '' }])
    expect(LensCheckInput.safeParse({ ...check, ...change }).success).toBe(false);
});
