// SPDX-License-Identifier: MPL-2.0
import { expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  addElement,
  frameMarkMap,
  readElement,
  readElementSteps,
  roots,
  tableRowMap,
} from './doc.ts';
import {
  Element,
  FrameShape,
  MAX_PLAN_CIRCUITS,
  MAX_SHAPES,
  MAX_STROKES,
  MAX_TABLE_CELL,
  PlanIcon,
} from './elements.ts';
import { generateReferenceBoard } from './reference-board.ts';
import { checkCard } from './strict.ts';

/** readElement as it was before lists were read item by item: the whole card through Zod. */
function wholeCard(map: Y.Map<unknown>): Element | null {
  const plain: Record<string, unknown> = {};
  for (const [key, value] of map.entries()) {
    if (value instanceof Y.XmlFragment) continue;
    plain[key] = value instanceof Y.AbstractType ? value.toJSON() : value;
  }
  const result = Element.safeParse(plain);
  return result.success ? result.data : null;
}

/** Same result, same key order, read after read. */
const same = (map: Y.Map<unknown>) => {
  const expected = JSON.stringify(wholeCard(map));
  expect(JSON.stringify(readElement(map))).toBe(expected);
  expect(JSON.stringify(readElement(map))).toBe(expected);
  const steps = readElementSteps(map);
  let step = steps.next();
  while (!step.done) {
    expect(step.value).toBeUndefined();
    step = steps.next();
  }
  expect(JSON.stringify(step.value)).toBe(expected);
};

const stroke = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  tool: 'pencil',
  color: '#202020',
  width: 3,
  points: [1, 2, 3, 4],
  ...extra,
});
const base = { x: 0, y: 0, w: 240, z: 'a0', parent: null, createdBy: null, createdAt: 1 };

it('reads every card of the reference board as the whole-card parse does', {
  timeout: 30_000,
}, () => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, generateReferenceBoard('small', 3).update);
  for (const map of roots(doc).elements.values()) same(map);
  // A board with a real history: about 4 s on a CI runner, past the default 5 s when it is busy.
});

it('reads a table first read detached, then attached with an edited cell in one transaction', () => {
  const id = 'table0000000000000000';
  const column = 'col000000000000000000';
  const row = tableRowMap({ id: `row${'0'.repeat(18)}`, cells: { [column]: 'old' } });
  const table = new Y.Map<unknown>(
    Object.entries({
      ...base,
      id,
      type: 'table',
      columns: Y.Array.from([new Y.Map<unknown>([['id', column]])]),
      rows: Y.Array.from([row]),
    }),
  );
  readElement(table);
  const doc = new Y.Doc();
  doc.transact(() => {
    roots(doc).elements.set(id, table);
    (row.get('cells') as Y.Map<string>).set(column, 'new');
  });
  same(table);
  expect(JSON.stringify(readElement(table))).toContain('"new"');
});

it('follows strokes and rows as they change, bad items included', () => {
  const doc = new Y.Doc();
  const { elements } = roots(doc);
  const frame = new Y.Map<unknown>(
    Object.entries({ ...base, id: 'frame0000000000000000', type: 'frame' }),
  );
  const plan = new Y.Map<unknown>(
    Object.entries({ ...base, id: 'plan00000000000000000', type: 'plan' }),
  );
  const table = new Y.Map<unknown>(
    Object.entries({
      ...base,
      id: 'table0000000000000000',
      type: 'table',
      columns: Y.Array.from([new Y.Map<unknown>([['id', 'col000000000000000000']])]),
    }),
  );
  elements.set('frame0000000000000000', frame);
  elements.set('plan00000000000000000', plan);
  elements.set('table0000000000000000', table);
  const frameStrokes = new Y.Array<unknown>();
  const planStrokes = new Y.Array<unknown>();
  const rows = new Y.Array<Y.Map<unknown>>();
  frame.set('strokes', frameStrokes);
  plan.set('strokes', planStrokes);
  table.set('rows', rows);
  // Register before the cache's invalidation hook: reads in deep observers must be current.
  elements.observeDeep(() => same(table));
  doc.on('beforeObserverCalls', () => same(table));
  const check = () => {
    for (const map of [frame, plan, table]) same(map);
  };

  check();
  frameStrokes.push([
    stroke('s0000000000000000000a'),
    stroke('s0000000000000000000b', { layer: 'x' }),
  ]);
  planStrokes.push([stroke('s0000000000000000000c', { layer: 'set' })]);
  rows.push([
    tableRowMap({ id: 'row00000000000000000a', cells: { col000000000000000000: 'uno' } }),
  ]);
  check();
  // A bad stroke fails a frame but is left out of a plan.
  frameStrokes.push([stroke('s0000000000000000000d', { color: 'red' })]);
  planStrokes.push([stroke('s0000000000000000000e', { width: 0 }), 7, null]);
  check();
  expect(readElement(frame)).toBeNull();
  frameStrokes.delete(2, 1);
  check();
  expect(readElement(frame)).not.toBeNull();
  // Past the limit a frame fails and a plan is cut.
  const many = Array.from({ length: MAX_STROKES + 1 }, (_, i) =>
    stroke(`m${String(i).padStart(20, '0')}`),
  );
  frameStrokes.push(many);
  planStrokes.push(many);
  check();
  frameStrokes.delete(0, frameStrokes.length);
  planStrokes.delete(0, planStrokes.length);
  check();
  // A cell edited in place, too long, fixed, a key the schema does not know, the row removed.
  const cells = rows.get(0).get('cells') as Y.Map<string>;
  doc.transact(() => {
    cells.set('col000000000000000000', 'x'.repeat(MAX_TABLE_CELL + 1));
    expect(readElement(table)).toBeNull();
    cells.set('col000000000000000000', 'inside');
    same(table);
    cells.set('second', 'changed after an earlier cached read in the same transaction');
    same(table);
  });
  const remote = new Y.Doc();
  Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
  const remoteRows = roots(remote)
    .elements.get(table.get('id') as string)!
    .get('rows') as Y.Array<Y.Map<unknown>>;
  (remoteRows.get(0).get('cells') as Y.Map<string>).set('second', 'remote');
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc)));
  same(table);
  remote.destroy();
  // Yjs does not record changes to a type created in the same transaction: a row added, read,
  // then edited must not keep its first parse, during or after the transaction.
  doc.transact(() => {
    rows.push([tableRowMap({ id: `new${'0'.repeat(18)}`, cells: {} })]);
    same(table);
    (rows.get(rows.length - 1).get('cells') as Y.Map<string>).set('second', 'late');
    same(table);
  });
  same(table);
  rows.delete(rows.length - 1, 1);
  cells.set('col000000000000000000', 'due');
  check();
  cells.set('col000000000000000000', 'x'.repeat(MAX_TABLE_CELL + 1));
  check();
  expect(readElement(table)).toBeNull();
  cells.set('col000000000000000000', 'tre');
  rows.get(0).set('extra', 1);
  check();
  rows.delete(0, 1);
  check();
});

it('caches plan lists and frame shapes by item, keeping unchanged object references', () => {
  const doc = new Y.Doc();
  const planId = 'plan0000000000000001';
  const frameId = 'frame000000000000001';
  const wallId = 'wall0000000000000001';
  const planMap = addElement(doc, {
    ...base,
    id: planId,
    type: 'plan',
    icons: [
      { id: 'icon0000000000000001', kind: 'camera', color: '#202020', x: 100, y: 100 },
      { id: 'icon0000000000000002', kind: 'fresnel', color: '#FFFFFF', x: 300, y: 200 },
    ],
    walls: [
      { id: wallId, points: [0, 0, 400, 0], thickness: 12 },
      { id: 'wall0000000000000002', points: [0, 0, 0, 400], thickness: 12 },
    ],
    openings: [
      { id: 'open0000000000000001', wall: wallId, kind: 'door', at: 100, width: 80 },
      { id: 'open0000000000000002', wall: wallId, kind: 'window', at: 260, width: 60 },
    ],
    circuits: [
      { id: 'circ0000000000000001', name: 'A', amps: 16 },
      { id: 'circ0000000000000002', name: 'B', amps: 32 },
    ],
    shapes: [
      {
        id: 'pshp0000000000000001',
        kind: 'rect',
        color: '#202020',
        width: 4,
        x0: 10,
        y0: 10,
        x1: 200,
        y1: 200,
      },
      {
        id: 'pshp0000000000000002',
        kind: 'zone',
        color: '#202020',
        width: 4,
        x0: 250,
        y0: 10,
        x1: 500,
        y1: 200,
      },
    ],
  });
  const frameMap = addElement(doc, {
    ...base,
    id: frameId,
    type: 'frame',
    shapes: [
      {
        id: 'fshp0000000000000001',
        kind: 'rect',
        color: '#202020',
        width: 4,
        x0: 10,
        y0: 20,
        x1: 100,
        y1: 200,
      },
      {
        id: 'fshp0000000000000002',
        kind: 'arrow',
        color: '#202020',
        width: 4,
        x0: 200,
        y0: 200,
        x1: 400,
        y1: 400,
      },
    ],
  });

  const firstPlan = readElement(planMap);
  const firstFrame = readElement(frameMap);
  expect(firstPlan?.type).toBe('plan');
  expect(firstFrame?.type).toBe('frame');
  if (firstPlan?.type !== 'plan' || firstFrame?.type !== 'frame') throw new Error('unexpected');

  // Moving the card itself preserves every cached item reference across all lists.
  planMap.set('x', 120);
  frameMap.set('y', 80);
  const movedPlan = readElement(planMap);
  const movedFrame = readElement(frameMap);
  if (movedPlan?.type !== 'plan' || movedFrame?.type !== 'frame') throw new Error('unexpected');
  expect(movedPlan.icons?.[0]).toBe(firstPlan.icons?.[0]);
  expect(movedPlan.icons?.[1]).toBe(firstPlan.icons?.[1]);
  expect(movedPlan.walls?.[0]).toBe(firstPlan.walls?.[0]);
  expect(movedPlan.walls?.[1]).toBe(firstPlan.walls?.[1]);
  expect(movedPlan.openings?.[0]).toBe(firstPlan.openings?.[0]);
  expect(movedPlan.openings?.[1]).toBe(firstPlan.openings?.[1]);
  expect(movedPlan.circuits?.[0]).toBe(firstPlan.circuits?.[0]);
  expect(movedPlan.circuits?.[1]).toBe(firstPlan.circuits?.[1]);
  expect(movedPlan.shapes?.[0]).toBe(firstPlan.shapes?.[0]);
  expect(movedPlan.shapes?.[1]).toBe(firstPlan.shapes?.[1]);
  expect(movedFrame.shapes?.[0]).toBe(firstFrame.shapes?.[0]);
  expect(movedFrame.shapes?.[1]).toBe(firstFrame.shapes?.[1]);

  // Editing one Y.Map item invalidates only that item; siblings keep their exact references.
  const icons = planMap.get('icons') as Y.Array<Y.Map<unknown>>;
  const walls = planMap.get('walls') as Y.Array<Y.Map<unknown>>;
  const openings = planMap.get('openings') as Y.Array<Y.Map<unknown>>;
  const circuits = planMap.get('circuits') as Y.Array<Y.Map<unknown>>;
  const frameShapes = frameMap.get('shapes') as Y.Array<Y.Map<unknown>>;
  doc.transact(() => {
    icons.get(0).set('x', 222);
    walls.get(0).set('thickness', 20);
    openings.get(0).set('width', 90);
    circuits.get(0).set('amps', 20);
    frameShapes.get(0).set('x1', 333);
    // Reads inside the open transaction see every change immediately.
    same(planMap);
    same(frameMap);
  });

  const afterPlan = readElement(planMap);
  const afterFrame = readElement(frameMap);
  if (afterPlan?.type !== 'plan' || afterFrame?.type !== 'frame') throw new Error('unexpected');
  expect(afterPlan.icons?.[0]).not.toBe(firstPlan.icons?.[0]);
  expect(afterPlan.icons?.[0]?.x).toBe(222);
  expect(afterPlan.icons?.[1]).toBe(firstPlan.icons?.[1]);
  expect(afterPlan.walls?.[0]?.thickness).toBe(20);
  expect(afterPlan.walls?.[1]).toBe(firstPlan.walls?.[1]);
  expect(afterPlan.openings?.[0]?.width).toBe(90);
  expect(afterPlan.openings?.[1]).toBe(firstPlan.openings?.[1]);
  expect(afterPlan.circuits?.[0]?.amps).toBe(20);
  expect(afterPlan.circuits?.[1]).toBe(firstPlan.circuits?.[1]);
  expect(afterPlan.shapes?.[0]).toBe(firstPlan.shapes?.[0]);
  expect(afterPlan.shapes?.[1]).toBe(firstPlan.shapes?.[1]);
  expect(afterFrame.shapes?.[0]?.x1).toBe(333);
  expect(afterFrame.shapes?.[1]).toBe(firstFrame.shapes?.[1]);

  // Deleting an optional field on a Y.Map item invalidates its cache too.
  icons.get(0).set('label', 'A cam');
  same(planMap);
  expect((readElement(planMap) as typeof firstPlan).icons?.[0]?.label).toBe('A cam');
  icons.get(0).delete('label');
  same(planMap);
  expect((readElement(planMap) as typeof firstPlan).icons?.[0]?.label).toBeUndefined();

  // Remote update invalidates only the edited nested Y.Map.
  const remote = new Y.Doc();
  Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
  const remoteIcons = roots(remote).elements.get(planId)?.get('icons') as Y.Array<Y.Map<unknown>>;
  remoteIcons.get(0).set('label', 'Remote');
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc)));
  remote.destroy();
  const afterRemote = readElement(planMap);
  if (afterRemote?.type !== 'plan') throw new Error('unexpected');
  expect(afterRemote.icons?.[0]?.label).toBe('Remote');
  expect(afterRemote.icons?.[1]).toBe(firstPlan.icons?.[1]);
  same(planMap);

  // Newly created Y.Map edited in the same transaction after a read does not stay stale.
  doc.transact(() => {
    frameShapes.push([
      frameMarkMap({
        id: 'fshp0000000000000003',
        kind: 'line',
        color: '#202020',
        width: 4,
        x0: 0,
        y0: 0,
        x1: 50,
        y1: 50,
      }),
    ]);
    same(frameMap);
    frameShapes.get(2).set('x1', 99);
    same(frameMap);
  });
  same(frameMap);
  expect((readElement(frameMap) as typeof firstFrame).shapes?.[2]?.x1).toBe(99);
});

it('keeps strict/lenient rules and checkCard invariants for frame shapes and plan lists', () => {
  const doc = new Y.Doc();
  const frameMap = addElement(doc, {
    ...base,
    id: 'frame000000000000002',
    type: 'frame',
    shapes: [],
  });
  const planMap = addElement(doc, {
    ...base,
    id: 'plan0000000000000002',
    type: 'plan',
    icons: [],
    circuits: [],
  });
  const frameShapes = frameMap.get('shapes') as Y.Array<unknown>;
  const planIcons = planMap.get('icons') as Y.Array<unknown>;
  const planCircuits = planMap.get('circuits') as Y.Array<unknown>;

  // Invalid frame shape is omitted (lenient per item), and checkCard marks the card foreign.
  frameShapes.push([
    frameMarkMap({
      id: 'fshp0000000000000010',
      kind: 'rect',
      color: '#202020',
      width: 4,
      x0: 0,
      y0: 0,
      x1: 10,
      y1: 10,
    }),
    frameMarkMap({
      id: 'fshp0000000000000011',
      kind: 'star',
      color: '#202020',
      width: 4,
      x0: 0,
      y0: 0,
      x1: 10,
      y1: 10,
    }),
  ]);
  same(frameMap);
  const frameWithBad = readElement(frameMap);
  expect(frameWithBad?.type === 'frame' && frameWithBad.shapes).toHaveLength(1);
  expect(checkCard(frameMap).status).toBe('foreign');

  // Past MAX_SHAPES, frame.shapes fails the whole frame (matches FrameShapes .max(MAX_SHAPES)).
  frameShapes.delete(0, frameShapes.length);
  frameShapes.push(
    Array.from({ length: MAX_SHAPES + 1 }, (_, i) => ({
      id: `fshp${String(i).padStart(16, '0')}`,
      kind: 'rect',
      color: '#202020',
      width: 4,
      x0: 0,
      y0: 0,
      x1: 10,
      y1: 10,
    })),
  );
  same(frameMap);
  expect(readElement(frameMap)).toBeNull();
  expect(checkCard(frameMap)).toMatchObject({ status: 'foreign', readable: false });

  // Plan lists drop invalid items and slice at max without failing the plan; checkCard catches it.
  planIcons.push([
    new Y.Map<unknown>(
      Object.entries({
        id: 'icon0000000000000010',
        kind: 'camera',
        color: '#202020',
        x: 10,
        y: 10,
      }),
    ),
    new Y.Map<unknown>(
      Object.entries({
        id: 'icon0000000000000011',
        kind: 'camera',
        color: 'not-a-color',
        x: 10,
        y: 10,
      }),
    ),
  ]);
  same(planMap);
  const planWithBad = readElement(planMap);
  expect(planWithBad?.type === 'plan' && planWithBad.icons).toHaveLength(1);
  expect(checkCard(planMap).status).toBe('foreign');

  // Past MAX_PLAN_CIRCUITS, plan.circuits slices to MAX_PLAN_CIRCUITS.
  planCircuits.push(
    Array.from({ length: MAX_PLAN_CIRCUITS + 3 }, (_, i) => ({
      id: `circ${String(i).padStart(16, '0')}`,
      name: `C${i}`,
      amps: 16,
    })),
  );
  same(planMap);
  const planOverMax = readElement(planMap);
  expect(planOverMax?.type === 'plan' && planOverMax.circuits).toHaveLength(MAX_PLAN_CIRCUITS);
});

it('re-parses only the changed item instead of the entire list', () => {
  const doc = new Y.Doc();
  const planMap = addElement(doc, {
    ...base,
    id: 'plan0000000000000003',
    type: 'plan',
    icons: Array.from({ length: 80 }, (_, i) => ({
      id: `icon${String(i).padStart(16, '0')}`,
      kind: 'camera' as const,
      color: '#202020',
      x: i * 10,
      y: i * 10,
    })),
  });
  const frameMap = addElement(doc, {
    ...base,
    id: 'frame000000000000003',
    type: 'frame',
    shapes: Array.from({ length: 40 }, (_, i) => ({
      id: `fshp${String(i).padStart(16, '0')}`,
      kind: 'rect' as const,
      color: '#202020',
      width: 4,
      x0: 0,
      y0: 0,
      x1: 100 + i,
      y1: 100 + i,
    })),
  });

  // Prime caches.
  readElement(planMap);
  readElement(frameMap);

  const iconSpy = vi.spyOn(PlanIcon, 'safeParse');
  const shapeSpy = vi.spyOn(FrameShape, 'safeParse');
  try {
    // Moving the cards triggers zero item parses.
    planMap.set('x', 50);
    frameMap.set('x', 50);
    readElement(planMap);
    readElement(frameMap);
    expect(iconSpy).toHaveBeenCalledTimes(0);
    expect(shapeSpy).toHaveBeenCalledTimes(0);

    // Editing one icon and one shape parses only those two items.
    (planMap.get('icons') as Y.Array<Y.Map<unknown>>).get(7).set('x', 999);
    (frameMap.get('shapes') as Y.Array<Y.Map<unknown>>).get(5).set('x1', 777);
    readElement(planMap);
    readElement(frameMap);
    expect(iconSpy).toHaveBeenCalledTimes(1);
    expect(shapeSpy).toHaveBeenCalledTimes(1);
  } finally {
    iconSpy.mockRestore();
    shapeSpy.mockRestore();
  }
});
