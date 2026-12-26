// SPDX-License-Identifier: AGPL-3.0-only
import { addScenes, createElement } from '@inkadra/canvas-core';
import { addElement, createBoardDoc, roots, UNSORTED } from '@inkadra/doc-schema';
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
    expect(restoreTrashItem(store, item, saved, boardId)).toBe(true);
    expect(store.getSnapshot().byId.get(note.id)).toMatchObject({
      id: note.id,
      x: 10,
      parent: column.id,
      guestHidden: true,
    });
    expect((store.map(note.id)!.get('body') as Y.XmlFragment).toString()).toContain(
      'Keep this content',
    );
    expect(restoreTrashItem(store, item, saved, boardId)).toBe(false);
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
    expect(restoreTrashItem(store, found.get(scene!.id)!, saved, boardId)).toBe(true);
    expect(store.getSnapshot().byId.get(scene!.id)).toMatchObject({ number: '7', title: 'Before' });
    expect(restoreTrashItem(store, found.get(scene!.id)!, saved, boardId)).toBe(false);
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
