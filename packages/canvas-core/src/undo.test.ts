// SPDX-License-Identifier: MPL-2.0
import { type Element, initBoardDoc, readElement, roots } from '@inkadra/doc-schema';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createArrow, refreshArrows } from './arrows.ts';
import { createElement, deleteElements, updateElements } from './board.ts';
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
  for (let seed = 1; seed <= 200; seed++) {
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
