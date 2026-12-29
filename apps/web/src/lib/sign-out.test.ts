// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { localBoardName, openLocalBoard, unsavedLocalBoards } from '../board/local-boards.ts';
import { authApi } from './api.ts';
import { clearDeviceAndReload, signOut } from './sign-out.ts';

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

it('reloads the page only once the server has signed the person out (#831)', async () => {
  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
  vi.spyOn(authApi, 'signOut').mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await expect(signOut(undefined)).rejects.toThrow('Failed to fetch');
  expect(reload).not.toHaveBeenCalled();
  vi.spyOn(authApi, 'signOut').mockResolvedValueOnce(null);
  await signOut(undefined);
  expect(reload).toHaveBeenCalledOnce();
});

it('reloads the page even when the device never answers for a copy', async () => {
  const copy = await openLocalBoard(localBoardName('u-stuck', 'b1'), 'b1', new Y.Doc(), () => {});
  await copy.close();
  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
  vi.spyOn(indexedDB, 'deleteDatabase').mockReturnValue({} as IDBOpenDBRequest);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const leaving = clearDeviceAndReload('u-stuck');
    await vi.waitFor(() => expect(indexedDB.deleteDatabase).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(60_000);
    await leaving;
  } finally {
    vi.useRealTimers();
  }
  expect(reload).toHaveBeenCalledOnce();
});

it('removes local boards, cached preferences and feedback drafts for the person and reloads', async () => {
  const doc = new Y.Doc();
  const copy = await openLocalBoard(localBoardName('u-del', 'b1'), 'b1', doc, () => {});
  doc.getMap('meta').set('title', 'Private');
  copy.mark(true);
  await copy.close();
  localStorage.setItem('inkadra.preferences', '{"dotGrid":true}');
  localStorage.setItem('inkadra.feedback.draft:u-del', '{"title":"Draft"}');
  localStorage.setItem('inkadra.feedback.draft:other', '{"title":"Keep"}');
  localStorage.setItem('inkadra.export.theme:p1', '{"color":"teal","headingFont":"fraunces"}');
  localStorage.setItem('inkadra.export.theme:p2', '{"color":"blue","headingFont":"inter"}');

  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
  await clearDeviceAndReload('u-del');

  expect(reload).toHaveBeenCalledOnce();
  expect(await unsavedLocalBoards('u-del')).toEqual([]);
  expect(localStorage.getItem('inkadra.preferences')).toBeNull();
  expect(localStorage.getItem('inkadra.feedback.draft:u-del')).toBeNull();
  expect(localStorage.getItem('inkadra.feedback.draft:other')).toBe('{"title":"Keep"}');
  expect(Object.keys(localStorage).filter((key) => key.includes('export.theme'))).toEqual([]);
});
