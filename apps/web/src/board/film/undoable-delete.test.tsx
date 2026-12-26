// @vitest-environment happy-dom
import {
  addFrame,
  addScene,
  deleteElements,
  storyboardOf,
  updateElement,
} from '@inkadra/canvas-core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { BoardStore, LOCAL } from '../store.ts';
import { useUndoableDelete } from './undoable-delete.tsx';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { count: number }) => (values ? `${key} ${values.count}` : key),
  }),
}));

const mine = { userId: null, origin: LOCAL };
let doc: Y.Doc;
let store: BoardStore;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let remove: ReturnType<typeof useUndoableDelete>['remove'];
let first: string;
let second: string;

function View({ readOnly }: { readOnly: boolean }) {
  const deleting = useUndoableDelete(store, readOnly);
  remove = deleting.remove;
  return deleting.toast;
}
const render = (readOnly: boolean) => act(async () => root.render(<View readOnly={readOnly} />));
const title = (id: string) => store.map(id)?.get('title');
const notice = () => host.querySelector('.ink-toast__text')?.textContent;
const undo = () => host.querySelector<HTMLButtonElement>('.ink-toast__action');

beforeEach(async () => {
  doc = new Y.Doc();
  store = new BoardStore(doc);
  first = addScene(doc, { number: '1' }, { userId: null }).id;
  second = addScene(doc, { number: '2' }, { userId: null }).id;
  // An earlier edit of this person, which no Undo of a delete may touch.
  updateElement(doc, second, { title: 'Kitchen' }, LOCAL);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await render(false);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  store.destroy();
  doc.destroy();
});

it('says nothing when everything was already gone', async () => {
  deleteElements(doc, [first], 'a colleague');
  await act(async () => remove([first]));
  expect(notice()).toBeUndefined();
  // A double click: the second one finds nothing, and the notice stays the first one's.
  const frame = addFrame(doc, second, null, {}, { userId: null }).id;
  await act(async () => {
    remove([frame]);
    remove([frame]);
  });
  expect(notice()).toBe('board.deleted 1');
  await act(async () => undo()?.click());
  expect(store.map(frame)).toBeDefined();
  expect(title(second)).toBe('Kitchen');
});

it('counts only what it deleted', async () => {
  deleteElements(doc, [first], 'a colleague');
  await act(async () => remove([first, second]));
  expect(notice()).toBe('board.deleted 1');
});

it('takes back a scene with the frame a colleague added while it was deleted', async () => {
  const theirs = new Y.Doc();
  Y.applyUpdate(theirs, Y.encodeStateAsUpdate(doc));
  const frame = addFrame(theirs, first, null, {}, { userId: null }).id;
  await act(async () => remove([first]));
  await act(async () => Y.applyUpdate(doc, Y.encodeStateAsUpdate(theirs), 'net'));
  const place = () =>
    storyboardOf([...store.getSnapshot().byId.values()]).find((g) =>
      g.frames.some((f) => f.id === frame),
    )?.scene?.id;
  // Loose in the storyboard, and not in Unsorted as well.
  expect(store.getSnapshot().byId.has(frame)).toBe(true);
  expect(place()).toBeUndefined();
  expect(store.getSnapshot().unsorted).toEqual([]);
  await act(async () => undo()?.click());
  expect(place()).toBe(first);
  theirs.destroy();
});

it('deletes and takes back nothing once the person can only read', async () => {
  // Called after a wait, by a render from before the change.
  const early = remove;
  await render(true);
  await act(async () => early([first]));
  expect(store.map(first)).toBeDefined();
  expect(notice()).toBeUndefined();

  await render(false);
  await act(async () => remove([first]));
  expect(undo()).not.toBeNull();
  await render(true);
  expect(notice()).toBe('board.deleted 1');
  expect(undo()).toBeNull();
});

it('drops the Undo of the notice once another edit or undo follows', async () => {
  await act(async () => remove([first]));
  await act(async () => updateElement(doc, second, { title: 'Garden' }, LOCAL));
  expect(notice()).toBe('board.deleted 1');
  expect(undo()).toBeNull();
  expect(title(second)).toBe('Garden');

  await act(async () => remove([second]));
  expect(undo()).not.toBeNull();
  await act(async () => void store.undo.undo());
  expect(undo()).toBeNull();
  // What a colleague changes is not this person's to undo: the notice keeps its button.
  await act(async () => remove([second]));
  await act(async () => void addScene(doc, { number: '3' }, { userId: null, origin: 'other' }));
  expect(undo()).not.toBeNull();
});
