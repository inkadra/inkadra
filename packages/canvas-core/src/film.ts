// SPDX-License-Identifier: MPL-2.0
import {
  AspectRatio,
  addElement,
  compareZ,
  Element,
  FrameShape,
  frameMarkMap,
  MAX_SHAPES,
  MAX_STROKE_POINTS,
  newElementId,
  roots,
  STROKE_GRID,
  Stroke,
  storedItemId,
} from '@inkadra/doc-schema';
import { generateNKeysBetween } from 'fractional-indexing';
import * as Y from 'yjs';
import {
  childrenOf,
  createElement,
  currentElements,
  DEFAULT_WIDTH,
  keyAtEnd,
  keysAt,
  moveIntoParent,
} from './board.ts';
import type { Point } from './geometry.ts';

/**
 * Storyboards and shot lists: both are views of the scene and frame elements of a board
 * (docs/decisions/0012). A scene holds its frames through `parent`; their order is `z`.
 */

export type SceneElement = Extract<Element, { type: 'scene' }>;
export type FrameElement = Extract<Element, { type: 'frame' }>;

export interface SceneGroup {
  /** Null for frames that are not in a scene. */
  scene: SceneElement | null;
  frames: FrameElement[];
}

/** A frame counts as drawn once it has a picture or a pen drawing (strokes or shapes). */
export const isDrawn = (f: Pick<FrameElement, 'assetId' | 'strokes' | 'shapes'>) =>
  !!f.assetId || (f.strokes?.length ?? 0) > 0 || (f.shapes?.length ?? 0) > 0;

/** Scenes in order, each with its frames in shooting order; loose frames come last. */
export function storyboardOf(elements: readonly Element[]): SceneGroup[] {
  const scenes = elements.filter((e): e is SceneElement => e.type === 'scene').sort(compareZ);
  const inScene = new Map<string | null, FrameElement[]>(scenes.map((s) => [s.id, []]));
  const loose: FrameElement[] = [];
  const frames = elements.filter((e): e is FrameElement => e.type === 'frame').sort(compareZ);
  for (const frame of frames) (inScene.get(frame.parent) ?? loose).push(frame);
  const groups: SceneGroup[] = scenes.map((scene) => ({
    scene,
    frames: inScene.get(scene.id) ?? [],
  }));
  if (loose.length > 0) groups.push({ scene: null, frames: loose });
  return groups;
}

/**
 * The storyboard without the scenes a later draft left out, nor their frames (decision 0082): what
 * every count, list, presentation, review and export reads. The omitted ones stay on the board.
 */
export function withoutOmitted(groups: readonly SceneGroup[]): SceneGroup[] {
  return groups.filter((g) => !g.scene?.omitted);
}

export interface CastAppearance {
  /** Lower case: names match without case, as in the shot list filter. */
  name: string;
  frames: number;
  /** Numbers of the scenes those frames are in. */
  scenes: string[];
}

/**
 * For each name in the cast of these frames, how many frames it is in and in which scenes, without
 * omitted scenes.
 */
export function castAppearances(elements: readonly Element[]): CastAppearance[] {
  const out = new Map<string, { frames: number; scenes: Set<string> }>();
  for (const { scene, frames } of withoutOmitted(storyboardOf(elements))) {
    for (const frame of frames) {
      for (const name of new Set((frame.cast ?? []).map((c) => c.trim().toLocaleLowerCase()))) {
        if (!name) continue;
        const entry = out.get(name) ?? { frames: 0, scenes: new Set<string>() };
        entry.frames += 1;
        if (scene?.number) entry.scenes.add(scene.number);
        out.set(name, entry);
      }
    }
  }
  return [...out].map(([name, { frames, scenes }]) => ({ name, frames, scenes: [...scenes] }));
}

/** A, B, … Z, AA, AB, …: the letter of the n-th frame (from 0) of a scene. */
export function frameLetter(n: number): string {
  let s = '';
  let i = n;
  do {
    s = String.fromCharCode(65 + (i % 26)) + s;
    i = Math.floor(i / 26) - 1;
  } while (i >= 0);
  return s;
}

/** Label shown for each frame: its own, or scene number + letter, or a number when loose. */
export function frameLabels(groups: readonly SceneGroup[]): Map<string, string> {
  const labels = new Map<string, string>();
  for (const { scene, frames } of groups) {
    frames.forEach((f, i) => {
      const auto = scene ? `${scene.number}${frameLetter(i)}` : String(i + 1);
      labels.set(f.id, f.label || auto);
    });
  }
  return labels;
}

/** 1:05, 0:04: minutes and seconds, rounded up to the second. */
export function formatDuration(ms: number): string {
  const total = Math.ceil(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** The highest whole number scene numbers start with (0 without any): new scenes go on from it. */
export function highestNumber(numbers: Iterable<string | undefined>): number {
  let last = 0;
  for (const number of numbers) {
    const n = Number.parseInt(number ?? '', 10);
    // The number after one of 12 digits would not fit in the field.
    if (n > last && n < 1e11) last = n;
  }
  return last;
}

type Opts = { userId: string | null; origin?: unknown };

/**
 * A new scene numbered after the last one, at `at` or else to the right of the other scenes
 * on the canvas.
 */
export function addScene(
  doc: Y.Doc,
  fields: Partial<Omit<SceneElement, 'id' | 'type' | 'x' | 'y'>>,
  opts: Opts,
  at?: Point,
): SceneElement {
  const all = currentElements(doc);
  const scenes = all.filter((e): e is SceneElement => e.type === 'scene');
  const right = scenes.reduce((m, s) => Math.max(m, s.x + s.w), -Infinity);
  const last = scenes.sort(compareZ).at(-1);
  const lastNumber = Number.parseInt(last?.number ?? '0', 10);
  return createElement(
    doc,
    'scene',
    at ?? { x: Number.isFinite(right) ? right + 40 : 0, y: 0 },
    {
      ...fields,
      number:
        fields.number ?? String(Number.isFinite(lastNumber) ? lastNumber + 1 : scenes.length + 1),
      title: fields.title ?? '',
    },
    opts,
  ) as SceneElement;
}

export type NewScene = Partial<Omit<SceneElement, 'id' | 'type' | 'x' | 'y' | 'parent'>> & {
  frames: Array<Partial<Omit<FrameElement, 'id' | 'type' | 'parent' | 'x' | 'y'>>>;
};

/** Maximum characters stored in a frame's `lens` and `notes` fields (matches doc-schema). */
export const MAX_FRAME_LENS = 60;
export const MAX_FRAME_NOTES = 4000;

/** A photo to turn into a storyboard frame, in the order chosen by the user. */
export interface PhotoFrameInput {
  assetId: string;
  /** Omitted = the aspect ratio of the board. */
  aspect?: AspectRatio;
  /** Focal length or lens name; values past `MAX_FRAME_LENS` are truncated with an ellipsis. */
  lens?: string;
  /** Director's notes; values past `MAX_FRAME_NOTES` are truncated with an ellipsis. */
  notes?: string;
}

/** Where to place frames made from photos: after a scene's existing frames, or in a new scene. */
export type PhotoFrameTarget =
  | { sceneId: string }
  | {
      newScene: Partial<
        Omit<SceneElement, 'id' | 'type' | 'x' | 'y' | 'z' | 'parent' | 'createdBy' | 'createdAt'>
      >;
    };

export interface PhotoFramesResult {
  /** The target scene (existing or newly created), or null when `newScene` received no photos. */
  scene: SceneElement | null;
  /** The created frames, in the order of the input photos. */
  frames: FrameElement[];
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;

function fitText(text: string, max: number): string | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  if (trimmed.length <= max) return trimmed;
  let end = max - 1;
  if (isHighSurrogate(trimmed.charCodeAt(end - 1))) end -= 1;
  return `${trimmed.slice(0, end).trimEnd()}…`;
}

function planNewScenes(
  all: Element[],
  scenes: readonly NewScene[],
  opts: Opts,
  now: number,
): Array<{ scene: SceneElement; frames: FrameElement[] }> {
  const existing = all.filter((e): e is SceneElement => e.type === 'scene');
  let right = existing.reduce((m, s) => Math.max(m, s.x + s.w), -Infinity);
  let last = Number.parseInt(existing.sort(compareZ).at(-1)?.number ?? '0', 10);
  if (!Number.isFinite(last)) last = existing.length;
  const sceneKeys = generateNKeysBetween(keyAtEnd(all, null), null, scenes.length);
  return scenes.map(({ frames, ...fields }, i) => {
    const parsed = Number.parseInt(fields.number ?? '', 10);
    last = fields.number ? (Number.isFinite(parsed) ? parsed : last + 1) : last + 1;
    const scene = {
      ...fields,
      title: fields.title ?? '',
      number: fields.number ?? String(last),
      type: 'scene',
      id: newElementId(),
      x: Number.isFinite(right) ? right + 40 : 0,
      y: 0,
      w: fields.w ?? DEFAULT_WIDTH.scene,
      z: sceneKeys[i] ?? keyAtEnd(all, null),
      parent: null,
      createdBy: opts.userId,
      createdAt: now,
    } satisfies SceneElement;
    right = scene.x + scene.w;
    const keys = generateNKeysBetween(null, null, frames.length);
    const builtFrames = frames.map(
      (frame, j) =>
        ({
          ...frame,
          type: 'frame',
          id: newElementId(),
          x: 0,
          y: 0,
          w: frame.w ?? DEFAULT_WIDTH.frame,
          z: keys[j] ?? String(j),
          parent: scene.id,
          createdBy: opts.userId,
          createdAt: now,
        }) satisfies FrameElement,
    );
    return { scene, frames: builtFrames };
  });
}

/**
 * Many scenes with their frames after the existing ones, in one transaction: an import is
 * undone in one step. Scenes without a number continue from the last one, as `addScene`
 * does. The document is read once, so a long script does not slow down with every card.
 */
export function addScenes(doc: Y.Doc, scenes: readonly NewScene[], opts: Opts): SceneElement[] {
  const planned = planNewScenes(currentElements(doc), scenes, opts, Date.now());
  doc.transact(() => {
    for (const { scene, frames } of planned) {
      addElement(doc, scene);
      for (const frame of frames) addElement(doc, frame);
    }
  }, opts.origin);
  return planned.map((entry) => entry.scene);
}

type PhotoFrameFields = Pick<FrameElement, 'assetId' | 'aspect' | 'lens' | 'notes'>;

function photoFrameFields(photo: PhotoFrameInput): PhotoFrameFields {
  if (!photo || typeof photo !== 'object') {
    throw new RangeError('Photo entry must be an object.');
  }
  if (typeof photo.assetId !== 'string' || photo.assetId.trim().length === 0) {
    throw new RangeError('Photo assetId must be a non-empty string.');
  }
  let aspect: AspectRatio | undefined;
  if (photo.aspect !== undefined) {
    const parsed = AspectRatio.safeParse(photo.aspect);
    if (!parsed.success) {
      throw new RangeError(`Invalid frame aspect ratio: ${String(photo.aspect)}.`);
    }
    aspect = parsed.data;
  }
  let lens: string | undefined;
  if (photo.lens !== undefined) {
    if (typeof photo.lens !== 'string') {
      throw new RangeError('Photo lens must be a string.');
    }
    lens = fitText(photo.lens, MAX_FRAME_LENS);
  }
  let notes: string | undefined;
  if (photo.notes !== undefined) {
    if (typeof photo.notes !== 'string') {
      throw new RangeError('Photo notes must be a string.');
    }
    notes = fitText(photo.notes, MAX_FRAME_NOTES);
  }
  return {
    assetId: photo.assetId,
    ...(aspect !== undefined ? { aspect } : {}),
    ...(lens !== undefined ? { lens } : {}),
    ...(notes !== undefined ? { notes } : {}),
  };
}

/**
 * Turns an ordered list of photos into storyboard frames in one transaction: one undo removes
 * everything and a failure writes nothing. Frames are appended after the target scene's existing
 * frames, or placed in a new scene positioned after the existing scenes. An empty photo list
 * changes nothing (after validating the target).
 */
export function addFramesFromPhotos(
  doc: Y.Doc,
  target: PhotoFrameTarget,
  photos: readonly PhotoFrameInput[],
  opts: Opts,
): PhotoFramesResult {
  const hasSceneId =
    target !== null &&
    typeof target === 'object' &&
    'sceneId' in target &&
    target.sceneId !== undefined;
  const hasNewScene =
    target !== null &&
    typeof target === 'object' &&
    'newScene' in target &&
    target.newScene !== undefined;
  if (hasSceneId === hasNewScene) {
    throw new RangeError('Target must specify either sceneId or newScene.');
  }

  const all = currentElements(doc);
  const now = Date.now();

  if (hasSceneId) {
    const { sceneId } = target as { sceneId: string };
    if (typeof sceneId !== 'string' || sceneId.length === 0) {
      throw new RangeError('Target sceneId must be a non-empty string.');
    }
    const existing = all.find((e) => e.id === sceneId);
    if (!existing) {
      throw new RangeError(`Target scene "${sceneId}" does not exist.`);
    }
    if (existing.type !== 'scene') {
      throw new RangeError(`Target "${sceneId}" is a "${existing.type}" element, not a scene.`);
    }
    if (photos.length === 0) return { scene: existing, frames: [] };

    const fields = photos.map(photoFrameFields);
    const siblings = childrenOf(all, existing.id);
    const keys = keysAt(siblings, siblings.length, fields.length);
    // Validate every frame before mutating Yjs so a failure writes nothing.
    const frames = fields.map(
      (f, i) =>
        Element.parse({
          ...f,
          type: 'frame',
          id: newElementId(),
          x: 0,
          y: 0,
          w: DEFAULT_WIDTH.frame,
          z: keys[i] as string,
          parent: existing.id,
          createdBy: opts.userId,
          createdAt: now,
        }) as FrameElement,
    );
    doc.transact(() => {
      for (const frame of frames) addElement(doc, frame);
    }, opts.origin);
    return { scene: existing, frames };
  }

  const { newScene } = target as {
    newScene: Partial<
      Omit<SceneElement, 'id' | 'type' | 'x' | 'y' | 'z' | 'parent' | 'createdBy' | 'createdAt'>
    >;
  };
  if (typeof newScene !== 'object' || newScene === null || Array.isArray(newScene)) {
    throw new RangeError('Target newScene must be an object.');
  }
  const fields = photos.map(photoFrameFields);
  const [planned] = planNewScenes(all, [{ ...newScene, frames: fields }], opts, now) as [
    { scene: SceneElement; frames: FrameElement[] },
  ];
  // Validate the planned scene and every frame before mutating Yjs (including when photos is
  // empty, so invalid scene fields are refused consistently).
  const scene = Element.parse(planned.scene) as SceneElement;
  const frames = planned.frames.map((frame) => Element.parse(frame) as FrameElement);
  if (photos.length === 0) return { scene: null, frames: [] };

  doc.transact(() => {
    addElement(doc, scene);
    for (const frame of frames) addElement(doc, frame);
  }, opts.origin);
  return { scene, frames };
}

/** A new frame in a scene (or loose when `sceneId` is null) before the frame at `index`. */
export function addFrame(
  doc: Y.Doc,
  sceneId: string | null,
  index: number | null,
  fields: Partial<Omit<FrameElement, 'id' | 'type' | 'parent'>>,
  opts: Opts,
): FrameElement {
  const all = currentElements(doc);
  const parent = sceneId ?? null;
  const z =
    sceneId && index !== null
      ? (keysAt(childrenOf(all, sceneId), index, 1)[0] ?? keyAtEnd(all, parent))
      : keyAtEnd(all, parent);
  const frame = {
    ...fields,
    type: 'frame',
    id: newElementId(),
    x: Math.round(fields.x ?? 0),
    y: Math.round(fields.y ?? 0),
    w: fields.w ?? DEFAULT_WIDTH.frame,
    z,
    parent,
    createdBy: opts.userId,
    createdAt: Date.now(),
  } as FrameElement;
  doc.transact(() => {
    addElement(doc, frame);
  }, opts.origin);
  return frame;
}

/** Moves frames into a scene before the frame at `index` (counted among its frames). */
export function moveFrames(
  doc: Y.Doc,
  ids: string[],
  sceneId: string,
  index: number,
  origin?: unknown,
): void {
  moveIntoParent(doc, ids, sceneId, index, origin);
}

// Pen strokes ------------------------------------------------------------------

function drawingOf<T>(
  doc: Y.Doc,
  frameId: string,
  key: 'strokes' | 'shapes',
  create: boolean,
): Y.Array<T> | null {
  // Set plans draw with the same strokes and shapes as frames (decision 0062).
  const map = roots(doc).elements.get(frameId);
  const type = map?.get('type');
  if (!map || (type !== 'frame' && type !== 'plan')) return null;
  const current = map.get(key);
  if (current instanceof Y.Array) return current as Y.Array<T>;
  // A plan's list is never made or replaced by a client: the server prepares it (plan.ts listOf).
  if (!create || type === 'plan') return null;
  const fresh = new Y.Array<T>();
  map.set(key, fresh);
  return fresh;
}

/** A new mark as its card stores it: a Y.Map on a frame (decision 0147), plain on a plan. */
function markOf<T extends Stroke | FrameShape>(doc: Y.Doc, cardId: string, mark: T) {
  const type = roots(doc).elements.get(cardId)?.get('type');
  return (type === 'frame' ? frameMarkMap(mark) : mark) as T;
}

const strokesOf = (doc: Y.Doc, frameId: string, create: boolean) =>
  drawingOf<Stroke>(doc, frameId, 'strokes', create);
const shapesOf = (doc: Y.Doc, frameId: string, create: boolean) =>
  drawingOf<FrameShape>(doc, frameId, 'shapes', create);

export function addStroke(
  doc: Y.Doc,
  frameId: string,
  stroke: Omit<Stroke, 'id'>,
  origin?: unknown,
): string | null {
  if (stroke.points.length < 2) return null;
  const id = newElementId();
  let added = false;
  doc.transact(() => {
    const strokes = strokesOf(doc, frameId, true);
    if (!strokes) return;
    strokes.push([markOf(doc, frameId, { ...stroke, id })]);
    added = true;
  }, origin);
  // Null when there is nothing to draw on (a plan whose strokes the server has not prepared).
  return added ? id : null;
}

export function removeStrokes(
  doc: Y.Doc,
  frameId: string,
  ids: Iterable<string>,
  origin?: unknown,
): void {
  const strokes = strokesOf(doc, frameId, false);
  if (!strokes) return;
  const doomed = new Set(ids);
  doc.transact(() => {
    const list = strokes.toArray();
    for (let i = list.length - 1; i >= 0; i--)
      if (doomed.has(storedItemId(list[i]) as string)) strokes.delete(i, 1);
  }, origin);
}

export function clearStrokes(doc: Y.Doc, frameId: string, origin?: unknown): void {
  const strokes = strokesOf(doc, frameId, false);
  if (strokes && strokes.length > 0) doc.transact(() => strokes.delete(0, strokes.length), origin);
}

/** Adds a shape or a text over the strokes; null when the frame is full or the shape empty. */
export function addShape(
  doc: Y.Doc,
  frameId: string,
  shape: Omit<FrameShape, 'id'>,
  origin?: unknown,
): string | null {
  if (shape.kind === 'text' && !shape.text?.trim()) return null;
  const shapes = shapesOf(doc, frameId, true);
  if (!shapes || shapes.length >= MAX_SHAPES) return null;
  const id = newElementId();
  doc.transact(() => shapes.push([markOf(doc, frameId, { ...shape, id })]), origin);
  return id;
}

export function removeShapes(
  doc: Y.Doc,
  frameId: string,
  ids: Iterable<string>,
  origin?: unknown,
): void {
  const shapes = shapesOf(doc, frameId, false);
  if (!shapes) return;
  const doomed = new Set(ids);
  doc.transact(() => {
    const list = shapes.toArray();
    for (let i = list.length - 1; i >= 0; i--)
      if (doomed.has(storedItemId(list[i]) as string)) shapes.delete(i, 1);
  }, origin);
}

/** The fields of a mark to change, by its id. */
export type MarkChange<T> = { id: string } & Partial<Omit<T, 'id'>>;

/**
 * Changes fields of marks of a frame in place, as one change: a move gives a stroke new `points`,
 * a shape new `x0`, `y0`, `x1`, `y1`. Each mark is a Y.Map since schema 29 (decision 0147), so a
 * change made while someone erases the mark leaves it erased, and of two people moving one mark
 * the same move wins everywhere, whole when both give the same fields. A mark still stored as a
 * plain object (the server converts them) is replaced at its place, as before. A change that
 * would make a mark invalid, or a mark not found, is skipped. Returns how many entries changed.
 */
function updateMarks<T extends Stroke | FrameShape>(
  doc: Y.Doc,
  frameId: string,
  key: 'strokes' | 'shapes',
  schema: typeof Stroke | typeof FrameShape,
  changes: readonly MarkChange<T>[],
  origin?: unknown,
): number {
  const map = roots(doc).elements.get(frameId);
  const list = map?.get('type') === 'frame' ? map.get(key) : undefined;
  if (!(list instanceof Y.Array)) return 0;
  // Only the fields of the schema are written: a key it does not know would make the card foreign
  // to the strict check (decision 0101). Fields the mark already holds are kept, known or not.
  const fields = Object.keys(schema.shape).filter((field) => field !== 'id');
  const byId = new Map(
    changes.map((c) => [
      c.id,
      Object.fromEntries(
        fields
          .filter((f) => Object.hasOwn(c, f))
          .map((f) => [f, (c as Record<string, unknown>)[f]]),
      ),
    ]),
  );
  let changed = 0;
  doc.transact(() => {
    const items = list.toArray();
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      const change = byId.get(storedItemId(item) as string);
      if (!change) continue;
      const current = item instanceof Y.Map ? item.toJSON() : (item as Record<string, unknown>);
      const next: Record<string, unknown> = { ...current, ...change, id: current.id };
      for (const [field, value] of Object.entries(change))
        if (value === undefined) delete next[field];
      if (!schema.safeParse(next).success) continue;
      if (item instanceof Y.Map) {
        for (const [field, value] of Object.entries(change)) {
          if (value === undefined) item.delete(field);
          else item.set(field, value);
        }
      } else {
        list.delete(i, 1);
        list.insert(i, [frameMarkMap(next)]);
      }
      changed += 1;
    }
  }, origin);
  return changed;
}

/** Changes strokes of a frame in place (see updateMarks): a move gives them new `points`. */
export function updateStrokes(
  doc: Y.Doc,
  frameId: string,
  changes: readonly MarkChange<Stroke>[],
  origin?: unknown,
): number {
  return updateMarks(doc, frameId, 'strokes', Stroke, changes, origin);
}

/** Changes shapes of a frame in place (see updateMarks): a move gives them new corners. */
export function updateShapes(
  doc: Y.Doc,
  frameId: string,
  changes: readonly MarkChange<FrameShape>[],
  origin?: unknown,
): number {
  return updateMarks(doc, frameId, 'shapes', FrameShape, changes, origin);
}

/** Removes every stroke and shape of a frame drawing, as one change. */
export function clearDrawing(doc: Y.Doc, frameId: string, origin?: unknown): void {
  doc.transact(() => {
    clearStrokes(doc, frameId, origin);
    const shapes = shapesOf(doc, frameId, false);
    if (shapes && shapes.length > 0) shapes.delete(0, shapes.length);
  }, origin);
}

/** A point of the picture (0 to 1) as a STROKE_GRID coordinate. */
export function toGrid(n: number): number {
  return Math.round(Math.max(0, Math.min(1, n)) * STROKE_GRID);
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Ramer–Douglas–Peucker: drops points closer than `tolerance` to the simplified line. */
function simplify(points: Point[], tolerance: number): Point[] {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [from, to] = stack.pop() as [number, number];
    let worst = -1;
    let index = -1;
    for (let i = from + 1; i < to; i++) {
      const d = distanceToSegment(points[i] as Point, points[from] as Point, points[to] as Point);
      if (d > worst) {
        worst = d;
        index = i;
      }
    }
    if (worst > tolerance && index > 0) {
      keep[index] = 1;
      stack.push([from, index], [index, to]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/**
 * Turns the points of a drawn line, relative to the picture (0 to 1 on both axes), into the
 * stored form: simplified, quantized to the STROKE_GRID and at most MAX_STROKE_POINTS points.
 * `reach` lets the points lie that far beyond the picture on every side (a set plan, 0118).
 */
export function encodeStroke(points: Point[], reach = 0): number[] {
  const keep = (n: number) => Math.max(0 - reach, Math.min(1 + reach, n));
  const grid = points.map((p) => ({
    x: Math.round(keep(p.x) * STROKE_GRID),
    y: Math.round(keep(p.y) * STROKE_GRID),
  }));
  const deduped = grid.filter(
    (p, i) => i === 0 || p.x !== grid[i - 1]?.x || p.y !== grid[i - 1]?.y,
  );
  if (deduped.length === 1) deduped.push({ ...(deduped[0] as Point) });
  let out = simplify(deduped, 2);
  // Still too long (a scribble): keep evenly spaced points, first and last included.
  if (out.length > MAX_STROKE_POINTS) {
    const step = (out.length - 1) / (MAX_STROKE_POINTS - 1);
    const all = out;
    out = Array.from({ length: MAX_STROKE_POINTS }, (_, i) => all[Math.round(i * step)] as Point);
  }
  return out.flatMap((p) => [p.x, p.y]);
}

/** Points of a stored stroke, relative to the picture (0 to 1). */
export function decodeStroke(points: readonly number[]): Point[] {
  const out: Point[] = [];
  for (let i = 0; i + 1 < points.length; i += 2) {
    out.push({
      x: (points[i] as number) / STROKE_GRID,
      y: (points[i + 1] as number) / STROKE_GRID,
    });
  }
  return out;
}

/** True when `p` (relative to the picture) is within `radius` of the stroke's line. */
export function strokeHit(stroke: Stroke, p: Point, radius: number): boolean {
  const pts = decodeStroke(stroke.points);
  const reach = radius + stroke.width / 2000;
  for (let i = 0; i < pts.length - 1; i++) {
    if (distanceToSegment(p, pts[i] as Point, pts[i + 1] as Point) <= reach) return true;
  }
  return pts.length === 1 && Math.hypot(p.x - (pts[0]?.x ?? 0), p.y - (pts[0]?.y ?? 0)) <= reach;
}

/**
 * True when `p` (relative to the picture, 0 to 1) is within `radius` of what the shape draws:
 * the outline of a rectangle or an ellipse, the line of a line or an arrow, the box of a text.
 * `aspect` is the picture's width divided by its height, to measure in the same units.
 */
export function shapeHit(shape: FrameShape, p: Point, radius: number, aspect = 1): boolean {
  const a = { x: shape.x0 / STROKE_GRID, y: shape.y0 / STROKE_GRID };
  const b = { x: shape.x1 / STROKE_GRID, y: shape.y1 / STROKE_GRID };
  const reach = radius + shape.width / 2000;
  if (shape.kind === 'text') {
    // Font size in thousandths of the width; a rough box of the text above its baseline.
    const size = shape.width / 1000;
    const w = size * 0.6 * (shape.text?.length ?? 0);
    const h = size * aspect;
    return (
      p.x >= a.x - reach && p.x <= a.x + w + reach && p.y >= a.y - h - reach && p.y <= a.y + reach
    );
  }
  if (shape.kind === 'line' || shape.kind === 'arrow') return distanceToSegment(p, a, b) <= reach;
  const left = Math.min(a.x, b.x);
  const right = Math.max(a.x, b.x);
  const top = Math.min(a.y, b.y);
  const bottom = Math.max(a.y, b.y);
  if (shape.kind === 'rect') {
    const corners = [
      { x: left, y: top },
      { x: right, y: top },
      { x: right, y: bottom },
      { x: left, y: bottom },
    ];
    return corners.some((c, i) => distanceToSegment(p, c, corners[(i + 1) % 4] as Point) <= reach);
  }
  // Ellipse: the distance from its outline, measured along the ray from the centre.
  const rx = (right - left) / 2;
  const ry = (bottom - top) / 2;
  const cx = left + rx;
  const cy = top + ry;
  if (rx === 0 || ry === 0) return distanceToSegment(p, a, b) <= reach;
  const dx = p.x - cx;
  const dy = p.y - cy;
  const k = Math.hypot(dx / rx, dy / ry);
  if (k === 0) return Math.min(rx, ry) <= reach;
  return Math.hypot(dx - dx / k, dy - dy / k) <= reach;
}
