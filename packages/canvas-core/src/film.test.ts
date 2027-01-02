// SPDX-License-Identifier: MPL-2.0
import {
  ASPECT_RATIOS,
  checkCard,
  createBoardDoc,
  Element,
  hasStoredShape,
  MAX_STROKE_POINTS,
  prepareFrameMarks,
  readElement,
  roots,
  STROKE_GRID,
  UNSORTED,
  validateBoardDoc,
} from '@inkadra/doc-schema';
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { createElement, listElements, setElementView, updateElement } from './board.ts';
import {
  addFrame,
  addFramesFromPhotos,
  addScene,
  addScenes,
  addShape,
  addStroke,
  castAppearances,
  clearDrawing,
  clearStrokes,
  decodeStroke,
  encodeStroke,
  type FrameElement,
  formatDuration,
  frameLabels,
  frameLetter,
  isDrawn,
  MAX_FRAME_LENS,
  MAX_FRAME_NOTES,
  moveFrames,
  type PhotoFrameInput,
  removeShapes,
  removeStrokes,
  shapeHit,
  storyboardOf,
  strokeHit,
  toGrid,
  updateShapes,
  updateStrokes,
} from './film.ts';
import { BoardUndo } from './undo.ts';

const opts = { userId: null };
const boardId = '0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a10';

describe('storyboards', () => {
  it('adds many scenes with their frames after the existing ones, in one transaction', () => {
    const doc = createBoardDoc(boardId);
    const first = addScene(doc, { number: '2', title: 'Before' }, opts);
    let transactions = 0;
    doc.on('afterTransaction', () => transactions++);
    const added = addScenes(
      doc,
      [
        { title: '', location: 'Platform', frames: [{ action: 'A' }, { action: 'B' }] },
        { number: '9B', title: 'Booth', frames: [] },
        { title: '', frames: [{}] },
      ],
      { userId: 'u', origin: 'import' },
    );
    expect(transactions).toBe(1);
    const groups = storyboardOf(listElements(doc));
    expect(groups.map((g) => g.scene?.number)).toEqual(['2', '3', '9B', '10']);
    expect(groups[1]?.frames.map((f) => f.action)).toEqual(['A', 'B']);
    expect(groups[3]?.frames).toHaveLength(1);
    expect(added[0]?.x).toBeGreaterThan(first.x);
    expect(added[1]?.x).toBeGreaterThan(added[0]?.x ?? 0);
    for (const el of listElements(doc)) expect(Element.safeParse(el).success).toBe(true);
  });

  it('letters frames like a script: A to Z, then AA', () => {
    expect([0, 1, 25, 26, 27, 51, 52].map(frameLetter)).toEqual([
      'A',
      'B',
      'Z',
      'AA',
      'AB',
      'AZ',
      'BA',
    ]);
  });

  it('groups frames by scene in order and labels them', () => {
    const doc = createBoardDoc(boardId);
    const s4 = addScene(doc, { number: '4', title: 'Il binario' }, opts);
    const s5 = addScene(doc, { title: "Sala d'attesa" }, opts);
    expect(s5.number).toBe('5');
    expect(s5.x).toBeGreaterThan(s4.x);
    const a = addFrame(doc, s4.id, null, {}, opts);
    const c = addFrame(doc, s4.id, null, {}, opts);
    const b = addFrame(doc, s4.id, 1, { label: '4B-bis' }, opts);
    const loose = addFrame(doc, null, null, {}, opts);
    const groups = storyboardOf(listElements(doc));
    expect(groups.map((g) => g.scene?.number ?? null)).toEqual(['4', '5', null]);
    expect(groups[0]?.frames.map((f) => f.id)).toEqual([a.id, b.id, c.id]);
    const labels = frameLabels(groups);
    expect([a, b, c, loose].map((f) => labels.get(f.id))).toEqual(['4A', '4B-bis', '4C', '1']);
    expect(formatDuration(22_000)).toBe('0:22');

    moveFrames(doc, [c.id], s5.id, 0);
    const after = storyboardOf(listElements(doc));
    expect(after[1]?.frames.map((f) => f.id)).toEqual([c.id]);
    expect(frameLabels(after).get(c.id)).toBe('5A');
  });

  it('groups frames whatever the order they come in, and leaves out no orphan', () => {
    const doc = createBoardDoc(boardId);
    const scenes = [1, 2, 3].map(() => addScene(doc, {}, opts).id);
    const frames = scenes.flatMap((id) =>
      [0, 1, 2].map(() => addFrame(doc, id, null, {}, opts).id),
    );
    const orphan = addFrame(doc, null, null, {}, opts).id;
    updateElement(doc, orphan, { parent: 'goneAAAAAAAA' });
    const groups = storyboardOf(listElements(doc).reverse());
    expect(groups.map((g) => g.scene?.id ?? null)).toEqual([...scenes, null]);
    expect(groups.flatMap((g) => g.frames.map((f) => f.id))).toEqual([...frames, orphan]);
  });

  it('leaves omitted scenes out of the cast appearances until they are restored', () => {
    const doc = createBoardDoc(boardId);
    const kept = addScene(doc, { number: '1' }, opts);
    const omitted = addScene(doc, { number: '2', omitted: true }, opts);
    addFrame(doc, kept.id, null, { cast: ['Mara'] }, opts);
    addFrame(doc, omitted.id, null, { cast: ['Mara', 'Luca'] }, opts);
    expect(castAppearances(listElements(doc))).toEqual([
      { name: 'mara', frames: 1, scenes: ['1'] },
    ]);
    updateElement(doc, omitted.id, { omitted: undefined });
    expect(castAppearances(listElements(doc))).toEqual([
      { name: 'mara', frames: 2, scenes: ['1', '2'] },
      { name: 'luca', frames: 1, scenes: ['2'] },
    ]);
  });

  it('undoes a new frame in one step', () => {
    const doc = createBoardDoc(boardId);
    const undo = new Y.UndoManager(doc.getMap('elements'), { trackedOrigins: new Set(['me']) });
    const scene = addScene(doc, { number: '1' }, { userId: null, origin: 'me' });
    undo.stopCapturing();
    addFrame(doc, scene.id, 0, {}, { userId: null, origin: 'me' });
    expect(listElements(doc)).toHaveLength(2);
    undo.undo();
    expect(listElements(doc)).toHaveLength(1);
  });

  it('ignores explicit undefined number and title in addScene and addScenes', () => {
    const doc = createBoardDoc(boardId);
    addScene(doc, { number: '4', title: 'Station' }, opts);
    const next = addScene(doc, { number: undefined, title: undefined }, opts);
    expect(next.number).toBe('5');
    expect(next.title).toBe('');
    const [batch] = addScenes(doc, [{ number: undefined, title: undefined, frames: [] }], opts);
    expect(batch?.number).toBe('6');
    expect(batch?.title).toBe('');
    expect(listElements(doc).map((e) => e.id)).toContain(next.id);
    expect(listElements(doc).map((e) => e.id)).toContain(batch?.id);
  });
});

it('adds a frame between two frames two people added at once, with the same order key', () => {
  const doc = createBoardDoc(boardId);
  const scene = addScene(doc, {}, opts);
  const other = new Y.Doc();
  Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
  addFrame(doc, scene.id, null, {}, opts);
  addFrame(other, scene.id, null, {}, opts);
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
  const frame = addFrame(doc, scene.id, 1, {}, opts);
  const frames = listElements(doc).filter((e) => e.parent === scene.id);
  expect(frames).toHaveLength(3);
  expect(frames.every((f) => f.id === frame.id || f.z < frame.z)).toBe(true);
});

describe('pen strokes', () => {
  it('quantizes, simplifies and caps a line', () => {
    const straight = Array.from({ length: 500 }, (_, i) => ({ x: i / 499, y: 0.5 }));
    expect(encodeStroke(straight)).toEqual([0, 2048, STROKE_GRID, 2048]);
    const zigzag = Array.from({ length: 5000 }, (_, i) => ({ x: i / 4999, y: i % 2 ? 0.1 : 0.9 }));
    expect(encodeStroke(zigzag).length).toBeLessThanOrEqual(MAX_STROKE_POINTS * 2);
    expect(encodeStroke([{ x: 2, y: -1 }])).toEqual([STROKE_GRID, 0, STROKE_GRID, 0]);
    expect(decodeStroke([0, 2048, 4096, 4096])).toEqual([
      { x: 0, y: 0.5 },
      { x: 1, y: 1 },
    ]);
  });

  it('adds, hits and removes strokes on a frame, two people at once', () => {
    const doc = createBoardDoc(boardId);
    const frame = addFrame(doc, null, null, {}, opts);
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    const line = (y: number) => ({
      tool: 'pencil' as const,
      color: '#EDEDED',
      width: 4,
      points: encodeStroke([
        { x: 0.1, y },
        { x: 0.9, y },
      ]),
    });
    const mine = addStroke(doc, frame.id, line(0.2));
    addStroke(other, frame.id, line(0.8));
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
    const read = () =>
      Element.parse(listElements(doc).find((e) => e.id === frame.id)) as { strokes?: unknown[] };
    expect(read().strokes).toHaveLength(2);
    const strokes = (read().strokes ?? []) as Parameters<typeof strokeHit>[0][];
    expect(strokes.filter((s) => strokeHit(s, { x: 0.5, y: 0.21 }, 0.02))).toHaveLength(1);
    removeStrokes(doc, frame.id, [mine ?? '']);
    expect(read().strokes).toHaveLength(1);
    clearStrokes(doc, frame.id);
    expect(read().strokes).toHaveLength(0);
    // Plain field writes leave the drawing alone.
    updateElement(doc, frame.id, { lens: '85mm' });
    expect(read().strokes).toHaveLength(0);
  });
});

describe('frame shapes', () => {
  it('adds shapes and texts over the strokes, merges them and clears the whole drawing', () => {
    const doc = createBoardDoc(boardId);
    const frame = addFrame(doc, null, null, {}, opts);
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    const box = (kind: 'rect' | 'ellipse' | 'line' | 'arrow') => ({
      kind,
      color: '#E5484D',
      width: 4,
      x0: toGrid(0.2),
      y0: toGrid(0.2),
      x1: toGrid(0.6),
      y1: toGrid(0.6),
    });
    const rect = addShape(doc, frame.id, box('rect'));
    addShape(other, frame.id, box('arrow'));
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
    expect(addShape(doc, frame.id, { ...box('line'), kind: 'text', text: '  ' })).toBeNull();
    addShape(doc, frame.id, { ...box('line'), kind: 'text', text: 'Treno' });
    addStroke(doc, frame.id, {
      tool: 'pencil',
      color: '#EDEDED',
      width: 4,
      points: [0, 0, 10, 10],
    });
    const read = () =>
      Element.parse(listElements(doc).find((e) => e.id === frame.id)) as {
        shapes?: Parameters<typeof shapeHit>[0][];
        strokes?: unknown[];
      };
    expect(
      read()
        .shapes?.map((s) => s.kind)
        .sort(),
    ).toEqual(['arrow', 'rect', 'text']);
    removeShapes(doc, frame.id, [rect ?? '']);
    expect(read().shapes).toHaveLength(2);
    clearDrawing(doc, frame.id);
    expect(read().shapes).toHaveLength(0);
    expect(read().strokes).toHaveLength(0);
  });

  it('hits shapes on what they draw', () => {
    const shape = (kind: 'rect' | 'ellipse' | 'line' | 'text', text?: string) => ({
      id: 'shape_000001',
      kind,
      color: '#E5484D',
      width: 4,
      x0: toGrid(0.2),
      y0: toGrid(0.2),
      x1: toGrid(0.6),
      y1: toGrid(0.6),
      ...(text ? { text } : {}),
    });
    // A rectangle on its outline, not inside.
    expect(shapeHit(shape('rect'), { x: 0.4, y: 0.2 }, 0.01)).toBe(true);
    expect(shapeHit(shape('rect'), { x: 0.4, y: 0.4 }, 0.01)).toBe(false);
    // An ellipse on its outline: the left end of its width.
    expect(shapeHit(shape('ellipse'), { x: 0.2, y: 0.4 }, 0.01)).toBe(true);
    expect(shapeHit(shape('ellipse'), { x: 0.4, y: 0.4 }, 0.01)).toBe(false);
    expect(shapeHit(shape('line'), { x: 0.4, y: 0.4 }, 0.01)).toBe(true);
    expect(shapeHit(shape('line'), { x: 0.4, y: 0.2 }, 0.01)).toBe(false);
    // A text by its box, above the baseline.
    const text = { ...shape('text', 'Treno'), width: 40 };
    expect(shapeHit(text, { x: 0.25, y: 0.19 }, 0.005)).toBe(true);
    expect(shapeHit(text, { x: 0.25, y: 0.3 }, 0.005)).toBe(false);
  });
});

describe('frame marks edited at once (decision 0147)', () => {
  const sync = (from: Y.Doc, to: Y.Doc) =>
    Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));
  const exchange = (a: Y.Doc, b: Y.Doc) => {
    sync(a, b);
    sync(b, a);
  };
  const line = { tool: 'pencil' as const, color: '#EDEDED', width: 4, points: [10, 10, 90, 90] };
  const rect = {
    kind: 'rect' as const,
    color: '#E5484D',
    width: 4,
    x0: 100,
    y0: 100,
    x1: 300,
    y1: 300,
  };
  /** Two people with the same frame, one stroke and one shape on it. */
  function two() {
    const a = createBoardDoc(boardId);
    const frame = addFrame(a, null, null, {}, opts);
    const stroke = addStroke(a, frame.id, line) as string;
    const shape = addShape(a, frame.id, rect) as string;
    const b = new Y.Doc();
    sync(a, b);
    return { a, b, frame: frame.id, stroke, shape };
  }
  const read = (doc: Y.Doc, id: string) =>
    readElement(roots(doc).elements.get(id)!) as FrameElement;

  it('stores each mark as a Y.Map and moves it in place', () => {
    const { a, frame, stroke, shape } = two();
    const strokes = roots(a).elements.get(frame)!.get('strokes') as Y.Array<unknown>;
    const stored = strokes.get(0);
    expect(stored).toBeInstanceOf(Y.Map);
    expect(updateStrokes(a, frame, [{ id: stroke, points: [20, 20, 100, 100] }])).toBe(1);
    expect(updateShapes(a, frame, [{ id: shape, x0: 0, y0: 0, x1: 200, y1: 200 }])).toBe(1);
    // The same Y.Map, not a new entry.
    expect(strokes.get(0)).toBe(stored);
    expect(read(a, frame).strokes).toEqual([{ ...line, id: stroke, points: [20, 20, 100, 100] }]);
    expect(read(a, frame).shapes).toEqual([{ ...rect, id: shape, x0: 0, y0: 0, x1: 200, y1: 200 }]);
    // Out of the grid: refused, the mark stays as it was.
    expect(updateStrokes(a, frame, [{ id: stroke, points: [-1, 0, 5, 5] }])).toBe(0);
    expect(updateShapes(a, frame, [{ id: 'nope_00000', x0: 1 }])).toBe(0);
    expect(read(a, frame).strokes?.[0]?.points).toEqual([20, 20, 100, 100]);
  });

  it('keeps a mark erased while someone else moves it', () => {
    const { a, b, frame, stroke, shape } = two();
    removeStrokes(a, frame, [stroke]);
    removeShapes(a, frame, [shape]);
    updateStrokes(b, frame, [{ id: stroke, points: [500, 500, 900, 900] }]);
    updateShapes(b, frame, [{ id: shape, x0: 0, y0: 0, x1: 200, y1: 200 }]);
    exchange(a, b);
    for (const doc of [a, b]) {
      expect(read(doc, frame).strokes).toEqual([]);
      expect(read(doc, frame).shapes).toEqual([]);
    }
  });

  it('keeps one of two moves of one mark, whole and the same everywhere', () => {
    for (let run = 0; run < 8; run++) {
      const { a, b, frame, stroke, shape } = two();
      updateStrokes(a, frame, [{ id: stroke, points: [1, 1, 2, 2] }]);
      updateShapes(a, frame, [{ id: shape, x0: 1, y0: 1, x1: 11, y1: 11 }]);
      updateStrokes(b, frame, [{ id: stroke, points: [7, 7, 8, 8] }]);
      updateShapes(b, frame, [{ id: shape, x0: 7, y0: 7, x1: 77, y1: 77 }]);
      exchange(a, b);
      const [one, other] = [read(a, frame), read(b, frame)];
      expect(one).toEqual(other);
      expect(one.strokes).toHaveLength(1);
      expect([
        [1, 1, 2, 2],
        [7, 7, 8, 8],
      ]).toContainEqual(one.strokes?.[0]?.points);
      const s = one.shapes?.[0];
      expect([
        [1, 1, 11, 11],
        [7, 7, 77, 77],
      ]).toContainEqual([s?.x0, s?.y0, s?.x1, s?.y1]);
    }
  });

  it('keeps both of two people changing different fields of one mark', () => {
    const { a, b, frame, shape } = two();
    updateShapes(a, frame, [{ id: shape, x0: 0, y0: 0, x1: 200, y1: 200 }]);
    updateShapes(b, frame, [{ id: shape, color: '#1C1C1E' }]);
    exchange(a, b);
    expect(read(a, frame).shapes).toEqual([
      { ...rect, id: shape, color: '#1C1C1E', x0: 0, y0: 0, x1: 200, y1: 200 },
    ]);
  });

  it('moves and erases marks of a frame written before schema 29, then converted', () => {
    const a = createBoardDoc(boardId);
    const frame = addFrame(a, null, null, {}, opts);
    const strokes = roots(a).elements.get(frame.id)!.get('strokes') as Y.Array<unknown>;
    strokes.push([
      { ...line, id: 'old_stroke_1' },
      { ...line, id: 'old_stroke_2' },
    ]);
    // Before the server converts it, a move still works, in place.
    expect(updateStrokes(a, frame.id, [{ id: 'old_stroke_2', points: [0, 0, 1, 1] }])).toBe(1);
    expect(read(a, frame.id).strokes?.map((s) => s.id)).toEqual(['old_stroke_1', 'old_stroke_2']);
    prepareFrameMarks(a);
    const b = new Y.Doc();
    sync(a, b);
    removeStrokes(a, frame.id, ['old_stroke_1']);
    updateStrokes(b, frame.id, [{ id: 'old_stroke_1', points: [5, 5, 6, 6] }]);
    exchange(a, b);
    expect(read(b, frame.id).strokes).toEqual([
      { ...line, id: 'old_stroke_2', points: [0, 0, 1, 1] },
    ]);
  });
});

describe('frame marks: fields written and undo (decision 0147)', () => {
  const sync = (from: Y.Doc, to: Y.Doc) =>
    Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));
  const line = { tool: 'pencil' as const, color: '#EDEDED', width: 4, points: [10, 10, 90, 90] };
  const LOCAL = Symbol('local');
  const read = (doc: Y.Doc, id: string) =>
    readElement(roots(doc).elements.get(id)!) as FrameElement;
  const listOf = (doc: Y.Doc, id: string) =>
    roots(doc).elements.get(id)!.get('strokes') as Y.Array<unknown>;

  it('writes only the fields of the schema, and keeps those the mark already holds', () => {
    const doc = createBoardDoc(boardId);
    const frame = addFrame(doc, null, null, {}, opts);
    const id = addStroke(doc, frame.id, line) as string;
    const mark = listOf(doc, frame.id).get(0) as Y.Map<unknown>;
    // A field a newer build wrote: this build keeps it, the card is foreign to it.
    mark.set('pressure', [1]);
    const change = { id, points: [1, 1, 2, 2], pressure: [9], extra: true };
    expect(updateStrokes(doc, frame.id, [change as never])).toBe(1);
    expect(mark.get('points')).toEqual([1, 1, 2, 2]);
    expect(mark.get('pressure')).toEqual([1]);
    expect(mark.has('extra')).toBe(false);
    mark.delete('pressure');
    updateStrokes(doc, frame.id, [{ id, points: [3, 3, 4, 4], extra: 1 } as never]);
    expect(checkCard(roots(doc).elements.get(frame.id)!)).toEqual({ status: 'known' });
    // Clearing an optional field.
    updateStrokes(doc, frame.id, [{ id, opacity: 0.5 }]);
    updateStrokes(doc, frame.id, [{ id, opacity: undefined }]);
    expect(mark.has('opacity')).toBe(false);
  });

  it('undoes and redoes each edit of a converted drawing', () => {
    const doc = createBoardDoc(boardId);
    const frame = addFrame(doc, null, null, {}, opts);
    const undo = new Y.UndoManager(roots(doc).elements, {
      trackedOrigins: new Set([LOCAL]),
      captureTimeout: 0,
    });
    const id = addStroke(doc, frame.id, line, LOCAL) as string;
    const shape = addShape(
      doc,
      frame.id,
      { kind: 'rect', color: '#E5484D', width: 4, x0: 1, y0: 1, x1: 9, y1: 9 },
      LOCAL,
    ) as string;
    updateStrokes(doc, frame.id, [{ id, points: [5, 5, 6, 6] }], LOCAL);
    updateShapes(doc, frame.id, [{ id: shape, x0: 2, x1: 8 }], LOCAL);
    removeStrokes(doc, frame.id, [id], LOCAL);
    clearDrawing(doc, frame.id, LOCAL);
    expect(read(doc, frame.id)).toMatchObject({ strokes: [], shapes: [] });
    undo.undo(); // clear
    expect(read(doc, frame.id).shapes?.[0]).toMatchObject({ x0: 2, x1: 8 });
    undo.undo(); // erase
    expect(read(doc, frame.id).strokes).toEqual([{ ...line, id, points: [5, 5, 6, 6] }]);
    undo.undo(); // shape move
    expect(read(doc, frame.id).shapes?.[0]).toMatchObject({ x0: 1, x1: 9 });
    undo.undo(); // stroke move
    expect(read(doc, frame.id).strokes).toEqual([{ ...line, id }]);
    expect(listOf(doc, frame.id).get(0)).toBeInstanceOf(Y.Map);
    undo.undo(); // shape
    undo.undo(); // stroke
    expect(read(doc, frame.id)).toMatchObject({ strokes: [], shapes: [] });
    for (let i = 0; i < 6; i++) undo.redo();
    expect(read(doc, frame.id)).toMatchObject({ strokes: [], shapes: [] });
    undo.undo();
    undo.undo();
    expect(read(doc, frame.id).strokes).toEqual([{ ...line, id, points: [5, 5, 6, 6] }]);
    undo.destroy();
  });

  it('converges when a move of a plain mark is undone, converted by the server, then redone', () => {
    for (const serverFirst of [true, false]) {
      const client = createBoardDoc(boardId);
      client.clientID = serverFirst ? 200 : 100;
      const frame = addFrame(client, null, null, {}, opts);
      listOf(client, frame.id).push([{ ...line, id: 'old_stroke_1' }]);
      const server = new Y.Doc();
      server.clientID = serverFirst ? 100 : 200;
      sync(client, server);
      const undo = new Y.UndoManager(roots(client).elements, {
        trackedOrigins: new Set([LOCAL]),
        captureTimeout: 0,
      });
      updateStrokes(client, frame.id, [{ id: 'old_stroke_1', points: [1, 1, 2, 2] }], LOCAL);
      undo.undo();
      // Meanwhile the server converts the plain mark the undo brought back.
      sync(client, server);
      prepareFrameMarks(server);
      undo.redo();
      sync(client, server);
      sync(server, client);
      // Two copies with one id until the server's next conversion keeps the first.
      prepareFrameMarks(server);
      sync(server, client);
      const [one, other] = [read(client, frame.id), read(server, frame.id)];
      expect(one).toEqual(other);
      expect(one.strokes).toHaveLength(1);
      // shortcut: the redo is dropped when the server's copy sorts first (lower client id); the
      // mark is then where it was before the move. Only in the moment before a conversion.
      expect(one.strokes?.[0]?.points).toEqual(serverFirst ? line.points : [1, 1, 2, 2]);
      undo.destroy();
    }
  });
});

describe('isDrawn', () => {
  it('counts a frame with a picture, strokes or shapes as drawn', () => {
    expect(isDrawn({})).toBe(false);
    expect(isDrawn({ assetId: '', strokes: [], shapes: [] })).toBe(false);
    expect(isDrawn({ assetId: 'asset' })).toBe(true);
    expect(isDrawn({ strokes: [{} as never] })).toBe(true);
    expect(isDrawn({ shapes: [{} as never] })).toBe(true);
  });
});

describe('addFrame view reuse', () => {
  it('reads the registered element view once before entering doc.transact', () => {
    const doc = createBoardDoc(boardId);
    const scene = addScene(doc, { number: '1', title: 'Int.' }, opts);
    const first = addFrame(doc, scene.id, null, { action: 'First' }, opts);
    const third = addFrame(doc, scene.id, null, { action: 'Third' }, opts);
    const view = vi.fn(() => {
      expect(doc._transaction).toBeNull();
      return listElements(doc);
    });
    const unset = setElementView(doc, view);
    try {
      const middle = addFrame(doc, scene.id, 1, { action: 'Middle' }, opts);
      expect(view).toHaveBeenCalledTimes(1);
      const frames = storyboardOf(listElements(doc))[0]?.frames.map((f) => f.id);
      expect(frames).toEqual([first.id, middle.id, third.id]);
    } finally {
      unset();
    }
  });
});

describe('addFramesFromPhotos', () => {
  const LOCAL = Symbol('local');
  const sync = (from: Y.Doc, to: Y.Doc) =>
    Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));
  const exchange = (a: Y.Doc, b: Y.Doc) => {
    sync(a, b);
    sync(b, a);
  };

  it('appends frames in input order after existing frames without touching existing ones', () => {
    const doc = createBoardDoc(boardId);
    const scene = addScene(doc, { number: '3', title: 'Platform' }, opts);
    const existing1 = addFrame(
      doc,
      scene.id,
      null,
      { assetId: 'existing-a', aspect: '16:9', lens: '24mm', notes: 'Opening wide' },
      opts,
    );
    const existing2 = addFrame(
      doc,
      scene.id,
      null,
      { assetId: 'existing-b', aspect: '16:9', action: 'Walks in' },
      opts,
    );
    addStroke(doc, existing1.id, {
      tool: 'pencil',
      color: '#EDEDED',
      width: 4,
      points: [10, 10, 50, 50],
    });
    const before1 = readElement(roots(doc).elements.get(existing1.id)!);
    const before2 = readElement(roots(doc).elements.get(existing2.id)!);

    let transactions = 0;
    doc.on('afterTransaction', () => transactions++);
    const photos: PhotoFrameInput[] = [
      { assetId: 'photo-3', aspect: '2.39', lens: '35mm', notes: 'Reverse angle' },
      { assetId: 'photo-1', aspect: '2.39', lens: '50mm' },
      { assetId: 'photo-2', aspect: '2.39', notes: 'Close on hands' },
    ];
    const result = addFramesFromPhotos(doc, { sceneId: scene.id }, photos, {
      userId: 'u1',
      origin: LOCAL,
    });

    expect(transactions).toBe(1);
    expect(result.scene?.id).toBe(scene.id);
    expect(result.frames).toHaveLength(3);
    expect(result.frames.map((f) => f.assetId)).toEqual(['photo-3', 'photo-1', 'photo-2']);
    expect(result.frames.map((f) => f.lens)).toEqual(['35mm', '50mm', undefined]);
    expect(result.frames.map((f) => f.notes)).toEqual([
      'Reverse angle',
      undefined,
      'Close on hands',
    ]);
    expect(result.frames.every((f) => f.createdBy === 'u1' && f.parent === scene.id)).toBe(true);

    const groups = storyboardOf(listElements(doc));
    expect(groups).toHaveLength(1);
    expect(groups[0]?.frames.map((f) => f.assetId)).toEqual([
      'existing-a',
      'existing-b',
      'photo-3',
      'photo-1',
      'photo-2',
    ]);
    expect(groups[0]?.frames.map((f) => frameLabels(groups).get(f.id))).toEqual([
      '3A',
      '3B',
      '3C',
      '3D',
      '3E',
    ]);

    // Existing frames are completely untouched.
    expect(readElement(roots(doc).elements.get(existing1.id)!)).toEqual(before1);
    expect(readElement(roots(doc).elements.get(existing2.id)!)).toEqual(before2);

    // Every new frame passes strict validation and has valid Yjs storage shape.
    expect(validateBoardDoc(doc)).toEqual([]);
    for (const frame of result.frames) {
      const map = roots(doc).elements.get(frame.id)!;
      expect(checkCard(map)).toEqual({ status: 'known' });
      expect(hasStoredShape(map)).toBe(true);
    }
  });

  it('creates a new scene positioned after existing scenes with frames in order in one transaction', () => {
    const doc = createBoardDoc(boardId);
    const first = addScene(doc, { number: '4', title: 'Earlier' }, opts);
    let transactions = 0;
    doc.on('afterTransaction', () => transactions++);

    const result = addFramesFromPhotos(
      doc,
      { newScene: { title: 'Rooftop', setting: 'ext', time: 'dusk' } },
      [
        { assetId: 'p1', aspect: '1.85', lens: '28mm' },
        { assetId: 'p2', aspect: '1.85', lens: '75mm', notes: 'Silhouette' },
      ],
      { userId: 'u2', origin: LOCAL },
    );

    expect(transactions).toBe(1);
    expect(result.scene).not.toBeNull();
    expect(result.scene?.number).toBe('5');
    expect(result.scene?.title).toBe('Rooftop');
    expect(result.scene?.setting).toBe('ext');
    expect(result.scene?.time).toBe('dusk');
    expect(result.scene?.x).toBeGreaterThan(first.x + first.w);
    expect(result.frames.map((f) => f.assetId)).toEqual(['p1', 'p2']);
    expect(result.frames.every((f) => f.parent === result.scene?.id)).toBe(true);

    const groups = storyboardOf(listElements(doc));
    expect(groups.map((g) => g.scene?.number)).toEqual(['4', '5']);
    expect(groups[1]?.frames.map((f) => f.assetId)).toEqual(['p1', 'p2']);
    expect(validateBoardDoc(doc)).toEqual([]);
  });

  it('changes nothing when given an empty photo list', () => {
    const doc = createBoardDoc(boardId);
    const scene = addScene(doc, { number: '1', title: 'Hall' }, opts);
    const existing = addFrame(doc, scene.id, null, { assetId: 'keep' }, opts);
    const undo = new BoardUndo(roots(doc).elements, {
      trackedOrigins: new Set([LOCAL]),
      captureTimeout: 0,
    });
    let transactions = 0;
    doc.on('afterTransaction', () => transactions++);

    const onExisting = addFramesFromPhotos(doc, { sceneId: scene.id }, [], {
      userId: 'u1',
      origin: LOCAL,
    });
    const onNew = addFramesFromPhotos(doc, { newScene: { title: 'Unused' } }, [], {
      userId: 'u1',
      origin: LOCAL,
    });

    expect(transactions).toBe(0);
    expect(onExisting).toEqual({ scene, frames: [] });
    expect(onNew).toEqual({ scene: null, frames: [] });
    expect(undo.undoStack).toHaveLength(0);
    expect(listElements(doc).map((e) => e.id)).toEqual([scene.id, existing.id]);
    undo.destroy();
  });

  it('removes all added frames (and new scene) with a single undo, and restores them on redo', () => {
    const doc = createBoardDoc(boardId);
    const undo = new BoardUndo(roots(doc).elements, {
      trackedOrigins: new Set([LOCAL]),
      captureTimeout: 0,
    });
    const scene = addScene(doc, { number: '1', title: 'Lobby' }, { userId: 'u', origin: LOCAL });
    const existing = addFrame(
      doc,
      scene.id,
      null,
      { assetId: 'before' },
      { userId: 'u', origin: LOCAL },
    );

    // 1. Existing scene batch
    addFramesFromPhotos(
      doc,
      { sceneId: scene.id },
      [
        { assetId: 'p1', aspect: '16:9', lens: '35mm' },
        { assetId: 'p2', aspect: '16:9', lens: '50mm' },
        { assetId: 'p3', aspect: '16:9', lens: '85mm' },
      ],
      { userId: 'u', origin: LOCAL },
    );
    expect(storyboardOf(listElements(doc))[0]?.frames.map((f) => f.assetId)).toEqual([
      'before',
      'p1',
      'p2',
      'p3',
    ]);

    undo.undo();
    expect(storyboardOf(listElements(doc))[0]?.frames.map((f) => f.id)).toEqual([existing.id]);

    undo.redo();
    expect(storyboardOf(listElements(doc))[0]?.frames.map((f) => f.assetId)).toEqual([
      'before',
      'p1',
      'p2',
      'p3',
    ]);

    // 2. New scene batch
    addFramesFromPhotos(
      doc,
      { newScene: { title: 'Exterior' } },
      [
        { assetId: 'n1', aspect: '2.39' },
        { assetId: 'n2', aspect: '2.39' },
      ],
      { userId: 'u', origin: LOCAL },
    );
    expect(storyboardOf(listElements(doc))).toHaveLength(2);

    undo.undo();
    expect(storyboardOf(listElements(doc))).toHaveLength(1);
    expect(listElements(doc).map((e) => e.id)).not.toContain('n1');

    undo.redo();
    const afterRedo = storyboardOf(listElements(doc));
    expect(afterRedo).toHaveLength(2);
    expect(afterRedo[1]?.frames.map((f) => f.assetId)).toEqual(['n1', 'n2']);
    expect(validateBoardDoc(doc)).toEqual([]);
    undo.destroy();
  });

  it('refuses a missing, wrong or invalid target and invalid photos without writing anything', () => {
    const doc = createBoardDoc(boardId);
    const scene = addScene(doc, { number: '1', title: 'Set' }, opts);
    const column = createElement(doc, 'column', { x: 0, y: 0 }, { title: 'Col' }, opts);
    const frame = addFrame(doc, scene.id, null, { assetId: 'a0' }, opts);
    const note = createElement(doc, 'note', { x: 0, y: 0 }, {}, opts);
    // Corrupted map claiming to be a scene
    roots(doc).elements.set('bad_scene_id', new Y.Map<unknown>([['type', 'scene']]));

    const snapshot = Y.encodeStateAsUpdate(doc);
    let transactions = 0;
    doc.on('afterTransaction', () => transactions++);
    const sample: PhotoFrameInput[] = [{ assetId: 'p1', aspect: '16:9' }];

    // Missing or wrong targets
    expect(() => addFramesFromPhotos(doc, { sceneId: 'missing_scene' }, sample, opts)).toThrow();
    expect(() => addFramesFromPhotos(doc, { sceneId: 'missing_scene' }, [], opts)).toThrow();
    expect(() => addFramesFromPhotos(doc, { sceneId: '' }, sample, opts)).toThrow();
    expect(() => addFramesFromPhotos(doc, { sceneId: UNSORTED }, sample, opts)).toThrow();
    expect(() => addFramesFromPhotos(doc, { sceneId: column.id }, sample, opts)).toThrow();
    expect(() => addFramesFromPhotos(doc, { sceneId: frame.id }, sample, opts)).toThrow();
    expect(() => addFramesFromPhotos(doc, { sceneId: note.id }, sample, opts)).toThrow();
    expect(() => addFramesFromPhotos(doc, { sceneId: 'bad_scene_id' }, sample, opts)).toThrow();
    expect(() => addFramesFromPhotos(doc, {} as never, sample, opts)).toThrow();
    expect(() =>
      addFramesFromPhotos(doc, { sceneId: scene.id, newScene: {} } as never, sample, opts),
    ).toThrow();
    expect(() => addFramesFromPhotos(doc, { newScene: null as never }, sample, opts)).toThrow();
    // Invalid newScene fields refused even when photos is empty
    expect(() =>
      addFramesFromPhotos(doc, { newScene: { title: 'x'.repeat(201) } }, [], opts),
    ).toThrow();
    expect(() =>
      addFramesFromPhotos(doc, { newScene: { number: '1'.repeat(13) } }, sample, opts),
    ).toThrow();

    // Invalid photo midway through a batch writes nothing (atomic)
    expect(() =>
      addFramesFromPhotos(
        doc,
        { sceneId: scene.id },
        [
          { assetId: 'valid-first', aspect: '16:9' },
          { assetId: '   ', aspect: '16:9' },
        ],
        opts,
      ),
    ).toThrow();
    expect(() =>
      addFramesFromPhotos(
        doc,
        { newScene: { title: 'Should not exist' } },
        [
          { assetId: 'valid-first', aspect: '16:9' },
          { assetId: 'bad-aspect', aspect: '21:9' as never },
        ],
        opts,
      ),
    ).toThrow();
    expect(() =>
      addFramesFromPhotos(
        doc,
        { sceneId: scene.id },
        [{ assetId: 'bad-lens', aspect: '16:9', lens: 50 as never }],
        opts,
      ),
    ).toThrow();
    expect(() =>
      addFramesFromPhotos(
        doc,
        { sceneId: scene.id },
        [{ assetId: 'bad-notes', aspect: '16:9', notes: 123 as never }],
        opts,
      ),
    ).toThrow();
    expect(() => addFramesFromPhotos(doc, { sceneId: scene.id }, [null as never], opts)).toThrow();

    expect(transactions).toBe(0);
    expect(Y.encodeStateAsUpdate(doc)).toEqual(snapshot);
  });

  it('converges when two clients add photos concurrently to the same scene or board', () => {
    const a = createBoardDoc(boardId);
    const scene = addScene(a, { number: '1', title: 'Street' }, opts);
    const existing = addFrame(a, scene.id, null, { assetId: 'seed' }, opts);
    const b = new Y.Doc();
    sync(a, b);

    // Both clients append batches concurrently to the same existing scene
    const fromA = addFramesFromPhotos(
      a,
      { sceneId: scene.id },
      [
        { assetId: 'a-1', aspect: '2.39', lens: '35mm' },
        { assetId: 'a-2', aspect: '2.39', lens: '50mm' },
      ],
      { userId: 'alice', origin: 'a' },
    );
    const fromB = addFramesFromPhotos(
      b,
      { sceneId: scene.id },
      [
        { assetId: 'b-1', aspect: '16:9', lens: '24mm' },
        { assetId: 'b-2', aspect: '16:9', lens: '85mm' },
      ],
      { userId: 'bob', origin: 'b' },
    );

    exchange(a, b);

    const groupsA = storyboardOf(listElements(a));
    const groupsB = storyboardOf(listElements(b));
    expect(groupsA).toEqual(groupsB);

    const assets = groupsA[0]?.frames.map((f) => f.assetId) ?? [];
    expect(assets).toHaveLength(5);
    expect(assets[0]).toBe('seed');
    expect(assets.indexOf('a-1')).toBeLessThan(assets.indexOf('a-2'));
    expect(assets.indexOf('b-1')).toBeLessThan(assets.indexOf('b-2'));
    expect(groupsA[0]?.frames[0]?.id).toBe(existing.id);
    expect(new Set(groupsA[0]?.frames.map((f) => f.id))).toEqual(
      new Set([existing.id, ...fromA.frames.map((f) => f.id), ...fromB.frames.map((f) => f.id)]),
    );

    // A later addition after convergence lands after all concurrent frames
    const later = addFramesFromPhotos(
      a,
      { sceneId: scene.id },
      [{ assetId: 'after-merge', aspect: '16:9' }],
      { userId: 'alice', origin: 'a' },
    );
    exchange(a, b);
    expect(storyboardOf(listElements(b))[0]?.frames.at(-1)?.id).toBe(later.frames[0]?.id);

    // Concurrent new scenes on the same board also converge cleanly
    addFramesFromPhotos(a, { newScene: { title: 'From A' } }, [{ assetId: 'na-1' }], opts);
    addFramesFromPhotos(b, { newScene: { title: 'From B' } }, [{ assetId: 'nb-1' }], opts);
    exchange(a, b);
    expect(storyboardOf(listElements(a))).toEqual(storyboardOf(listElements(b)));
    expect(storyboardOf(listElements(a))).toHaveLength(3);
    expect(validateBoardDoc(a)).toEqual([]);
    expect(validateBoardDoc(b)).toEqual([]);
  });

  it('handles lens and notes over the schema limit cleanly without breaking the document', () => {
    const doc = createBoardDoc(boardId);
    const scene = addScene(doc, { number: '1', title: 'Optics' }, opts);
    const exactLens = 'L'.repeat(MAX_FRAME_LENS);
    const longLens = 'Anamorphic Full Frame Prime 40mm T2.3 1.8x Squeeze + 0.71x Focal Reducer';
    const spacedBoundary = `${'A'.repeat(MAX_FRAME_LENS - 2)}   extra words`;
    const astralBoundary = `${'B'.repeat(MAX_FRAME_LENS - 2)}🎥tail`;
    const longNotes = 'N'.repeat(MAX_FRAME_NOTES + 50);

    const { frames } = addFramesFromPhotos(
      doc,
      { sceneId: scene.id },
      [
        { assetId: 'exact', aspect: '2.39', lens: `  ${exactLens}  ` },
        { assetId: 'long', aspect: '2.39', lens: longLens, notes: longNotes },
        { assetId: 'spaced', aspect: '16:9', lens: spacedBoundary },
        { assetId: 'astral', aspect: '16:9', lens: astralBoundary },
        { assetId: 'blank', aspect: '16:9', lens: '   ', notes: '\t\n ' },
      ],
      opts,
    );

    expect(frames[0]?.lens).toBe(exactLens);
    expect(frames[1]?.lens?.length).toBeLessThanOrEqual(MAX_FRAME_LENS);
    expect(frames[1]?.lens?.endsWith('…')).toBe(true);
    expect(frames[1]?.lens).toBe(`${longLens.slice(0, MAX_FRAME_LENS - 1).trimEnd()}…`);
    expect(frames[1]?.notes?.length).toBe(MAX_FRAME_NOTES);
    expect(frames[1]?.notes?.endsWith('…')).toBe(true);
    // No trailing space before ellipsis
    expect(frames[2]?.lens).toBe(`${'A'.repeat(MAX_FRAME_LENS - 2)}…`);
    // Astral character at the cut boundary is not split into a lone surrogate
    expect(frames[3]?.lens).toBe(`${'B'.repeat(MAX_FRAME_LENS - 2)}…`);
    expect(() => encodeURIComponent(frames[3]?.lens ?? '')).not.toThrow();
    // Whitespace-only lens and notes are omitted
    expect(frames[4]?.lens).toBeUndefined();
    expect(frames[4]?.notes).toBeUndefined();
    expect(roots(doc).elements.get(frames[4]!.id)?.has('lens')).toBe(false);
    expect(roots(doc).elements.get(frames[4]!.id)?.has('notes')).toBe(false);

    expect(validateBoardDoc(doc)).toEqual([]);
    for (const frame of frames) {
      expect(Element.safeParse(frame).success).toBe(true);
      expect(checkCard(roots(doc).elements.get(frame.id)!)).toEqual({ status: 'known' });
    }
  });

  it('preserves mixed aspects across frames and allows omitting aspect to inherit board aspect', () => {
    const doc = createBoardDoc(boardId);
    const scene = addScene(doc, { number: '1', title: 'Mixed' }, opts);
    const photos: PhotoFrameInput[] = [
      ...ASPECT_RATIOS.map((aspect, i) => ({ assetId: `asset-${i}`, aspect })),
      { assetId: 'asset-board-default' },
    ];

    const { frames } = addFramesFromPhotos(doc, { sceneId: scene.id }, photos, opts);
    const stored = storyboardOf(listElements(doc))[0]?.frames ?? [];

    expect(frames.map((f) => f.aspect)).toEqual([...ASPECT_RATIOS, undefined]);
    expect(stored.map((f) => f.aspect)).toEqual([...ASPECT_RATIOS, undefined]);
    expect(roots(doc).elements.get(frames.at(-1)!.id)?.has('aspect')).toBe(false);
    expect(validateBoardDoc(doc)).toEqual([]);
  });

  it('reads the registered element view once before entering doc.transact', () => {
    const doc = createBoardDoc(boardId);
    const scene = addScene(doc, { number: '1', title: 'View' }, opts);
    const view = vi.fn(() => {
      expect(doc._transaction).toBeNull();
      return listElements(doc);
    });
    const unset = setElementView(doc, view);
    try {
      const { frames } = addFramesFromPhotos(
        doc,
        { sceneId: scene.id },
        [
          { assetId: 'v1', aspect: '16:9' },
          { assetId: 'v2', aspect: '4:3' },
        ],
        opts,
      );
      expect(view).toHaveBeenCalledTimes(1);
      expect(frames).toHaveLength(2);
    } finally {
      unset();
    }
  });
});
