// @vitest-environment happy-dom
import type { Board } from '@inkadra/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { api, RequestError } from '../lib/api.ts';
import { setSignedInId } from '../lib/me.ts';
import {
  BOARDS_STALE_MS,
  boardsWith,
  canDeleteBoard,
  childBoards,
  deleteBoard,
  descendantIds,
  loadBoards,
  refreshBoards,
  refreshSharedBoards,
  restoreBoard,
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

it('reads the list again after a restore, not one asked for before it', async () => {
  let answerOld = (_: unknown) => {};
  const get = vi
    .spyOn(api, 'get')
    .mockImplementationOnce(() => new Promise((resolve) => (answerOld = resolve)))
    .mockResolvedValue({ items: [board('p-res-root', null), board('back', 'p-res-root')] });
  const post = vi.spyOn(api, 'post').mockResolvedValueOnce(board('back', 'p-res-root'));
  try {
    void refreshBoards('p-res');
    const restored = restoreBoard('p-res', 'back');
    answerOld({ items: [board('p-res-root', null)] });
    await restored;
    expect(post).toHaveBeenCalledWith('/boards/back/restore', {});
    expect(get).toHaveBeenCalledTimes(2);
    expect(boardsWith('p-res-root')?.map((b) => b.id)).toEqual(['p-res-root', 'back']);
  } finally {
    vi.restoreAllMocks();
  }
});

function BoardsProbe({
  id,
  onValue,
}: {
  id: string;
  onValue: (value: ReturnType<typeof useProjectBoards>) => void;
}) {
  onValue(useProjectBoards(id));
  return null;
}

it('does not keep a failed or unauthorized board fetch as a cached result', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const get = vi.spyOn(api, 'get');
  const root = createRoot(document.createElement('div'));
  try {
    // 1) 401 is not kept in cache at all
    get.mockRejectedValueOnce(new RequestError(401, 'unauthorized', 'Unauthorized'));
    await refreshBoards('p-unauth');
    get.mockResolvedValueOnce({ items: [board('b1', null)] });
    let result: ReturnType<typeof useProjectBoards> | undefined;
    await act(async () => root.render(<BoardsProbe id="p-unauth" onValue={(v) => (result = v)} />));
    expect(get).toHaveBeenLastCalledWith('/projects/p-unauth/boards');
    expect(result?.error).toBe(false);
    expect(result?.items?.map((b) => b.id)).toEqual(['b1']);

    // 2) 500 error entry is also retried on next mount instead of staying cached
    get.mockRejectedValueOnce(new RequestError(500, 'internal', 'Down'));
    await refreshBoards('p-err');
    get.mockResolvedValueOnce({ items: [board('b2', null)] });
    await act(async () => root.render(<BoardsProbe id="p-err" onValue={(v) => (result = v)} />));
    expect(get).toHaveBeenLastCalledWith('/projects/p-err/boards');
    expect(result?.error).toBe(false);
    expect(result?.items?.map((b) => b.id)).toEqual(['b2']);

    // 3) Changing the signed-in person clears the cache
    setSignedInId('user-a');
    setSignedInId('user-b');
    expect(boardsWith('b2')).toBeNull();
  } finally {
    setSignedInId(null);
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});
