// SPDX-License-Identifier: MPL-2.0
import {
  addElement,
  createBoardDoc,
  Element,
  roots,
  UNSORTED,
  validateBoardDoc,
} from '@inkadra/doc-schema';
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  addTodoItem,
  bringToFront,
  canvasElements,
  childrenOf,
  copyElements,
  createElement,
  deleteElements,
  duplicateElements,
  listElements,
  moveIntoParent,
  moveToCanvas,
  pasteElements,
  restoreElements,
  sectionMembers,
  sendToBack,
  setElementView,
  updateElement,
  updateElements,
  updateTodoItem,
} from './board.ts';
import { unsortedFixture } from './unsorted.fixture.ts';

const boardId = '0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a10';
const opts = { userId: null };
const setup = () => createBoardDoc(boardId);
const ids = (els: { id: string }[]) => els.map((e) => e.id);

describe('board operations', () => {
  it('lists a card in Unsorted when its column is deleted while it moves in', () => {
    const a = setup();
    const column = createElement(a, 'column', { x: 0, y: 0 }, { title: '' }, opts);
    const card = createElement(a, 'note', { x: 900, y: 0 }, {}, opts);
    const first = createElement(a, 'note', { x: 900, y: 0 }, { parent: UNSORTED }, opts);
    const other = createElement(a, 'note', { x: 900, y: 0 }, { parent: UNSORTED }, opts);
    deleteElements(a, [first.id]);
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    deleteElements(a, [column.id]);
    moveIntoParent(b, [card.id], column.id, 0);
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    expect(roots(a).elements.get(card.id)?.get('parent')).toBe(column.id);
    expect(ids(childrenOf(listElements(a), UNSORTED))).toEqual([card.id, other.id]);
    // A copy lands right below it, in Unsorted too.
    const [copy] = duplicateElements(a, [card.id], { x: 0, y: 0 }, opts);
    expect(ids(childrenOf(listElements(a), UNSORTED))).toEqual([card.id, copy, other.id]);
    expect(roots(a).elements.get(copy!)?.get('parent')).toBe(UNSORTED);
  });

  it('lists in Unsorted what the shared examples say', () => {
    const { doc, unsorted } = unsortedFixture();
    expect(ids(childrenOf(listElements(doc), UNSORTED)).sort()).toEqual(unsorted);
  });

  it('creates elements on top, with defaults', () => {
    const doc = setup();
    const a = createElement(doc, 'note', { x: 10.4, y: 20 }, {}, opts);
    const b = createElement(doc, 'column', { x: 300, y: 0 }, { title: 'Location' }, opts);
    expect(a.w).toBe(240);
    expect(a.x).toBe(10);
    expect(b.z > a.z).toBe(true);
    expect(roots(doc).elements.get(a.id)?.get('body')).toBeInstanceOf(Y.XmlFragment);
    expect(validateBoardDoc(doc)).toEqual([]);
  });

  it('orders cards inside a column and moves them back to the canvas', () => {
    const doc = setup();
    const col = createElement(doc, 'column', { x: 0, y: 0 }, { title: 'A' }, opts);
    const a = createElement(doc, 'note', { x: 0, y: 0 }, {}, opts);
    const b = createElement(doc, 'note', { x: 0, y: 0 }, {}, opts);
    const c = createElement(doc, 'note', { x: 0, y: 0 }, {}, opts);
    moveIntoParent(doc, [a.id, b.id], col.id, 0);
    moveIntoParent(doc, [c.id], col.id, 1);
    expect(ids(childrenOf(listElements(doc), col.id))).toEqual([a.id, c.id, b.id]);
    // Move the first card to the end of its own column.
    moveIntoParent(doc, [a.id], col.id, 3);
    expect(ids(childrenOf(listElements(doc), col.id))).toEqual([c.id, b.id, a.id]);
    moveToCanvas(doc, [{ id: b.id, x: 500, y: 40 }]);
    const after = listElements(doc);
    expect(ids(childrenOf(after, col.id))).toEqual([c.id, a.id]);
    expect(canvasElements(after).at(-1)?.id).toBe(b.id);
    expect(validateBoardDoc(doc)).toEqual([]);
  });

  it('never nests a column in a column', () => {
    const doc = setup();
    const a = createElement(doc, 'column', { x: 0, y: 0 }, { title: 'A' }, opts);
    const b = createElement(doc, 'column', { x: 0, y: 0 }, { title: 'B' }, opts);
    moveIntoParent(doc, [b.id], a.id, 0);
    expect(childrenOf(listElements(doc), a.id)).toEqual([]);
  });

  it('deletes a column with its cards', () => {
    const doc = setup();
    const col = createElement(doc, 'column', { x: 0, y: 0 }, { title: 'A' }, opts);
    const card = createElement(doc, 'note', { x: 0, y: 0 }, { parent: col.id }, opts);
    const other = createElement(doc, 'note', { x: 0, y: 0 }, { parent: UNSORTED }, opts);
    deleteElements(doc, [col.id]);
    expect(ids(listElements(doc))).toEqual([other.id]);
    expect(card.parent).toBe(col.id);
  });

  it('undoes a multi-element edit in one step', () => {
    const doc = setup();
    const origin = Symbol('local');
    const undo = new Y.UndoManager(roots(doc).elements, { trackedOrigins: new Set([origin]) });
    const a = createElement(doc, 'note', { x: 0, y: 0 }, {}, { ...opts, origin });
    const b = createElement(doc, 'note', { x: 0, y: 0 }, {}, { ...opts, origin });
    undo.stopCapturing();
    moveToCanvas(
      doc,
      [
        { id: a.id, x: 100, y: 100 },
        { id: b.id, x: 200, y: 200 },
      ],
      origin,
    );
    undo.undo();
    expect(listElements(doc).map((e) => e.x)).toEqual([0, 0]);
  });

  it('brings elements to the front', () => {
    const doc = setup();
    const a = createElement(doc, 'note', { x: 0, y: 0 }, {}, opts);
    createElement(doc, 'note', { x: 0, y: 0 }, {}, opts);
    bringToFront(doc, [a.id]);
    expect(canvasElements(listElements(doc)).at(-1)?.id).toBe(a.id);
  });

  it('duplicates columns with their cards and note bodies', () => {
    const doc = setup();
    const col = createElement(doc, 'column', { x: 0, y: 0 }, { title: 'A' }, opts);
    const note = createElement(doc, 'note', { x: 0, y: 0 }, { parent: col.id }, opts);
    const body = roots(doc).elements.get(note.id)?.get('body') as Y.XmlFragment;
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText('Logline')]);
    body.insert(0, [p]);
    const [copy] = duplicateElements(doc, [col.id], { x: 20, y: 20 }, opts);
    const all = listElements(doc);
    const kids = childrenOf(all, copy!);
    expect(kids).toHaveLength(1);
    const copiedBody = roots(doc).elements.get(kids[0]!.id)?.get('body') as Y.XmlFragment;
    expect(copiedBody.toString()).toContain('Logline');
    expect(all.find((e) => e.id === copy)?.x).toBe(20);
    expect(validateBoardDoc(doc)).toEqual([]);
  });

  it('puts each copy of many column cards right below its original, reading the board once', () => {
    const doc = setup();
    const col = createElement(doc, 'column', { x: 0, y: 0 }, { title: 'A' }, opts);
    const kids = Array.from({ length: 5 }, () =>
      createElement(doc, 'note', { x: 0, y: 0 }, { parent: col.id }, opts),
    ).map((e) => e.id);
    const view = vi.fn(() => listElements(doc));
    setElementView(doc, view);
    // Out of order: the document's order decides, not the selection's.
    const copies = duplicateElements(doc, [kids[3]!, kids[0]!, kids[1]!], { x: 0, y: 0 }, opts);
    expect(view).toHaveBeenCalledTimes(1);
    expect(childrenOf(listElements(doc), col.id).map((e) => e.id)).toEqual([
      kids[0],
      copies[0],
      kids[1],
      copies[1],
      kids[2],
      kids[3],
      copies[2],
      kids[4],
    ]);
  });

  describe('cards two people added at once, with the same order key', () => {
    const tied = () => {
      const doc = setup();
      const col = createElement(doc, 'column', { x: 0, y: 0 }, { title: 'A' }, opts);
      const other = new Y.Doc();
      Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
      const add = (d: Y.Doc) => createElement(d, 'note', { x: 0, y: 0 }, { parent: col.id }, opts);
      add(doc);
      add(other);
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
      const last = add(doc);
      const kids = childrenOf(listElements(doc), col.id);
      expect(kids[0]?.z).toBe(kids[1]?.z);
      expect(kids[2]?.id).toBe(last.id);
      return { doc, col, kids: ids(kids) };
    };

    it('takes a card dropped between them right after the two', () => {
      const { doc, col, kids } = tied();
      const loose = createElement(doc, 'note', { x: 900, y: 0 }, {}, opts);
      moveIntoParent(doc, [loose.id], col.id, 1);
      expect(ids(childrenOf(listElements(doc), col.id))).toEqual([
        kids[0],
        kids[1],
        loose.id,
        kids[2],
      ]);
    });

    it('duplicates the first of them', () => {
      const { doc, col, kids } = tied();
      const [copy] = duplicateElements(doc, [kids[0]!], { x: 0, y: 0 }, opts);
      expect(ids(childrenOf(listElements(doc), col.id))).toEqual([kids[0], kids[1], copy, kids[2]]);
    });
  });

  it('counts a sibling whose order key is not valid when it places a card', () => {
    const doc = setup();
    const col = createElement(doc, 'column', { x: 0, y: 0 }, { title: 'A' }, opts);
    const kids = [0, 1, 2].map(
      () => createElement(doc, 'note', { x: 0, y: 0 }, { parent: col.id }, opts).id,
    );
    // Sorts before every valid key.
    updateElement(doc, kids[0]!, { z: '!' });
    const loose = createElement(doc, 'note', { x: 900, y: 0 }, {}, opts);
    moveIntoParent(doc, [loose.id], col.id, 2);
    expect(ids(childrenOf(listElements(doc), col.id))).toEqual([
      kids[0],
      kids[1],
      loose.id,
      kids[2],
    ]);
  });

  it('copies and pastes across documents', () => {
    const doc = setup();
    const a = createElement(doc, 'todo', { x: 100, y: 100 }, { items: [] }, opts);
    addTodoItem(doc, a.id, 'Sopralluogo');
    const data = JSON.parse(JSON.stringify(copyElements(doc, [a.id])));
    const other = setup();
    const [pasted] = pasteElements(other, data, { x: 0, y: 0 }, opts).ids;
    const el = listElements(other)[0]!;
    expect(el.id).toBe(pasted);
    expect(el.x).toBe(0);
    expect(el.type === 'todo' && el.items[0]?.text).toBe('Sopralluogo');
  });

  it('keeps cards hidden from guests hidden through duplicate, copy and cut', () => {
    const doc = setup();
    const col = createElement(doc, 'column', { x: 0, y: 0 }, { title: 'Interno' }, opts);
    updateElement(doc, col.id, { guestHidden: true });
    const note = createElement(doc, 'note', { x: 0, y: 0 }, { parent: col.id }, opts);
    updateElement(doc, note.id, { guestHidden: true });
    const hidden = (d: Y.Doc) => listElements(d).filter((e) => e.guestHidden === true);
    duplicateElements(doc, [col.id], { x: 20, y: 20 }, opts);
    expect(hidden(doc)).toHaveLength(4);
    const data = JSON.parse(JSON.stringify(copyElements(doc, [col.id])));
    deleteElements(doc, [col.id, note.id]);
    const other = setup();
    pasteElements(other, data, { x: 0, y: 0 }, opts);
    expect(hidden(other)).toHaveLength(2);
    expect(validateBoardDoc(other)).toEqual([]);
  });

  it('points a to-do list copied with its scene at the copy of the scene', () => {
    const doc = setup();
    const scene = createElement(doc, 'scene', { x: 0, y: 0 }, { number: '3', title: '' }, opts);
    const list = createElement(doc, 'todo', { x: 0, y: 0 }, { items: [], parent: scene.id }, opts);
    updateElement(doc, list.id, { list: 'props', sceneId: scene.id });
    const [copy] = duplicateElements(doc, [scene.id], { x: 20, y: 20 }, opts);
    const kid = childrenOf(listElements(doc), copy!)[0];
    expect(kid?.type === 'todo' && kid.sceneId).toBe(copy);
    const pasted = setup();
    pasteElements(pasted, copyElements(doc, [scene.id]), { x: 0, y: 0 }, opts);
    const all = listElements(pasted);
    const newList = all.find((e) => e.type === 'todo');
    expect(newList?.type === 'todo' && newList.sceneId).toBe(
      all.find((e) => e.type === 'scene')?.id,
    );
  });

  it('edits to-do items', () => {
    const doc = setup();
    const a = createElement(doc, 'todo', { x: 0, y: 0 }, { items: [] }, opts);
    const item = addTodoItem(doc, a.id, 'Casting')!;
    updateTodoItem(doc, a.id, item, { done: true });
    updateElement(doc, a.id, { title: 'Prima del 22' });
    const el = listElements(doc)[0]!;
    expect(el.type === 'todo' && el.items[0]?.done).toBe(true);
    expect(el.type === 'todo' && el.title).toBe('Prima del 22');
  });

  it('refuses to delete required fields through updateElement(s) without mutating the document', () => {
    const doc = setup();
    const scene = createElement(
      doc,
      'scene',
      { x: 0, y: 0 },
      { number: '1', title: 'Station', location: 'STATION' },
      opts,
    );
    const todo = createElement(doc, 'todo', { x: 0, y: 0 }, { title: 'Props', items: [] }, opts);
    expect(() => updateElement(doc, scene.id, { number: undefined })).toThrow(RangeError);
    expect(() => updateElement(doc, scene.id, { title: undefined })).toThrow(RangeError);
    expect(() => updateElement(doc, scene.id, { parent: undefined })).toThrow(RangeError);
    expect(() =>
      updateElements(doc, [
        { id: todo.id, patch: { title: 'Changed' } },
        { id: scene.id, patch: { number: undefined } },
      ]),
    ).toThrow(RangeError);
    // The failed batch wrote nothing, and optional fields can still be cleared.
    expect(listElements(doc).find((e) => e.id === todo.id)).toMatchObject({ title: 'Props' });
    updateElement(doc, scene.id, { location: undefined });
    updateElement(doc, todo.id, { title: undefined });
    expect(listElements(doc).find((e) => e.id === scene.id)).toMatchObject({
      number: '1',
      title: 'Station',
    });
    expect(validateBoardDoc(doc)).toEqual([]);
  });
});

describe('section headings', () => {
  it('move the cards under them, up to the next heading and within their width', () => {
    const doc = setup();
    const head = createElement(doc, 'section', { x: 0, y: 0 }, { title: 'Sequenza 1' }, opts);
    const under = createElement(doc, 'note', { x: 20, y: 60 }, {}, opts);
    const column = createElement(doc, 'column', { x: 300, y: 60 }, { title: 'Da fare' }, opts);
    const aside = createElement(doc, 'note', { x: 700, y: 60 }, {}, opts);
    const locked = createElement(doc, 'note', { x: 20, y: 200 }, { locked: true }, opts);
    const next = createElement(doc, 'section', { x: 100, y: 400 }, { title: 'Sequenza 2' }, opts);
    const below = createElement(doc, 'note', { x: 20, y: 460 }, {}, opts);
    const rectOf = (el: { x: number; y: number; w: number }) => ({ ...el, h: 40 });
    const canvas = canvasElements(listElements(doc));
    expect(sectionMembers(head, canvas, rectOf).sort()).toEqual([under.id, column.id].sort());
    expect(sectionMembers(next, canvas, rectOf)).toEqual([below.id]);
    expect(
      ids([aside, locked]).some((id) => sectionMembers(head, canvas, rectOf).includes(id)),
    ).toBe(false);
  });
});

it('keeps contextual appearance and image strokes in duplicate and clipboard copies', () => {
  const doc = setup();
  const fields = [
    {
      type: 'section',
      title: 'Act II',
      size: 'L',
      bold: false,
      italic: true,
      align: 'right',
      color: 'teal',
      line: false,
    },
    { type: 'link', url: 'https://example.com', showInfo: false, showPreview: true },
    { type: 'file', assetId: 'video', showPreview: false },
    {
      type: 'image',
      assetId: 'photo',
      strokes: [
        {
          id: 'strokeAAAAAA',
          tool: 'marker',
          color: '#123456',
          width: 20,
          points: [0, 0, 100, 100],
        },
      ],
    },
  ] as const;
  for (const { type, ...data } of fields) {
    const original = Element.parse({
      ...data,
      type,
      id: 'contextAAAAA',
      x: 0,
      y: 0,
      w: 240,
      z: 'a0',
      parent: null,
      createdBy: null,
      createdAt: 0,
    });
    addElement(doc, original);
    const [duplicate] = duplicateElements(doc, [original.id], { x: 20, y: 20 }, opts);
    expect(listElements(doc).find((card) => card.id === duplicate)).toMatchObject(data);
    const target = setup();
    const clipboard = JSON.parse(JSON.stringify(copyElements(doc, [original.id])));
    const [pasted] = pasteElements(target, clipboard, { x: 0, y: 0 }, opts).ids;
    expect(listElements(target).find((card) => card.id === pasted)).toMatchObject(data);
    expect(validateBoardDoc(target)).toEqual([]);
  }
});

describe('view reuse and large-selection operations', () => {
  it('uses the registered element view for copy, paste, restore, and keptLinks', () => {
    const doc = setup();
    const char = createElement(doc, 'character', { x: 0, y: 0 }, { name: 'Anna' }, opts);
    const plan = createElement(
      doc,
      'plan',
      { x: 300, y: 0 },
      {
        icons: [
          {
            id: 'icon0000000000000001',
            kind: 'actor',
            color: '#202020',
            x: 100,
            y: 100,
            characterId: char.id,
          },
        ],
      },
      opts,
    );
    const view = vi.fn(() => (doc._transaction ? null : listElements(doc)));
    const unset = setElementView(doc, view);
    try {
      const clip = copyElements(doc, [char.id]);
      expect(view).toHaveBeenCalledTimes(1);

      pasteElements(doc, clip, { x: 100, y: 100 }, opts);
      expect(view).toHaveBeenCalledTimes(2);

      deleteElements(doc, [char.id]);
      expect(view).toHaveBeenCalledTimes(3);
      const updatedPlan = listElements(doc).find((e) => e.id === plan.id);
      expect(updatedPlan?.type === 'plan' && updatedPlan.icons?.[0]?.label).toBe('Anna');

      restoreElements(doc, clip, { x: 0, y: 0 });
      expect(view).toHaveBeenCalledTimes(4);
      expect(listElements(doc).some((e) => e.id === char.id)).toBe(true);
    } finally {
      unset();
    }
  });

  it('handles bulk moveIntoParent, restack, and duplicateElements accurately', () => {
    const doc = setup();
    const col = createElement(doc, 'column', { x: 0, y: 0 }, { title: 'Bulk' }, opts);
    const notes = Array.from({ length: 120 }, (_, i) =>
      createElement(doc, 'note', { x: i * 10, y: 0 }, {}, opts),
    );
    const subset = notes.slice(0, 60).map((n) => n.id);

    sendToBack(doc, subset.slice(30));
    const afterBack = canvasElements(listElements(doc));
    expect(afterBack.slice(0, 30).map((e) => e.id)).toEqual(subset.slice(30));

    bringToFront(doc, subset.slice(30));
    const afterFront = canvasElements(listElements(doc));
    expect(afterFront.slice(-30).map((e) => e.id)).toEqual(subset.slice(30));

    const dupIds = duplicateElements(doc, subset, { x: 20, y: 20 }, opts);
    expect(dupIds).toHaveLength(60);

    moveIntoParent(doc, subset, col.id, 0);
    expect(childrenOf(listElements(doc), col.id)).toHaveLength(60);
    expect(validateBoardDoc(doc)).toEqual([]);
  });
});
