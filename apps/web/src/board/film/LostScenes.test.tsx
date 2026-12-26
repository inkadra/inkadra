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
    if (path.includes('newer-build')) throw new RequestError(409, 'conflict', 'newer');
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
    '8|StreetNew number: no saved version has the old one|0 frames',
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
function recoveredElsewhere() {
  const other = new Y.Doc();
  Y.applyUpdate(other, Y.encodeStateAsUpdate(store.doc));
  for (const map of roots(other).elements.values())
    if (map.get('type') === 'scene') map.set('number', '7');
  return Y.encodeStateAsUpdate(other);
}
