// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  clearLocalBoards,
  keepAside,
  localBoardName,
  openLocalBoard,
  signedOut,
  unkept,
  unsavedLocalBoards,
  unstoredHere,
} from '../board/local-boards.ts';
import { authApi } from './api.ts';
import { useSignOut } from './SignOut.tsx';

const { t } = vi.hoisted(() => ({
  t: (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t }) }));
const save = vi.hoisted(() => vi.fn((_blob: Blob, _name: string) => {}));
vi.mock('../board/export/download.ts', () => ({
  downloadBlob: save,
}));
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
afterEach(() => {
  vi.restoreAllMocks();
  // A new page.
  signedOut.clear();
});

let start = () => {};
function Probe() {
  const leave = useSignOut('leaver', () => {});
  start = leave.start;
  return leave.dialog;
}
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));
const button = (label: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === label);

it('asks before signing out deletes edits only this device has (#791)', async () => {
  const doc = new Y.Doc();
  const copy = await openLocalBoard(localBoardName('leaver', 'draft'), 'draft', doc, () => {});
  doc.getMap('meta').set('title', 'Not on the server yet');
  copy.mark(true);
  await copy.close();
  const signOut = vi.spyOn(authApi, 'signOut').mockResolvedValue(null);
  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(<Probe />));
  await act(async () => start());
  await settle();
  expect(document.body.textContent).toContain('auth.signOutUnsaved.body {"count":1}');
  // Staying signed in keeps them.
  await act(async () => button('auth.signOutUnsaved.stay')?.click());
  expect(signOut).not.toHaveBeenCalled();
  expect(await unsavedLocalBoards('leaver')).toEqual(['draft']);
  // Signing out anyway deletes them.
  await act(async () => start());
  await settle();
  await act(async () => button('auth.signOutUnsaved.confirm')?.click());
  await settle();
  expect(signOut).toHaveBeenCalledOnce();
  expect(reload).toHaveBeenCalledOnce();
  expect(await unsavedLocalBoards('leaver')).toEqual([]);
  await act(async () => root.unmount());
});

it('signs out at once when nothing is unsaved', async () => {
  const signOut = vi.spyOn(authApi, 'signOut').mockResolvedValue(null);
  vi.spyOn(window.location, 'reload').mockImplementation(() => {});
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(<Probe />));
  await act(async () => start());
  await settle();
  expect(signOut).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
});

it('keeps edits set aside after their download, until signing out is confirmed', async () => {
  await clearLocalBoards('leaver');
  signedOut.clear();
  for (const board of ['first', 'second']) {
    const doc = new Y.Doc();
    doc.getMap('meta').set('title', 'Refused at the size limit');
    await keepAside('leaver', board, doc);
  }
  const signOut = vi.spyOn(authApi, 'signOut').mockResolvedValue(null);
  vi.spyOn(window.location, 'reload').mockImplementation(() => {});
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(<Probe />));
  await act(async () => start());
  await settle();
  expect(document.body.textContent).toContain('auth.signOutUnsaved.kept {"count":2}');
  // Opening the boards would not save them: the offline-edits text is not shown for them.
  expect(document.body.textContent).not.toContain('auth.signOutUnsaved.body');
  // One file is handed to the browser, the other one fails: both are said.
  save.mockImplementationOnce(() => {
    throw new Error('Blocked');
  });
  await act(async () => button('auth.signOutUnsaved.download')?.click());
  await settle();
  expect(save.mock.calls.map(([, name]) => name).sort()).toEqual([
    'inkadra-kept-changes-first.json',
    'inkadra-kept-changes-second.json',
  ]);
  const said = document.querySelector('[role="status"]')?.textContent;
  expect(said).toContain('auth.signOutUnsaved.downloaded {"count":1}');
  expect(said).toContain('auth.signOutUnsaved.failed {"count":1}');
  // Nobody said the files were saved: the question stays, and so do the edits.
  expect((await unsavedLocalBoards('leaver')).sort()).toEqual(['first', 'second']);
  expect(signOut).not.toHaveBeenCalled();
  await act(async () => button('auth.signOutUnsaved.confirm')?.click());
  await settle();
  expect(signOut).toHaveBeenCalledOnce();
  expect(await unsavedLocalBoards('leaver')).toEqual([]);
  await act(async () => root.unmount());
});

/** A stored board copy of `leaver` with edits only this device has. */
async function unsavedCopy(board: string) {
  const doc = new Y.Doc();
  const copy = await openLocalBoard(localBoardName('leaver', board), board, doc, () => {});
  doc.getMap('meta').set('title', 'Edited offline');
  copy.mark(true);
  await copy.close();
}

it('asks when a copy cannot be read, instead of deleting it unasked', async () => {
  await unsavedCopy('unreadable');
  const open = indexedDB.open.bind(indexedDB);
  vi.spyOn(indexedDB, 'open').mockImplementation((name, version) => {
    if (name !== localBoardName('leaver', 'unreadable')) return open(name, version);
    const failed = { error: new DOMException('Read failed') } as unknown as IDBOpenDBRequest;
    Object.defineProperty(failed, 'onerror', {
      set: (handler: () => void) => setTimeout(handler),
    });
    return failed;
  });
  const signOut = vi.spyOn(authApi, 'signOut').mockResolvedValue(null);
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(<Probe />));
  await act(async () => start());
  await settle();
  expect(document.body.textContent).toContain('auth.signOutUnsaved.body {"count":1}');
  expect(signOut).not.toHaveBeenCalled();
  vi.mocked(indexedDB.open).mockRestore();
  await act(async () => button('auth.signOutUnsaved.stay')?.click());
  expect(await unsavedLocalBoards('leaver')).toEqual(['unreadable']);
  await act(async () => root.unmount());
});

it.each(['fails', 'never answers'])(
  'signs out keeping the copies when listing them %s',
  async (how) => {
    await unsavedCopy('unlisted');
    if (how === 'fails')
      vi.spyOn(indexedDB, 'databases').mockImplementationOnce(() => {
        throw new DOMException('List failed');
      });
    else
      vi.spyOn(indexedDB, 'databases')
        .mockReturnValueOnce(new Promise(() => {}))
        .mockReturnValueOnce(new Promise(() => {}));
    const signOut = vi.spyOn(authApi, 'signOut').mockResolvedValue(null);
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    const root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => root.render(<Probe />));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => {
      start();
      await vi.advanceTimersByTimeAsync(60_000);
    });
    vi.useRealTimers();
    await settle();
    expect(signOut).toHaveBeenCalledOnce();
    expect(reload).toHaveBeenCalledOnce();
    // Named after the person: the next account on this browser does not open them.
    expect(await unsavedLocalBoards('leaver')).toContain('unlisted');
    await act(async () => root.unmount());
  },
);

it('names an unreadable copy set aside as set aside, with its download', async () => {
  await clearLocalBoards('leaver');
  signedOut.clear();
  const doc = new Y.Doc();
  doc.getMap('meta').set('title', 'Refused, then unreadable');
  await keepAside('leaver', 'aside', doc);
  const open = indexedDB.open.bind(indexedDB);
  vi.spyOn(indexedDB, 'open').mockImplementation((name, version) => {
    if (name !== 'inkadra-kept:leaver:aside') return open(name, version);
    const failed = { error: new DOMException('Read failed') } as unknown as IDBOpenDBRequest;
    Object.defineProperty(failed, 'onerror', {
      set: (handler: () => void) => setTimeout(handler),
    });
    return failed;
  });
  const signOut = vi.spyOn(authApi, 'signOut').mockResolvedValue(null);
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(<Probe />));
  await act(async () => start());
  await settle();
  expect(document.body.textContent).toContain('auth.signOutUnsaved.kept {"count":1}');
  expect(document.body.textContent).not.toContain('auth.signOutUnsaved.body');
  expect(button('auth.signOutUnsaved.download')).toBeDefined();
  expect(signOut).not.toHaveBeenCalled();
  await act(async () => button('auth.signOutUnsaved.stay')?.click());
  await act(async () => root.unmount());
});

it.each([true, false])(
  'asks about edits only this tab has, copies listed: %s, and downloads them',
  async (listed) => {
    await clearLocalBoards('leaver');
    signedOut.clear();
    const update = (title: string) => {
      const doc = new Y.Doc();
      doc.getMap('meta').set('title', title);
      return Y.encodeStateAsUpdate(doc);
    };
    unstoredHere.set('leaver:offline', () => update('Offline, the disk full'));
    unkept.set('leaver:refused', update('Refused, the disk full'));
    // Another person's are neither counted nor handed over.
    unstoredHere.set('other:theirs', () => update('Private'));
    unkept.set('other:theirs', update('Private'));
    if (!listed) vi.spyOn(indexedDB, 'databases').mockRejectedValue(new DOMException('No list'));
    save.mockClear();
    const signOut = vi.spyOn(authApi, 'signOut').mockResolvedValue(null);
    vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    const root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => root.render(<Probe />));
    await act(async () => start());
    await settle();
    expect(signOut).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('auth.signOutUnsaved.inTab {"count":1}');
    expect(document.body.textContent).toContain('auth.signOutUnsaved.kept {"count":1}');
    expect(document.body.textContent).not.toContain('auth.signOutUnsaved.body');
    await act(async () => button('auth.signOutUnsaved.download')?.click());
    await settle();
    const files = await Promise.all(save.mock.calls.map(([blob]) => blob.text()));
    expect(files.map((text) => JSON.parse(text).content.meta.title).sort()).toEqual([
      'Offline, the disk full',
      'Refused, the disk full',
    ]);
    await act(async () => button('auth.signOutUnsaved.confirm')?.click());
    await settle();
    expect(signOut).toHaveBeenCalledOnce();
    unstoredHere.clear();
    unkept.clear();
    await act(async () => root.unmount());
  },
);

it('does not say opening saves refused edits whose board also has an unsaved copy', async () => {
  await clearLocalBoards('leaver');
  signedOut.clear();
  await unsavedCopy('both');
  unkept.set('leaver:both', Y.encodeStateAsUpdate(new Y.Doc()));
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(<Probe />));
  await act(async () => start());
  await settle();
  expect(document.body.textContent).toContain('auth.signOutUnsaved.kept {"count":1}');
  expect(document.body.textContent).not.toContain('auth.signOutUnsaved.body');
  unkept.clear();
  await act(async () => root.unmount());
});
