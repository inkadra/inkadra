// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The copies of boards kept on this device: which there are, and their deletion. Opening them and
 * what they hold are in `local-boards.ts`, which loads Yjs: this file must not, as every page
 * imports it.
 *
 * The copy of a board kept on this device (#791), so that edits the server has not confirmed
 * survive a closed tab, a reload, a crash or a discarded background tab, and are sent when the
 * board opens again online. One IndexedDB database per person and board: another account on the
 * same browser never opens it. The copy says itself whether it holds unconfirmed edits
 * (`unsaved`, 1 or 0).
 *
 * Closing a board never deletes its copy: another tab, or another view of the same tab, may
 * have it open, and deleting a database closes it under that one. Every context holds a shared
 * Web Lock on a copy while it has it open; copies with nothing unsaved are deleted later, under
 * the exclusive lock, when nobody has them open (`sweepLocalBoards`: at start and when the
 * session ends). Without Web Locks nothing is swept: the copies stay until sign-out.
 * Edits set aside are never swept: they go when restored, discarded or at sign-out.
 * Only an explicit loss of access and signing out delete a copy at once; a context that still
 * has it open then lets it go and keeps editing in memory (`onLost`).
 */
const PREFIX = 'inkadra-board:';
/**
 * Edits the server refused (size limit) or that lost their board (no access, trash), set aside
 * on the device (#791): one copy per person and board, which later ones merge into.
 */
const KEPT_PREFIX = 'inkadra-kept:';
export function localBoardName(userId: string, boardId: string): string {
  return `${PREFIX}${userId}:${boardId}`;
}
export const keptName = (userId: string, boardId: string) => `${KEPT_PREFIX}${userId}:${boardId}`;

/** Deletions still running, which a reopen of the same copy waits for. */
export const deleting = new Map<string, Promise<unknown>>();
/**
 * How often a copy used here was deleted here: what was opening or storing it since before must
 * not store it again.
 */
export const deletions = new Map<string, number>();
/**
 * Copies whose deletion failed, or was called off as their edits were not set aside (a full disk):
 * they stay on the device, unsaved, and are not merged again in this tab, where the server
 * would refuse them again. shortcut: this tab then edits the board in memory only; the copy is
 * tried again when the app next starts.
 */
export const withheld = new Set<string>();
/** Who signed out here, until the page reloads: nothing of theirs is written any more. */
export const signedOut = new Set<string>();
export const isSignedOut = (name: string) => signedOut.has(name.split(':')[1] ?? '');

/**
 * Edits only this tab has, by `userId:boardId`; here so that signing out can ask about them.
 * `unstoredHere`: made on a board, open or left, and not stored on the device. `unkept`: refused
 * by the server, with no room on the device to set them aside.
 */
export const unstoredHere = new Map<string, () => Uint8Array>();
export const unkept = new Map<string, Uint8Array>();
/** The boards of the person in one of the two. */
export const onlyInTab = (edits: Map<string, unknown>, userId: string): string[] =>
  [...edits.keys()].flatMap((key) =>
    key.startsWith(`${userId}:`) ? [key.slice(userId.length + 1)] : [],
  );

/** Strictly blocked, even looking for it throws. */
export const noIndexedDB = (): boolean => {
  try {
    return typeof indexedDB === 'undefined';
  } catch {
    return true;
  }
};

export const lockName = (name: string) => `inkadra-copy:${name}`;
export const lockManager = (): LockManager | undefined => globalThis.navigator?.locks;

/** How long the device storage may take to answer: another tab may never let a copy go. */
const ANSWER_MS = 5_000;
/** The same for setting edits aside: a whole board to read and write. */
const KEEP_MS = 30_000;
export function within<T>(work: Promise<T>, ms = ANSWER_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The device storage does not answer.')), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** Deletes a copy; contexts that have it open close it first (lib0 closes on `versionchange`). */
function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

function deleteCopy(name: string): Promise<void> {
  return within(deleteDatabase(name));
}

/**
 * Runs `use` in one transaction on a stored copy: resolves with the result of its request once all
 * of it is on disk, or with undefined when there is no copy, which only `create` makes.
 */
export function inCopy<T>(
  name: string,
  mode: IDBTransactionMode,
  use: (custom: IDBObjectStore, updates: IDBObjectStore) => IDBRequest<T>,
  create = false,
): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name);
    let none = false;
    open.onupgradeneeded = () => {
      none = !create;
      if (none) return open.transaction?.abort();
      // As y-indexeddb makes them.
      open.result.createObjectStore('updates', { autoIncrement: true });
      open.result.createObjectStore('custom');
    };
    open.onerror = () => (none ? resolve(undefined) : reject(open.error));
    open.onsuccess = () => {
      const db = open.result;
      // Left without its stores, it holds nothing.
      if (!create && !['custom', 'updates'].every((s) => db.objectStoreNames.contains(s))) {
        db.close();
        return resolve(undefined);
      }
      try {
        const tx = db.transaction(['custom', 'updates'], mode);
        const req = use(tx.objectStore('custom'), tx.objectStore('updates'));
        tx.oncomplete = () => resolve(req.result);
        tx.onabort = () => reject(tx.error ?? new Error('Not stored.'));
      } catch (err) {
        reject(err);
      }
      db.close();
    };
  });
}

/** The `unsaved` flag of a stored copy, read without loading its updates. */
const readUnsaved = (name: string): Promise<unknown> =>
  within(inCopy(name, 'readonly', (custom) => custom.get('unsaved')));

/** Rejects when they cannot be listed: that is not having none. */
async function storedNames(prefix: string): Promise<string[]> {
  if (noIndexedDB()) return [];
  const stored = (await within(Promise.resolve(indexedDB.databases?.()))) ?? [];
  return stored.flatMap((db) => (db.name?.startsWith(prefix) ? [db.name] : []));
}

/**
 * Whether a copy set aside holds edits. Earlier versions wrote 0 once its file was handed to the
 * browser, which never says whether it was saved: those still count. One never flagged was not
 * stored whole, and the board's own copy still has its edits.
 */
const isKept = (flag: unknown) => flag === 1 || flag === 0;

/**
 * Deletes a copy at once, once `after` is done (the copy closed here, its edits set aside): the
 * person lost access to the board, or the server refused its edits. If `after` fails, the copy
 * stays, with its flag; if it or the deletion only ends too late, the copy stays withheld until
 * the deletion finishes. An opening of it under way ends, and a reopen waits for every deletion.
 */
export function dropLocalBoard(name: string, after?: Promise<unknown>): Promise<void> {
  const nth = (deletions.get(name) ?? 0) + 1;
  deletions.set(name, nth);
  // Ending after a later one, it leaves the copy to that one, or to who opened it since.
  const last = () => deletions.get(name) === nth;
  let deleted = false;
  const remove = () => {
    const removed = deleteDatabase(name).then(() => {
      deleted = true;
      if (last()) withheld.delete(name);
    });
    return within(removed);
  };
  const work = Promise.resolve(after).then((): unknown => last() && remove());
  const done = within(work, KEEP_MS).then(
    () => {},
    () => void (last() && !deleted && withheld.add(name)),
  );
  const all: Promise<unknown> = Promise.all([deleting.get(name), done]).finally(() => {
    if (deleting.get(name) === all) deleting.delete(name);
  });
  deleting.set(name, all);
  return done;
}

/**
 * The boards of the person with edits set aside on this device, downloaded or not. A copy whose
 * flag cannot be read counts: it may hold edits, so signing out asks first.
 */
export async function keptBoards(userId: string): Promise<string[]> {
  const boards: string[] = [];
  for (const name of await storedNames(`${KEPT_PREFIX}${userId}:`))
    if (isKept(await readUnsaved(name).catch(() => 1)))
      boards.push(name.slice(KEPT_PREFIX.length + userId.length + 1));
  return boards;
}

/** Whether edits of this board are set aside on this device, downloaded or not. */
export async function hasKept(userId: string, boardId: string): Promise<boolean> {
  if (noIndexedDB()) return false;
  return isKept(await readUnsaved(keptName(userId, boardId)).catch(() => undefined));
}

/** The person discarded the edits set aside for a board. */
export function discardKept(userId: string, boardId: string): Promise<void> {
  return dropLocalBoard(keptName(userId, boardId));
}

/**
 * The boards with edits only on this device, of the person: signing out would delete them. A
 * copy whose flag cannot be read counts too: it may hold edits, so signing out asks first.
 */
export async function unsavedLocalBoards(userId: string): Promise<string[]> {
  const boards = new Set<string>();
  for (const name of await storedNames(`${PREFIX}${userId}:`))
    if ((await readUnsaved(name).catch(() => 1)) === 1)
      boards.add(name.slice(PREFIX.length + userId.length + 1));
  for (const board of await keptBoards(userId)) boards.add(board);
  return [...boards];
}

/**
 * Deletes the copies nobody has open and nothing unsaved is in: the server has all they hold.
 * Copies of any account: they hold nothing that is not on the server, and keep the device lean.
 * Edits set aside stay, downloaded or not; only what is left of a failed `keepAside` goes.
 */
export async function sweepLocalBoards(): Promise<void> {
  const locks = lockManager();
  if (!locks) return;
  for (const name of [...(await storedNames(PREFIX)), ...(await storedNames(KEPT_PREFIX))]) {
    await locks
      .request(lockName(name), { mode: 'exclusive', ifAvailable: true }, async (lock) => {
        if (!lock || deleting.has(name)) return;
        const flag = await readUnsaved(name);
        if (name.startsWith(KEPT_PREFIX) ? !isKept(flag) : flag !== 1) await deleteCopy(name);
      })
      .catch(() => {});
  }
}

/** Deletes every copy of the person's boards on this device: they confirmed signing out. */
export async function clearLocalBoards(userId: string): Promise<void> {
  signedOut.add(userId);
  // With what this page used, listed or not: it may just be being written.
  const names = new Set(await storedNames('inkadra-').catch(() => []));
  for (const name of deletions.keys()) names.add(name);
  await Promise.all([...names].filter(isSignedOut).map((name) => dropLocalBoard(name)));
}
