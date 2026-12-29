// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { createElement, deleteElements } from '@inkadra/canvas-core';
import { CURRENT_SCHEMA_VERSION, createBoardDoc } from '@inkadra/doc-schema';
import { expect, it, vi } from 'vitest';
import { IndexeddbPersistence } from 'y-indexeddb';
import * as Y from 'yjs';
import { fillDisk, holdLock, lockFree, onDevice } from '../test/local-copy.ts';
import { installWebLocks } from '../test/web-locks.ts';
import {
  clearLocalBoards,
  discardKept,
  downloadKept,
  dropLocalBoard,
  hasKept,
  KEPT_FILE_MAX_BYTES,
  keepAside,
  keptBoards,
  keptFile,
  keptFileMaxSize,
  keptFileUpdate,
  keptUpdate,
  localBoardName,
  openLocalBoard,
  RestoreError,
  restorableUpdate,
  restoreAsNew,
  restoreConflict,
  signedOut,
  sweepLocalBoards,
  unsavedCopy,
  unsavedLocalBoards,
} from './local-boards.ts';

installWebLocks();
// The browser never says whether a download was saved: this one is always cancelled.
vi.mock('./export/download.ts', () => ({ downloadBlob: () => {} }));

/** The copies on the device of one board (#791), as two tabs or two views have them open. */
const turn = () => new Promise((resolve) => setTimeout(resolve, 30));
const titleOf = (doc: Y.Doc) => doc.getMap('meta').get('title');
async function keptDoc(userId: string, boardId: string) {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, await keptUpdate(userId, boardId));
  return doc;
}
async function stored(name: string, boardId = 'board') {
  const doc = new Y.Doc();
  const copy = await openLocalBoard(name, boardId, doc, () => {});
  await copy.close();
  return doc;
}

it('never deletes a copy another view has open, and sweeps it once nobody has it', async () => {
  const name = localBoardName('person', 'two-views');
  const a = new Y.Doc();
  const b = new Y.Doc();
  const viewA = await openLocalBoard(name, 'two-views', a, () => {});
  const viewB = await openLocalBoard(name, 'two-views', b, () => {});
  a.getMap('meta').set('title', 'Confirmed');
  viewA.mark(false);
  await viewA.close();
  // The first view closed with everything confirmed: the other one still has the copy.
  await sweepLocalBoards();
  b.getMap('meta').set('author', 'B');
  await turn();
  await viewB.close();
  expect((await stored(name)).getMap('meta').get('author')).toBe('B');
  // Nobody has it open and nothing in it is unsaved: it goes.
  await sweepLocalBoards();
  expect((await stored(name)).getMap('meta').get('author')).toBeUndefined();
});

it('keeps a copy with unsaved edits when it sweeps', async () => {
  const name = localBoardName('person', 'unsaved');
  const doc = new Y.Doc();
  const copy = await openLocalBoard(name, 'unsaved', doc, () => {});
  doc.getMap('meta').set('title', 'Offline');
  copy.mark(true);
  await copy.close();
  await sweepLocalBoards();
  expect(titleOf(await stored(name))).toBe('Offline');
  expect(await unsavedLocalBoards('person')).toContain('unsaved');
});

it('never says a copy is saved while it holds what this tab does not', async () => {
  const name = localBoardName('person', 'two-tabs');
  const edits = { before: () => false, is: (origin: unknown) => origin === null };
  const a = new Y.Doc();
  const b = new Y.Doc();
  const tabA = await openLocalBoard(name, 'two-tabs', a, () => {}, edits);
  const tabB = await openLocalBoard(name, 'two-tabs', b, () => {}, edits);
  a.getMap('meta').set('title', 'From A');
  tabB.mark(false);
  // B has it now, to send with its own.
  await vi.waitFor(() => expect(titleOf(b)).toBe('From A'));
  expect(await unsavedLocalBoards('person')).toContain('two-tabs');
  tabB.mark(false);
  await vi.waitFor(async () =>
    expect(await unsavedLocalBoards('person')).not.toContain('two-tabs'),
  );
  // A never heard that B cleared the flag: its next edit, here a deletion, raises it again.
  a.getMap('meta').delete('title');
  tabB.mark(false);
  await vi.waitFor(() => expect(titleOf(b)).toBeUndefined());
  expect(await unsavedLocalBoards('person')).toContain('two-tabs');
  await Promise.all([tabA.close(), tabB.close()]);
});

/** The rows of a copy, and one more as another tab would write it. */
async function rows(name: string, add?: Uint8Array): Promise<number> {
  const open = indexedDB.open(name);
  open.onupgradeneeded = () => {
    if (!open.result.objectStoreNames.contains('updates'))
      open.result.createObjectStore('updates', { autoIncrement: true });
    if (!open.result.objectStoreNames.contains('custom')) open.result.createObjectStore('custom');
  };
  await new Promise((resolve) => {
    open.onsuccess = resolve;
  });
  const updates = open.result.transaction('updates', 'readwrite').objectStore('updates');
  if (add) updates.add(add);
  const count = updates.count();
  await new Promise((resolve) => {
    count.onsuccess = resolve;
  });
  open.result.close();
  return count.result;
}
const typed = { before: () => false, is: (origin: unknown) => origin === null };

it('keeps the copy of a long session small, with what another tab stored in it', async () => {
  const name = localBoardName('person', 'long');
  const doc = new Y.Doc();
  const copy = await openLocalBoard(name, 'long', doc, () => {}, typed);
  const other = new Y.Doc();
  other.getMap('meta').set('author', 'Other tab');
  await rows(name, Y.encodeStateAsUpdate(other));
  for (let i = 0; i < 600; i++) doc.getMap('meta').set('title', `Edit ${i}`);
  // Confirmed before the other tab's edit came in with the rest: that one is still to send.
  await vi.waitFor(() => expect(doc.getMap('meta').get('author')).toBe('Other tab'), 5000);
  await vi.waitFor(async () => expect(await rows(name)).toBeLessThan(5), 5000);
  expect(await unsavedLocalBoards('person')).toContain('long');
  await copy.close();
  const read = await stored(name);
  expect(titleOf(read)).toBe('Edit 599');
  expect(read.getMap('meta').get('author')).toBe('Other tab');
});

/** The copy as an earlier version left it: the whole board added at every open. */
async function grownCopy(name: string, board: Y.Doc, opens: number) {
  for (let i = 0; i < opens; i++) {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(board));
    const old = new IndexeddbPersistence(name, doc);
    await old.whenSynced;
    await old.destroy();
  }
}
const oneRow = (name: string) =>
  vi.waitFor(async () => expect(await rows(name)).toBe(1), { timeout: 5000, interval: 100 });

it('keeps one row of the board however often its copy opens', async () => {
  const name = localBoardName('person', 'reopened');
  const after: number[] = [];
  for (let open = 1; open <= 6; open++) {
    const doc = new Y.Doc();
    if (open === 1) doc.getMap('meta').set('title', 'Board');
    const copy = await openLocalBoard(name, 'reopened', doc, () => {}, typed);
    expect(titleOf(doc)).toBe('Board');
    await new Promise((resolve) => setTimeout(resolve, 1300));
    await copy.close();
    after.push(await rows(name));
  }
  // Every open keeps a single row with no empty placeholder update.
  expect(after).toEqual([1, 1, 1, 1, 1, 1]);
  expect(titleOf(await stored(name))).toBe('Board');
}, 20_000);

it('makes a grown copy small, with the unsaved edit another tab stores before', async () => {
  const name = localBoardName('person', 'grown');
  const board = new Y.Doc();
  board.getMap('meta').set('title', 'Board');
  await grownCopy(name, board, 6);
  const doc = new Y.Doc();
  const copy = await openLocalBoard(name, 'grown', doc, () => {}, typed);
  const tab = new Y.Doc();
  const other = await openLocalBoard(name, 'grown', tab, () => {}, typed);
  tab.getMap('meta').set('author', 'Other tab');
  await turn();
  await other.close();
  expect(await rows(name)).toBeGreaterThan(6);
  await oneRow(name);
  // It came into this board, to send, and still counts as unsaved.
  expect(doc.getMap('meta').get('author')).toBe('Other tab');
  expect(await unsavedLocalBoards('person')).toContain('grown');
  await copy.close();
  await sweepLocalBoards();
  const read = await stored(name);
  expect(titleOf(read)).toBe('Board');
  expect(read.getMap('meta').get('author')).toBe('Other tab');
});

it('leaves a grown copy as it is when it closes before making it small', async () => {
  const name = localBoardName('person', 'closed-early');
  const board = new Y.Doc();
  board.getMap('meta').set('title', 'Board');
  await grownCopy(name, board, 3);
  const doc = new Y.Doc();
  const copy = await openLocalBoard(name, 'closed-early', doc, () => {}, typed);
  await turn();
  await copy.close();
  const before = await rows(name);
  await new Promise((resolve) => setTimeout(resolve, 1300));
  expect(await rows(name)).toBe(before);
  expect(titleOf(await stored(name))).toBe('Board');
});

it('keeps what another tab stores in a long copy of an older schema it migrates', async () => {
  for (const newer of [false, true]) {
    const board = `migrated-${newer}`;
    const name = localBoardName('person', board);
    const old = new Y.Doc();
    old.getMap('meta').set('schemaVersion', 25);
    await grownCopy(name, old, 1);
    for (let i = 0; i < 500; i++) await rows(name, Y.encodeStateAsUpdate(old));
    const doc = new Y.Doc();
    const copy = await openLocalBoard(name, board, doc, () => {}, typed);
    const tab = new Y.Doc();
    const other = await openLocalBoard(name, board, tab, () => {}, typed);
    // Before either makes the copy small.
    tab.getMap('meta').set('author', 'Other tab');
    if (newer) tab.getMap('meta').set('schemaVersion', CURRENT_SCHEMA_VERSION + 1);
    await turn();
    await other.close();
    if (newer) {
      await new Promise((resolve) => setTimeout(resolve, 1300));
      // Left there for the newer build, unread and unsaved.
      expect(await rows(name)).toBeGreaterThan(500);
      expect(doc.getMap('meta').get('schemaVersion')).toBe(CURRENT_SCHEMA_VERSION);
    } else {
      await oneRow(name);
      expect(doc.getMap('meta').get('author')).toBe('Other tab');
    }
    expect(await unsavedLocalBoards('person')).toContain(board);
    await copy.close();
    await sweepLocalBoards();
    expect(await unsavedLocalBoards('person')).toContain(board);
    if (!newer) expect((await stored(name)).getMap('meta').get('author')).toBe('Other tab');
  }
}, 30_000);

it('flags an edit made before the copy opened though another tab clears the flag meanwhile', async () => {
  const name = localBoardName('person', 'cleared');
  const first = await openLocalBoard(name, 'cleared', new Y.Doc(), () => {}, typed);
  first.mark(true);
  await turn();
  await first.close();
  const open = indexedDB.open(name);
  await new Promise((resolve) => {
    open.onsuccess = resolve;
  });
  const clear = () => {
    open.result.transaction('custom', 'readwrite').objectStore('custom').put(0, 'unsaved');
  };
  // The copy holds something, so the board hears when it is merged: the flag was read as set.
  await rows(name, Y.encodeStateAsUpdate(createBoardDoc('cleared')));
  const doc = new Y.Doc();
  doc.getMap('meta').set('title', 'Typed while it opened');
  doc.once('update', clear);
  const copy = await openLocalBoard(name, 'cleared', doc, () => {}, {
    ...typed,
    before: () => true,
  });
  await turn();
  open.result.close();
  await copy.close();
  await sweepLocalBoards();
  expect(titleOf(await stored(name))).toBe('Typed while it opened');
});

it('brings in the row of another tab that gets the key of one undone by a full disk', async () => {
  const name = localBoardName('person', 'full-disk');
  const doc = new Y.Doc();
  doc.getMap('meta').set('seed', '1');
  const copy = await openLocalBoard(name, 'full-disk', doc, () => {}, typed);
  await turn();
  const before = await rows(name);
  const full = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementationOnce(function (
    this: IDBObjectStore,
    value,
  ) {
    const added = IDBObjectStore.prototype.add.call(this, value);
    added.addEventListener('success', () => this.transaction.abort());
    return added;
  });
  doc.getMap('meta').set('title', 'Not stored');
  await turn();
  full.mockRestore();
  expect(await rows(name)).toBe(before);
  const other = new Y.Doc();
  other.getMap('meta').set('author', 'Other tab');
  await rows(name, Y.encodeStateAsUpdate(other));
  copy.mark(false);
  await turn();
  expect(doc.getMap('meta').get('author')).toBe('Other tab');
  await copy.close();
});

it('leaves an edit of another tab unsaved when it came in while the copy was made smaller', async () => {
  const name = localBoardName('person', 'trimmed');
  const doc = new Y.Doc();
  doc.getMap('meta').set('seed', '1');
  const copy = await openLocalBoard(name, 'trimmed', doc, () => {}, typed);
  for (let i = 0; i < 600; i++) doc.getMap('meta').set('title', `Edit ${i}`);
  const other = new Y.Doc();
  other.getMap('meta').set('author', 'Other tab');
  await rows(name, Y.encodeStateAsUpdate(other));
  // The server confirms this tab's edits just before the edit comes in.
  const { transaction } = IDBDatabase.prototype;
  const spy = vi.spyOn(IDBDatabase.prototype, 'transaction');
  const trimmed = new Promise<void>((resolve) => {
    spy.mockImplementation(function (this: IDBDatabase, ...args) {
      const tx = transaction.apply(this, args);
      if (String(args[0]) === 'updates' && doc.getMap('meta').get('author') === undefined) {
        spy.mockRestore();
        copy.mark(false);
        resolve();
      }
      return tx;
    });
  });
  await trimmed;
  await vi.waitFor(() => expect(doc.getMap('meta').get('author')).toBe('Other tab'));
  await turn();
  expect(await unsavedLocalBoards('person')).toContain('trimmed');
  copy.mark(false);
  await vi.waitFor(async () => expect(await unsavedLocalBoards('person')).not.toContain('trimmed'));
  await copy.close();
});

it('writes the last mark last, also when two come at once', async () => {
  const name = localBoardName('person', 'marks');
  const copy = await openLocalBoard(name, 'marks', new Y.Doc(), () => {});
  copy.mark(true);
  copy.mark(false);
  await turn();
  expect(await unsavedLocalBoards('person')).not.toContain('marks');
  copy.mark(false);
  copy.mark(true);
  await turn();
  expect(await unsavedLocalBoards('person')).toContain('marks');
  await copy.close();
});

it('sends an edit left in the copy once what it waits for arrives', async () => {
  const name = localBoardName('person', 'waiting');
  const doc = new Y.Doc();
  const copy = await openLocalBoard(name, 'waiting', doc, () => {}, typed);
  copy.mark(true);
  // Another tab edits something the server has not sent here yet.
  const other = new Y.Doc();
  other.getMap('meta').set('title', 'Server');
  const missing = Y.encodeStateAsUpdate(other);
  const before = Y.encodeStateVector(other);
  other.getMap('meta').set('title', 'Other tab');
  await rows(name, Y.encodeStateAsUpdate(other, before));
  copy.mark(false);
  await turn();
  expect(await unsavedLocalBoards('person')).toContain('waiting');
  // A provider sends every update that is not its own.
  const sent: unknown[] = [];
  const provider = {};
  doc.on('update', (_: Uint8Array, origin: unknown) => {
    if (origin !== provider) sent.push(titleOf(doc));
  });
  Y.applyUpdate(doc, missing, provider);
  copy.mark(false);
  await turn();
  expect(sent).toEqual(['Other tab']);
  expect(await unsavedLocalBoards('person')).toContain('waiting');
  copy.mark(false);
  await turn();
  expect(await unsavedLocalBoards('person')).not.toContain('waiting');
  await copy.close();
});

it('leaves what a newer build stored in the copy where it is', async () => {
  const name = localBoardName('person', 'newer-tab');
  const doc = new Y.Doc();
  const copy = await openLocalBoard(name, 'newer-tab', doc, () => {}, typed);
  copy.mark(true);
  const newer = new Y.Doc();
  newer.getMap('meta').set('schemaVersion', CURRENT_SCHEMA_VERSION + 1);
  await rows(name, Y.encodeStateAsUpdate(newer));
  copy.mark(false);
  await turn();
  expect(doc.getMap('meta').get('schemaVersion')).toBeUndefined();
  expect(await unsavedLocalBoards('person')).toContain('newer-tab');
  await copy.close();
});

it('brings nothing into a board already closed', async () => {
  const name = localBoardName('person', 'closing');
  const doc = new Y.Doc();
  const copy = await openLocalBoard(name, 'closing', doc, () => {}, typed);
  copy.mark(true);
  const other = new Y.Doc();
  other.getMap('meta').set('title', 'Other tab');
  await rows(name, Y.encodeStateAsUpdate(other));
  copy.mark(false);
  await copy.close();
  await turn();
  expect(titleOf(doc)).toBeUndefined();
  expect(await unsavedLocalBoards('person')).toContain('closing');
});

it('lets a copy deleted elsewhere go without breaking the document', async () => {
  const name = localBoardName('person', 'deleted-under');
  const seed = new Y.Doc();
  seed.getMap('meta').set('author', 'Open');
  await rows(name, Y.encodeStateAsUpdate(seed));
  const doc = new Y.Doc();
  const lost = vi.fn();
  const copy = await openLocalBoard(name, 'deleted-under', doc, lost);
  const updates: Uint8Array[] = [];
  doc.on('update', (update: Uint8Array) => updates.push(update));
  // Signing out in another tab, or a lost access, deletes it while this view edits.
  await dropLocalBoard(name);
  expect(lost).toHaveBeenCalledOnce();
  doc.getMap('meta').set('title', 'First');
  doc.getMap('meta').set('title', 'Second');
  // The document goes on: every edit is still emitted, so the server still gets it.
  expect(updates).toHaveLength(2);
  const server = new Y.Doc();
  for (const update of updates) Y.applyUpdate(server, update);
  expect(titleOf(server)).toBe('Second');
  await copy.close();
});

it('migrates a copy of an older schema before it reaches the board', async () => {
  const name = localBoardName('person', 'older');
  const old = new Y.Doc();
  const writer = await openLocalBoard(name, 'older', old, () => {});
  old.transact(() => {
    old.getMap('meta').set('schemaVersion', 25);
    const plan = new Y.Map<unknown>();
    plan.set('type', 'plan');
    const icon = new Y.Map<unknown>();
    icon.set('steps', [{ x: 1, y: 1 }]);
    icon.set('note', 'Enters left');
    plan.set('icons', Y.Array.from([icon]));
    old.getMap('elements').set('plan-1', plan);
  });
  await turn();
  await writer.close();
  const doc = new Y.Doc();
  const copy = await openLocalBoard(name, 'older', doc, () => {});
  expect(doc.getMap('meta').get('schemaVersion')).toBe(CURRENT_SCHEMA_VERSION);
  const plan = doc.getMap('elements').get('plan-1') as Y.Map<unknown>;
  const [icon] = (plan.get('icons') as Y.Array<Y.Map<unknown>>).toArray();
  // Version 26 moved a blocked icon's note: the edit made under 25 means what it meant.
  expect(icon?.get('stepNote')).toBe('Enters left');
  expect(icon?.has('note')).toBe(false);
  await copy.close();
});

it('never merges a copy of a newer schema, and keeps it', async () => {
  const name = localBoardName('person', 'newer');
  const ahead = new Y.Doc();
  const writer = await openLocalBoard(name, 'newer', ahead, () => {});
  ahead.getMap('meta').set('schemaVersion', CURRENT_SCHEMA_VERSION + 1);
  ahead.getMap('meta').set('title', 'From a newer build');
  writer.mark(true);
  await turn();
  await writer.close();
  const doc = new Y.Doc();
  const copy = await openLocalBoard(name, 'newer', doc, () => {});
  expect(copy.tooNew).toBe(true);
  expect(titleOf(doc)).toBeUndefined();
  await copy.close();
  await sweepLocalBoards();
  expect(await unsavedLocalBoards('person')).toContain('newer');
});

it('sets refused edits aside, counted as unsaved', async () => {
  const doc = new Y.Doc();
  doc.getMap('meta').set('title', 'Too big');
  await keepAside('keeper', 'limited', doc);
  expect(await unsavedLocalBoards('keeper')).toEqual(['limited']);
});

it('keeps one copy set aside per board, merging later ones into it', async () => {
  const first = new Y.Doc();
  first.getMap('meta').set('title', 'First refusal');
  await keepAside('merger', 'board', first);
  const second = new Y.Doc();
  second.getMap('meta').set('author', 'Second refusal');
  await keepAside('merger', 'board', second);
  const names = (await indexedDB.databases()).filter((db) => db.name?.includes('merger'));
  expect(names).toHaveLength(1);
  const { blob, name } = await keptFile('merger', 'board');
  expect(name).toBe('inkadra-kept-changes-board.json');
  const file = JSON.parse(await blob.text());
  expect(file.content.meta).toEqual({ title: 'First refusal', author: 'Second refusal' });
  // The update restores the same document.
  const restored = new Y.Doc();
  Y.applyUpdate(
    restored,
    Uint8Array.from(atob(file.update), (c) => c.charCodeAt(0)),
  );
  expect(restored.getMap('meta').get('author')).toBe('Second refusal');
});

it('stops counting edits set aside once discarded', async () => {
  const doc = new Y.Doc();
  doc.getMap('meta').set('title', 'Not wanted');
  await keepAside('discarder', 'board', doc);
  expect(await hasKept('discarder', 'board')).toBe(true);
  await discardKept('discarder', 'board');
  expect(await hasKept('discarder', 'board')).toBe(false);
  expect(await keptBoards('discarder')).toEqual([]);
  expect(await unsavedLocalBoards('discarder')).toEqual([]);
});

it('keeps edits set aside after a download nobody confirmed, until discarded', async () => {
  for (const board of ['one', 'two']) {
    const doc = new Y.Doc();
    doc.getMap('meta').set('title', board);
    await keepAside('cancels', board, doc);
    await downloadKept('cancels', board);
  }
  // The app starts again.
  await sweepLocalBoards();
  expect((await keptBoards('cancels')).sort()).toEqual(['one', 'two']);
  expect(await hasKept('cancels', 'one')).toBe(true);
  expect(titleOf(await keptDoc('cancels', 'one'))).toBe('one');
  await discardKept('cancels', 'one');
  await sweepLocalBoards();
  expect(await keptBoards('cancels')).toEqual(['two']);
  // Discarded in another tab: no empty file is handed over as the changes.
  await expect(downloadKept('cancels', 'one')).rejects.toThrow();
});

it('keeps edits an earlier version marked as downloaded', async () => {
  const doc = new Y.Doc();
  doc.getMap('meta').set('title', 'Maybe never saved');
  await keepAside('upgraded', 'board', doc);
  const copy = new IndexeddbPersistence('inkadra-kept:upgraded:board', new Y.Doc());
  await copy.set('unsaved', 0);
  await copy.destroy();
  await sweepLocalBoards();
  expect(await hasKept('upgraded', 'board')).toBe(true);
  expect(await unsavedLocalBoards('upgraded')).toEqual(['board']);
});

it('keeps the copy, still unsaved, when its edits could not be set aside', async () => {
  const name = localBoardName('person', 'disk-full');
  const doc = new Y.Doc();
  const copy = await openLocalBoard(name, 'disk-full', doc, () => {});
  doc.getMap('meta').set('title', 'Only here');
  copy.mark(true);
  // keepAside failed (QuotaExceededError, say): the deletion is called off.
  await dropLocalBoard(name, Promise.all([copy.close(), Promise.reject(new Error('Quota'))]));
  await sweepLocalBoards();
  expect(await unsavedLocalBoards('person')).toContain('disk-full');
  // Not merged again in this tab, where the server would refuse it again.
  await expect(openLocalBoard(name, 'disk-full', new Y.Doc(), () => {})).rejects.toThrow();
});

/** A closed copy with an edit the server has not confirmed. */
async function offlineCopy(name: string, title: string) {
  const doc = new Y.Doc();
  const copy = await openLocalBoard(name, 'board', doc, () => {}, typed);
  doc.getMap('meta').set('title', title);
  await vi.waitFor(async () => expect((await onDevice(name))?.unsaved).toBe(1), 10_000);
  await copy.close();
}
const withTitle = (title: string) => {
  const doc = new Y.Doc();
  doc.getMap('meta').set('title', title);
  return doc;
};

it('never brings back a copy deleted at any moment of an opening', async () => {
  for (let ticks = 0; ticks < 40; ticks++) {
    const name = localBoardName('person', `raced-${ticks}`);
    await offlineCopy(name, 'Refused');
    const doc = new Y.Doc();
    doc.getMap('meta').set('author', 'Typed');
    const edits = { ...typed, before: () => ticks % 2 === 0 };
    const opening = openLocalBoard(name, 'board', doc, () => {}, edits).catch(() => null);
    for (let i = 0; i < ticks; i++) await new Promise((resolve) => setImmediate(resolve));
    await dropLocalBoard(name);
    // It ends either way: one that had read nothing yet may go on, with what the board holds.
    const copy = await opening;
    await turn();
    await copy?.close();
    expect((await onDevice(name))?.meta ?? {}).not.toHaveProperty('title');
    expect(await lockFree(name)).toBe(true);
  }
}, 20_000);

it('stores nothing of a copy deleted while it was being flagged, here or in another tab', async () => {
  for (const drop of [dropLocalBoard, (name: string) => indexedDB.deleteDatabase(name)]) {
    const name = localBoardName('person', `raced-flag-${drop.name}`);
    await offlineCopy(name, 'Refused');
    const doc = withTitle('Typed while it opened');
    doc.once('update', () => void drop(name));
    const edits = { ...typed, before: () => true };
    await expect(openLocalBoard(name, 'board', doc, () => {}, edits)).rejects.toThrow();
    await turn();
    expect(await onDevice(name)).toBeNull();
    expect(await lockFree(name)).toBe(true);
  }
});

it('opens a copy only once every deletion of it is done', async () => {
  for (const queued of ['before', 'after']) {
    const name = localBoardName('person', `twice-${queued}`);
    let first = () => {};
    let second = () => {};
    const slow = new Promise<void>((resolve) => {
      first = resolve;
    });
    const slower = new Promise<void>((resolve) => {
      second = resolve;
    });
    void dropLocalBoard(name, queued === 'before' ? slower : slow);
    if (queued === 'before') void dropLocalBoard(name, slow);
    const lost = vi.fn();
    const doc = new Y.Doc();
    const opening = openLocalBoard(name, 'board', doc, lost, typed);
    await turn();
    if (queued === 'after') void dropLocalBoard(name, slower);
    first();
    await turn();
    second();
    const copy = await opening;
    doc.getMap('meta').set('title', 'After both');
    await turn();
    expect(lost).not.toHaveBeenCalled();
    await copy.close();
    expect(await onDevice(name)).toEqual({ meta: { title: 'After both' }, unsaved: 1 });
  }
});

it('signs out of a copy whose edits are still being set aside, without waiting for it', async () => {
  const name = localBoardName('stuck', 'board');
  await offlineCopy(name, 'Refused');
  void dropLocalBoard(name, new Promise(() => {}));
  await clearLocalBoards('stuck');
  signedOut.clear();
  expect(await onDevice(name)).toBeNull();
});

it('gives up on a copy the device never answers for', async () => {
  const name = localBoardName('person', 'silent');
  await offlineCopy(name, 'Refused');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const dropping = dropLocalBoard(name, new Promise(() => {}));
    const opening = openLocalBoard(name, 'board', new Y.Doc(), () => {});
    const ended = expect(opening).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(60_000);
    await dropping;
    await ended;
  } finally {
    vi.useRealTimers();
  }
  // Kept, still unsaved.
  expect(await onDevice(name)).toEqual({ meta: { title: 'Refused' }, unsaved: 1 });
});

it('uses a copy again once the one it withheld was set aside and deleted', async () => {
  const name = localBoardName('person', 'withheld-again');
  await offlineCopy(name, 'Refused, the disk full');
  await dropLocalBoard(name, Promise.reject(new Error('Quota')));
  await expect(openLocalBoard(name, 'board', new Y.Doc(), () => {})).rejects.toThrow();
  await dropLocalBoard(name);
  await offlineCopy(name, 'Edited later');
  expect((await onDevice(name))?.meta).toEqual({ title: 'Edited later' });
});

it('sets edits aside on disk before it says so', async () => {
  const { add } = IDBObjectStore.prototype;
  // As a full disk: the transaction only fails as it ends.
  const full = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (
    this: IDBObjectStore,
    ...args
  ) {
    const added = add.apply(this, args);
    if ((args[0] as Uint8Array).length > 10)
      added.addEventListener('success', () => this.transaction.abort());
    return added;
  });
  try {
    await expect(keepAside('full', 'board', withTitle('Does not fit'))).rejects.toBeInstanceOf(
      Error,
    );
  } finally {
    full.mockRestore();
  }
  expect(await hasKept('full', 'board')).toBe(false);
});

/** What a full disk leaves of a copy set aside: a database with these stores, and no edits. */
const leftover = (name: string, stores: string[]) =>
  new Promise<void>((resolve) => {
    const open = indexedDB.open(name);
    open.onupgradeneeded = () => {
      for (const store of stores)
        open.result.createObjectStore(store, { autoIncrement: store === 'updates' });
    };
    open.onsuccess = () => {
      open.result.close();
      resolve();
    };
  });

it('never says edits are set aside in a copy without its stores', async () => {
  await leftover('inkadra-kept:broken:board', []);
  await expect(keepAside('broken', 'board', withTitle('Not stored'))).rejects.toThrow();
});

it('keeps edits set aside while a sweep or an earlier discard runs', async () => {
  for (let ticks = 0; ticks < 30; ticks++) {
    // A sweep deletes what holds no edits: not while they are being stored in it.
    await sweepLocalBoards();
    await leftover('inkadra-kept:swept:board', ['updates', 'custom']);
    const sweeping = sweepLocalBoards();
    for (let i = 0; i < ticks; i++) await new Promise((resolve) => setImmediate(resolve));
    await keepAside('swept', 'board', withTitle('Kept'));
    await sweeping;
    expect(await hasKept('swept', 'board')).toBe(true);
    await discardKept('swept', 'board');
  }
  await keepAside('swept', 'again', withTitle('Discarded'));
  const discarding = discardKept('swept', 'again');
  await keepAside('swept', 'again', withTitle('Kept after'));
  await discarding;
  expect((await onDevice('inkadra-kept:swept:again'))?.meta).toEqual({ title: 'Kept after' });
}, 20_000);

const ticks = async (count: number) => {
  for (let i = 0; i < count; i++) await new Promise((resolve) => setImmediate(resolve));
};
/** Deletions of the device fail, all the same or only the next one. */
const failingDelete = () =>
  vi.spyOn(indexedDB, 'deleteDatabase').mockImplementationOnce(() => {
    const failed = { error: new DOMException('Not deleted') } as unknown as IDBOpenDBRequest;
    setTimeout(() => failed.onerror?.(new Event('error')));
    return failed;
  });

it('discards only what was set aside when it was pressed', async () => {
  let during = 0;
  for (let count = 0; count < 25; count++) {
    const board = `board-${count}`;
    await keepAside('presser', board, withTitle('Seen'));
    const edits = new Y.Doc();
    edits.getMap('meta').set('author', 'Being set aside');
    let done = false;
    const keeping = keepAside('presser', board, edits).then(() => {
      done = true;
    });
    await ticks(count);
    if (!done) during++;
    const both = done;
    await Promise.all([discardKept('presser', board), keeping]);
    const left = (await onDevice(`inkadra-kept:presser:${board}`))?.meta;
    expect(left).toEqual(both ? undefined : { author: 'Being set aside' });
  }
  expect(during).toBeGreaterThan(3);
}, 20_000);

it('leaves nothing of who signs out, whatever was being written', async () => {
  for (let count = 0; count < 25; count++) {
    const user = `gone-${count}`;
    if (count % 2) await keepAside(user, 'board', withTitle('Set aside earlier'));
    const name = localBoardName(user, 'board');
    const edits = { ...typed, before: () => true };
    const work = Promise.allSettled([
      keepAside(user, 'board', withTitle('Being set aside')),
      openLocalBoard(name, 'board', withTitle('Being opened'), () => {}, edits),
    ]);
    await ticks(count);
    await clearLocalBoards(user);
    const atReload = (await indexedDB.databases()).filter((db) => db.name?.includes(`${user}:`));
    // Not later either, nor for what starts while the page is still there.
    await expect(keepAside(user, 'board', withTitle('Refused late'))).rejects.toThrow();
    await expect(openLocalBoard(name, 'board', new Y.Doc(), () => {})).rejects.toThrow();
    await work;
    await turn();
    const after = (await indexedDB.databases()).filter((db) => db.name?.includes(`${user}:`));
    expect([atReload, after]).toEqual([[], []]);
  }
}, 20_000);

it('clears what this page used when the copies cannot be listed', async () => {
  const name = localBoardName('unlisted', 'board');
  await offlineCopy(name, 'Private');
  vi.spyOn(indexedDB, 'databases').mockRejectedValueOnce(new DOMException('List failed'));
  await clearLocalBoards('unlisted');
  expect(await onDevice(name)).toBeNull();
});

it('withholds a copy that could not be deleted', async () => {
  const name = localBoardName('person', 'undeleted');
  await offlineCopy(name, 'Refused');
  const deleting = failingDelete();
  await dropLocalBoard(name);
  deleting.mockRestore();
  const doc = new Y.Doc();
  await expect(openLocalBoard(name, 'board', doc, () => {})).rejects.toThrow();
  expect(titleOf(doc)).toBeUndefined();
});

it('leaves a copy opened since a later deletion to an older one that ends late', async () => {
  for (const outcome of ['fails', 'ends'] as const) {
    const name = localBoardName('person', `older-${outcome}`);
    let end = () => {};
    const slow = new Promise<void>((resolve, reject) => {
      end = outcome === 'fails' ? () => reject(new Error('Quota')) : resolve;
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const older = dropLocalBoard(name, slow);
      if (outcome === 'ends') {
        await vi.advanceTimersByTimeAsync(60_000);
        await older;
      }
    } finally {
      vi.useRealTimers();
    }
    await dropLocalBoard(name);
    if (outcome === 'fails') end();
    await offlineCopy(name, 'Edited since');
    if (outcome === 'ends') end();
    await turn();
    expect((await onDevice(name))?.meta).toEqual({ title: 'Edited since' });
    await offlineCopy(name, 'Edited again');
  }
});

it('deletes a copy whose edits were set aside only after the limit', async () => {
  const name = localBoardName('person', 'late');
  await offlineCopy(name, 'Refused');
  let end = () => {};
  const slow = new Promise<void>((resolve) => {
    end = resolve;
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const dropping = dropLocalBoard(name, slow);
    await vi.advanceTimersByTimeAsync(60_000);
    await dropping;
  } finally {
    vi.useRealTimers();
  }
  await expect(openLocalBoard(name, 'board', new Y.Doc(), () => {})).rejects.toThrow();
  end();
  await vi.waitFor(async () => expect(await onDevice(name)).toBeNull(), 10_000);
  await offlineCopy(name, 'Edited since');
});

it('uses a copy again once a deletion that outlasted its wait finishes, without old openings bringing it back', async () => {
  const realDelete = indexedDB.deleteDatabase.bind(indexedDB);
  const deferDelete = () => {
    let finish = () => {};
    const spy = vi.spyOn(indexedDB, 'deleteDatabase').mockImplementationOnce((dbName) => {
      const req = {} as IDBOpenDBRequest;
      finish = () => {
        const real = realDelete(dbName);
        real.onsuccess = (ev) => req.onsuccess?.(ev);
        real.onerror = (ev) => {
          Object.defineProperty(req, 'error', { value: real.error, configurable: true });
          req.onerror?.(ev);
        };
      };
      return req;
    });
    return { finish: () => finish(), restore: () => spy.mockRestore() };
  };

  // 1. Late deletion (> 5 s) withholds the copy until it finishes, then clears withheld.
  const name = localBoardName('person', 'late-delete');
  await offlineCopy(name, 'Refused');
  const first = deferDelete();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const dropping = dropLocalBoard(name);
    await vi.advanceTimersByTimeAsync(6_000);
    await dropping;
  } finally {
    vi.useRealTimers();
    first.restore();
  }
  // Still being deleted: must stay withheld and refuse new openings.
  await expect(openLocalBoard(name, 'board', new Y.Doc(), () => {})).rejects.toThrow();
  // Now the late deletion actually finishes.
  first.finish();
  await vi.waitFor(async () => expect(await onDevice(name)).toBeNull(), 10_000);
  // A fresh opening can now keep offline edits again.
  await offlineCopy(name, 'Edited after late delete');
  expect((await onDevice(name))?.meta).toEqual({ title: 'Edited after late delete' });

  // 2. An old opening waiting for the lock before the deletion must not resurrect it once
  // the late deletion finishes and clears withheld.
  const oldName = localBoardName('person', 'late-delete-old');
  await offlineCopy(oldName, 'Refused');
  const letGo = holdLock(oldName);
  const old = openLocalBoard(oldName, 'board', withTitle('Old mount'), () => {}, typed);
  const oldOutcome = old.then(
    (copy) => copy.close().then(() => 'opened'),
    () => 'rejected',
  );
  const second = deferDelete();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const dropping = dropLocalBoard(oldName);
    await vi.advanceTimersByTimeAsync(6_000);
    await dropping;
  } finally {
    vi.useRealTimers();
    second.restore();
  }
  second.finish();
  await vi.waitFor(async () => expect(await onDevice(oldName)).toBeNull(), 10_000);
  letGo();
  expect(await oldOutcome).toBe('rejected');
  expect(await onDevice(oldName)).toBeNull();
  expect(await lockFree(oldName)).toBe(true);
});

it('keeps a copy withheld when a late deletion fails or a newer drop superseded it', async () => {
  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);
  try {
    // Late failure (> 5 s): stays withheld and emits no unhandled rejection.
    const failed = localBoardName('person', 'late-delete-error');
    await offlineCopy(failed, 'Refused');
    let failDelete = () => {};
    const errSpy = vi.spyOn(indexedDB, 'deleteDatabase').mockImplementationOnce(() => {
      const req = { error: new DOMException('Disk error') } as unknown as IDBOpenDBRequest;
      failDelete = () => req.onerror?.(new Event('error'));
      return req;
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const dropping = dropLocalBoard(failed);
      await vi.advanceTimersByTimeAsync(6_000);
      await dropping;
    } finally {
      vi.useRealTimers();
      errSpy.mockRestore();
    }
    failDelete();
    await turn();
    await expect(openLocalBoard(failed, 'board', new Y.Doc(), () => {})).rejects.toThrow();
    expect(unhandled).not.toHaveBeenCalled();

    // Superseded by a failed drop (disk full) before the late deletion finishes: stays withheld.
    const superseded = localBoardName('person', 'late-delete-superseded');
    await offlineCopy(superseded, 'Refused');
    const realDelete = indexedDB.deleteDatabase.bind(indexedDB);
    let finishFirst = () => {};
    const supSpy = vi.spyOn(indexedDB, 'deleteDatabase').mockImplementationOnce((dbName) => {
      const req = {} as IDBOpenDBRequest;
      finishFirst = () => {
        const real = realDelete(dbName);
        real.onsuccess = (ev) => req.onsuccess?.(ev);
      };
      return req;
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const first = dropLocalBoard(superseded);
      await vi.advanceTimersByTimeAsync(6_000);
      await first;
    } finally {
      vi.useRealTimers();
      supSpy.mockRestore();
    }
    await dropLocalBoard(superseded, Promise.reject(new Error('Quota')));
    finishFirst();
    await turn();
    await expect(openLocalBoard(superseded, 'board', new Y.Doc(), () => {})).rejects.toThrow();
  } finally {
    process.off('unhandledRejection', unhandled);
  }
});

it('lets the lock of a copy go once it is deleted, open or as it opens', async () => {
  const name = localBoardName('person', 'lock-lost');
  const lost = vi.fn();
  await openLocalBoard(name, 'board', withTitle('Open'), lost, typed);
  indexedDB.deleteDatabase(name);
  await vi.waitFor(() => expect(lost).toHaveBeenCalled(), 10_000);
  await turn();
  expect(await lockFree(name)).toBe(true);

  // Deleted as an edit typed meanwhile is flagged, the last thing an opening waits for.
  const doc = withTitle('Initial');
  const on = doc.on.bind(doc) as (...args: unknown[]) => unknown;
  (doc as { on: unknown }).on = (...args: unknown[]) => {
    if (args[0] === 'destroy') queueMicrotask(() => doc.getMap('meta').set('title', 'Typed'));
    return on(...args);
  };
  const { put } = IDBObjectStore.prototype;
  const flagging = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    ...args
  ) {
    const req = put.apply(this, args);
    if (args[0] === 1 && args[1] === 'unsaved') {
      indexedDB.deleteDatabase(name);
      // Keep the transaction alive long enough for `versionchange` to fire before it commits.
      let spins = 5;
      const spin = () => {
        if (spins-- > 0) this.count().onsuccess = spin;
      };
      req.addEventListener('success', spin);
    }
    return req;
  });
  try {
    await expect(openLocalBoard(name, 'board', doc, () => {}, typed)).rejects.toThrow();
    expect(flagging).toHaveBeenCalled();
  } finally {
    flagging.mockRestore();
  }
  expect(await lockFree(name)).toBe(true);
});

it('reads edits set aside without writing to them', async () => {
  await keepAside('reader', 'board', withTitle('Kept'));
  const adds = vi.spyOn(IDBObjectStore.prototype, 'add');
  expect(titleOf(await keptDoc('reader', 'board'))).toBe('Kept');
  expect(adds).not.toHaveBeenCalled();
  adds.mockRestore();
});

it('reads a copy as stored only when it holds unsaved edits', async () => {
  const name = localBoardName('person', 'as-stored');
  expect(await unsavedCopy(name)).toBeFalsy();
  // Reading never creates it.
  expect(await onDevice(name)).toBeNull();
  await offlineCopy(name, 'Offline');
  const held = new Y.Doc();
  Y.applyUpdate(held, (await unsavedCopy(name))!);
  expect(titleOf(held)).toBe('Offline');
  for (const stores of [['updates'], ['custom'], [], ['other', 'another']]) {
    const partial = localBoardName('person', `partial-${stores}`);
    await leftover(partial, stores);
    expect(await unsavedCopy(partial)).toBeFalsy();
  }
  // Flagged, without a row: nothing to set aside.
  const empty = new IndexeddbPersistence(localBoardName('person', 'no-rows'), new Y.Doc());
  await empty.whenSynced;
  await empty.set('unsaved', 1);
  empty.db!.transaction('updates', 'readwrite').objectStore('updates').clear();
  await empty.destroy();
  expect(await unsavedCopy(localBoardName('person', 'no-rows'))).toBeFalsy();
  // Flagged, with only empty Yjs updates ([0, 0]): nothing to set aside either.
  const blank = new IndexeddbPersistence(localBoardName('person', 'empty-update'), new Y.Doc());
  await blank.whenSynced;
  await blank.set('unsaved', 1);
  await blank.destroy();
  expect(await unsavedCopy(localBoardName('person', 'empty-update'))).toBeFalsy();
});

it('says a copy is unsaved no later than it stores the first edit (#791)', async () => {
  const edits = { before: () => false, is: (origin: unknown) => origin === 'here' };
  const name = localBoardName('person', 'crash');
  const doc = new Y.Doc();
  const copy = await openLocalBoard(name, 'crash', doc, () => {}, edits);
  // An edit made here, and the tab crashes before anything else runs: never marked by hand.
  doc.transact(() => doc.getMap('meta').set('title', 'Before the crash'), 'here');
  await turn();
  expect(await unsavedLocalBoards('person')).toContain('crash');
  // Closing writes nothing more: the flag was stored with the edit.
  await copy.close();
  await sweepLocalBoards();
  expect(titleOf(await stored(name))).toBe('Before the crash');
  // Edits made before the copy opened are flagged before they are stored.
  const early = localBoardName('person', 'early');
  const edited = new Y.Doc();
  edited.getMap('meta').set('title', 'Typed while it opened');
  const opened = await openLocalBoard(early, 'early', edited, () => {}, {
    ...edits,
    before: () => true,
  });
  await opened.close();
  await sweepLocalBoards();
  expect(titleOf(await stored(early, 'early'))).toBe('Typed while it opened');
});

/** The reason a restore was refused, or undefined when it was not (#898). */
const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (err) {
    return err instanceof RestoreError ? err.reason : 'thrown';
  }
};

it('restores a downloaded file only into its own board, and only a file it made (#898)', async () => {
  const doc = new Y.Doc();
  doc.getMap('meta').set('title', 'From the file');
  await keepAside('restorer', 'board', doc);
  const text = await (await keptFile('restorer', 'board')).blob.text();
  const into = new Y.Doc();
  Y.applyUpdate(into, keptFileUpdate(text, 'board'));
  expect(titleOf(into)).toBe('From the file');
  expect(refusal(() => keptFileUpdate(text, 'another'))).toBe('otherBoard');
  expect(refusal(() => keptFileUpdate('not json', 'board'))).toBe('invalid');
  expect(refusal(() => keptFileUpdate('{"format":"inkadra-board"}', 'board'))).toBe('invalid');
  const file = { format: 'inkadra-kept-changes', version: 1, boardId: 'board', update: '!!' };
  expect(refusal(() => keptFileUpdate(JSON.stringify(file), 'board'))).toBe('invalid');
  expect(refusal(() => keptFileUpdate(JSON.stringify({ ...file, version: 2 }), 'board'))).toBe(
    'tooNew',
  );
});

/** A board and the copy of it set aside on a device, which share its history (#898). */
function sharedBoard(keptClient: number, boardClient: number) {
  const base = createBoardDoc('board');
  const opts = { userId: 'someone' };
  const note = createElement(base, 'note', { x: 0, y: 0 }, {}, opts);
  const other = createElement(base, 'note', { x: 400, y: 0 }, {}, opts);
  const copy = (clientID: number) => {
    const doc = new Y.Doc();
    doc.clientID = clientID;
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(base));
    return doc;
  };
  const card = (doc: Y.Doc, id: string) => doc.getMap<Y.Map<unknown>>('elements').get(id);
  return { kept: copy(keptClient), board: copy(boardClient), note: note.id, other: other.id, card };
}

it('says what merging edits set aside would lose: a card deleted on the board since (#898)', () => {
  const { kept, board, note, card } = sharedBoard(1, 2);
  card(kept, note)?.set('x', 120);
  // Someone deleted the card to make room while the edit was set aside.
  deleteElements(board, [note]);
  const update = Y.encodeStateAsUpdate(kept);
  const conflict = restoreConflict(board, update);
  expect(conflict).toMatchObject({ deleted: [note], changed: [], older: false, cards: [note] });
  // What a blind merge did: the edit integrates as deleted, and nothing says so.
  Y.applyUpdate(board, update);
  expect(card(board, note)).toBeUndefined();
});

it('says what merging edits set aside would lose or overwrite in a field written since (#898)', () => {
  // The board's write wins (its client sorts last): the edit set aside would be lost.
  const lost = sharedBoard(1, 2);
  lost.card(lost.kept, lost.note)?.set('x', 120);
  lost.card(lost.board, lost.note)?.set('x', 300);
  expect(restoreConflict(lost.board, Y.encodeStateAsUpdate(lost.kept))).toMatchObject({
    deleted: [],
    changed: [lost.note],
  });
  // The edit set aside wins: the newer write on the board would be overwritten.
  const over = sharedBoard(3, 2);
  over.card(over.kept, over.note)?.set('x', 120);
  over.card(over.board, over.note)?.set('x', 300);
  expect(restoreConflict(over.board, Y.encodeStateAsUpdate(over.kept))).toMatchObject({
    changed: [over.note],
  });
  // The same value written on both sides loses nothing.
  const same = sharedBoard(1, 2);
  same.card(same.kept, same.note)?.set('x', 120);
  same.card(same.board, same.note)?.set('x', 120);
  expect(restoreConflict(same.board, Y.encodeStateAsUpdate(same.kept))).toBeNull();
});

it('merges edits set aside that lose nothing, beside other edits made since (#898)', () => {
  const { kept, board, note, other, card } = sharedBoard(1, 2);
  card(kept, note)?.set('x', 120);
  card(board, other)?.set('x', 500);
  const update = Y.encodeStateAsUpdate(kept);
  expect(restoreConflict(board, update)).toBeNull();
  Y.applyUpdate(board, update);
  expect(card(board, note)?.get('x')).toBe(120);
  expect(card(board, other)?.get('x')).toBe(500);
});

it('restores the cards of edits set aside as new ones, leaving the board as it is (#898)', () => {
  const { kept, board, note, other, card } = sharedBoard(1, 2);
  card(kept, note)?.set('x', 120);
  deleteElements(board, [note]);
  card(board, other)?.set('x', 500);
  const update = Y.encodeStateAsUpdate(kept);
  const conflict = restoreConflict(board, update);
  const ids = restoreAsNew(board, update, conflict?.cards ?? [], {
    boardId: 'board',
    userId: 'me',
  });
  expect(ids).toHaveLength(1);
  expect(ids[0]).not.toBe(note);
  expect(card(board, ids[0] ?? '')?.get('x')).toBe(120);
  expect(card(board, note)).toBeUndefined();
  expect(card(board, other)?.get('x')).toBe(500);
  // A card still on the board: the copy lands beside it, not over it.
  const [beside] = restoreAsNew(board, update, [other], { boardId: 'board', userId: 'me' });
  expect(card(board, beside ?? '')?.get('x')).toBe(424);
  expect(card(board, beside ?? '')?.get('y')).toBe(24);
});

it('refuses newer edits set aside and those missing what they build on (#898)', () => {
  const ahead = new Y.Doc();
  ahead.getMap('meta').set('schemaVersion', CURRENT_SCHEMA_VERSION + 1);
  expect(refusal(() => restorableUpdate(Y.encodeStateAsUpdate(ahead)))).toBe('tooNew');
  const doc = new Y.Doc();
  doc.getText('text').insert(0, 'abc');
  const first = Y.encodeStateVector(doc);
  doc.getText('text').insert(3, 'def');
  // Without the first insertion, the second builds on what is not there.
  const partial = Y.encodeStateAsUpdate(doc, first);
  expect(refusal(() => restorableUpdate(partial))).toBe('invalid');
});

it('refuses a file larger than a board can be, before decoding it (#898)', () => {
  const update = 'A'.repeat(Math.ceil((KEPT_FILE_MAX_BYTES / 3) * 4) + 4);
  const file = { format: 'inkadra-kept-changes', version: 1, boardId: 'board', update };
  expect(refusal(() => keptFileUpdate(JSON.stringify(file), 'board'))).toBe('tooBig');
});

it('reads a file exactly at the limit, whatever its base64 padding', () => {
  const refused = (bytes: number) => {
    const update = Buffer.alloc(bytes).toString('base64');
    const file = { format: 'inkadra-kept-changes', version: 1, boardId: 'board', update };
    return refusal(() => keptFileUpdate(JSON.stringify(file), 'board'));
  };
  // Zeros are an empty update: only the size can refuse them. 64 MiB ends in `==`.
  expect(KEPT_FILE_MAX_BYTES % 3).toBe(1);
  expect(refused(KEPT_FILE_MAX_BYTES - 1)).toBeUndefined();
  expect(refused(KEPT_FILE_MAX_BYTES - 2)).toBeUndefined();
  expect(refused(KEPT_FILE_MAX_BYTES)).toBeUndefined();
  expect(refused(KEPT_FILE_MAX_BYTES + 1)).toBe('tooBig');
  expect(refused(KEPT_FILE_MAX_BYTES + 2)).toBe('tooBig');
}, 60_000);

it('says when a file is too big to be restored, and keeps the edits', async () => {
  // A server may take boards larger than a file can bring back (BOARD_MAX_STATE_BYTES).
  const doc = new Y.Doc();
  doc.getMap('meta').set('title', 'x'.repeat(KEPT_FILE_MAX_BYTES));
  await keepAside('large', 'update', doc);
  const large = await keptFile('large', 'update');
  expect(large.restorable).toBe(false);
  const text = await large.blob.text();
  expect(refusal(() => keptFileUpdate(text, 'update'))).toBe('tooBig');
  expect(await hasKept('large', 'update')).toBe(true);
  await discardKept('large', 'update');
  // An update within the limit whose readable part, six bytes per character, is not.
  const wordy = new Y.Doc();
  wordy.getMap('meta').set('title', '\u0001'.repeat(keptFileMaxSize() / 6));
  await keepAside('large', 'content', wordy);
  expect((await keptFile('large', 'content')).restorable).toBe(false);
  await discardKept('large', 'content');
  const small = new Y.Doc();
  small.getMap('meta').set('title', 'Small');
  await keepAside('large', 'small', small);
  expect((await keptFile('large', 'small')).restorable).toBe(true);
}, 60_000);

it('does not merge edits set aside under an older schema, and restores them as new cards (#898)', () => {
  const old = createBoardDoc('board');
  const card = createElement(old, 'note', { x: 40, y: 60 }, {}, { userId: 'me' });
  old.getMap('meta').set('schemaVersion', CURRENT_SCHEMA_VERSION - 1);
  const board = createBoardDoc('board');
  const update = restorableUpdate(Y.encodeStateAsUpdate(old));
  const conflict = restoreConflict(board, update);
  expect(conflict).toMatchObject({ older: true, cards: [card.id] });
  const [id] = restoreAsNew(board, update, conflict?.cards ?? [], {
    boardId: 'board',
    userId: 'me',
  });
  expect(id).toBeDefined();
  const copy = board.getMap<Y.Map<unknown>>('elements').get(id ?? '');
  expect(copy?.get('x')).toBe(40);
  expect(board.getMap('meta').get('schemaVersion')).toBe(CURRENT_SCHEMA_VERSION);
});

it('stops following the board when the copy cannot be opened a second time', async () => {
  const doc = withTitle('Edited');
  const { open } = indexedDB;
  let opened = 0;
  vi.spyOn(indexedDB, 'open').mockImplementation((...args) => {
    if (++opened !== 2) return open.apply(indexedDB, args);
    const failed = { error: new DOMException('Broken') } as unknown as IDBOpenDBRequest;
    Object.defineProperty(failed, 'onerror', {
      set: (handler: (event: unknown) => void) => queueMicrotask(() => handler({ target: failed })),
    });
    return failed;
  });
  const listeners = () => (doc as unknown as { _observers: Map<string, Set<unknown>> })._observers;
  // y-indexeddb leaves a promise of its own rejected.
  const reported = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection').on('unhandledRejection', () => {});
  await expect(
    openLocalBoard(localBoardName('broken', 'board'), 'board', doc, () => {}),
  ).rejects.toThrow();
  await new Promise((resolve) => setTimeout(resolve));
  process.removeAllListeners('unhandledRejection');
  for (const listener of reported) process.on('unhandledRejection', listener);
  vi.mocked(indexedDB.open).mockRestore();
  expect(listeners().get('update')?.size ?? 0).toBe(0);
});

it('does not create an empty database or write an empty row when opening a board with no local copy', async () => {
  const name = localBoardName('person', 'fresh-no-copy');
  const adds = vi.spyOn(IDBObjectStore.prototype, 'add');
  const doc = new Y.Doc();
  const copy = await openLocalBoard(name, 'fresh-no-copy', doc, () => {}, typed);
  expect(copy.tooNew).toBe(false);
  expect(copy.unsaved).toBe(false);
  expect(adds).not.toHaveBeenCalled();
  expect(await onDevice(name)).toBeNull();
  expect((await indexedDB.databases()).some((db) => db.name === name)).toBe(false);
  // Clearing the unsaved flag on a fresh board still creates no empty database.
  copy.mark(false);
  await turn();
  expect(await onDevice(name)).toBeNull();
  await copy.close();
  expect((await indexedDB.databases()).some((db) => db.name === name)).toBe(false);
  adds.mockRestore();
});

it('opens an existing local copy with a single readonly read and zero writes', async () => {
  const name = localBoardName('person', 'single-read-open');
  await offlineCopy(name, 'Existing board');

  const txModes: Array<{ stores: unknown; mode: unknown }> = [];
  const { transaction } = IDBDatabase.prototype;
  const openSpy = vi.spyOn(indexedDB, 'open');
  const txSpy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (
    this: IDBDatabase,
    ...args
  ) {
    if (this.name === name) txModes.push({ stores: args[0], mode: args[1] });
    return transaction.apply(this, args);
  });
  const getAllSpy = vi.spyOn(IDBObjectStore.prototype, 'getAll');
  const addSpy = vi.spyOn(IDBObjectStore.prototype, 'add');
  const putSpy = vi.spyOn(IDBObjectStore.prototype, 'put');
  const deleteSpy = vi.spyOn(IDBObjectStore.prototype, 'delete');

  const doc = new Y.Doc();
  let applyCount = 0;
  doc.on('update', () => applyCount++);
  const copy = await openLocalBoard(name, 'single-read-open', doc, () => {}, typed);
  // Wait past the trim debounce window to confirm no redundant compaction runs either.
  await new Promise((resolve) => setTimeout(resolve, 1200));

  expect(titleOf(doc)).toBe('Existing board');
  expect(copy.unsaved).toBe(true);
  // Single open, single readonly transaction, single apply, zero writes or trims.
  expect(openSpy.mock.calls.filter(([dbName]) => dbName === name)).toHaveLength(1);
  expect(txModes).toHaveLength(1);
  expect(txModes[0]?.mode).toBe('readonly');
  expect(getAllSpy).toHaveBeenCalledTimes(1);
  expect(applyCount).toBe(1);
  expect(addSpy).not.toHaveBeenCalled();
  expect(putSpy).not.toHaveBeenCalled();
  expect(deleteSpy).not.toHaveBeenCalled();

  openSpy.mockRestore();
  txSpy.mockRestore();
  getAllSpy.mockRestore();
  addSpy.mockRestore();
  putSpy.mockRestore();
  deleteSpy.mockRestore();
  await copy.close();
});

it('does not mutate dbref, own, or dbsize when catchUp or trim transactions abort', async () => {
  // 1. Aborted `catchUp` during `mark(false)` keeps `dbref` and `own` intact.
  const catchName = localBoardName('person', 'abort-catchup');
  const docA = withTitle('Seed');
  const copyA = await openLocalBoard(catchName, 'abort-catchup', docA, () => {}, typed);
  let ownKey: IDBValidKey | undefined;
  const { add } = IDBObjectStore.prototype;
  const captureKey = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementationOnce(function (
    this: IDBObjectStore,
    value,
  ) {
    const req = add.call(this, value);
    req.addEventListener('success', () => {
      ownKey = req.result;
    });
    return req;
  });
  docA.getMap('meta').set('author', 'Mine');
  await turn();
  captureKey.mockRestore();
  expect(ownKey).toBeDefined();
  // Replace the bytes stored under `ownKey` with a sentinel update: as long as `own` still
  // contains `ownKey`, `catchUp` skips it and never merges `marker` into `docA`.
  const sentinel = new Y.Doc();
  sentinel.getMap('meta').set('marker', 'leaked-if-own-cleared');
  const sentinelBytes = Y.encodeStateAsUpdate(sentinel);
  await new Promise<void>((resolve) => {
    const req = indexedDB.open(catchName);
    req.onsuccess = () => {
      const tx = req.result.transaction('updates', 'readwrite');
      tx.objectStore('updates').put(sentinelBytes, ownKey);
      tx.oncomplete = () => {
        req.result.close();
        resolve();
      };
    };
  });

  const lowerBounds: unknown[] = [];
  const { getAllKeys } = IDBObjectStore.prototype;
  const keysSpy = vi.spyOn(IDBObjectStore.prototype, 'getAllKeys').mockImplementation(function (
    this: IDBObjectStore,
    query,
  ) {
    if (this.name === 'updates' && query instanceof IDBKeyRange) lowerBounds.push(query.lower);
    return getAllKeys.call(this, query);
  });
  // Abort the first `mark(false)` transaction right when it tries to clear the flag.
  const { put } = IDBObjectStore.prototype;
  const abortMark = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (
    this: IDBObjectStore,
    ...args
  ) {
    const req = put.apply(this, args);
    req.addEventListener('success', () =>
      (this.transaction as unknown as { _abort(name: string): void })._abort('QuotaExceededError'),
    );
    return req;
  });

  copyA.mark(false);
  await turn();
  abortMark.mockRestore();

  // Next `mark(false)` must query from the exact same `dbref` (not advanced) and still recognise
  // `ownKey` in `own` (so the sentinel under `ownKey` is still skipped).
  copyA.mark(false);
  await turn();
  expect(lowerBounds).toHaveLength(2);
  expect(lowerBounds[1]).toBe(lowerBounds[0]);
  expect(docA.getMap('meta').get('marker')).toBeUndefined();

  // Once committed, a third `mark(false)` sees the advanced `dbref`.
  copyA.mark(false);
  await turn();
  expect(lowerBounds).toHaveLength(3);
  expect(Number(lowerBounds[2])).toBeGreaterThan(Number(lowerBounds[1]));

  keysSpy.mockRestore();
  await copyA.close();

  // 2. Aborted `trim()` on QuotaExceededError does not reset `dbsize` to 1, so the next edit
  // after disk space frees still schedules `trim()` and compacts the copy to 1 row.
  const trimName = localBoardName('person', 'abort-trim');
  const docB = withTitle('Seed');
  const copyB = await openLocalBoard(trimName, 'abort-trim', docB, () => {}, typed);
  for (let i = 0; i < 500; i++) docB.getMap('meta').set('title', `Edit ${i}`);
  // Intercept the first `trim()` transaction and abort it with QuotaExceededError after `add`.
  const { transaction } = IDBDatabase.prototype;
  let abortedTrim = false;
  const trimTxSpy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (
    this: IDBDatabase,
    ...args
  ) {
    const tx = transaction.apply(this, args);
    if (this.name === trimName && args[0] === 'updates' && !abortedTrim) {
      abortedTrim = true;
      const store = tx.objectStore('updates');
      const origAdd = store.add.bind(store);
      store.add = ((value: unknown, key?: IDBValidKey) => {
        const req = origAdd(value, key);
        req.addEventListener('success', () =>
          (tx as unknown as { _abort(name: string): void })._abort('QuotaExceededError'),
        );
        return req;
      }) as IDBObjectStore['add'];
    }
    return tx;
  });

  await vi.waitFor(() => expect(abortedTrim).toBe(true), { timeout: 5000 });
  await turn();
  trimTxSpy.mockRestore();
  // Rollback kept all 500+ rows on disk.
  expect(await rows(trimName)).toBeGreaterThanOrEqual(500);

  // One more edit: because `dbsize` was not falsely reset to 1, trim schedules again and compacts.
  docB.getMap('meta').set('title', 'Final');
  await oneRow(trimName);
  expect(await rows(trimName)).toBe(1);
  await copyB.close();
  expect(titleOf(await stored(trimName))).toBe('Final');
}, 20_000);

it('does not throw InvalidStateError when addRow transaction aborts before added.onsuccess', async () => {
  const name = localBoardName('person', 'abort-before-success');
  const doc = withTitle('Seed');
  const copy = await openLocalBoard(name, 'abort-before-success', doc, () => {}, typed);

  const errors: unknown[] = [];
  const onError = (err: unknown) => errors.push(err);
  const onWindowError = (event: ErrorEvent) => errors.push(event.error ?? event.message);
  process.on('uncaughtException', onError);
  window.addEventListener('error', onWindowError);
  const { add } = IDBObjectStore.prototype;
  const abortEarly = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementationOnce(function (
    this: IDBObjectStore,
    value,
  ) {
    const req = add.call(this, value);
    // Abort synchronously BEFORE `req.onsuccess` runs: accessing `req.result` would throw
    // InvalidStateError.
    this.transaction.abort();
    return req;
  });

  try {
    doc.getMap('meta').set('title', 'Aborted early');
    await turn();
  } finally {
    abortEarly.mockRestore();
    process.off('uncaughtException', onError);
    window.removeEventListener('error', onWindowError);
  }

  expect(errors).toEqual([]);
  // Subsequent edit still recovers and stores cleanly.
  doc.getMap('meta').set('title', 'Recovered');
  await turn();
  await copy.close();
  expect(titleOf(await stored(name))).toBe('Recovered');
});

it('never lets a stale mark(false) clear unsaved after a newer edit or mark(true)', async () => {
  // Race A: `mark(false)` starts an async `openExistingCopyDb` probe, then a newer edit creates
  // the DB with `unsaved = 1` before the probe settles.
  const nameA = localBoardName('person', 'stale-mark-probe');
  const docA = new Y.Doc();
  const copyA = await openLocalBoard(nameA, 'stale-mark-probe', docA, () => {}, typed);

  const realOpen = indexedDB.open.bind(indexedDB);
  let releaseProbe: (() => void) | undefined;
  let probeIntercepted = false;
  const deferProbe = vi.spyOn(indexedDB, 'open').mockImplementation((dbName, version) => {
    if (dbName === nameA && !probeIntercepted) {
      probeIntercepted = true;
      const fake = {} as IDBOpenDBRequest;
      releaseProbe = () => {
        const real = realOpen(dbName, version);
        real.onupgradeneeded = (ev) => fake.onupgradeneeded?.(ev);
        real.onerror = (ev) => {
          Object.defineProperty(fake, 'error', { value: real.error, configurable: true });
          fake.onerror?.(ev);
        };
        real.onsuccess = (ev) => {
          Object.defineProperty(fake, 'result', { value: real.result, configurable: true });
          fake.onsuccess?.(ev);
        };
      };
      return fake;
    }
    return realOpen(dbName, version);
  });

  copyA.mark(false);
  expect(probeIntercepted).toBe(true);
  // Newer offline edit arrives and creates the copy with unsaved = 1.
  docA.getMap('meta').set('title', 'Newer edit');
  await vi.waitFor(async () => expect((await onDevice(nameA))?.unsaved).toBe(1));
  // Now the earlier `openExistingCopyDb` probe resolves against the newly created DB.
  releaseProbe?.();
  await turn();
  deferProbe.mockRestore();

  expect(await onDevice(nameA)).toEqual({ meta: { title: 'Newer edit' }, unsaved: 1 });
  await copyA.close();

  // Race B: Edit 1 starts lazy `ensureDb()`, `mark(false)` sets `pendingMark = false`, then
  // Edit 2 arrives before `openCopyDb` resolves. Edit 2 must supersede the stale `pendingMark`.
  const nameB = localBoardName('person', 'stale-pending-mark');
  const docB = new Y.Doc();
  const copyB = await openLocalBoard(nameB, 'stale-pending-mark', docB, () => {}, typed);

  docB.getMap('meta').set('title', 'First');
  copyB.mark(false);
  docB.getMap('meta').set('author', 'Second');
  await turn();

  expect(await onDevice(nameB)).toEqual({
    meta: { title: 'First', author: 'Second' },
    unsaved: 1,
  });
  await copyB.close();
});

it('treats identical boards with prior overwrites/deletions as unchanged and keeps edits arriving during early flagging', async () => {
  // Bug 2A: Overwrites and deletions create a non-empty DeleteSet; reopening a cached doc with
  // the exact same state on a full disk must not rewrite IDB or report an unstored error.
  const nameA = localBoardName('person', 'delete-set-equal');
  const orig = new Y.Doc();
  const writer = await openLocalBoard(nameA, 'delete-set-equal', orig, () => {}, typed);
  orig.getMap('meta').set('title', 'First');
  orig.getMap('meta').set('title', 'Second');
  orig.getMap('meta').set('temp', 'gone');
  orig.getMap('meta').delete('temp');
  await turn();
  await writer.close();

  const cachedState = Y.encodeStateAsUpdate(orig);
  const reopenedDoc = new Y.Doc();
  Y.applyUpdate(reopenedDoc, cachedState);
  const addSpy = vi.spyOn(IDBObjectStore.prototype, 'add');
  const storedCalls: unknown[] = [];
  const free = fillDisk();
  try {
    // Also test with `early: false` (normal reopen of cached board with DeleteSet).
    const copyA = await openLocalBoard(nameA, 'delete-set-equal', reopenedDoc, () => {}, {
      ...typed,
      stored: (err) => storedCalls.push(err),
    });
    expect(addSpy).not.toHaveBeenCalled();
    expect(storedCalls).toEqual([null]);
    await copyA.close();
  } finally {
    free();
    addSpy.mockRestore();
  }

  // Bug 2B: An edit arriving on `doc` during `await inCopy(...)` (early flag write) must still
  // be persisted on open rather than silently dropped.
  const nameB = localBoardName('person', 'edit-during-early-flag');
  await offlineCopy(nameB, 'On disk');
  const docB = new Y.Doc();
  const { put } = IDBObjectStore.prototype;
  const injectDuringFlag = vi
    .spyOn(IDBObjectStore.prototype, 'put')
    .mockImplementationOnce(function (this: IDBObjectStore, ...args) {
      const req = put.apply(this, args);
      this.transaction.addEventListener('complete', () => {
        docB.getMap('meta').set('duringFlag', 'Kept');
      });
      return req;
    });
  try {
    const copyB = await openLocalBoard(nameB, 'edit-during-early-flag', docB, () => {}, {
      ...typed,
      before: () => true,
    });
    await copyB.close();
  } finally {
    injectDuringFlag.mockRestore();
  }
  expect(await onDevice(nameB)).toEqual({
    meta: { title: 'On disk', duringFlag: 'Kept' },
    unsaved: 1,
  });
});

it('closes freshly opened handles synchronously on versionchange without blocking deleteDatabase', async () => {
  const name = localBoardName('person', 'sync-versionchange');
  const doc = new Y.Doc();
  const onLost = vi.fn();
  const copy = await openLocalBoard(name, 'sync-versionchange', doc, onLost, typed);

  const realOpen = indexedDB.open.bind(indexedDB);
  let deletePromise: Promise<void> | undefined;
  const spy = vi.spyOn(indexedDB, 'open').mockImplementationOnce((dbName, version) => {
    const req = realOpen(dbName, version);
    req.addEventListener('success', () => {
      // Trigger deleteDatabase right after `onsuccess` fires (before `.then()` attaches).
      deletePromise = new Promise<void>((resolve, reject) => {
        const del = indexedDB.deleteDatabase(name);
        del.onsuccess = () => resolve();
        del.onerror = () => reject(del.error);
      });
    });
    return req;
  });

  try {
    doc.getMap('meta').set('title', 'Raced with delete');
    await vi.waitFor(() => expect(deletePromise).toBeDefined());
    // Must complete promptly (no 5s block waiting for an unclosed handle).
    await Promise.race([
      deletePromise,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('deleteDatabase blocked on versionchange')), 1000),
      ),
    ]);
    await vi.waitFor(() => expect(onLost).toHaveBeenCalledTimes(1));
    // Subsequent edits must never resurrect a DB deleted elsewhere.
    doc.getMap('meta').set('title', 'After lost versionchange');
    await turn();
  } finally {
    spy.mockRestore();
  }
  await copy.close();
  expect(await onDevice(name)).toBeNull();
});

it('never resurrects a dropped or refused fresh board on subsequent edits', async () => {
  // Case A: `dropLocalBoard` called on a fresh board before any edit.
  const nameA = localBoardName('person', 'fresh-dropped');
  const docA = new Y.Doc();
  const copyA = await openLocalBoard(nameA, 'fresh-dropped', docA, () => {}, typed);
  await dropLocalBoard(nameA);
  docA.getMap('meta').set('title', 'After drop');
  await turn();
  expect(await onDevice(nameA)).toBeNull();
  await copyA.close();

  // Case B: `edits.refused()` flips to true while `ensureDb()` is opening the DB.
  const nameB = localBoardName('person', 'fresh-refused-inflight');
  let refused = false;
  const docB = new Y.Doc();
  const copyB = await openLocalBoard(nameB, 'fresh-refused-inflight', docB, () => {}, {
    ...typed,
    refused: () => refused,
  });
  docB.getMap('meta').set('title', 'Refused while opening');
  refused = true;
  await turn();
  expect((await onDevice(nameB))?.meta ?? {}).toEqual({});
  expect((await onDevice(nameB))?.unsaved).not.toBe(1);
  await copyB.close();
});
