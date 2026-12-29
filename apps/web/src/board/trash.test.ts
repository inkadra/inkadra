// SPDX-License-Identifier: AGPL-3.0-only
import { addScenes, createElement } from '@inkadra/canvas-core';
import {
  addElement,
  CURRENT_SCHEMA_VERSION,
  createBoardDoc,
  hiddenFromGuests,
  roots,
  UNSORTED,
} from '@inkadra/doc-schema';
import type { BoardVersion } from '@inkadra/shared';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { BoardStore, LOCAL } from './store.ts';
import { collectTrash, restoreTrashItem, type TrashItem } from './trash.ts';

const boardId = '0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a10';
const version = { id: 'saved', createdAt: new Date().toISOString() } as BoardVersion;

describe('snapshot trash', () => {
  it('keeps the newest state per id and restores rich text, privacy, id and parent in a separate undo step', () => {
    const doc = createBoardDoc(boardId);
    const store = new BoardStore(doc);
    const column = createElement(
      doc,
      'column',
      { x: 0, y: 0 },
      { title: 'Container' },
      { userId: null },
    );
    const note = createElement(
      doc,
      'note',
      { x: 10, y: 20 },
      { parent: column.id },
      { userId: null },
    );
    const map = store.map(note.id)!;
    map.set('guestHidden', true);
    const paragraph = new Y.XmlElement('paragraph');
    paragraph.insert(0, [new Y.XmlText('Keep this content')]);
    (map.get('body') as Y.XmlFragment).insert(0, [paragraph]);
    const found = new Map<string, TrashItem>();
    const saved = Y.encodeStateAsUpdate(doc);
    collectTrash(found, version, saved, boardId);
    map.set('x', 999);
    collectTrash(found, version, Y.encodeStateAsUpdate(doc), boardId);
    expect(found.get(note.id)!.element.x).toBe(10);
    roots(doc).elements.delete(note.id);
    doc.transact(() => store.map(column.id)!.set('title', 'Edited'), LOCAL);
    const item = found.get(note.id)!;
    expect(restoreTrashItem(store, item, saved, boardId)).toBe('restored');
    expect(store.getSnapshot().byId.get(note.id)).toMatchObject({
      id: note.id,
      x: 10,
      parent: column.id,
      guestHidden: true,
    });
    expect((store.map(note.id)!.get('body') as Y.XmlFragment).toString()).toContain(
      'Keep this content',
    );
    expect(restoreTrashItem(store, item, saved, boardId)).toBe('refused');
    store.undo.undo();
    expect(store.map(note.id)).toBeUndefined();
    expect(store.map(column.id)!.get('title')).toBe('Edited');
    store.undo.redo();
    expect(store.map(note.id)).toBeDefined();
    store.destroy();
    doc.destroy();
  });

  it('gives a scene that lost its number (decision 0153) the saved one, and keeps the rest', () => {
    const doc = createBoardDoc(boardId);
    const store = new BoardStore(doc);
    const [scene] = addScenes(doc, [{ number: '7', title: 'Old', frames: [] }], { userId: null });
    const saved = Y.encodeStateAsUpdate(doc);
    const map = store.map(scene!.id)!;
    doc.transact(() => {
      map.delete('number');
      map.set('title', 'Edited');
    });
    doc.transact(() => map.set('title', 'Before'), LOCAL);
    const found = new Map<string, TrashItem>();
    const isLive = (id: string) => store.getSnapshot().byId.has(id);
    collectTrash(found, version, saved, boardId, isLive);
    expect(restoreTrashItem(store, found.get(scene!.id)!, saved, boardId)).toBe('restored');
    expect(store.getSnapshot().byId.get(scene!.id)).toMatchObject({ number: '7', title: 'Before' });
    expect(restoreTrashItem(store, found.get(scene!.id)!, saved, boardId)).toBe('refused');
    // A step of its own: the edits right before and after it are others.
    doc.transact(() => map.set('title', 'Later'), LOCAL);
    store.undo.undo();
    expect(map.toJSON()).toMatchObject({ number: '7', title: 'Before' });
    store.undo.undo();
    expect(map.has('number')).toBe(false);
    expect(map.get('title')).toBe('Before');
    store.undo.redo();
    expect(map.get('number')).toBe('7');
    store.destroy();
    doc.destroy();
  });

  it('gives a lost scene its number and replaces a damaged card of the same trash', () => {
    const doc = createBoardDoc(boardId);
    const { elements } = roots(doc);
    const by = { userId: null };
    const [scene] = addScenes(doc, [{ number: '7', title: 'Old', frames: [] }], by);
    const note = createElement(doc, 'note', { x: 10, y: 20 }, {}, by);
    const saved = Y.encodeStateAsUpdate(doc);
    const sceneMap = elements.get(scene!.id)!;
    const noteMap = elements.get(note.id)!;
    sceneMap.delete('number');
    sceneMap.set('title', 'Edited');
    noteMap.delete('x');
    const store = new BoardStore(doc);
    const found = new Map<string, TrashItem>();
    collectTrash(found, version, saved, boardId, (id) => store.getSnapshot().byId.has(id));
    expect(found.has(scene!.id) && found.has(note.id)).toBe(true);
    for (const { id } of [note, scene!])
      expect(restoreTrashItem(store, found.get(id)!, saved, boardId)).toBe('restored');
    // The scene is the stored one, with its later edits; the note is the saved copy.
    expect(elements.get(scene!.id)).toBe(sceneMap);
    expect(store.getSnapshot().byId.get(scene!.id)).toMatchObject({ number: '7', title: 'Edited' });
    expect(elements.get(note.id)).not.toBe(noteMap);
    expect(store.getSnapshot().byId.get(note.id)).toMatchObject({ x: 10, y: 20 });
    store.undo.undo();
    expect(sceneMap.has('number')).toBe(false);
    expect(store.getSnapshot().byId.has(note.id)).toBe(true);
    store.destroy();
    doc.destroy();
  });

  it('leaves a lost scene of a newer schema as it is', () => {
    const doc = createBoardDoc(boardId);
    const by = { userId: null };
    const [scene] = addScenes(doc, [{ number: '7', title: 'Old', frames: [] }], by);
    const saved = Y.encodeStateAsUpdate(doc);
    const found = new Map<string, TrashItem>();
    collectTrash(found, version, saved, boardId);
    const map = roots(doc).elements.get(scene!.id)!;
    map.delete('number');
    roots(doc).meta.set('schemaVersion', CURRENT_SCHEMA_VERSION + 1);
    const store = new BoardStore(doc);
    expect(restoreTrashItem(store, found.get(scene!.id)!, saved, boardId)).toBe('tooNew');
    expect(map.has('number')).toBe(false);
    store.destroy();
    doc.destroy();
  });

  it('places a child on the canvas when its container is gone since, and in Unsorted when it was there', () => {
    const doc = createBoardDoc(boardId);
    const store = new BoardStore(doc);
    const opts = { userId: null };
    const column = createElement(doc, 'column', { x: 0, y: 0 }, { title: '' }, opts);
    const child = createElement(doc, 'note', { x: 10, y: 20 }, { parent: column.id }, opts);
    // Its container was gone already: it showed in Unsorted when it was saved.
    const waiting = createElement(doc, 'note', { x: 10, y: 20 }, { parent: 'missing' }, opts);
    const found = new Map<string, TrashItem>();
    const saved = Y.encodeStateAsUpdate(doc);
    collectTrash(found, version, saved, boardId);
    for (const id of [column.id, child.id, waiting.id]) roots(doc).elements.delete(id);
    for (const id of [child.id, waiting.id])
      restoreTrashItem(store, found.get(id)!, saved, boardId);
    const { byId, unsorted } = store.getSnapshot();
    expect(byId.get(child.id)?.parent).toBeNull();
    expect(unsorted.map((el) => el.id)).toEqual([waiting.id]);
    store.destroy();
    doc.destroy();
  });

  it('keeps out of a column that came back what waited in Unsorted, hidden or not', () => {
    const doc = createBoardDoc(boardId);
    const { elements } = roots(doc);
    const by = { userId: null };
    const card = createElement(doc, 'note', { x: 1, y: 2 }, { parent: 'column-back' }, by);
    const hidden = createElement(doc, 'note', { x: 1, y: 2 }, { parent: 'column-back' }, by);
    elements.get(hidden.id)!.set('guestHidden', true);
    const frame = createElement(
      doc,
      'frame',
      { x: 1, y: 2 },
      { parent: 'column-back' } as never,
      by,
    );
    const saved = Y.encodeStateAsUpdate(doc);
    const found = new Map<string, TrashItem>();
    collectTrash(found, version, saved, boardId);
    for (const id of [card.id, hidden.id, frame.id]) elements.delete(id);
    const column = createElement(doc, 'column', { x: 0, y: 0 }, { title: '' }, by);
    addElement(doc, { ...column, id: 'column-back' });
    const store = new BoardStore(doc);
    for (const id of [card.id, hidden.id, frame.id])
      restoreTrashItem(store, found.get(id)!, saved, boardId);
    expect(elements.get(card.id)?.get('parent')).toBe(UNSORTED);
    expect(elements.get(hidden.id)?.toJSON()).toMatchObject({
      parent: UNSORTED,
      guestHidden: true,
    });
    // A loose frame of the storyboard, which guests did not see, stays one they do not see.
    expect(elements.get(frame.id)?.toJSON()).toMatchObject({ parent: null, guestHidden: true });
    expect(store.getSnapshot().columns.get('column-back')).toEqual([]);
    store.destroy();
    doc.destroy();
  });

  it('preserves nested to-do items and frame strokes rather than retaining shared CRDT types', () => {
    const doc = createBoardDoc(boardId);
    const store = new BoardStore(doc);
    const todo = createElement(
      doc,
      'todo',
      { x: 0, y: 0 },
      { items: [{ id: 'todoitem123', text: 'Keep', done: true }] },
      { userId: null },
    );
    const frame = createElement(
      doc,
      'frame',
      { x: 0, y: 0 },
      {
        strokes: [
          { id: 'stroke123', tool: 'pencil', color: '#FFFFFF', width: 10, points: [0, 0, 10, 10] },
        ],
      },
      { userId: null },
    );
    const found = new Map<string, TrashItem>();
    const update = Y.encodeStateAsUpdate(doc);
    collectTrash(found, version, update, boardId);
    for (const element of [todo, frame]) {
      const saved = store.getSnapshot().byId.get(element.id);
      roots(doc).elements.delete(element.id);
      restoreTrashItem(store, found.get(element.id)!, update, boardId);
      expect(store.getSnapshot().byId.get(element.id)).toEqual(saved);
    }
    store.destroy();
    doc.destroy();
  });

  it('replaces a card that is still stored but no longer readable, keeping it hidden from guests', () => {
    const doc = createBoardDoc(boardId);
    const note = createElement(doc, 'note', { x: 10, y: 20 }, {}, { userId: null });
    const saved = Y.encodeStateAsUpdate(doc);
    const stored = roots(doc).elements.get(note.id)!;
    stored.set('guestHidden', true);
    stored.delete('x');
    const store = new BoardStore(doc);
    const isLive = (id: string) => store.getSnapshot().byId.has(id);
    const found = new Map<string, TrashItem>();
    collectTrash(found, version, saved, boardId, isLive);
    expect(restoreTrashItem(store, found.get(note.id)!, saved, boardId)).toBe('restored');
    expect(store.getSnapshot().byId.get(note.id)).toMatchObject({
      x: 10,
      y: 20,
      guestHidden: true,
    });
    store.undo.undo();
    expect(roots(doc).elements.has(note.id)).toBe(true);
    expect(isLive(note.id)).toBe(false);
    store.destroy();
    doc.destroy();
  });

  describe('over a card stored but not readable', () => {
    /** A note saved on the canvas or in a column, then changed on the live board by `change`. */
    const setup = (
      inColumn: boolean,
      change: (note: Y.Map<unknown>, column: Y.Map<unknown>, doc: Y.Doc) => void,
    ) => {
      const doc = createBoardDoc(boardId);
      const { elements } = roots(doc);
      const by = { userId: null };
      const column = createElement(doc, 'column', { x: 0, y: 0 }, { title: 'C' }, by);
      const parent = inColumn ? column.id : null;
      const { id } = createElement(doc, 'note', { x: 10, y: 20 }, { parent }, by);
      const saved = Y.encodeStateAsUpdate(doc);
      const found = new Map<string, TrashItem>();
      collectTrash(found, version, saved, boardId);
      const map = elements.get(id)!;
      change(map, elements.get(column.id)!, doc);
      const store = new BoardStore(doc);
      const restore = () => restoreTrashItem(store, found.get(id)!, saved, boardId);
      const hidden = () =>
        hiddenFromGuests(id, (key) => {
          const el = store.getSnapshot().byId.get(key);
          return el && { parent: el.parent, guestHidden: el.guestHidden === true };
        });
      return { doc, store, id, map, restore, hidden };
    };

    it.each<[string, boolean, Parameters<typeof setup>[1]]>([
      [
        'a hidden column',
        false,
        (note, column) => {
          column.set('guestHidden', true);
          note.set('parent', column.get('id'));
        },
      ],
      ['Unsorted', false, (note) => note.set('parent', UNSORTED)],
      [
        'an unreadable column',
        true,
        (_note, column) => {
          column.delete('x');
        },
      ],
      ['a column that is gone', false, (note) => note.set('parent', 'gone-column')],
      ['no parent at all', false, (note) => note.delete('parent')],
    ])('keeps from guests a card hidden through %s', (_where, inColumn, change) => {
      const { store, id, restore, hidden } = setup(inColumn, (note, column, doc) => {
        change(note, column, doc);
        note.delete('x');
      });
      expect(restore()).toBe('restored');
      expect(store.getSnapshot().byId.has(id)).toBe(true);
      expect(hidden()).toBe(true);
    });

    it('does not hide a card guests could see', () => {
      const { restore, hidden } = setup(true, (note) => note.delete('x'));
      expect(restore()).toBe('restored');
      expect(hidden()).toBe(false);
    });

    it.each<[string, Parameters<typeof setup>[1]]>([
      [
        'on a board of a newer schema',
        (note, _column, doc) => {
          roots(doc).meta.set('schemaVersion', CURRENT_SCHEMA_VERSION + 1);
          note.delete('x');
        },
      ],
      ['of a type this build does not know', (note) => note.set('type', 'hologram')],
      [
        'with a value this build does not know',
        (note) => {
          note.set('type', 'frame');
          note.set('status', 'dreamt');
        },
      ],
    ])('never overwrites a card %s', (_what, change) => {
      const { map, restore } = setup(false, change);
      const before = map.toJSON();
      expect(restore()).toBe('tooNew');
      expect(map.toJSON()).toEqual(before);
    });

    it('asks the document, not a view of it that is behind', () => {
      const { doc, store, map, restore } = setup(true, (note) => note.delete('x'));
      let answer: unknown;
      doc.transact(() => {
        map.set('x', 77);
        expect(store.getSnapshot().byId.has(map.get('id') as string)).toBe(false);
        answer = restore();
      });
      expect(answer).toBe('refused');
      expect(map.get('x')).toBe(77);
    });

    it('takes the column from the document too', () => {
      const { doc, store, id, map, restore } = setup(true, (note) => note.delete('x'));
      doc.transact(() => {
        const column = map.get('parent') as string;
        roots(doc).elements.delete(column);
        expect(store.getSnapshot().byId.has(column)).toBe(true);
        expect(restore()).toBe('restored');
      });
      expect(store.getSnapshot().byId.get(id)?.parent).toBeNull();
    });
  });

  it('prepares plan lists and frame marks on restore from historical plain-array snapshots', () => {
    const legacy = createBoardDoc(boardId);
    const { elements: legacyEls } = roots(legacy);
    const by = { userId: null };
    const plan = createElement(legacy, 'plan', { x: 0, y: 0 }, {}, by);
    const frame = createElement(legacy, 'frame', { x: 0, y: 0 }, {}, by);
    // Simulate a pre-v29 historical snapshot: plan lists as plain arrays, frame marks as Y.Arrays of plain objects.
    const planMap = legacyEls.get(plan.id)!;
    planMap.set('icons', [
      { id: 'icon_cam_001', kind: 'camera', x: 100, y: 100, rotation: 0, color: '#111111' },
    ]);
    planMap.set('walls', [
      { id: 'wall_main_01', points: [0, 0, 100, 0], thickness: 10, closed: false },
    ]);
    const frameMap = legacyEls.get(frame.id)!;
    frameMap.set(
      'strokes',
      Y.Array.from([
        { id: 'stroke_00001', tool: 'pencil', color: '#FFFFFF', width: 4, points: [0, 0, 10, 10] },
      ]),
    );
    frameMap.set(
      'shapes',
      Y.Array.from([
        {
          id: 'shape_000001',
          kind: 'rect',
          x0: 0,
          y0: 0,
          x1: 50,
          y1: 50,
          color: '#FFFFFF',
          width: 2,
        },
      ]),
    );
    const saved = Y.encodeStateAsUpdate(legacy);
    legacy.destroy();

    const doc = createBoardDoc(boardId);
    const store = new BoardStore(doc);
    const found = new Map<string, TrashItem>();
    collectTrash(found, version, saved, boardId);

    expect(restoreTrashItem(store, found.get(plan.id)!, saved, boardId)).toBe('restored');
    expect(restoreTrashItem(store, found.get(frame.id)!, saved, boardId)).toBe('restored');

    const restoredPlan = roots(doc).elements.get(plan.id)!;
    expect(restoredPlan.get('icons')).toBeInstanceOf(Y.Array);
    expect((restoredPlan.get('icons') as Y.Array<unknown>).get(0)).toBeInstanceOf(Y.Map);
    expect(restoredPlan.get('walls')).toBeInstanceOf(Y.Array);
    expect((restoredPlan.get('walls') as Y.Array<unknown>).get(0)).toBeInstanceOf(Y.Map);

    const restoredFrame = roots(doc).elements.get(frame.id)!;
    expect(restoredFrame.get('strokes')).toBeInstanceOf(Y.Array);
    expect((restoredFrame.get('strokes') as Y.Array<unknown>).get(0)).toBeInstanceOf(Y.Map);
    expect(restoredFrame.get('shapes')).toBeInstanceOf(Y.Array);
    expect((restoredFrame.get('shapes') as Y.Array<unknown>).get(0)).toBeInstanceOf(Y.Map);

    store.destroy();
    doc.destroy();
  });

  it('skips elements that are alive in the current document and keeps only the version id', () => {
    const doc = createBoardDoc(boardId);
    const kept = createElement(doc, 'note', { x: 0, y: 0 }, {}, { userId: null });
    const gone = createElement(doc, 'note', { x: 0, y: 0 }, {}, { userId: null });
    const found = new Map<string, TrashItem>();
    collectTrash(found, version, Y.encodeStateAsUpdate(doc), boardId, (id) => id === kept.id);
    expect([...found.keys()]).toEqual([gone.id]);
    expect(found.get(gone.id)).toEqual({
      element: expect.objectContaining({ id: gone.id }),
      savedAt: version.createdAt,
      versionId: 'saved',
    });
    doc.destroy();
  });
});
