// SPDX-License-Identifier: MPL-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  boardLabel,
  clearConnection,
  forgetBoard,
  forgetColumn,
  getLastBoard,
  getLastColumn,
  getRecentBoards,
  refreshClipBoards,
  rememberBoard,
  rememberColumn,
  setConnection,
} from './storage.ts';

const board = { id: 'board', title: 'Board', projectId: 'project', projectName: 'Project' };
let stored: Record<string, unknown>;
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
beforeEach(async () => {
  stored = {};
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: stored[key] }),
        set: async (items: Record<string, unknown>) => {
          Object.assign(stored, items);
        },
        remove: async (keys: string | string[]) => {
          for (const key of [keys].flat()) delete stored[key];
        },
      },
    },
  });
  fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
  await setConnection({
    serverUrl: 'https://ink.example',
    token: 'test-token',
    tokenId: 'test',
    user: { name: 'Test', email: 'test@example.com' },
    uploadMaxBytes: 0,
  });
  await rememberBoard(board);
});
afterEach(() => vi.unstubAllGlobals());

it('confirms a save with the project, unless it only repeats the title', () => {
  expect(boardLabel(board)).toBe('Board · Project');
  expect(boardLabel({ ...board, projectName: 'Board' })).toBe('Board');
  expect(boardLabel({ ...board, projectName: null })).toBe('Board');
});

describe('server clip history with a local cache', () => {
  it('replaces cache with server ordering and derives last from the first item', async () => {
    const remote = { ...board, id: 'remote' };
    const items = [remote, board].map((b) => ({ ...b, myRole: 'editor' }));
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ items })));
    expect(await refreshClipBoards()).toEqual([remote, board]);
    expect(await getLastBoard()).toEqual(remote);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://ink.example/api/v1/me/clip-boards');
  });
  it('drops boards the user can no longer edit, so they stop being the default', async () => {
    const viewer = { ...board, id: 'viewer', myRole: 'viewer' };
    const editable = { ...board, id: 'editable', myRole: 'owner' };
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ items: [viewer, editable] })));
    const { myRole: _, ...expected } = editable;
    expect(await refreshClipBoards()).toEqual([expected]);
    expect(await getLastBoard()).toEqual(expected);
  });
  it('lets an empty server history win, without importing the old browser list', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ items: [] })));
    expect(await refreshClipBoards()).toEqual([]);
    expect(await getLastBoard()).toBeNull();
  });
  it('falls back to cached history offline or with an old server', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    expect(await refreshClipBoards()).toEqual([board]);
    fetchMock.mockResolvedValue(new Response('{}', { status: 404 }));
    expect(await refreshClipBoards()).toEqual([board]);
  });
  it('forgets locally and on the server', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await forgetBoard(board.id);
    expect(await getRecentBoards()).toEqual([]);
    expect(await getLastBoard()).toBeNull();
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('DELETE');
  });
  it('does not overwrite a just remembered board with an older request', async () => {
    let finish!: (r: Response) => void;
    fetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const refreshing = refreshClipBoards();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const newer = { ...board, id: 'new' };
    await rememberBoard(newer);
    finish(new Response(JSON.stringify({ items: [] })));
    await refreshing;
    expect(await getLastBoard()).toEqual(newer);
  });
  it('does not restore a cache after disconnecting during a refresh', async () => {
    let finish!: (r: Response) => void;
    fetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const refreshing = refreshClipBoards();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await clearConnection();
    finish(new Response(JSON.stringify({ items: [board] })));
    expect(await refreshing).toEqual([]);
    expect(await getRecentBoards()).toEqual([]);
  });

  it('clears personal cache on disconnect', async () => {
    await clearConnection();
    expect(await getRecentBoards()).toEqual([]);
  });
});

describe('last column of each board', () => {
  const column = { id: 'col', title: 'References' };
  afterEach(() => vi.useRealTimers());

  it('keeps one column per board, and Unsorted forgets it', async () => {
    await rememberColumn('a', column);
    await rememberColumn('b', { id: 'other', title: '' });
    expect(await getLastColumn('a')).toMatchObject(column);
    await rememberColumn('a', null);
    expect(await getLastColumn('a')).toBeNull();
    expect(await getLastColumn('b')).toMatchObject({ id: 'other' });
  });

  it('keeps the 20 boards saved to last, whatever order Chrome returns the keys in', async () => {
    vi.useFakeTimers();
    // Chrome gives the keys of a stored object back in alphabetical order.
    const sortKeys = () => {
      stored.lastColumns = Object.fromEntries(
        Object.entries(stored.lastColumns as object).sort(([a], [b]) => (a < b ? -1 : 1)),
      );
    };
    const save = async (id: string) => {
      vi.advanceTimersByTime(1000);
      await rememberColumn(id, column);
      sortKeys();
    };
    // From z-ish to a-ish: the alphabetical order is the reverse of the order of the saves.
    const ids = Array.from({ length: 21 }, (_, i) => `board-${String(50 - i)}`);
    for (const id of ids.slice(0, 20)) await save(id);
    await save(ids[0]!); // Used again: the second is now the oldest.
    await save(ids[20]!);
    expect(Object.keys(stored.lastColumns as object)).toHaveLength(20);
    expect(await getLastColumn(ids[0]!)).not.toBeNull();
    expect(await getLastColumn(ids[1]!)).toBeNull();
    expect(await getLastColumn(ids[20]!)).not.toBeNull();
  });

  it('evicts nothing when a board without a column is saved to Unsorted', async () => {
    const full = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [`b${i}`, { ...column, savedAt: i + 1 }]),
    );
    stored.lastColumns = full;
    await rememberColumn('b21', null);
    expect(stored.lastColumns).toEqual(full);
    await rememberColumn('b0', null);
    expect(Object.keys(stored.lastColumns as object)).toHaveLength(19);
  });

  it('evicts damaged entries first, and takes nothing from the prototype', async () => {
    stored.lastColumns = {
      damaged: { ...column, savedAt: 'soon' },
      empty: null,
      ...Object.fromEntries(
        Array.from({ length: 18 }, (_, i) => [`b${i}`, { ...column, savedAt: i + 1 }]),
      ),
    };
    await rememberColumn('new', column);
    await rememberColumn('newer', column);
    const kept = Object.keys(stored.lastColumns as object);
    expect(kept).toHaveLength(20);
    expect(kept).not.toContain('damaged');
    expect(kept).not.toContain('empty');
    expect(await getLastColumn('b0')).toMatchObject(column);
    expect(await getLastColumn('constructor')).toBeNull();
  });

  it('forgets a deleted column only while it is the remembered one', async () => {
    await rememberColumn('a', column);
    await forgetColumn('a', 'older');
    expect(await getLastColumn('a')).toMatchObject(column);
    await forgetColumn('a', column.id);
    expect(await getLastColumn('a')).toBeNull();
  });

  it('goes with its board and with the connection', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await rememberColumn(board.id, column);
    await rememberColumn('b', column);
    await forgetBoard(board.id);
    expect(await getLastColumn(board.id)).toBeNull();
    expect(await getLastColumn('b')).toMatchObject(column);
    await clearConnection();
    expect(stored).not.toHaveProperty('lastColumns');
  });
});
