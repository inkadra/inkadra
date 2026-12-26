// SPDX-License-Identifier: MPL-2.0
import {
  CURRENT_SCHEMA_VERSION,
  compareZ,
  getSchemaVersion,
  readElement,
  roots,
  SceneElement as SceneSchema,
} from '@inkadra/doc-schema';
import type * as Y from 'yjs';
import { highestNumber, type SceneElement } from './film.ts';

/**
 * Scenes that a script without scene numbers took off the board before #1132 (decision 0153):
 * the update deleted `number`, which every scene must have, so no list reads them any more. The
 * rest of the scene, its id and whatever points at it are still in the document. The old number
 * is not: it comes from a saved version, or a new one is given.
 */
export interface LostScene {
  /** The scene as stored; its `number` is empty here only because it has none. */
  scene: SceneElement;
  /** Frames still inside it. */
  frames: number;
}

/**
 * The scene of a card that is a lost one, else null. Only this damage counts: a scene without the
 * `number` key that is valid in everything else.
 */
export function readLostScene(id: string, map: Y.Map<unknown>): SceneElement | null {
  if (map.get('type') !== 'scene' || map.has('number')) return null;
  const scene = SceneSchema.safeParse({ ...map.toJSON(), number: '' }).data;
  return scene?.id === id ? scene : null;
}

/** The lost scenes in story order. Reads only. */
export function lostScenes(doc: Y.Doc): LostScene[] {
  // A newer schema may have scenes without a number on purpose.
  if (getSchemaVersion(doc) > CURRENT_SCHEMA_VERSION) return [];
  const { elements } = roots(doc);
  const lost = new Map<string, LostScene>();
  for (const [id, map] of elements.entries()) {
    const scene = readLostScene(id, map);
    if (scene) lost.set(id, { scene, frames: 0 });
  }
  if (lost.size === 0) return [];
  for (const map of elements.values()) {
    const parent = map.get('type') === 'frame' && lost.get(map.get('parent') as string);
    if (parent) parent.frames++;
  }
  return [...lost.values()].sort((a, b) => compareZ(a.scene, b.scene));
}

/** The numbers a saved version of the board has for these scenes. */
export function savedSceneNumbers(saved: Y.Doc, ids: Iterable<string>): Map<string, string> {
  const { elements } = roots(saved);
  const numbers = new Map<string, string>();
  for (const id of ids) {
    const map = elements.get(id);
    const scene = map && readElement(map);
    if (scene?.type === 'scene') numbers.set(id, scene.number);
  }
  return numbers;
}

/**
 * The number each lost scene comes back with: its own from a saved version, else the next one
 * after the highest of the board (as new scenes of a draft without numbers get theirs).
 */
export function recoveryNumbers(
  lost: readonly LostScene[],
  saved: ReadonlyMap<string, string>,
  /** The scenes on the board. */
  scenes: readonly SceneElement[],
): Map<string, string> {
  let last = highestNumber([...scenes.map((s) => s.number), ...saved.values()]);
  return new Map(lost.map(({ scene: { id } }) => [id, saved.get(id) ?? String(++last)]));
}

/**
 * Gives the lost scenes their numbers back in one transaction, and nothing else: other fields,
 * known or not, stay as stored. A scene recovered or deleted meanwhile is left alone, and so is
 * one whose number is not valid. Returns the ids of the scenes recovered.
 */
export function recoverScenes(
  doc: Y.Doc,
  numbers: ReadonlyMap<string, string>,
  origin?: unknown,
): string[] {
  const valid = lostScenes(doc).flatMap(({ scene: { id } }) => {
    const number = SceneSchema.shape.number.safeParse(numbers.get(id));
    return number.success ? [{ id, number: number.data }] : [];
  });
  if (valid.length === 0) return [];
  doc.transact(() => {
    for (const { id, number } of valid) roots(doc).elements.get(id)?.set('number', number);
  }, origin);
  return valid.map(({ id }) => id);
}
