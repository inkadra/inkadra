// @vitest-environment happy-dom
import { createElement, deleteElements } from '@inkadra/canvas-core';
import { createBoardDoc } from '@inkadra/doc-schema';
import type { Asset } from '@inkadra/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { getCachedAsset, primeAsset, resetAssetCache, useAsset } from './assets.ts';
import { CACHED_BOARD_BYTES, cacheBoard, cachedBoards } from './connection.ts';
import { usePrefersReducedMotion } from './moving.tsx';
import { NoteBody } from './note.tsx';
import { BoardStore, LOCAL } from './store.ts';

function ReducedMotionProbe({ onRead }: { onRead: (value: boolean) => void }) {
  onRead(usePrefersReducedMotion());
  return null;
}

function AssetHolder({ id }: { id: string }) {
  useAsset(id);
  return null;
}

afterEach(() => {
  resetAssetCache();
  cachedBoards.clear();
  vi.restoreAllMocks();
});

describe('board memory and listener bounds', () => {
  it('prunes measured heights when elements are deleted', () => {
    const doc = createBoardDoc('board-heights');
    const store = new BoardStore(doc);
    const note = createElement(doc, 'note', { x: 0, y: 0 }, {}, { userId: null });
    store.setHeight(note.id, 420);
    expect(store.contentHeightOf(note)).toBe(420);
    deleteElements(doc, [note.id], LOCAL);
    expect(store.contentHeightOf(note)).not.toBe(420);
    store.destroy();
    doc.destroy();
  });

  it('shares a single matchMedia listener across mounted reduced-motion subscribers', () => {
    let matches = false;
    const listeners = new Set<() => void>();
    const addEventListener = vi.fn((_event: string, fn: () => void) => listeners.add(fn));
    const removeEventListener = vi.fn((_event: string, fn: () => void) => listeners.delete(fn));
    const matchMedia = vi.fn(() => ({
      get matches() {
        return matches;
      },
      addEventListener,
      removeEventListener,
    }));
    vi.stubGlobal('matchMedia', matchMedia);

    const seen: boolean[] = [];
    const onRead = (value: boolean) => seen.push(value);
    const host = document.createElement('div');
    const root = createRoot(host);
    act(() =>
      root.render(
        <>
          <ReducedMotionProbe onRead={onRead} />
          <ReducedMotionProbe onRead={onRead} />
          <ReducedMotionProbe onRead={onRead} />
        </>,
      ),
    );
    expect(addEventListener).toHaveBeenCalledTimes(1);

    matches = true;
    act(() => {
      for (const fn of listeners) fn();
    });
    expect(seen.slice(-3)).toEqual([true, true, true]);

    act(() => root.unmount());
    expect(removeEventListener).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('evicts the least recently used unsubscribed asset while keeping subscribed and touched ones', () => {
    const fakeAsset = (id: string): Asset =>
      ({
        id,
        kind: 'image',
        status: 'ready',
        filename: `${id}.jpg`,
        mime: 'image/jpeg',
        size: 1000,
        width: 100,
        height: 100,
        variants: [],
      }) as unknown as Asset;

    const host = document.createElement('div');
    const root = createRoot(host);
    primeAsset(fakeAsset('pinned'));
    act(() => root.render(<AssetHolder id="pinned" />));

    for (let i = 0; i < 1999; i++) primeAsset(fakeAsset(`a-${i}`));
    // Reading a-0 refreshes its recency, so a-1 is now the least recently used unsubscribed entry.
    expect(getCachedAsset('a-0')).toBeDefined();
    primeAsset(fakeAsset('a-1999'));

    expect(getCachedAsset('pinned')).toBeDefined();
    expect(getCachedAsset('a-0')).toBeDefined();
    expect(getCachedAsset('a-1')).toBeUndefined();
    expect(getCachedAsset('a-1999')).toBeDefined();
    act(() => root.unmount());
  });

  it('keeps a note with only a blank paragraph blank while showing placeholder for an empty fragment', () => {
    const doc = new Y.Doc();
    const empty = doc.getXmlFragment('empty');
    const blankParagraph = doc.getXmlFragment('blank');
    blankParagraph.insert(0, [new Y.XmlElement('paragraph')]);

    const host = document.createElement('div');
    const root = createRoot(host);
    act(() => root.render(<NoteBody fragment={empty} empty={<span>Placeholder</span>} />));
    expect(host.textContent).toBe('Placeholder');

    act(() => root.render(<NoteBody fragment={blankParagraph} empty={<span>Placeholder</span>} />));
    expect(host.textContent).toBe('');
    act(() => root.unmount());
    doc.destroy();
  });

  it('drops oldest saved boards past the byte budget without dropping unsaved boards', () => {
    const chunk = Math.ceil(CACHED_BOARD_BYTES * 0.6);
    cacheBoard('saved-1', { update: new Uint8Array(chunk), readOnly: false, unsaved: false });
    cacheBoard('unsaved', { update: new Uint8Array(chunk), readOnly: false, unsaved: true });
    cacheBoard('saved-2', { update: new Uint8Array(chunk), readOnly: false, unsaved: false });
    expect(cachedBoards.has('saved-1')).toBe(false);
    expect(cachedBoards.has('unsaved')).toBe(true);
    expect(cachedBoards.has('saved-2')).toBe(true);
  });
});
