// SPDX-License-Identifier: MPL-2.0
import { type Element, initBoardDoc, readElement, roots } from '@inkadra/doc-schema';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createArrow, refreshArrows } from './arrows.ts';
import { createElement, deleteElements, updateElements } from './board.ts';
import { newTable, setTableCell } from './table.ts';
import { BoardUndo } from './undo.ts';

const ME = 'me';
const by = { userId: null };
type Arrow = Extract<Element, { type: 'arrow' }>;

/** The same board open at each person's; the last one wins when two set a field at once. */
function people(count: number, seed: (doc: Y.Doc) => void, first = 1000) {
  const start = new Y.Doc();
  start.clientID = 1;
  initBoardDoc(start, 'b');
  seed(start);
  const all = Array.from({ length: count }, (_, i) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(start));
    doc.clientID = first + i;
    const undo = new BoardUndo(roots(doc).elements, {
      trackedOrigins: new Set([ME]),
      captureTimeout: 0,
    });
    return { doc, undo };
  });
  const sync = () => {
    for (let round = 0; round < 2; round++)
      for (const { doc: from } of all)
        for (const { doc: to } of all)
          if (from !== to)
            Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)), 'network');
  };
  return { all, sync };
}
const card = (doc: Y.Doc, id: string) => {
  const map = roots(doc).elements.get(id);
  return map ? readElement(map) : null;
};
const unreadable = (doc: Y.Doc) =>
  [...roots(doc).elements.keys()].filter((id) => card(doc, id) === null);

function two(seed: (doc: Y.Doc) => void) {
  const { all, sync } = people(2, seed);
  const [a, b] = all;
  if (!a || !b) throw new Error('two people');
  return { a, b, sync };
}

describe('undo after two people changed the same field at the same moment', () => {
  const note = () => {
    let id = '';
    const board = two((doc) => {
      id = createElement(doc, 'note', { x: 10, y: 20 }, {}, by).id;
    });
    return { ...board, id };
  };

  it('puts the card back where it was, for both, and redoes', () => {
    const { a, b, sync, id } = note();
    updateElements(a.doc, [{ id, patch: { x: 100 } }], ME);
    updateElements(b.doc, [{ id, patch: { x: 500 } }], ME);
    sync();
    const updates: Uint8Array[] = [];
    b.doc.on('update', (update: Uint8Array) => updates.push(update));
    b.undo.undo();
    // One update: nobody ever receives the card without its position.
    expect(updates).toHaveLength(1);
    sync();
    for (const { doc } of [a, b]) expect(card(doc, id)).toMatchObject({ x: 10, y: 20 });
    b.undo.redo();
    sync();
    for (const { doc } of [a, b]) expect(card(doc, id)).toMatchObject({ x: 500, y: 20 });
    b.undo.undo();
    expect(card(b.doc, id)).toMatchObject({ x: 10, y: 20 });
  });

  it('keeps the card when both undo at once', () => {
    const { a, b, sync, id } = note();
    updateElements(a.doc, [{ id, patch: { x: 100 } }], ME);
    updateElements(b.doc, [{ id, patch: { x: 500 } }], ME);
    sync();
    a.undo.undo();
    b.undo.undo();
    sync();
    for (const { doc } of [a, b]) expect(card(doc, id)).toMatchObject({ x: 10, y: 20 });
  });

  it('leaves a later move of someone else alone', () => {
    const { a, b, sync, id } = note();
    updateElements(a.doc, [{ id, patch: { x: 100 } }], ME);
    sync();
    updateElements(b.doc, [{ id, patch: { x: 700 } }], ME);
    sync();
    a.undo.undo();
    sync();
    for (const { doc } of [a, b]) expect(card(doc, id)).toMatchObject({ x: 700 });
  });

  it('brings a removed card back whole when someone moved it meanwhile', () => {
    const { a, b, sync, id } = note();
    deleteElements(a.doc, [id], ME);
    updateElements(b.doc, [{ id, patch: { x: 500 } }], ME);
    sync();
    a.undo.undo();
    sync();
    for (const { doc } of [a, b]) expect(card(doc, id)).toMatchObject({ x: 10, y: 20 });
  });

  it('keeps the arrow between two cards moved by two people', () => {
    let from = '';
    let to = '';
    let arrow = '';
    const rect = (doc: Y.Doc) => (id: string) => {
      const el = card(doc, id);
      return el ? { x: el.x, y: el.y, w: el.w, h: 100 } : null;
    };
    const { a, b, sync } = two((doc) => {
      from = createElement(doc, 'note', { x: 0, y: 0 }, {}, by).id;
      to = createElement(doc, 'note', { x: 900, y: 0 }, {}, by).id;
      const end = (elementId: string, x: number) => ({ elementId, x, y: 0 });
      arrow = createArrow(doc, end(from, 0), end(to, 900), rect(doc), {}, by).id;
    });
    const before = card(a.doc, arrow);
    const move = (doc: Y.Doc, id: string, y: number) =>
      doc.transact(() => {
        updateElements(doc, [{ id, patch: { y } }], ME);
        refreshArrows(doc, [card(doc, arrow) as Arrow], [id], rect(doc), ME);
      }, ME);
    move(a.doc, from, 300);
    move(b.doc, to, 600);
    sync();
    b.undo.undo();
    sync();
    for (const { doc } of [a, b]) expect(card(doc, arrow)).toEqual(before);
  });
});

/** A field set, or removed, by one person. */
const field = (doc: Y.Doc, id: string, key: string, value?: unknown) =>
  doc.transact(() => {
    const map = roots(doc).elements.get(id);
    if (value === undefined) map?.delete(key);
    else map?.set(key, value);
  }, ME);

describe('undo after someone else removed what the step had set', () => {
  const colored = () => {
    let id = '';
    const board = two((doc) => {
      id = createElement(doc, 'note', { x: 10, y: 20 }, {}, by).id;
      field(doc, id, 'color', 'red');
    });
    const paint = () =>
      board.a.doc.transact(() => {
        field(board.a.doc, id, 'x', 100);
        field(board.a.doc, id, 'color', 'blue');
      }, ME);
    const color = (doc: Y.Doc) => roots(doc).elements.get(id)?.get('color');
    return { ...board, id, paint, color };
  };

  it.each([
    ['set again and removed', ['green', undefined]],
    ['removed', [undefined]],
  ])('leaves out a field %s', (_, later) => {
    const { a, b, sync, id, paint, color } = colored();
    paint();
    sync();
    for (const value of later) field(b.doc, id, 'color', value);
    sync();
    a.undo.undo();
    sync();
    for (const { doc } of [a, b]) {
      expect(card(doc, id)).toMatchObject({ x: 10 });
      expect(color(doc)).toBeUndefined();
    }
    a.undo.redo();
    expect(card(a.doc, id)).toMatchObject({ x: 100 });
    expect(color(a.doc)).toBeUndefined();
  });

  it('leaves it out of a card deleted and brought back since', () => {
    const { a, b, sync, id, paint, color } = colored();
    paint();
    deleteElements(a.doc, [id], ME);
    a.undo.undo();
    expect(color(a.doc)).toBe('blue');
    sync();
    field(b.doc, id, 'color');
    sync();
    a.undo.undo();
    expect(card(a.doc, id)).toMatchObject({ x: 10 });
    expect(color(a.doc)).toBeUndefined();
  });

  it('brings back a field only the step had removed', () => {
    const { a, sync, id, color } = colored();
    field(a.doc, id, 'color');
    deleteElements(a.doc, [id], ME);
    a.undo.undo();
    sync();
    expect(color(a.doc)).toBeUndefined();
    a.undo.undo();
    expect(color(a.doc)).toBe('red');
  });

  it('leaves out a field the step had removed, set and removed since', () => {
    const { a, b, sync, id, color } = colored();
    a.doc.transact(() => {
      field(a.doc, id, 'x', 100);
      field(a.doc, id, 'color');
    }, ME);
    sync();
    field(b.doc, id, 'color', 'green');
    field(b.doc, id, 'color');
    sync();
    a.undo.undo();
    expect(color(a.doc)).toBeUndefined();
  });

  it('leaves it out of a card brought back since, also when the step had removed it', () => {
    const { a, b, sync, id, color } = colored();
    a.doc.transact(() => {
      field(a.doc, id, 'x', 100);
      field(a.doc, id, 'color');
    }, ME);
    deleteElements(a.doc, [id], ME);
    a.undo.undo();
    sync();
    field(b.doc, id, 'color', 'green');
    field(b.doc, id, 'color');
    sync();
    a.undo.undo();
    expect(card(a.doc, id)).toMatchObject({ x: 10 });
    expect(color(a.doc)).toBeUndefined();
  });

  it('leaves out the text of a table cell', () => {
    let id = '';
    const { a, b, sync } = two((doc) => {
      id = createElement(doc, 'table', { x: 0, y: 0 }, newTable(2, 2), by).id;
    });
    const table = card(a.doc, id) as Extract<Element, { type: 'table' }>;
    const at = [table.rows[0]?.id ?? '', table.columns[0]?.id ?? ''] as const;
    const type = (doc: Y.Doc, text: string) => setTableCell(doc, id, ...at, text, ME);
    const text = () => (card(a.doc, id) as typeof table).rows[0]?.cells[at[1]];
    type(a.doc, 'one');
    type(a.doc, 'two');
    sync();
    type(b.doc, 'three');
    type(b.doc, '');
    sync();
    a.undo.undo();
    expect(text()).toBeUndefined();
  });
});

describe('the undo history while a step is undone', () => {
  const moved = (deleteFilter?: (item: Y.Item) => boolean) => {
    let id = '';
    const { a, b, sync } = two((doc) => {
      id = createElement(doc, 'note', { x: 10, y: 20 }, {}, by).id;
    });
    const undo = new BoardUndo(roots(b.doc).elements, {
      trackedOrigins: new Set([ME]),
      captureTimeout: 0,
      ...(deleteFilter && { deleteFilter }),
    });
    updateElements(a.doc, [{ id, patch: { x: 100, y: 100 } }], ME);
    updateElements(b.doc, [{ id, patch: { x: 500, y: 500 } }], ME);
    sync();
    return { doc: b.doc, id, undo };
  };

  it('tells of the step once it is whole, and only once', () => {
    const { doc, id, undo } = moved();
    const seen: unknown[] = [];
    undo.on('stack-item-popped', ({ changedParentTypes, type }) => {
      seen.push([type, changedParentTypes.size > 0, undo.canRedo(), card(doc, id)?.y]);
      throw new Error('listener');
    });
    expect(() => undo.undo()).toThrow('listener');
    expect(seen).toEqual([['undo', true, true, 20]]);
    expect(undo.undoStack).toHaveLength(0);
  });

  it('leaves the card whole and the step to redo when Yjs stops halfway again', () => {
    const { doc, id, undo } = moved((item) => {
      if (item.parentSub === 'x') throw new Error('halfway');
      return true;
    });
    expect(() => undo.undo()).toThrow('halfway');
    expect(card(doc, id)).toMatchObject({ x: 500, y: 20 });
    expect(undo.undoStack).toHaveLength(0);
    expect(undo.canRedo()).toBe(true);
  });

  it('clears a held popped event if the transaction throws before returning', () => {
    const { doc, undo } = moved();
    const seen: unknown[] = [];
    undo.on('stack-item-popped', (event) => seen.push(event.type));
    const failOnce = () => {
      doc.off('afterTransaction', failOnce);
      throw new Error('observer');
    };
    doc.on('afterTransaction', failOnce);
    expect(() => undo.undo()).toThrow('observer');
    expect(seen).toEqual([]);
    // A later undo on the empty stack must not emit the stale event from the failed undo.
    expect(undo.undo()).toBeNull();
    expect(seen).toEqual([]);
  });
});

it('undoes after a colleague removed a card this person had brought back', () => {
  let id = '';
  const { a, b, sync } = two((doc) => {
    id = createElement(doc, 'note', { x: 10, y: 20 }, {}, by).id;
  });
  const move = (x: number) => updateElements(a.doc, [{ id, patch: { x, y: x } }], ME);
  move(1);
  deleteElements(a.doc, [id], ME);
  a.undo.undo();
  move(2);
  a.undo.undo();
  move(3);
  sync();
  deleteElements(b.doc, [id], ME);
  sync();
  // Yjs alone throws here: "Cannot read properties of undefined (reading 'redone')".
  while (a.undo.canUndo()) a.undo.undo();
  sync();
  for (const { doc } of [a, b]) expect(unreadable(doc)).toEqual([]);
  expect(roots(a.doc).elements.toJSON()).toEqual(roots(b.doc).elements.toJSON());
});

/** Moves, deletes, undo and redo of three people who receive each other now and then. */
function play(seed: number) {
  let state = seed;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  const { all, sync } = people(
    3,
    (doc) => {
      for (let i = 0; i < 6; i++) createElement(doc, 'note', { x: i, y: i }, {}, by);
    },
    1000 * seed,
  );
  const errors: unknown[] = [];
  for (let turn = 0; turn < 80; turn++) {
    const { doc, undo } = all[Math.floor(random() * all.length)] as (typeof all)[number];
    const ids = [...roots(doc).elements.keys()];
    const id = ids[Math.floor(random() * ids.length)];
    const op = random();
    if (id && op < 0.5) {
      const patch = { x: Math.floor(random() * 999), y: Math.floor(random() * 999) };
      updateElements(doc, [{ id, patch }], ME);
    } else if (id && op < 0.6) deleteElements(doc, [id], ME);
    else {
      try {
        if (op < 0.85) undo.undo();
        else undo.redo();
      } catch (err) {
        errors.push(err);
      }
    }
    if (random() > 0.5) sync();
  }
  sync();
  return { docs: all.map(({ doc }) => doc), errors };
}

it('never throws nor leaves a card without its fields, whatever three people undo', () => {
  // With the undo of Yjs alone 13 of these 60 games fail. More only make CI slower.
  for (let seed = 1; seed <= 60; seed++) {
    const { docs, errors } = play(seed);
    expect(errors, `seed ${seed}`).toEqual([]);
    for (const doc of docs) {
      expect(unreadable(doc), `seed ${seed}`).toEqual([]);
      expect(roots(doc).elements.toJSON(), `seed ${seed}`).toEqual(
        roots(docs[0] as Y.Doc).elements.toJSON(),
      );
    }
  }
}, 20_000);

describe('undo history cap', () => {
  it('keeps at most 500 steps by default without altering the document or newer steps', () => {
    const doc = new Y.Doc();
    initBoardDoc(doc, 'b');
    const id = createElement(doc, 'note', { x: 0, y: 0 }, {}, by).id;
    const undo = new BoardUndo(roots(doc).elements, {
      trackedOrigins: new Set([ME]),
      captureTimeout: 0,
    });
    const updates: Uint8Array[] = [];
    doc.on('update', (u: Uint8Array) => updates.push(u));
    for (let i = 1; i <= 510; i++) {
      updateElements(doc, [{ id, patch: { x: i } }], ME);
    }
    expect(undo.undoStack).toHaveLength(500);
    // Dropping old steps emitted no extra document updates.
    expect(updates).toHaveLength(510);
    expect(card(doc, id)).toMatchObject({ x: 510 });

    let undone = 0;
    while (undo.canUndo()) {
      undo.undo();
      undone += 1;
    }
    expect(undone).toBe(500);
    expect(card(doc, id)).toMatchObject({ x: 10 });

    let redone = 0;
    while (undo.canRedo()) {
      undo.redo();
      redone += 1;
    }
    expect(redone).toBe(500);
    expect(card(doc, id)).toMatchObject({ x: 510 });
  });

  it('keeps newer steps intact after dropping an older step on the same card', () => {
    const doc = new Y.Doc({ gc: true });
    initBoardDoc(doc, 'b');
    const id = createElement(doc, 'note', { x: 1, y: 2 }, {}, by).id;
    const other = createElement(doc, 'note', { x: 0, y: 0 }, {}, by).id;
    const undo = new BoardUndo(roots(doc).elements, {
      trackedOrigins: new Set([ME]),
      captureTimeout: 0,
      maxSteps: 3,
    });
    // Step 1 edits the card, then step 2 deletes it, then steps 3..4 drop step 1 from the stack.
    updateElements(doc, [{ id, patch: { x: 42 } }], ME);
    deleteElements(doc, [id], ME);
    updateElements(doc, [{ id: other, patch: { x: 1 } }], ME);
    updateElements(doc, [{ id: other, patch: { x: 2 } }], ME);
    expect(undo.undoStack).toHaveLength(3);
    // Undo the two edits to `other`, then undo deleting `id`.
    undo.undo();
    undo.undo();
    undo.undo();
    expect(card(doc, id)).toMatchObject({ x: 42, y: 2 });
    expect(undo.canUndo()).toBe(false);
  });
});
