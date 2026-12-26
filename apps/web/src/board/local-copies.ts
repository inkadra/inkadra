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
export const deleting = new Map<string, Promise<void>>();
/**
 * Copies whose deletion was called off because setting their edits aside failed (a full disk):
 * they stay on the device, unsaved, and are not merged again in this tab, where the server
 * would refuse them again. shortcut: this tab then edits the board in memory only; the copy is
 * tried again when the app next starts.
 */
export const withheld = new Set<string>();

export const lockName = (name: string) => `inkadra-copy:${name}`;
export const lockManager = (): LockManager | undefined => globalThis.navigator?.locks;

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Deletes a copy; contexts that have it open close it first (lib0 closes on `versionchange`). */
function deleteCopy(name: string): Promise<void> {
  return request(indexedDB.deleteDatabase(name)).then(() => {});
}

/** The `unsaved` flag of a stored copy, read without loading its updates. */
function readUnsaved(name: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name);
    // Gone meanwhile: never create it.
    open.onupgradeneeded = () => open.transaction?.abort();
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains('custom')) {
        db.close();
        resolve(undefined);
        return;
      }
      request(db.transaction('custom', 'readonly').objectStore('custom').get('unsaved'))
        .then(resolve, reject)
        .finally(() => db.close());
    };
  });
}

async function storedNames(prefix: string): Promise<string[]> {
  if (typeof indexedDB === 'undefined') return [];
  const stored = (await indexedDB.databases?.().catch(() => [])) ?? [];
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
 * stays, with its flag. A reopen of it waits for the deletion.
 */
export function dropLocalBoard(name: string, after?: Promise<unknown>): Promise<void> {
  const done: Promise<void> = Promise.resolve(after)
    .then(
      () => deleteCopy(name),
      () => {
        withheld.add(name);
      },
    )
    .catch(() => {})
    .finally(() => {
      if (deleting.get(name) === done) deleting.delete(name);
    });
  deleting.set(name, done);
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
  if (typeof indexedDB === 'undefined') return false;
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
  const names = [
    ...(await storedNames(`${PREFIX}${userId}:`)),
    ...(await storedNames(`${KEPT_PREFIX}${userId}:`)),
  ];
  await Promise.all(names.map((name) => dropLocalBoard(name)));
}
