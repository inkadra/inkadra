import { randomUUID } from 'node:crypto';
import {
  addElement,
  createBoardDoc,
  type Element,
  newElementId,
  readElement,
  setAnimaticAudio,
} from '@inkadra/doc-schema';
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { type Placement, watchFilePlacements } from './file-placements.ts';

// Counts the cards the watch reads.
vi.mock('@inkadra/doc-schema', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@inkadra/doc-schema')>();
  return { ...actual, readElement: vi.fn(actual.readElement) };
});

const base = () => ({
  id: newElementId(),
  x: 0,
  y: 0,
  w: 240,
  z: 'a0',
  parent: null,
  createdBy: null,
  createdAt: 0,
});
const image = (assetId: string): Element => ({ ...base(), type: 'image', assetId });
const as = (id: string) => ({ source: 'connection', connection: { context: { actor: { id } } } });

/** A board with one picture of `shown`, watched; `approve` records what it is asked. */
function board() {
  const doc = createBoardDoc(randomUUID());
  const shown = randomUUID();
  const card = addElement(doc, image(shown));
  const asked: Placement[] = [];
  const approve = vi.fn(async (placed: Placement[]) => {
    asked.push(...placed);
    return [];
  });
  const watch = watchFilePlacements(doc, approve, (err) => {
    throw err;
  });
  vi.mocked(readElement).mockClear();
  return { doc, shown, card, asked, approve, watch };
}

describe('files placed on a board (decision 0150)', () => {
  it('asks for a file a person brings, on their account', async () => {
    const { doc, asked, watch } = board();
    watch.noteWriter(doc.clientID, 'ana');
    const file = randomUUID();
    doc.transact(() => addElement(doc, image(file)), as('ana'));
    await watch.settle();
    expect(asked).toEqual([{ actors: ['ana'], ids: [file] }]);
  });

  it('asks again for a file already on the board when another card shows it', async () => {
    const { doc, shown, asked, watch } = board();
    watch.noteWriter(doc.clientID, 'ana');
    doc.transact(() => addElement(doc, image(shown)), as('ana'));
    await watch.settle();
    // The index then finds the board already showing it, or the person may not.
    expect(asked).toEqual([{ actors: ['ana'], ids: [shown] }]);
  });

  it('reads no card for a drag, nor for typing in a note', async () => {
    const { doc, card, approve, watch } = board();
    const note = addElement(doc, { ...base(), type: 'note' });
    const paragraph = new Y.XmlElement('paragraph');
    const text = new Y.XmlText();
    paragraph.insert(0, [text]);
    (note.get('body') as Y.XmlFragment).insert(0, [paragraph]);
    vi.mocked(readElement).mockClear();
    watch.noteWriter(doc.clientID, 'ana');
    doc.transact(() => {
      card.set('x', 120);
      card.set('y', 40);
      card.set('z', 'a1');
    }, as('ana'));
    doc.transact(() => text.insert(0, `${randomUUID()} typed`), as('ana'));
    await watch.settle();
    expect(readElement).not.toHaveBeenCalled();
    expect(approve).not.toHaveBeenCalled();
  });

  it('finds a picture added to a note and the animatic sound', async () => {
    const { doc, asked, watch } = board();
    const note = addElement(doc, { ...base(), type: 'note' });
    watch.noteWriter(doc.clientID, 'ana');
    const [picture, sound] = [randomUUID(), randomUUID()];
    doc.transact(() => {
      const node = new Y.XmlElement('noteImage');
      node.setAttribute('assetId', picture);
      (note.get('body') as Y.XmlFragment).insert(0, [node]);
    }, as('ana'));
    doc.transact(() => setAnimaticAudio(doc, { assetId: sound, volume: 1 }), as('ana'));
    await watch.settle();
    expect(asked).toEqual([
      { actors: ['ana'], ids: [picture] },
      { actors: ['ana'], ids: [sound] },
    ]);
  });

  it('names nobody for a write under an id it cannot name, a guest or the server', async () => {
    const { doc, approve, watch } = board();
    // Not noted as Ana's: items another socket sent.
    doc.transact(() => addElement(doc, image(randomUUID())), as('ana'));
    watch.noteWriter(doc.clientID, 'ana');
    watch.noteWriter(doc.clientID, 'bruno');
    doc.transact(() => addElement(doc, image(randomUUID())), as('ana'));
    doc.transact(() => addElement(doc, image(randomUUID())));
    doc.transact(() => addElement(doc, image(randomUUID())), { source: 'local' });
    await watch.settle();
    expect(approve).not.toHaveBeenCalled();
  });

  it('asks everyone who wrote a write: the sender and the writers of what it releases', async () => {
    const { doc, asked, watch } = board();
    watch.noteWriter(doc.clientID, 'ana');
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    watch.noteWriter(other.clientID, 'bruno');
    const file = randomUUID();
    addElement(other, image(file));
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other), as('ana'));
    await watch.settle();
    expect(asked).toEqual([{ actors: ['ana', 'bruno'], ids: [file] }]);
  });

  it('puts a direct connection’s writes on the account it names', async () => {
    const { doc, asked, watch } = board();
    const file = randomUUID();
    doc.transact(() => addElement(doc, image(file)), {
      source: 'local',
      context: { placedBy: 'carla' },
    });
    await watch.settle();
    expect(asked).toEqual([{ actors: ['carla'], ids: [file] }]);
  });

  it('tries an id that is no file yet again when the board is next stored', async () => {
    const doc = createBoardDoc(randomUUID());
    const file = randomUUID();
    let ready = false;
    const approve = vi.fn(async (placed: Placement[]) => (ready ? [] : placed));
    const watch = watchFilePlacements(doc, approve, (err) => {
      throw err;
    });
    watch.noteWriter(doc.clientID, 'ana');
    doc.transact(() => addElement(doc, image(file)), as('ana'));
    await watch.settle();
    // Once as it arrived, once at the store: still no file.
    expect(approve).toHaveBeenCalledTimes(2);
    ready = true;
    await watch.settle();
    await watch.settle();
    expect(approve).toHaveBeenCalledTimes(3);
    expect(approve).toHaveBeenLastCalledWith([{ actors: ['ana'], ids: [file] }]);
  });
});
