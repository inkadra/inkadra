// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom
import { addScenes, lostScenes } from '@inkadra/canvas-core';
import { createBoardDoc, roots } from '@inkadra/doc-schema';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import i18n from '../../i18n/index.ts';
import { api, RequestError } from '../../lib/api.ts';
import { BoardStore } from '../store.ts';
import { LostScenes } from './LostScenes.tsx';

const boardId = '0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a10';
let root: Root;
let host: HTMLElement;
let store: BoardStore;
let version: Uint8Array;

beforeEach(async () => {
  localStorage.clear();
  await i18n.changeLanguage('en');
  const doc = createBoardDoc(boardId);
  addScenes(
    doc,
    [
      { number: '7', title: 'Kitchen', frames: [{}, {}] },
      { number: '8', title: 'Street', frames: [] },
    ],
    { userId: null },
  );
  version = Y.encodeStateAsUpdate(doc);
  store = new BoardStore(doc);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  store.destroy();
  store.doc.destroy();
  vi.restoreAllMocks();
});

/** What the update did before #1132: every scene loses its number. */
const lose = () =>
  store.doc.transact(() => {
    for (const map of roots(store.doc).elements.values())
      if (map.get('type') === 'scene') map.delete('number');
  });
const onCount = vi.fn();
const onRecovered = vi.fn();
const onClose = vi.fn();
const render = (open: boolean, quiet = false) =>
  act(async () =>
    root.render(
      <LostScenes
        {...{ store, boardId, open, quiet, onCount, onRecovered, onClose }}
        userId="u"
        onOpen={() => {}}
      />,
    ),
  );
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === name)!;
const listed = () => [...document.querySelectorAll('.lost-scenes__list li')].map(textOf);
const textOf = (el: Element) => [...el.children].map((c) => c.textContent).join('|');
const numbers = () =>
  [...store.getSnapshot().byId.values()].flatMap((e) => (e.type === 'scene' ? [e.number] : []));

it('shows nothing and asks the server nothing on a healthy board', async () => {
  const get = vi.spyOn(api, 'get');
  await render(false);
  await render(true);
  expect(host.textContent).toBe('');
  expect(get).not.toHaveBeenCalled();
});

it('asks once, then leaves it to the menu', async () => {
  lose();
  await render(false, true);
  expect(host.textContent).toBe('');
  await render(false);
  expect(host.textContent).toContain('2 scenes disappeared');
  expect(onCount).toHaveBeenLastCalledWith(2);
  await act(async () => button('Not now').click());
  expect(host.textContent).toBe('');
  expect(onCount).toHaveBeenLastCalledWith(2);
});

it('recovers with the numbers of the newest version that has them, as one undo step', async () => {
  lose();
  const after = Y.encodeStateAsUpdate(store.doc);
  vi.spyOn(api, 'get').mockImplementation(async (path) =>
    path.includes('cursor=')
      ? { items: [{ id: 'before' }, { id: 'older' }], nextCursor: null }
      : { items: [{ id: 'newer-build' }, { id: 'after' }], nextCursor: 'p2' },
  );
  const read = vi.spyOn(api, 'bytes').mockImplementation(async (path) => {
    if (path.includes('newer-build'))
      throw new RequestError(409, 'conflict', '', { reason: 'newer_schema' });
    return path.includes('after') ? after : version;
  });
  await render(true);
  expect(listed()).toEqual(['7|Kitchen|2 frames', '8|Street|0 frames']);
  // Every scene found: older versions are not read.
  expect(read).toHaveBeenCalledTimes(3);
  expect(numbers()).toEqual([]);
  await act(async () => button('Recover scenes').click());
  expect(numbers()).toEqual(['7', '8']);
  expect(onRecovered).toHaveBeenCalledWith(2);
  expect(onClose).toHaveBeenCalled();
  await act(async () => store.undo.undo());
  expect(lostScenes(store.doc)).toHaveLength(2);
});

it('says when a number is new, and when the board already has it', async () => {
  lose();
  addScenes(store.doc, [{ number: '7', title: 'Kitchen again', frames: [] }], { userId: null });
  const only = new Y.Doc();
  Y.applyUpdate(only, version);
  const street = [...roots(only).elements.entries()].find(([, m]) => m.get('title') === 'Street')!;
  roots(only).elements.delete(street[0]);
  vi.spyOn(api, 'get').mockResolvedValue({ items: [{ id: 'v' }], nextCursor: null });
  vi.spyOn(api, 'bytes').mockResolvedValue(Y.encodeStateAsUpdate(only));
  await render(true);
  expect(listed()).toEqual([
    '7|KitchenAnother scene on the board already has this number|2 frames',
    '8|StreetNew number: the old one is not in the saved versions that can be read|0 frames',
  ]);
});

it('gives no new number when the versions cannot be read, and tries again', async () => {
  lose();
  const get = vi.spyOn(api, 'get').mockRejectedValueOnce(new Error('offline'));
  await render(true);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('can’t be read');
  expect(button('Recover scenes').disabled).toBe(true);
  get.mockResolvedValue({ items: [{ id: 'v' }], nextCursor: null });
  vi.spyOn(api, 'bytes').mockResolvedValue(version);
  await act(async () => button('Try again').click());
  expect(button('Recover scenes').disabled).toBe(false);
});

it('closes when somebody else recovers them first', async () => {
  lose();
  vi.spyOn(api, 'get').mockResolvedValue({ items: [], nextCursor: null });
  await render(true);
  onClose.mockClear();
  await act(async () => Y.applyUpdate(store.doc, recoveredElsewhere()));
  expect(onClose).toHaveBeenCalled();
});

/** An edit of another person: the scene with this title, in their copy of the board. */
function elsewhere(title: string, edit: (map: Y.Map<unknown>, doc: Y.Doc, id: string) => void) {
  const other = new Y.Doc();
  Y.applyUpdate(other, Y.encodeStateAsUpdate(store.doc));
  const [id, map] = [...roots(other).elements.entries()].find(([, m]) => m.get('title') === title)!;
  edit(map, other, id);
  return act(async () => Y.applyUpdate(store.doc, Y.encodeStateAsUpdate(other)));
}
const oneVersion = () => {
  const get = vi.spyOn(api, 'get').mockResolvedValue({ items: [{ id: 'v' }], nextCursor: null });
  const read = vi.spyOn(api, 'bytes').mockResolvedValue(version);
  return { get, read };
};

it('follows lost scenes that others edit, delete and lose', async () => {
  lose();
  oneVersion();
  await render(false);
  // Deleted, and nothing else in the same update.
  await elsewhere('Street', (_, doc, id) => roots(doc).elements.delete(id));
  expect(host.textContent).toContain('1 scene disappeared');
  expect(onCount).toHaveBeenLastCalledWith(1);
  await render(true);
  await elsewhere('Kitchen', (map) => map.set('title', 'Pantry'));
  expect(listed()).toEqual(['7|Pantry|2 frames']);
  // A lost scene that arrives already lost.
  await elsewhere('Pantry', (map, doc) => {
    const more = map.clone();
    more.set('id', 'arrived-scene');
    more.set('title', 'Attic');
    roots(doc).elements.set('arrived-scene', more);
  });
  expect(listed()).toHaveLength(2);
  expect(onCount).toHaveBeenLastCalledWith(2);
});

it('counts the frames again while the dialog is open', async () => {
  lose();
  oneVersion();
  await render(true);
  const frames = [...store.getSnapshot().byId.values()].filter((e) => e.type === 'frame');
  await act(async () => store.map(frames[0]!.id)!.set('parent', null));
  expect(listed()[0]).toBe('7|Kitchen|1 frame');
  await act(async () => void roots(store.doc).elements.delete(frames[1]!.id));
  expect(listed()[0]).toBe('7|Kitchen|0 frames');
});

it('keeps the numbers it read when one scene is recovered elsewhere', async () => {
  lose();
  const { get, read } = oneVersion();
  await render(true);
  await elsewhere('Street', (map) => map.set('number', '8'));
  expect(listed()).toEqual(['7|Kitchen|2 frames']);
  expect(button('Recover scene').disabled).toBe(false);
  expect(get).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => button('Recover scene').click());
  expect(numbers().sort()).toEqual(['7', '8']);
});

it.each([
  ['a board that is gone', new RequestError(404, 'not_found', 'Board not found.')],
  ['a proxy page', new RequestError(404, 'unknown', 'Not Found')],
  ['another conflict', new RequestError(409, 'conflict', '', { reason: 'other' })],
])('gives no new number after %s', async (_, error) => {
  lose();
  const { read } = oneVersion();
  read.mockRejectedValue(error);
  await render(true);
  expect(button('Try again')).toBeDefined();
  expect(button('Recover scenes').disabled).toBe(true);
});

it('does not read versions of a newer schema or without cards', async () => {
  lose();
  const { get, read } = oneVersion();
  get.mockResolvedValue({
    items: [
      { id: 'newer', docSchemaVersion: 9999, elementCount: 4 },
      { id: 'empty', docSchemaVersion: 1, elementCount: 0 },
    ],
    nextCursor: null,
  });
  await render(true);
  expect(read).not.toHaveBeenCalled();
  expect(listed()[0]).toContain('that can be read');
});

it('says a scene stays omitted, and that the list is busy until the versions are read', async () => {
  lose();
  for (const map of roots(store.doc).elements.values())
    if (map.get('title') === 'Street') map.set('omitted', true);
  const { read } = oneVersion();
  let answer: (v: Uint8Array) => void = () => {};
  read.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await render(true);
  const list = document.querySelector('.lost-scenes__list')!;
  expect(list.getAttribute('aria-busy')).toBe('true');
  await act(async () => answer(version));
  expect(list.getAttribute('aria-busy')).toBe('false');
  expect(listed()[1]).toBe('8|StreetStays omitted|0 frames');
});

it('gives focus to the board menu when the notice left with the dialog', async () => {
  lose();
  oneVersion();
  const menu = document.createElement('button');
  menu.id = 'board-header-menu';
  document.body.append(menu);
  await render(true);
  await act(async () => button('Recover scenes').click());
  (document.activeElement as HTMLElement | null)?.blur();
  await render(false);
  await act(() => new Promise((done) => requestAnimationFrame(() => done(undefined))));
  expect(document.activeElement).toBe(menu);
  menu.remove();
});

it('closes for good when it leaves the page, as when edit access is lost', async () => {
  lose();
  oneVersion();
  await render(true);
  onClose.mockClear();
  await act(async () => root.render(null));
  expect(onClose).toHaveBeenCalled();
});
function recoveredElsewhere() {
  const other = new Y.Doc();
  Y.applyUpdate(other, Y.encodeStateAsUpdate(store.doc));
  for (const map of roots(other).elements.values())
    if (map.get('type') === 'scene') map.set('number', '7');
  return Y.encodeStateAsUpdate(other);
}
