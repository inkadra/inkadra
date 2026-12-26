import {
  addElement,
  createBoardDoc,
  getAnimaticAudio,
  readElement,
  roots,
  setAnimaticAudio,
  validateBoardDoc,
} from '@inkadra/doc-schema';
import { generateReferenceBoard } from '@inkadra/doc-schema/reference-board';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { remapDoc, remapMentions } from './remap.ts';

const oldBoard = '11111111-1111-4111-8111-111111111111';
const newBoard = '22222222-2222-4222-8222-222222222222';
const child = '33333333-3333-4333-8333-333333333333';
const newChild = '44444444-4444-4444-8444-444444444444';
const file = '55555555-5555-4555-8555-555555555555';
const newFile = '66666666-6666-4666-8666-666666666666';
const elsewhere = '77777777-7777-4777-8777-777777777777';
const author = '88888888-8888-4888-8888-888888888888';
const importer = '99999999-9999-4999-8999-999999999999';
const base = { x: 0, y: 0, w: 200, z: 'a0', parent: null, createdAt: 1, createdBy: author };

describe('remapDoc', () => {
  it('remaps pictures in notes, drops those not stored and writes mentions as names', () => {
    const doc = createBoardDoc(oldBoard);
    const note = addElement(doc, { ...base, id: 'note-card', type: 'note' });
    const body = note.get('body') as Y.XmlFragment;
    const line = new Y.XmlElement('paragraph');
    const mention = new Y.XmlElement('mention');
    mention.setAttribute('id', author);
    mention.setAttribute('label', 'Giulia');
    line.insert(0, [new Y.XmlText('Ask '), mention]);
    const kept = new Y.XmlElement('noteImage');
    kept.setAttribute('assetId', file);
    const foreign = new Y.XmlElement('noteImage');
    foreign.setAttribute('assetId', elsewhere);
    body.insert(0, [line, kept, foreign]);
    remapDoc(doc, newBoard, {
      boards: new Map(),
      assets: new Map([[file, newFile]]),
      person: () => importer,
    });
    expect(body.toJSON()).toBe(
      `<paragraph>Ask @Giulia</paragraph><noteimage assetId="${newFile}"></noteimage>`,
    );
    doc.destroy();
  });
  it('carries task due dates and remaps assignees to the importing account', () => {
    const doc = createBoardDoc(oldBoard);
    addElement(doc, {
      ...base,
      id: 'todo-card',
      type: 'todo',
      items: [
        { id: 'todo-item', text: 'Permit', done: false, assigneeId: author, dueDate: '2026-11-14' },
      ],
    });
    remapDoc(doc, newBoard, { boards: new Map(), assets: new Map(), person: () => importer });
    const el = readElement(roots(doc).elements.get('todo-card')!);
    expect(el?.type === 'todo' && el.items[0]).toMatchObject({
      assigneeId: importer,
      dueDate: '2026-11-14',
    });
    doc.destroy();
  });
  it('drops malformed provenance and sources of missing frame pictures', () => {
    const doc = createBoardDoc(oldBoard);
    const malformed = [
      null,
      'source',
      {},
      { kind: 'uploaded-video', assetId: file, timeSeconds: -1 },
      { kind: 'link-thumbnail', url: 'javascript:alert(1)' },
    ];
    malformed.forEach((source, index) => {
      const el = addElement(doc, {
        ...base,
        id: `bad-source-${index}`,
        type: 'image',
        assetId: file,
      });
      el.set('source', source);
    });
    addElement(doc, {
      ...base,
      id: 'missing-picture',
      type: 'frame',
      assetId: elsewhere,
      source: { kind: 'link-thumbnail', url: 'https://vimeo.com/123' },
    });
    remapDoc(doc, newBoard, {
      boards: new Map(),
      assets: new Map([[file, newFile]]),
      person: () => importer,
    });
    for (const el of roots(doc).elements.values()) expect(el.has('source')).toBe(false);
  });

  it('remaps character and location pictures and drops the ones not imported', () => {
    const doc = createBoardDoc(oldBoard);
    addElement(doc, {
      ...base,
      references: [file, elsewhere],
      id: 'character-ok',
      type: 'character',
      name: 'Marta',
      assetId: file,
    });
    addElement(doc, {
      ...base,
      id: 'location-missing',
      type: 'location',
      name: 'Stazione Centrale',
      assetId: elsewhere,
    });
    remapDoc(doc, newBoard, {
      boards: new Map(),
      assets: new Map([[file, newFile]]),
      person: () => importer,
    });
    const { elements } = roots(doc);
    expect(elements.get('character-ok')?.get('assetId')).toBe(newFile);
    expect(elements.get('character-ok')?.get('references')).toEqual([newFile]);
    expect(elements.get('location-missing')?.has('assetId')).toBe(false);
    expect(readElement(elements.get('location-missing')!)).toMatchObject({
      name: 'Stazione Centrale',
    });
  });

  it('remaps nested video provenance and drops sources of videos not imported', () => {
    const doc = createBoardDoc(oldBoard);
    for (const type of ['frame', 'image'] as const) {
      for (const [suffix, assetId] of [
        ['stored', file],
        ['missing', elsewhere],
      ]) {
        addElement(doc, {
          ...base,
          id: `${type}-${suffix}`,
          type,
          assetId: file,
          source: { kind: 'uploaded-video', assetId: assetId!, timeSeconds: 1.125 },
        });
      }
    }
    addElement(doc, {
      ...base,
      id: 'link-still',
      type: 'image',
      assetId: file,
      source: { kind: 'link-thumbnail', url: 'https://vimeo.com/123' },
    });
    remapDoc(doc, newBoard, {
      boards: new Map(),
      assets: new Map([[file, newFile]]),
      person: () => importer,
    });
    for (const type of ['frame', 'image']) {
      expect(roots(doc).elements.get(`${type}-stored`)?.get('source')).toEqual({
        kind: 'uploaded-video',
        assetId: newFile,
        timeSeconds: 1.125,
      });
      expect(roots(doc).elements.get(`${type}-missing`)?.has('source')).toBe(false);
    }
    expect(roots(doc).elements.get('link-still')?.get('source')).toEqual({
      kind: 'link-thumbnail',
      url: 'https://vimeo.com/123',
    });
  });

  it('rewrites files, boards, the board itself and authors, keeping element ids and image crop/rotation', () => {
    const doc = createBoardDoc(oldBoard);
    addElement(doc, {
      ...base,
      id: 'image-0001',
      type: 'image',
      assetId: file,
      crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.5, aspect: '1:1' },
      rotation: 90,
    });
    const badImg = addElement(doc, { ...base, id: 'image-0002', type: 'image', assetId: file });
    badImg.set('crop', { x: -1, y: 0, w: 2, h: 1 });
    badImg.set('rotation', 999);
    addElement(doc, { ...base, id: 'board-0001', type: 'board', boardId: child });
    addElement(doc, {
      ...base,
      id: 'link-00001',
      type: 'link',
      url: 'https://example.com',
      imageAssetId: elsewhere,
    });
    remapDoc(doc, newBoard, {
      boards: new Map([[child, newChild]]),
      assets: new Map([[file, newFile]]),
      person: () => importer,
    });
    const { meta, elements } = roots(doc);
    expect(meta.get('boardId')).toBe(newBoard);
    const read = (id: string) => readElement(elements.get(id) as never);
    expect(read('image-0001')).toMatchObject({
      assetId: newFile,
      createdBy: importer,
      crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.5, aspect: '1:1' },
      rotation: 90,
    });
    expect(read('image-0002')).toMatchObject({ assetId: newFile, createdBy: importer });
    expect((read('image-0002') as { crop?: unknown }).crop).toBeUndefined();
    expect((read('image-0002') as { rotation?: unknown }).rotation).toBeUndefined();
    expect(read('board-0001')).toMatchObject({ boardId: newChild });
    // Not in the archive: never left pointing at something of another project.
    // An optional picture that is not in the archive goes; it never points elsewhere.
    const link = read('link-00001') as { imageAssetId?: string };
    expect(link.imageAssetId).toBeUndefined();
    expect(JSON.stringify(read('link-00001'))).not.toContain(elsewhere);
  });

  it('leaves no id of the archive in a card it cannot read, whatever its type and list form', () => {
    const doc = createBoardDoc(oldBoard);
    const { elements } = roots(doc);
    const image = (assetId: string) => {
      const el = new Y.XmlElement('noteImage');
      el.setAttribute('assetId', assetId);
      return el;
    };
    const mention = new Y.XmlElement('mention');
    mention.setAttribute('id', author);
    mention.setAttribute('label', 'Giulia');
    const body = new Y.XmlFragment();
    body.insert(0, [image(file), image(elsewhere), mention]);
    const item = { id: 'todo-item', text: 'Permit', done: false, assigneeId: author };
    const cards: Record<string, Record<string, unknown>> = {
      // A type this build does not know, with everything a card may point at.
      'unknown-0001': {
        type: 'hologram',
        beam: 7,
        boardId: child,
        body,
        references: [file, elsewhere],
        items: [item],
        assigneeId: author,
        shots: [{ assetId: file }, { assetId: elsewhere }],
      },
      'unknown-0002': {
        boardId: elsewhere,
        references: Y.Array.from([file, elsewhere]),
        items: Y.Array.from<object>([item, new Y.Map(Object.entries(item))]),
      },
      // Readable types that lost a field.
      'todo-00001': { type: 'todo', items: [item] },
      'character-1': { type: 'character', references: Y.Array.from([elsewhere, file]) },
    };
    for (const [id, fields] of Object.entries(cards))
      elements.set(id, new Y.Map(Object.entries({ id, ...fields })));
    remapDoc(doc, newBoard, {
      boards: new Map([[child, newChild]]),
      assets: new Map([[file, newFile]]),
      person: () => importer,
    });
    for (const map of elements.values()) expect(readElement(map)).toBeNull();
    const stored = JSON.stringify(elements.toJSON());
    for (const id of [child, file, elsewhere, author]) expect(stored).not.toContain(id);
    const mine = { ...item, assigneeId: importer };
    expect(elements.get('unknown-0001')?.toJSON()).toEqual({
      id: 'unknown-0001',
      type: 'hologram',
      beam: 7,
      boardId: newChild,
      body: `<noteimage assetId="${newFile}"></noteimage>@Giulia`,
      references: [newFile],
      items: [mine],
      assigneeId: importer,
      shots: [{ assetId: newFile }, { assetId: expect.any(String) }],
    });
    expect(elements.get('unknown-0002')?.toJSON()).toMatchObject({
      references: [newFile],
      items: [mine, mine],
    });
    expect(elements.get('todo-00001')?.get('items')).toEqual([mine]);
    expect(elements.get('character-1')?.get('references')).toEqual([newFile]);
  });

  it('never takes a column of a table for a field, whatever its id', () => {
    const doc = createBoardDoc(oldBoard);
    const { elements } = roots(doc);
    const ids = ['references', 'assigneeId', 'imageAssetId', 'createdBy', 'assetId', 'boardId'];
    const cells = Object.fromEntries(ids.map((id) => [id, `Text of ${id}`]));
    cells.cells = 'Text of cells';
    const columns = ids.slice(0, 3).map((id) => ({ id }));
    addElement(doc, {
      ...base,
      id: 'table-0001',
      type: 'table',
      columns,
      rows: [{ id: 'row-000001', cells }],
    });
    // The same rows as plain values, in a card that cannot be read.
    const plain = { type: 'table', rows: [{ id: 'row-000001', cells }] };
    elements.set('table-0002', new Y.Map(Object.entries(plain)));
    const before = readElement(elements.get('table-0001')!);
    expect(before).toMatchObject({ rows: [{ cells }] });
    remapDoc(doc, newBoard, { boards: new Map(), assets: new Map(), person: () => importer });
    expect(readElement(elements.get('table-0001')!)).toEqual({ ...before, createdBy: importer });
    expect(elements.get('table-0002')?.get('rows')).toEqual(plain.rows);
  });

  it('leaves every card of a board readable, with its words', () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, generateReferenceBoard('small', 7).update);
    const { elements } = roots(doc);
    /** A card without what an import rewrites; a mention reads as its name. */
    const words = (map: Y.Map<unknown>) => {
      const el = readElement(map) as Record<string, unknown> | null;
      const body = map.get('body');
      const text =
        body instanceof Y.XmlFragment
          ? body
              .toString()
              .replace(/<noteimage.*?<\/noteimage>/g, '')
              .replace(/<mention [^>]*label="(.*?)"><\/mention>/g, '@$1')
          : '';
      return JSON.stringify([el, text], (key, value) =>
        /^(assetId|imageAssetId|boardId|createdBy|assigneeId|references|source|background)$/.test(
          key,
        )
          ? undefined
          : value,
      );
    };
    const before = new Map([...elements.entries()].map(([id, map]) => [id, words(map)]));
    const readable = [...elements.entries()].filter(([, map]) => readElement(map));
    expect(readable.length).toBeGreaterThan(50);
    remapDoc(doc, newBoard, { boards: new Map(), assets: new Map(), person: () => importer });
    for (const [id, map] of readable) {
      expect(readElement(map)).not.toBeNull();
      expect(words(map)).toBe(before.get(id));
    }
  });

  it('rewrites authors that are no text or deep in a card, and nodes that are a value', () => {
    const doc = createBoardDoc(oldBoard);
    const { elements } = roots(doc);
    const node = (name: string, attributes: Record<string, string>) => {
      const el = new Y.XmlElement(name);
      for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value);
      return el;
    };
    const card = new Y.Map<unknown>(
      Object.entries({
        id: 'unknown-0001',
        type: 'hologram',
        createdBy: { id: author },
        notes: [{ createdBy: author }],
        deep: new Y.Map(Object.entries({ createdBy: author })),
        picture: node('noteImage', { assetId: file }),
        gone: node('noteImage', { assetId: elsewhere }),
        who: node('mention', { id: author, label: 'Giulia' }),
        list: Y.Array.from<Y.XmlElement>([
          node('noteImage', { assetId: elsewhere }),
          node('noteImage', { assetId: file }),
          node('mention', { id: author, label: 'Marta' }),
        ]),
        items: [{ id: 'todo-item', assigneeId: 7 }, { assigneeId: { id: author } }],
      }),
    );
    elements.set('unknown-0001', card);
    remapDoc(doc, newBoard, {
      boards: new Map(),
      assets: new Map([[file, newFile]]),
      person: () => importer,
    });
    const picture = `<noteimage assetId="${newFile}"></noteimage>`;
    expect(card.toJSON()).toEqual({
      id: 'unknown-0001',
      type: 'hologram',
      createdBy: null,
      notes: [{ createdBy: importer }],
      deep: { createdBy: importer },
      picture,
      who: '@Giulia',
      list: [picture, '@Marta'],
      // An assignee that is nobody's id is not the importer's either.
      items: [{ id: 'todo-item' }, {}],
    });
  });

  it('keeps the id of a card and its key together when it becomes readable', () => {
    const doc = createBoardDoc(oldBoard);
    const { elements } = roots(doc);
    const rest = { ...base, type: 'note', createdBy: 9 };
    elements.set('note-key-1', new Y.Map(Object.entries({ ...rest, id: 'note-other' })));
    expect(readElement(elements.get('note-key-1')!)).toBeNull();
    remapDoc(doc, newBoard, { boards: new Map(), assets: new Map(), person: () => importer });
    expect(readElement(elements.get('note-key-1')!)?.id).toBe('note-key-1');
    expect(validateBoardDoc(doc)).toEqual([]);
  });

  it('remaps the picture under a set plan and drops one not imported', () => {
    const doc = createBoardDoc(oldBoard);
    for (const [id, assetId] of [
      ['plan-stored', file],
      ['plan-missing', elsewhere],
    ] as const)
      addElement(doc, { ...base, id, type: 'plan', background: { assetId, opacity: 0.4 } });
    remapDoc(doc, newBoard, {
      boards: new Map(),
      assets: new Map([[file, newFile]]),
      person: () => importer,
    });
    const read = (id: string) => readElement(roots(doc).elements.get(id)!);
    expect(read('plan-stored')).toMatchObject({ background: { assetId: newFile, opacity: 0.4 } });
    expect(read('plan-missing')).toMatchObject({ type: 'plan' });
    expect(read('plan-missing')).not.toHaveProperty('background');
  });

  it('remaps the sound track of the animatic and drops one whose file was skipped', () => {
    const kept = createBoardDoc(oldBoard);
    setAnimaticAudio(kept, { assetId: file, volume: 0.6 });
    const maps = { boards: new Map(), assets: new Map([[file, newFile]]), person: () => importer };
    remapDoc(kept, newBoard, maps);
    expect(getAnimaticAudio(kept)).toEqual({ assetId: newFile, volume: 0.6 });
    const skipped = createBoardDoc(oldBoard);
    setAnimaticAudio(skipped, { assetId: elsewhere, volume: 1 });
    remapDoc(skipped, newBoard, maps);
    expect(roots(skipped).meta.has('animaticAudio')).toBe(false);
  });
});

describe('remapDoc on frame catalog values', () => {
  it('turns ids of another instance into text and leaves everything else as it is', () => {
    const elsewhere = '0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a12';
    const doc = createBoardDoc(oldBoard);
    const frame = {
      ...base,
      id: 'frame-card',
      type: 'frame' as const,
      shot: elsewhere,
      angle: 'high',
      movement: 'Testo libero',
    };
    addElement(doc, frame);
    remapDoc(doc, newBoard, {
      boards: new Map(),
      assets: new Map(),
      person: () => null,
      shotText: new Map([[elsewhere, 'Piano americano']]),
    });
    const el = roots(doc).elements.get(frame.id);
    expect(el?.get('shot')).toBe('Piano americano');
    expect(el?.get('angle')).toBe('high');
    expect(el?.get('movement')).toBe('Testo libero');
  });
});

describe('remapMentions', () => {
  it('writes every mention as the plain name the archive gives', () => {
    const named = '0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a10';
    const unnamed = '0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a11';
    expect(remapMentions(`Hi @{${named}} and @{${unnamed}}`, new Map([[named, 'Mara']]))).toBe(
      'Hi @Mara and @?',
    );
  });
});
