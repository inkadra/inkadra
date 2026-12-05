// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  addElement,
  createBoardDoc,
  type Element,
  frameMarksDue,
  hasStoredShape,
  newElementId,
  prepareFrameMarks,
  readElement,
  roots,
  validateBoardDoc,
} from './index.ts';
import { checkCard } from './strict.ts';

type FrameElement = Extract<Element, { type: 'frame' }>;

const boardId = '0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a10';
const sync = (from: Y.Doc, to: Y.Doc) =>
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));
const exchange = (a: Y.Doc, b: Y.Doc) => {
  sync(a, b);
  sync(b, a);
};
const stroke = (n: number) => ({
  id: `stroke-${n}`,
  tool: 'pencil' as const,
  color: '#1C1C1E',
  width: 3,
  points: [n, n, n + 9, n + 9],
});
const shape = (n: number) => ({
  id: `shape-00${n}`,
  kind: 'rect' as const,
  color: '#E5484D',
  width: 4,
  x0: n,
  y0: n,
  x1: n + 100,
  y1: n + 100,
});

/** A frame as builds before schema 29 stored it: its marks plain objects in Y.Arrays. */
function oldFrame(doc: Y.Doc, strokes = 3, shapes = 2): Y.Map<unknown> {
  const id = newElementId();
  const map = new Y.Map<unknown>();
  doc.transact(() => {
    for (const [k, v] of Object.entries({
      id,
      type: 'frame',
      x: 0,
      y: 0,
      w: 240,
      z: 'a0',
      parent: null,
      createdBy: null,
      createdAt: 0,
    }))
      map.set(k, v);
    map.set('strokes', Y.Array.from(Array.from({ length: strokes }, (_, i) => stroke(i))));
    map.set('shapes', Y.Array.from(Array.from({ length: shapes }, (_, i) => shape(i))));
    roots(doc).elements.set(id, map);
  });
  return map;
}

const list = (map: Y.Map<unknown>, key: 'strokes' | 'shapes') => map.get(key) as Y.Array<unknown>;
const read = (map: Y.Map<unknown>) => readElement(map) as FrameElement;

describe('frame marks as Y.Maps (decision 0147)', () => {
  it('stores the marks of a new frame as Y.Maps, and reads them as before', () => {
    const doc = createBoardDoc(boardId);
    const frame = {
      id: newElementId(),
      type: 'frame' as const,
      x: 0,
      y: 0,
      w: 240,
      z: 'a0',
      parent: null,
      createdBy: null,
      createdAt: 0,
      strokes: [stroke(1)],
      shapes: [shape(1)],
    };
    const map = addElement(doc, frame);
    expect(list(map, 'strokes').get(0)).toBeInstanceOf(Y.Map);
    expect(list(map, 'shapes').get(0)).toBeInstanceOf(Y.Map);
    expect(readElement(map)).toEqual(frame);
    expect(hasStoredShape(map)).toBe(true);
    expect(checkCard(map)).toEqual({ status: 'known' });
    expect(frameMarksDue(map)).toBe(false);
  });

  it('reads frames written before as they were, and converts them in place, order kept', () => {
    const doc = createBoardDoc(boardId);
    const map = oldFrame(doc);
    const before = readElement(map);
    expect(before?.type).toBe('frame');
    expect(hasStoredShape(map)).toBe(true);
    expect(frameMarksDue(map)).toBe(true);

    expect(prepareFrameMarks(doc)).toBe(2);
    expect(
      list(map, 'strokes')
        .toArray()
        .every((m) => m instanceof Y.Map),
    ).toBe(true);
    expect(
      list(map, 'shapes')
        .toArray()
        .every((m) => m instanceof Y.Map),
    ).toBe(true);
    expect(readElement(map)).toEqual(before);
    expect(validateBoardDoc(doc)).toEqual([]);
    expect(checkCard(map)).toEqual({ status: 'known' });
    // Idempotent: a second pass writes nothing.
    const state = Y.encodeStateVector(doc);
    expect(prepareFrameMarks(doc)).toBe(0);
    expect(Y.encodeStateVector(doc)).toEqual(state);
  });

  it('converts plain marks between Y.Maps (an older client drew offline), keeping their places', () => {
    const doc = createBoardDoc(boardId);
    const map = oldFrame(doc, 2, 0);
    prepareFrameMarks(doc);
    // Two plain strokes land around the converted ones.
    doc.transact(() => {
      list(map, 'strokes').insert(0, [stroke(7)]);
      list(map, 'strokes').push([stroke(8)]);
    });
    const order = read(map).strokes?.map((s) => s.id);
    expect(order).toEqual(['stroke-7', 'stroke-0', 'stroke-1', 'stroke-8']);
    expect(prepareFrameMarks(doc)).toBe(1);
    expect(read(map).strokes?.map((s) => s.id)).toEqual(order);
    expect(
      list(map, 'strokes')
        .toArray()
        .every((m) => m instanceof Y.Map),
    ).toBe(true);
  });

  it('converges when two writers convert at once: every mark once, in its order', () => {
    const origin = createBoardDoc(boardId);
    const frame = oldFrame(origin, 4, 3);
    const before = readElement(frame);
    const a = new Y.Doc();
    const b = new Y.Doc();
    sync(origin, a);
    sync(origin, b);
    // Meanwhile someone draws on the frame as it was (an older client, offline).
    const c = new Y.Doc();
    sync(origin, c);
    const cFrame = roots(c).elements.get(frame.get('id') as string)!;
    list(cFrame, 'strokes').push([stroke(9)]);

    expect(prepareFrameMarks(a)).toBe(2);
    expect(prepareFrameMarks(b)).toBe(2);
    exchange(a, b);
    exchange(b, c);
    exchange(a, c);

    const id = frame.get('id') as string;
    const maps = [a, b, c].map((d) => roots(d).elements.get(id)!);
    // The same everywhere: each writer's copies side by side, the plain stroke drawn meanwhile.
    const json = maps.map((m) => m.toJSON());
    expect(json[1]).toEqual(json[0]);
    expect(json[2]).toEqual(json[0]);
    // Nothing lost: every stroke of before and the new one are there.
    const ids = new Set(read(maps[0]!).strokes?.map((s) => s.id));
    expect(ids).toEqual(
      new Set([...(before as FrameElement).strokes!.map((s) => s.id), 'stroke-9']),
    );

    // Both heal at once too: their deletions of the later copies agree, and the stroke drawn
    // meanwhile is converted twice, side by side. Nothing is lost, the first copies keep the order.
    const order = ['stroke-0', 'stroke-1', 'stroke-2', 'stroke-3', 'stroke-9'];
    expect(prepareFrameMarks(a)).toBe(2);
    expect(prepareFrameMarks(b)).toBe(2);
    exchange(a, b);
    expect(roots(a).elements.get(id)!.toJSON()).toEqual(roots(b).elements.get(id)!.toJSON());
    const firsts = [...new Set(read(roots(a).elements.get(id)!).strokes?.map((s) => s.id))];
    expect(firsts).toEqual(order);
    expect(read(roots(a).elements.get(id)!).shapes).toEqual((before as FrameElement).shapes);

    // The next conversion by one writer (the server) leaves one of each, in the order of before.
    expect(prepareFrameMarks(a)).toBe(1);
    exchange(a, b);
    for (const d of [a, b]) {
      const map = roots(d).elements.get(id)!;
      expect(read(map).strokes?.map((s) => s.id)).toEqual(order);
      expect(read(map).shapes).toEqual((before as FrameElement).shapes);
      expect(frameMarksDue(map)).toBe(false);
    }
  });

  it('checks Y.Map marks once, and again after a change of one (strict check, decision 0101)', () => {
    const doc = createBoardDoc(boardId);
    const map = oldFrame(doc, 2, 1);
    prepareFrameMarks(doc);
    expect(checkCard(map)).toEqual({ status: 'known' });
    const mark = list(map, 'strokes').get(1) as Y.Map<unknown>;
    mark.set('pressure', [1, 2]);
    expect(checkCard(map)).toMatchObject({ status: 'foreign' });
    mark.delete('pressure');
    expect(checkCard(map)).toEqual({ status: 'known' });
  });

  it('leaves frames without plain marks, and other cards, untouched', () => {
    const doc = createBoardDoc(boardId);
    const plan = new Y.Map<unknown>();
    doc.transact(() => {
      plan.set('type', 'plan');
      plan.set('strokes', Y.Array.from([stroke(1)]));
      roots(doc).elements.set('plan', plan);
    });
    expect(frameMarksDue(plan)).toBe(false);
    expect(prepareFrameMarks(doc)).toBe(0);
    expect(list(plan, 'strokes').get(0)).toEqual(stroke(1));
  });
});
