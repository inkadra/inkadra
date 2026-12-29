// SPDX-License-Identifier: MPL-2.0

/** The id of a value added to an instance catalog; the id of a default value is a readable code. */
export const CATALOG_UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

/**
 * What a to-do list gathers for the shoot (decision 0058): one of the default kinds, wardrobe,
 * props or equipment, or from version 28 a kind an administrator added to the instance's
 * `todoLists` catalog, by its UUID (decision 0136).
 */
export const TODO_LISTS = ['wardrobe', 'props', 'equipment'] as const;

/**
 * Default values for frame fields, the first ids of the instance catalogs. A field holds a
 * catalog id, which clients show by name, or text the person typed.
 */
export const SHOT_SIZES = ['ews', 'ws', 'fs', 'ms', 'mcu', 'cu', 'ecu', 'insert'] as const;
export const SHOT_ANGLES = ['eye', 'high', 'low', 'overhead', 'dutch', 'pov', 'ots'] as const;
export const SHOT_MOVEMENTS = [
  'static',
  'pan',
  'tilt',
  'dolly',
  'truck',
  'crane',
  'handheld',
  'steadicam',
  'drone',
  'zoom',
] as const;
