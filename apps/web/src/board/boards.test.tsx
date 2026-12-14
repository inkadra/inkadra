// @vitest-environment happy-dom
import type { Board } from '@inkadra/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { api } from '../lib/api.ts';
import {
  BOARDS_STALE_MS,
  boardsWith,
  canDeleteBoard,
  childBoards,
  deleteBoard,
  descendantIds,
  loadBoards,
  refreshSharedBoards,
  useProjectBoards,
  useSharedBoards,
} from './boards.ts';

const board = (id: string, parentBoardId: string | null, kind: Board['kind'] = 'board') =>
  ({ id, parentBoardId, kind, title: id, position: id }) as Board;

it('lists every child board, storyboards included, in their saved order', () => {
  expect(childBoards(null, 'root')).toEqual([]);
  const items = [board('root', null), board('b', 'root', 'storyboard'), board('a', 'root')];
  expect(childBoards(items, 'root').map((b) => b.id)).toEqual(['a', 'b']);
});

function Reader() {
  useProjectBoards('p-stale');
  return null;
}

it('reads a project’s board list again once it is a minute old (#824)', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  const get = vi.spyOn(api, 'get').mockResolvedValue({ items: [] });
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Reader />));
    expect(get).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTime(BOARDS_STALE_MS));
    expect(get).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenLastCalledWith('/projects/p-stale/boards');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

function SharedReader() {
  useSharedBoards(true);
  return null;
}

it('reads the boards shared with you again when asked, as when one of them went (#951)', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const get = vi.spyOn(api, 'get').mockResolvedValue({ items: [] });
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<SharedReader />));
    expect(get).toHaveBeenCalledTimes(1);
    await act(async () => refreshSharedBoards());
    expect(get).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenLastCalledWith('/shared-boards');
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});

it('allows editors and owners to delete sub-boards, never the root board', () => {
  expect(canDeleteBoard(undefined)).toBe(false);
  expect(canDeleteBoard({ parentBoardId: null, myRole: 'owner' })).toBe(false);
  expect(canDeleteBoard({ parentBoardId: 'root', myRole: 'viewer' })).toBe(false);
  expect(canDeleteBoard({ parentBoardId: 'root', myRole: 'commenter' })).toBe(false);
  expect(canDeleteBoard({ parentBoardId: 'root', myRole: 'editor' })).toBe(true);
  expect(canDeleteBoard({ parentBoardId: 'root', myRole: 'owner' })).toBe(true);
});

it('removes the board and its descendants from the project cache on delete', async () => {
  const items = [
    board('root', null),
    board('a', 'root'),
    board('a1', 'a'),
    board('a2', 'a1'),
    board('b', 'root'),
  ];
  expect([...descendantIds(items, 'a')].sort()).toEqual(['a1', 'a2']);
  vi.spyOn(api, 'get').mockResolvedValueOnce({ items });
  const del = vi.spyOn(api, 'delete').mockResolvedValueOnce(undefined);
  try {
    expect((await loadBoards('p-del'))?.map((b) => b.id)).toEqual(['root', 'a', 'a1', 'a2', 'b']);
    await deleteBoard('p-del', 'a');
    expect(del).toHaveBeenCalledWith('/boards/a');
    expect(boardsWith('root')?.map((b) => b.id)).toEqual(['root', 'b']);
  } finally {
    vi.restoreAllMocks();
  }
});
