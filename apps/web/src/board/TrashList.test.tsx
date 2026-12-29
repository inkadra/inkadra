// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom
import { addFrame, addScene, createElement } from '@inkadra/canvas-core';
import { createBoardDoc, roots } from '@inkadra/doc-schema';
import type { Asset, BoardVersion } from '@inkadra/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import i18n from '../i18n/index.ts';
import { primeAsset, resetAssetCache } from './assets.ts';
import { TrashList, trashWords } from './TrashList.tsx';
import { collectTrash, type TrashItem } from './trash.ts';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-06-15T12:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

const boardId = '0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a10';
const picture = '0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a11';
const heavy = '0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a12';
const asset = (id: string, filename: string, variants: object[]) =>
  ({
    id,
    filename,
    kind: 'image',
    mime: 'image/jpeg',
    status: 'ready',
    url: `/original/${filename}`,
    variants,
  }) as unknown as Asset;

it('names every deleted card by its own words, never by its id', async () => {
  await i18n.changeLanguage('en');
  const opts = { userId: null };
  const at = { x: 0, y: 0 };
  const doc = createBoardDoc(boardId);
  const scene = addScene(
    doc,
    { number: '4', setting: 'ext', location: 'Car park', time: 'night', title: 'The car park' },
    opts,
  );
  addFrame(doc, scene.id, null, { action: 'The doors close.' }, opts);
  addFrame(doc, scene.id, null, { action: 'Her hand.' }, opts);
  const note = createElement(doc, 'note', at, {}, opts);
  const text = new Y.XmlElement('paragraph');
  text.insert(0, [new Y.XmlText('Keep Anna from behind')]);
  (roots(doc).elements.get(note.id)!.get('body') as Y.XmlFragment).insert(0, [text]);
  createElement(doc, 'note', at, {}, opts);
  createElement(doc, 'note', at, {}, opts);
  createElement(doc, 'image', at, { assetId: picture }, opts);
  createElement(doc, 'image', at, { assetId: heavy }, opts);
  createElement(doc, 'column', at, { title: '' }, opts);
  primeAsset(asset(picture, 'IMG_2041.jpg', [{ width: 320, url: '/small.webp' }]));
  primeAsset(asset(heavy, 'IMG_2041.jpg', []));

  const update = Y.encodeStateAsUpdate(doc);
  const found = new Map<string, TrashItem>();
  const version = { id: 'v', createdAt: new Date().toISOString() } as BoardVersion;
  collectTrash(found, version, update, boardId);
  const items = [...found.values()];
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <TrashList
          items={items}
          words={new Map(trashWords(items, update, boardId))}
          disabled={false}
          onRestore={vi.fn()}
        />,
      ),
    );
    const titles = [...host.querySelectorAll('strong')].map((el) => el.textContent);
    expect(titles.sort()).toEqual(
      [
        '4 · EXT. CAR PARK – NIGHT · The car park',
        '4A · The doors close.',
        '4B · Her hand.',
        'Keep Anna from behind',
        'Empty note',
        'Empty note',
        'IMG_2041.jpg',
        'IMG_2041.jpg',
        'Column',
      ].sort(),
    );
    for (const { element } of items) expect(host.innerHTML).not.toContain(element.id);
    const names = [...host.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
    expect(new Set(names).size).toBe(items.length);
    expect(names).toContain('Restore Empty note (2)');
    // The picture without a small copy keeps the icon: the original is never loaded.
    expect([...host.querySelectorAll('img')].map((img) => img.getAttribute('src'))).toEqual([
      '/small.webp',
    ]);
  } finally {
    await act(async () => root.unmount());
    resetAssetCache();
    doc.destroy();
  }
});

it('shows the picture of a link or a map, and the icon when a picture does not load', async () => {
  await i18n.changeLanguage('en');
  const element = (type: string, fields: object) =>
    ({
      element: { id: type, type, ...fields },
      versionId: 'v',
      savedAt: new Date().toISOString(),
    }) as unknown as TrashItem;
  primeAsset(asset(picture, 'preview.jpg', [{ width: 320, url: '/preview.webp' }]));
  primeAsset(asset(heavy, 'map.png', [{ width: 320, url: '/map.webp' }]));
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <TrashList
          items={[
            element('link', { url: 'https://example.com/', imageAssetId: picture }),
            element('map', { name: '', imageAssetId: heavy }),
            element('arrow', {}),
          ]}
          words={new Map()}
          disabled={false}
          onRestore={vi.fn()}
        />,
      ),
    );
    const pictures = () => [...host.querySelectorAll('img')].map((img) => img.getAttribute('src'));
    expect(pictures()).toEqual(['/preview.webp', '/map.webp']);
    // The file of a preview is not what the card is called.
    expect([...host.querySelectorAll('strong')].map((el) => el.textContent)).toEqual([
      'https://example.com/',
      'Map',
      'Arrow',
    ]);
    await act(async () => host.querySelector('img')!.dispatchEvent(new Event('error')));
    expect(pictures()).toEqual(['/map.webp']);
    expect(host.querySelector('li')!.querySelector('.versions__thumb svg')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    resetAssetCache();
  }
});
