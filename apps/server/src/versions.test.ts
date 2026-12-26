import { createElement, newTable, setTableCell } from '@inkadra/canvas-core';
import {
  addElement,
  createBoardDoc,
  type Element,
  getRestoreCount,
  hiddenFromGuests,
  readElement,
  roots,
} from '@inkadra/doc-schema';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { fragmentText } from './search/index-doc.ts';
import { versionDoc, writeVersionOver } from './versions.ts';

const BOARD = '0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a10';

function note(id: string, fields: Partial<Element> = {}): Element {
  return {
    id,
    type: 'note',
    x: 0,
    y: 0,
    w: 240,
    z: 'a0',
    parent: null,
    createdBy: null,
    createdAt: 1,
    ...fields,
  } as Element;
}

function write(doc: Y.Doc, id: string, text: string) {
  const body = roots(doc).elements.get(id)?.get('body') as Y.XmlFragment;
  const p = new Y.XmlElement('paragraph');
  p.insert(0, [new Y.XmlText(text)]);
  doc.transact(() => {
    body.delete(0, body.length);
    body.insert(0, [p]);
  });
}

const element = (doc: Y.Doc, id: string) => {
  const map = roots(doc).elements.get(id);
  return map ? readElement(map) : null;
};
const text = (doc: Y.Doc, id: string) =>
  fragmentText(roots(doc).elements.get(id)?.get('body') as Y.XmlFragment);

/** A copy of the document as a version stores it. */
const saved = (doc: Y.Doc) => {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
};

describe('writeVersionOver', () => {
  it('counts each restore in the board document, never taking the count from the version (decision 0109)', () => {
    const live = createBoardDoc(BOARD);
    addElement(live, note('card0000', { x: 1 }));
    const version = saved(live);
    const move = (x: number) =>
      live.transact(() => roots(live).elements.get('card0000')?.set('x', x));
    move(2);
    // A client that synced before the restore.
    const phone = saved(live);
    expect(getRestoreCount(live)).toBe(0);
    // One transaction: whoever receives the restore receives the new count with it.
    const updates: Uint8Array[] = [];
    live.on('update', (u: Uint8Array) => updates.push(u));
    writeVersionOver(live, version);
    expect(updates).toHaveLength(1);
    expect(getRestoreCount(live)).toBe(1);
    Y.applyUpdate(phone, updates[0]!);
    expect(getRestoreCount(phone)).toBe(1);
    // A version saved after a restore holds a count: restoring it still moves forward.
    const later = saved(live);
    move(3);
    writeVersionOver(live, later);
    expect(getRestoreCount(live)).toBe(2);
    // A restore that changes nothing is not counted (nothing an offline edit could miss).
    writeVersionOver(live, later);
    expect(getRestoreCount(live)).toBe(2);
    // The first version carries no count: restoring it still gives 3, not 1.
    move(4);
    writeVersionOver(live, version);
    expect(getRestoreCount(live)).toBe(3);
  });

  it('restores a version saved before schema 29 with its frame marks as Y.Maps (decision 0147)', () => {
    const stroke = {
      id: 'stroke01',
      tool: 'pencil' as const,
      color: '#1C1C1E',
      width: 3,
      points: [0, 0, 9, 9],
    };
    const shape = {
      id: 'shape001',
      kind: 'rect' as const,
      color: '#E5484D',
      width: 4,
      x0: 1,
      y0: 1,
      x1: 9,
      y1: 9,
    };
    // As a build of schema 28 stored the frame: plain marks in Y.Arrays.
    const old = createBoardDoc(BOARD);
    old.transact(() => {
      roots(old).meta.set('schemaVersion', 28);
      const frame = new Y.Map<unknown>();
      for (const [k, v] of Object.entries(note('frame000'))) frame.set(k, v);
      frame.set('type', 'frame');
      frame.set('strokes', Y.Array.from([stroke]));
      frame.set('shapes', Y.Array.from([shape]));
      roots(old).elements.set('frame000', frame);
    });
    const live = createBoardDoc(BOARD);
    addElement(live, { ...note('frame000'), type: 'frame' } as Element);
    for (const version of [versionDoc({ state: Y.encodeStateAsUpdate(old) }, BOARD), old]) {
      writeVersionOver(live, version);
      const frame = roots(live).elements.get('frame000')!;
      for (const key of ['strokes', 'shapes'])
        expect((frame.get(key) as Y.Array<unknown>).get(0)).toBeInstanceOf(Y.Map);
      expect(readElement(frame)).toMatchObject({ strokes: [stroke], shapes: [shape] });
    }
  });

  it('adds back, removes and reverts elements, rich text and fields', () => {
    const live = createBoardDoc(BOARD);
    addElement(live, note('kept0000', { x: 10, tags: ['scene'] }));
    addElement(live, note('removed0', { x: 20 }));
    write(live, 'kept0000', 'first draft');
    write(live, 'removed0', 'gone later');
    roots(live).meta.set('aspect', '2.39');
    const version = saved(live);

    live.transact(() => roots(live).elements.delete('removed0'));
    addElement(live, note('added000'));
    write(live, 'kept0000', 'second draft');
    live.transact(() => {
      const kept = roots(live).elements.get('kept0000');
      kept?.set('x', 99);
      kept?.set('locked', true);
      kept?.delete('tags');
      roots(live).meta.set('aspect', '16:9');
    });

    writeVersionOver(live, version);
    expect([...roots(live).elements.keys()].sort()).toEqual(['kept0000', 'removed0']);
    expect(element(live, 'kept0000')).toMatchObject({ x: 10, tags: ['scene'] });
    expect(element(live, 'kept0000')?.locked).toBeUndefined();
    expect(text(live, 'kept0000')).toBe('first draft');
    expect(text(live, 'removed0')).toBe('gone later');
    expect(roots(live).meta.get('aspect')).toBe('2.39');
  });

  it('keeps the current guestHidden of cards in both states, and the old one of others', () => {
    const live = createBoardDoc(BOARD);
    addElement(live, note('hidden00'));
    addElement(live, note('shown000', { guestHidden: true }));
    addElement(live, note('deleted0', { guestHidden: true }));
    addElement(live, note('visible0'));
    const version = saved(live);

    live.transact(() => {
      roots(live).elements.get('hidden00')?.set('guestHidden', true);
      roots(live).elements.get('shown000')?.delete('guestHidden');
      roots(live).elements.delete('deleted0');
      roots(live).elements.delete('visible0');
    });
    writeVersionOver(live, version);
    // Hidden since the version: stays hidden.
    expect(element(live, 'hidden00')?.guestHidden).toBe(true);
    // Shown since: stays as it is now.
    expect(element(live, 'shown000')?.guestHidden).toBeUndefined();
    // Brought back: as they were in the version.
    expect(element(live, 'deleted0')?.guestHidden).toBe(true);
    expect(element(live, 'visible0')?.guestHidden).toBeUndefined();
  });

  it('changes nothing when the board already matches the version', () => {
    const live = createBoardDoc(BOARD);
    addElement(live, note('same0000', { tags: ['a'] }));
    write(live, 'same0000', 'unchanged');
    const version = saved(live);
    let updates = 0;
    live.on('update', () => {
      updates += 1;
    });
    writeVersionOver(live, version);
    expect(updates).toBe(0);
  });

  it.each(['note', 'board'] as const)(
    'keeps a %s hidden after restoring its parent from a hidden column to a visible one',
    (type) => {
      const live = createBoardDoc(BOARD);
      addElement(live, { ...note('visible0'), type: 'column', title: 'Visible' } as Element);
      addElement(live, {
        ...note('card0000', { parent: 'visible0' }),
        ...(type === 'board' ? { type, boardId: BOARD } : { type }),
      } as Element);
      const version = saved(live);
      addElement(live, {
        ...note('hidden00', { guestHidden: true }),
        type: 'column',
        title: 'Hidden',
      } as Element);
      roots(live).elements.get('card0000')?.set('parent', 'hidden00');
      const lookup = (id: string) => element(live, id) ?? undefined;
      expect(hiddenFromGuests('card0000', lookup)).toBe(true);

      writeVersionOver(live, version);
      expect(element(live, 'card0000')).toMatchObject({ parent: 'visible0', guestHidden: true });
      expect(hiddenFromGuests('card0000', lookup)).toBe(true);
    },
  );

  it.each(['body', 'items', 'strokes'] as const)(
    'replaces %s wholesale, discarding edits inside the old nested type from an offline client',
    (field) => {
      const live = createBoardDoc(BOARD);
      const item = { id: 'item0000', text: 'version', done: false };
      const stroke = {
        id: 'stroke00',
        tool: 'pencil' as const,
        color: '#000000',
        width: 1,
        points: [0, 0],
      };
      const card = addElement(
        live,
        (field === 'items'
          ? { ...note('card0000'), type: 'todo', items: [item] }
          : field === 'strokes'
            ? { ...note('card0000'), type: 'frame', strokes: [stroke] }
            : note('card0000')) as Parameters<typeof addElement>[1],
      );
      if (field === 'body') write(live, 'card0000', 'version');
      const version = saved(live);
      if (field === 'body') write(live, 'card0000', 'current');
      else if (field === 'items')
        (card.get(field) as Y.Array<Y.Map<unknown>>).get(0).set('text', 'current');
      else (card.get(field) as Y.Array<unknown>).push([{ ...stroke, id: 'current0' }]);

      const offline = saved(live);
      if (field === 'body') write(offline, 'card0000', 'offline');
      else if (field === 'items')
        (roots(offline).elements.get('card0000')!.get(field) as Y.Array<Y.Map<unknown>>)
          .get(0)
          .set('done', true);
      else
        (roots(offline).elements.get('card0000')!.get(field) as Y.Array<unknown>).push([
          { ...stroke, id: 'offline0' },
        ]);
      writeVersionOver(live, version);
      Y.applyUpdate(live, Y.encodeStateAsUpdate(offline));
      if (field === 'body') expect(text(live, 'card0000')).toBe('version');
      else
        expect((card.get(field) as Y.Array<unknown>).toJSON()).toEqual([
          field === 'items' ? item : stroke,
        ]);
    },
  );

  it('is a normal change: an offline edit made before the restore still merges', () => {
    const live = createBoardDoc(BOARD);
    addElement(live, note('card0000', { x: 1 }));
    const version = saved(live);
    live.transact(() => roots(live).elements.get('card0000')?.set('x', 2));

    // Someone offline holds the board as it was and edits another field.
    const offline = saved(live);
    offline.transact(() => roots(offline).elements.get('card0000')?.set('y', 50));

    writeVersionOver(live, version);
    Y.applyUpdate(live, Y.encodeStateAsUpdate(offline));
    expect(element(live, 'card0000')).toMatchObject({ x: 1, y: 50 });
  });
});

it('changes nothing when the lists only differ in the order of their keys', () => {
  const live = createBoardDoc(BOARD);
  const table = createElement(live, 'table', { x: 0, y: 0 }, newTable(2, 2), { userId: null });
  if (table.type !== 'table') throw new Error('table expected');
  const [row] = table.rows;
  const [first, second] = table.columns;
  // Two people fill one cell each; which one a load puts first depends on the client ids.
  live.clientID = 1;
  const other = new Y.Doc();
  other.clientID = 2;
  Y.applyUpdate(other, Y.encodeStateAsUpdate(live));
  setTableCell(live, table.id, row!.id, first!.id, 'A');
  setTableCell(other, table.id, row!.id, second!.id, 'B');
  Y.applyUpdate(live, Y.encodeStateAsUpdate(other));
  const version = versionDoc({ state: Y.encodeStateAsUpdate(live) }, BOARD);
  const rows = (doc: Y.Doc) => roots(doc).elements.get(table.id)?.toJSON().rows;
  expect(JSON.stringify(rows(version))).not.toBe(JSON.stringify(rows(live)));

  let updates = 0;
  live.on('update', () => updates++);
  expect(writeVersionOver(live, version)).toBeNull();
  expect(updates).toBe(0);
});

it('reinitializes image drawing arrays when restoring a pre-v16 image', () => {
  const live = createBoardDoc(BOARD);
  const version = createBoardDoc(BOARD);
  const image = {
    id: 'imageAAAAAAAA',
    type: 'image' as const,
    assetId: 'assetAAAAAAAA',
    x: 0,
    y: 0,
    w: 240,
    z: 'a0',
    parent: null,
    createdBy: null,
    createdAt: 0,
  };
  addElement(live, { ...image, strokes: [] });
  addElement(version, image);
  writeVersionOver(live, version);
  expect(roots(live).elements.get(image.id)!.get('strokes')).toBeInstanceOf(Y.Array);
});
