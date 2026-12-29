// SPDX-License-Identifier: AGPL-3.0-only
import { copyElements, PasteRefusedError, pasteElements } from '@inkadra/canvas-core';
import {
  CURRENT_SCHEMA_VERSION,
  getSchemaVersion,
  migrateBoardDoc,
  roots,
} from '@inkadra/doc-schema';
import * as Y from 'yjs';
import { downloadBlob } from './export/download.ts';
import {
  deleting,
  deletions,
  hasKept,
  inCopy,
  isSignedOut,
  keptName,
  lockManager,
  lockName,
  noIndexedDB,
  withheld,
} from './local-copies.ts';

export * from './local-copies.ts';

/** Applies the copy to the board: not an edit made here. */
export const LOCAL_ORIGIN = Symbol('local copy');

export interface LocalBoard {
  /** The copy held edits the server had not confirmed when it was opened. */
  unsaved: boolean;
  /**
   * Says on the device whether the copy holds edits the server has not confirmed. Nothing unsaved
   * is written only if the board here has all the copy holds: what another tab left there comes
   * into the board instead, as an edit to send, and the copy stays unsaved.
   */
  mark(unsaved: boolean): void;
  /** Lets the copy go, keeping it on the device. */
  close(): Promise<void>;
}

/** Holds the shared lock on a copy until the returned function runs. */
async function holdShared(name: string): Promise<() => void> {
  deletions.set(name, deletions.get(name) ?? 0);
  const locks = lockManager();
  if (!locks) return () => {};
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await new Promise<void>((granted) => {
    void locks.request(lockName(name), { mode: 'shared' }, () => {
      granted();
      return held;
    });
  });
  return release;
}

/** Which updates of the board are edits made here, for the `unsaved` flag (#791). */
export interface Edits {
  /** The board was edited before its copy opened. */
  before: () => boolean;
  /** An update of this origin is an edit made here. */
  is: (origin: unknown) => boolean;
  /** The server refused the board: its copy, still opening, must not store it. */
  refused?: () => boolean;
  /**
   * Whether the copy holds the edits made here: null once it does, or why one was not stored.
   * An opening that rejects says it itself.
   */
  stored?: (err: unknown) => void;
}
/** The device has no room left. Checks both `name` and `message` for wrapped DOMExceptions. */
export const isFull = (err: unknown): boolean =>
  /QuotaExceededError/.test(err instanceof Error ? `${err.name} ${err.message}` : '');
/** The browser has no IndexedDB, or refuses to open one: Chromium's words, then Firefox's. */
export const isBlocked = (err: unknown): boolean =>
  noIndexedDB() || /SecurityError|denied permission|did not allow mutations/.test(String(err));
const noEdits: Edits = { before: () => false, is: () => false };

/** Number of accumulated update rows before scheduling compaction, matching y-indexeddb. */
const PREFERRED_TRIM_SIZE = 500;
/** Delay before compacting accumulated update rows, matching y-indexeddb. */
const STORE_TIMEOUT_MS = 1000;

/** Whether a Yjs update carries real state rather than an empty `[0, 0]` payload. */
const hasContent = (update: Uint8Array): boolean => update.length > 2 || update.some(Boolean);

interface InspectedCopy {
  db: IDBDatabase;
  rows: Uint8Array[];
  keys: IDBValidKey[];
  flag: unknown;
  lost: () => boolean;
}

/**
 * Inspects an existing local copy in one readonly transaction without creating an empty database
 * or writing an empty row. Resolves to `undefined` when no copy exists on the device.
 */
function inspectCopy(name: string): Promise<InspectedCopy | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name);
    let none = false;
    open.onupgradeneeded = () => {
      none = true;
      open.transaction?.abort();
    };
    open.onerror = () => (none ? resolve(undefined) : reject(open.error ?? new Error('Not read.')));
    open.onsuccess = () => {
      const db = open.result;
      if (!['custom', 'updates'].every((s) => db.objectStoreNames.contains(s))) {
        db.close();
        return resolve(undefined);
      }
      let versionChanged = false;
      db.addEventListener('versionchange', () => {
        versionChanged = true;
        db.close();
      });
      try {
        const tx = db.transaction(['custom', 'updates'], 'readonly');
        const flagReq = tx.objectStore('custom').get('unsaved');
        const updates = tx.objectStore('updates');
        const keysReq = updates.getAllKeys();
        const rowsReq = updates.getAll();
        tx.oncomplete = () =>
          resolve({
            db,
            rows: rowsReq.result as Uint8Array[],
            keys: keysReq.result,
            flag: flagReq.result,
            lost: () => versionChanged,
          });
        tx.onabort = () => {
          db.close();
          reject(tx.error ?? new Error('Not read.'));
        };
      } catch (err) {
        db.close();
        reject(err);
      }
    };
  });
}

interface OpenedCopy {
  db: IDBDatabase;
  created: boolean;
  lost: () => boolean;
}

/** Opens a local copy database, creating its object stores when it does not exist yet. */
function openCopyDb(name: string): Promise<OpenedCopy> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name);
    let created = false;
    open.onupgradeneeded = () => {
      created = true;
      const db = open.result;
      if (!db.objectStoreNames.contains('updates'))
        db.createObjectStore('updates', { autoIncrement: true });
      if (!db.objectStoreNames.contains('custom')) db.createObjectStore('custom');
    };
    open.onerror = () => reject(open.error ?? new Error('Not opened.'));
    open.onsuccess = () => {
      const db = open.result;
      let versionChanged = false;
      db.addEventListener('versionchange', () => {
        versionChanged = true;
        db.close();
      });
      resolve({ db, created, lost: () => versionChanged });
    };
  });
}

/** Opens an existing local copy database without creating one; resolves to `undefined` if absent. */
function openExistingCopyDb(
  name: string,
): Promise<{ db: IDBDatabase; lost: () => boolean } | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name);
    let none = false;
    open.onupgradeneeded = () => {
      none = true;
      open.transaction?.abort();
    };
    open.onerror = () =>
      none ? resolve(undefined) : reject(open.error ?? new Error('Not opened.'));
    open.onsuccess = () => {
      const db = open.result;
      if (!['custom', 'updates'].every((s) => db.objectStoreNames.contains(s))) {
        db.close();
        return resolve(undefined);
      }
      let versionChanged = false;
      db.addEventListener('versionchange', () => {
        versionChanged = true;
        db.close();
      });
      resolve({ db, lost: () => versionChanged });
    };
  });
}

/**
 * Opens the copy of a board into `doc`. A copy written by an older build is migrated before it
 * is merged, as the server migrates its own document on load; a copy of a newer schema than this
 * build reads is not merged at all (`tooNew`), and stays on the device for a newer build.
 * `onLost`: the copy was deleted elsewhere while open; the board goes on in memory.
 * `edits`: the copy says it is unsaved no later than it stores an edit, so that a crash in
 * between never leaves an edit behind a copy that says it has none (which a sweep deletes).
 * Rejects, storing nothing, when the copy is deleted, the board refused or the person signed out.
 */
export async function openLocalBoard(
  name: string,
  boardId: string,
  doc: Y.Doc,
  onLost: () => void,
  edits: Edits = noEdits,
): Promise<LocalBoard & { tooNew: boolean }> {
  if (noIndexedDB()) throw new Error('No IndexedDB here.');
  const started = deletions.get(name) ?? 0;
  const release = await holdShared(name);
  let stop: (() => Promise<void>) | undefined;
  let inspectedDb: IDBDatabase | null = null;
  try {
    if ((deletions.get(name) ?? 0) !== started)
      throw new Error('Refused or deleted while it opened.');
    while (deleting.has(name)) await deleting.get(name);
    if (withheld.has(name)) throw new Error('Its edits were refused; kept on the device.');
    const deleted = deletions.get(name);
    const goesOn = () => {
      if (edits.refused?.() || isSignedOut(name) || deletions.get(name) !== deleted)
        throw new Error('Refused or deleted while it opened.');
    };
    goesOn();
    // Read apart first in a readonly transaction: checks schema without creating an empty DB
    // or writing an empty update row.
    const inspected = await inspectCopy(name);
    if (inspected) inspectedDb = inspected.db;
    if (inspected?.lost()) throw new Error('Deleted while it opened.');
    goesOn();

    const existed = !!inspected;
    const flag = inspected?.flag;
    let migrated = false;
    let read: Y.Snapshot | null = null;
    let diskStateVector: Uint8Array | null = null;

    if (inspected && inspected.rows.length > 0) {
      const scratch = new Y.Doc();
      try {
        for (const row of inspected.rows) Y.applyUpdate(scratch, row);
        const version = getSchemaVersion(scratch);
        if (version > CURRENT_SCHEMA_VERSION) {
          inspected.db.close();
          inspectedDb = null;
          release();
          return { tooNew: true, unsaved: flag === 1, mark: () => {}, close: async () => {} };
        }
        if (version > 0 && version < CURRENT_SCHEMA_VERSION) {
          migrateBoardDoc(scratch, boardId);
          migrated = true;
        }
        read = Y.snapshot(scratch);
        if (!migrated) diskStateVector = Y.encodeStateVector(scratch);
        const [onlyRow] = inspected.rows;
        const merged = migrated
          ? Y.encodeStateAsUpdate(scratch)
          : inspected.rows.length === 1 && onlyRow
            ? onlyRow
            : Y.mergeUpdates(inspected.rows);
        if (hasContent(merged)) Y.applyUpdate(doc, merged, LOCAL_ORIGIN);
      } finally {
        scratch.destroy();
      }
    }
    if (inspected?.lost()) throw new Error('Deleted while it opened.');
    goesOn();

    // Edits made before it opened are in the state stored below: the flag goes first, also when it
    // was read as set: another tab may have cleared it since. Uses `inCopy` so the open request
    // serializes behind any concurrent `deleteDatabase` queued while the copy was applied.
    const early = edits.before();
    // Nothing written: another tab deleted it.
    if (early && !(await inCopy(name, 'readwrite', (custom) => custom.put(1, 'unsaved'), !existed)))
      throw new Error('Deleted while it opened.');
    if (inspected?.lost()) throw new Error('Deleted while it opened.');
    goesOn();

    // Compute what (if anything) is in `doc` that the copy on disk does not already hold.
    // Checked after `await inCopy(...)` via `equalSnapshots` (which compares both state vectors
    // and DeleteSets without encoding) so overwrites/deletions already on disk never look dirty
    // and edits arriving during the flag write are not missed.
    const sameAsRead = read !== null && Y.equalSnapshots(read, Y.snapshot(doc));
    let initialUpdate: Uint8Array | null = null;
    if (existed) {
      if (migrated) initialUpdate = Y.encodeStateAsUpdate(doc);
      else if (!sameAsRead) {
        const bytes =
          diskStateVector !== null
            ? Y.encodeStateAsUpdate(doc, diskStateVector)
            : Y.encodeStateAsUpdate(doc);
        if (hasContent(bytes)) initialUpdate = bytes;
      }
    } else if (doc.store.clients.size > 0) {
      const state = Y.encodeStateAsUpdate(doc);
      if (hasContent(state)) initialUpdate = state;
    }

    // The copy has every edit made here so far: failing to store the board again loses none.
    let held = !early || sameAsRead;

    const copyOrigin = {};
    let db: IDBDatabase | null = null;
    let dbref = inspected?.keys.length ? Number(inspected.keys.at(-1)) + 1 : 0;
    let dbsize = inspected?.rows.length ?? 0;
    let storeTimeoutId: ReturnType<typeof setTimeout> | null = null;
    let lost = false;
    let closed: Promise<void> | null = null;
    let openingPhase = true;
    let hasUnsaved = flag === 1 || early;
    /** Monotonic counter for `mark` and local edits so a stale async `mark(false)` never wins. */
    let markGen = 0;
    /** Why the copy lacks something of the board: what is stored after it may not be readable. */
    let failure: unknown = null;
    /** The rows of `updates` written here since the copy was last read: the board has them. */
    const own = new Set<IDBValidKey>();
    /** Pending lazy DB creation when the board opened with no existing copy. */
    let openingDb: Promise<IDBDatabase | null> | null = null;
    /** In-flight non-creating probes started by `mark(false)` on a fresh board. */
    const pendingProbes = new Set<Promise<void>>();
    let pendingWrite = false;
    let pendingEdit = false;
    let pendingMark: boolean | undefined;
    let closeSnapshot: Uint8Array | null = null;
    /** True when `close()` started before any drop/refusal, so pending pre-close edits flush. */
    let flushOnClose = false;

    /** Adds a row. Undone with its transaction (a full disk): another tab may get its key then. */
    const addRow = (tx: IDBTransaction, update: Uint8Array) => {
      let key: IDBValidKey | undefined;
      const added = tx.objectStore('updates').add(update);
      added.onsuccess = () => {
        key = added.result;
        own.add(key);
      };
      tx.addEventListener('abort', () => {
        if (key !== undefined) own.delete(key);
      });
    };

    /** How often edits another tab had left in the copy came into the board. */
    let brought = 0;

    /**
     * Brings into the board what other tabs stored since the copy was last read, then goes on.
     * What still waits for something, or was written by a newer build, stays there unread, and
     * nothing goes on. Mutates `dbref` and `own` only once the transaction commits.
     */
    const catchUp = (tx: IDBTransaction, next: (nextRef: number) => void) => {
      const updates = tx.objectStore('updates');
      const unread = IDBKeyRange.lowerBound(dbref);
      const keys = updates.getAllKeys(unread);
      const stored = updates.getAll(unread);
      stored.onsuccess = () => {
        const others: Uint8Array[] = stored.result.filter((_, i) => !own.has(keys.result[i] ?? 0));
        const rest = others.length > 0 && Y.mergeUpdates(others);
        if (rest && !Y.snapshotContainsUpdate(Y.snapshot(doc), rest)) {
          if (lost || closed) return;
          // Read apart first, as when the copy opens.
          const scratch = new Y.Doc();
          Y.applyUpdate(scratch, Y.encodeStateAsUpdate(doc));
          Y.applyUpdate(scratch, rest);
          const whole = !scratch.store.pendingStructs && !scratch.store.pendingDs;
          const readable = getSchemaVersion(scratch) <= CURRENT_SCHEMA_VERSION;
          scratch.destroy();
          if (!whole || !readable) return;
          brought++;
          Y.applyUpdate(doc, rest, copyOrigin);
        }
        const last = keys.result.at(-1);
        const nextRef = last !== undefined ? Number(last) + 1 : dbref;
        const fromStart = dbref === 0;
        const seenRows = keys.result.length;
        tx.addEventListener('complete', () => {
          if (fromStart && seenRows > dbsize) dbsize = seenRows;
          if (nextRef > dbref) dbref = nextRef;
          for (const key of own) if (Number(key) < nextRef) own.delete(key);
        });
        next(nextRef);
      };
    };

    /** Replaces what was read of the copy with the board as it is, as y-indexeddb does. */
    const trim = () => {
      storeTimeoutId = null;
      if (!db || lost || closed) return;
      try {
        const tx = db.transaction('updates', 'readwrite');
        const before = dbsize;
        // Not a loss: the rows it would replace stay.
        tx.addEventListener('abort', (event) => event.stopPropagation());
        catchUp(tx, (nextRef) => {
          tx.objectStore('updates').delete(IDBKeyRange.upperBound(nextRef, true));
          addRow(tx, Y.encodeStateAsUpdate(doc));
          tx.addEventListener('complete', () => {
            dbsize = Math.max(1, dbsize - before + 1);
          });
        });
      } catch {
        // The database closed under it: `versionchange` lets the copy go.
      }
    };

    const scheduleTrim = () => {
      if (storeTimeoutId !== null) clearTimeout(storeTimeoutId);
      storeTimeoutId = setTimeout(trim, STORE_TIMEOUT_MS);
    };

    const runMark = (
      target: IDBDatabase,
      unsaved: boolean,
      onComplete?: () => void,
    ): IDBTransaction | null => {
      try {
        const tx = target.transaction(['updates', 'custom'], 'readwrite');
        const custom = tx.objectStore('custom');
        const was = brought;
        if (unsaved) {
          custom.put(1, 'unsaved');
          if (onComplete) tx.addEventListener('complete', onComplete);
        } else {
          // Not a loss: a copy still flagged has all it had.
          tx.addEventListener('abort', (event) => event.stopPropagation());
          catchUp(tx, () => {
            // Not if the copy held something to send, or the board waits for what it lacks.
            if (brought === was && !doc.store.pendingStructs && !doc.store.pendingDs)
              custom.put(0, 'unsaved');
            // Registered after catchUp's own complete listener so `dbsize` is updated first.
            if (onComplete) tx.addEventListener('complete', onComplete);
          });
        }
        return tx;
      } catch {
        // The database closed under it: `versionchange` lets the copy go.
        return null;
      }
    };

    const onDestroy = () => {
      void letGo();
    };

    const letGo = async () => {
      if (storeTimeoutId !== null) {
        clearTimeout(storeTimeoutId);
        storeTimeoutId = null;
      }
      doc.off('update', store);
      doc.off('destroy', onDestroy);
      if (openingDb) await openingDb.catch(() => {});
      if (pendingProbes.size > 0) await Promise.all([...pendingProbes]);
      db?.close();
      db = null;
      inspectedDb?.close();
      inspectedDb = null;
    };

    const attachDb = (opened: IDBDatabase) => {
      db = opened;
      inspectedDb = null;
      opened.addEventListener('versionchange', () => {
        // Deleted elsewhere: close synchronously so deleteDatabase never waits on pending work.
        lost = true;
        opened.close();
        db = null;
        void letGo().finally(release);
        onLost();
      });
      // Every transaction of this copy that fails says so here.
      opened.addEventListener('abort', ({ target }) => {
        failure = (target as IDBTransaction).error ?? new Error('Not stored.');
        if (!held) edits.stored?.(failure);
      });
    };

    /** Lazily opens/creates the DB when a fresh board receives its first update or `mark(true)`. */
    const ensureDb = () => {
      if (
        db ||
        openingDb ||
        lost ||
        isSignedOut(name) ||
        edits.refused?.() ||
        deletions.get(name) !== deleted
      )
        return;
      openingDb = openCopyDb(name)
        .then(async ({ db: opened, created, lost: dbLost }) => {
          if (
            dbLost() ||
            lost ||
            isSignedOut(name) ||
            (!flushOnClose && (edits.refused?.() || deletions.get(name) !== deleted))
          ) {
            opened.close();
            if (
              dbLost() &&
              !lost &&
              !isSignedOut(name) &&
              !edits.refused?.() &&
              deletions.get(name) === deleted
            ) {
              pendingWrite = false;
              pendingEdit = false;
              pendingMark = undefined;
              closeSnapshot = null;
              lost = true;
              if (!closed) {
                void letGo().finally(release);
                onLost();
              }
            }
            return null;
          }
          attachDb(opened);
          const wantWrite = pendingWrite;
          const wantEdit = pendingEdit;
          const wantMark = pendingMark;
          const snap = closeSnapshot;
          pendingWrite = false;
          pendingEdit = false;
          pendingMark = undefined;
          closeSnapshot = null;
          const pendingTxs: Promise<void>[] = [];
          if (wantWrite) {
            try {
              const tx = opened.transaction(['updates', 'custom'], 'readwrite');
              if (wantEdit) tx.objectStore('custom').put(1, 'unsaved');
              const bytes =
                snap ?? (doc.store.clients.size > 0 ? Y.encodeStateAsUpdate(doc) : null);
              if (bytes && hasContent(bytes)) {
                addRow(tx, bytes);
                ++dbsize;
                tx.addEventListener('abort', () => {
                  dbsize = Math.max(0, dbsize - 1);
                });
              }
              pendingTxs.push(
                new Promise<void>((resolve) => {
                  tx.addEventListener('complete', () => {
                    if (wantEdit) failure = null;
                    if (!failure || held) edits.stored?.(null);
                    resolve();
                  });
                  tx.addEventListener('abort', () => resolve());
                }),
              );
            } catch (err) {
              failure = err;
              if (wantEdit || !held) edits.stored?.(err);
            }
          }
          if (wantMark !== undefined) {
            const markTx = runMark(opened, wantMark);
            if (markTx)
              pendingTxs.push(
                new Promise<void>((resolve) => {
                  markTx.addEventListener('complete', () => resolve());
                  markTx.addEventListener('abort', () => resolve());
                }),
              );
          }
          // Another tab created the DB before us: catch up and compact after the debounce window.
          if (!created && !closed) scheduleTrim();
          if (closed && pendingTxs.length > 0) await Promise.all(pendingTxs);
          return opened;
        })
        .catch((err) => {
          failure = err;
          if (pendingEdit || !held) edits.stored?.(err);
          pendingWrite = false;
          pendingEdit = false;
          pendingMark = undefined;
          closeSnapshot = null;
          return null;
        })
        .finally(() => {
          openingDb = null;
        });
    };

    const store = (update: Uint8Array, origin: unknown) => {
      if (lost || closed || origin === copyOrigin) return;
      const edit = edits.is(origin);
      if (edit) {
        held = false;
        hasUnsaved = true;
        markGen++;
        if (pendingMark === false) pendingMark = undefined;
      }
      if (!db) {
        pendingWrite = true;
        pendingEdit ||= edit;
        if (!openingPhase) ensureDb();
        return;
      }
      // After a failure an edit brings the whole board, what was not stored included. Not on a full
      // disk: the copy is opened again for that, less and less often.
      const whole = edit && !!failure && !isFull(failure);
      if (edit && failure && !whole) edits.stored?.(failure);
      try {
        const tx = db.transaction(['updates', 'custom'], 'readwrite');
        if (edit) tx.objectStore('custom').put(1, 'unsaved');
        addRow(tx, whole ? Y.encodeStateAsUpdate(doc) : update);
        ++dbsize;
        tx.addEventListener('abort', () => {
          dbsize = Math.max(0, dbsize - 1);
        });
        if (whole)
          tx.addEventListener('complete', () => {
            failure = null;
            edits.stored?.(null);
          });
        if (dbsize < PREFERRED_TRIM_SIZE) return;
        scheduleTrim();
      } catch (err) {
        // The database closed under it: `versionchange` lets the copy go.
        if (edit) edits.stored?.(err);
      }
    };

    doc.on('update', store);
    doc.on('destroy', onDestroy);
    stop = letGo;

    let initialDb: IDBDatabase | null = null;
    if (inspected) {
      if (inspected.lost()) throw new Error('Deleted while it opened.');
      attachDb(inspected.db);
      initialDb = inspected.db;
    } else if (early || initialUpdate !== null) {
      const { db: opened, lost: dbLost } = await openCopyDb(name);
      if (
        dbLost() ||
        lost ||
        edits.refused?.() ||
        isSignedOut(name) ||
        deletions.get(name) !== deleted
      ) {
        opened.close();
        throw new Error('Deleted while it opened.');
      }
      attachDb(opened);
      initialDb = opened;
    }

    if (initialDb) {
      const toWrite =
        pendingWrite && doc.store.clients.size > 0 ? Y.encodeStateAsUpdate(doc) : initialUpdate;
      const missedEdit = pendingEdit;
      pendingWrite = false;
      pendingEdit = false;
      if (toWrite !== null || missedEdit) {
        await new Promise<void>((resolve) => {
          try {
            const tx = initialDb.transaction(
              missedEdit ? ['updates', 'custom'] : 'updates',
              'readwrite',
            );
            if (missedEdit) tx.objectStore('custom').put(1, 'unsaved');
            if (toWrite !== null && hasContent(toWrite)) {
              addRow(tx, toWrite);
              ++dbsize;
              tx.addEventListener('abort', () => {
                dbsize = Math.max(0, dbsize - 1);
              });
            }
            tx.addEventListener('complete', () => {
              if (!failure || held) edits.stored?.(null);
              resolve();
            });
            tx.addEventListener('abort', () => {
              if (held) edits.stored?.(null);
              resolve();
            });
          } catch (err) {
            failure = err;
            edits.stored?.(held ? null : err);
            resolve();
          }
        });
      } else if (!failure || held) {
        edits.stored?.(null);
      }
    } else if (!failure || held) {
      edits.stored?.(null);
    }

    if (lost) throw new Error('Deleted while it opened.');
    goesOn();
    openingPhase = false;
    if (!db && (pendingWrite || pendingEdit)) ensureDb();

    // Compact only when actually needed: a migration ran or multiple rows accumulated.
    if (db && (migrated || dbsize > 2)) scheduleTrim();

    return {
      tooNew: false,
      // Getter so an edit stored in the microtask between returning and the caller adopting the
      // handle still reports unsaved and gets cleared if the server confirmed it in the same turn.
      get unsaved() {
        return hasUnsaved;
      },
      mark: (unsaved) => {
        if (lost || closed) return;
        const gen = ++markGen;
        // Opened at once, both ways: the last call is the last written.
        if (db) {
          runMark(db, unsaved);
          return;
        }
        if (unsaved || openingDb) {
          pendingMark = unsaved;
          ensureDb();
          return;
        }
        // No local copy opened here yet, and clearing `unsaved`: check without creating a DB
        // whether another tab created one since we probed.
        const probe = openExistingCopyDb(name)
          .then((existing) => {
            if (!existing) return;
            if (
              existing.lost() ||
              gen !== markGen ||
              lost ||
              closed ||
              db ||
              openingDb ||
              isSignedOut(name) ||
              edits.refused?.() ||
              deletions.get(name) !== deleted
            ) {
              existing.db.close();
              return;
            }
            attachDb(existing.db);
            runMark(existing.db, false, () => {
              if (dbsize > 2 && !lost && !closed) scheduleTrim();
            });
          })
          .catch(() => {})
          .finally(() => {
            pendingProbes.delete(probe);
          });
        pendingProbes.add(probe);
      },
      close: () => {
        if (!closed) {
          if (
            openingDb &&
            !lost &&
            !isSignedOut(name) &&
            !edits.refused?.() &&
            deletions.get(name) === deleted
          )
            flushOnClose = true;
          if (pendingWrite && doc.store.clients.size > 0)
            closeSnapshot = Y.encodeStateAsUpdate(doc);
          closed = letGo()
            .catch(() => {})
            .finally(release);
        }
        return closed;
      },
    };
  } catch (err) {
    await stop?.().catch(() => {});
    inspectedDb?.close();
    release();
    throw err;
  }
}

/** Whether a copy, read with `unsavedCopy`, has all of a board. */
export function hasAll(copy: Uint8Array | null, board: Uint8Array): boolean {
  if (!copy) return false;
  const doc = new Y.Doc();
  Y.applyUpdate(doc, copy);
  const all = Y.snapshotContainsUpdate(Y.snapshot(doc), board);
  doc.destroy();
  return all;
}

/**
 * What the copy of a board holds as stored, when that has edits the server has not confirmed: also
 * those the board never read (still opening, of a newer build, left there by another tab).
 */
export async function unsavedCopy(name: string): Promise<Uint8Array | null> {
  let flag: IDBRequest<unknown> | undefined;
  const rows = await inCopy<Uint8Array[]>(name, 'readonly', (custom, updates) => {
    flag = custom.get('unsaved');
    return updates.getAll();
  });
  if (flag?.result !== 1 || !rows?.length) return null;
  const merged = Y.mergeUpdates(rows);
  // `y-indexeddb` writes an empty `[0, 0]` update on open: flagged before edits are stored,
  // it still holds nothing to set aside.
  return merged.length > 2 || merged.some(Boolean) ? merged : null;
}

/**
 * Sets aside edits the server will not take (#791): refused at the board's size limit, or the
 * board was lost (no access, in the trash). The board then reopens from what the server
 * confirmed, and they stay on the device to restore (`keptUpdate`, #898) or download
 * (`downloadKept`) instead of being lost.
 * One copy per board: what is set aside later is merged into it, so nothing earlier is lost.
 * Rejects when it could not be stored (a full disk): the caller then keeps the board's copy.
 */
export async function keepAside(
  userId: string,
  boardId: string,
  edits: Y.Doc | Uint8Array,
): Promise<void> {
  if (noIndexedDB()) throw new Error('No IndexedDB here.');
  const update = edits instanceof Y.Doc ? Y.encodeStateAsUpdate(edits) : edits;
  const name = keptName(userId, boardId);
  // Not deleted by a sweep before it is flagged, nor by an earlier discard.
  const release = await holdShared(name);
  try {
    while (deleting.has(name)) await deleting.get(name);
    if (isSignedOut(name)) throw new Error('Signed out.');
    const deleted = deletions.get(name);
    const store = (custom: IDBObjectStore, updates: IDBObjectStore) => {
      updates.add(update);
      return custom.put(1, 'unsaved');
    };
    await inCopy(name, 'readwrite', store, true);
    // Discarded meanwhile: that was about what was there before.
    if (deletions.get(name) !== deleted) await keepAside(userId, boardId, update);
  } finally {
    release();
  }
}

const base64 = (bytes: Uint8Array) => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};

/** The edits set aside for a board, read into a document of their own. */
async function readKept(userId: string, boardId: string): Promise<Y.Doc> {
  const doc = new Y.Doc();
  const rows = await inCopy(keptName(userId, boardId), 'readonly', (_, all) => all.getAll());
  for (const row of rows ?? []) Y.applyUpdate(doc, row);
  return doc;
}

/** Why edits set aside could not go back into their board (#898). */
export class RestoreError extends Error {
  constructor(
    readonly reason:
      | 'refused'
      | 'notWritable'
      | 'tooNew'
      | 'invalid'
      | 'otherBoard'
      | 'tooBig'
      | 'conflict',
    /** With `conflict`: what merging them would lose or overwrite. */
    readonly conflict?: RestoreConflict,
  ) {
    super(`Edits not restored: ${reason}`);
  }
}

/**
 * Edits set aside, checked apart first as an opened copy is (#898): one of a newer schema than
 * this build reads is refused, and so is one that is not whole (structs missing what they build
 * on). An older one is returned as it is: `restoreConflict` says it cannot be merged as such.
 */
export function restorableUpdate(update: Uint8Array): Uint8Array {
  const scratch = new Y.Doc();
  try {
    try {
      Y.applyUpdate(scratch, update);
    } catch {
      throw new RestoreError('invalid');
    }
    if (scratch.store.pendingStructs || scratch.store.pendingDs) throw new RestoreError('invalid');
    if (getSchemaVersion(scratch) > CURRENT_SCHEMA_VERSION) throw new RestoreError('tooNew');
    return update;
  } finally {
    scratch.destroy();
  }
}

/** What merging edits set aside would do to the board as it is now (#898). */
export interface RestoreConflict {
  /** Cards the edits change that were deleted on the board since. */
  deleted: string[];
  /** Cards whose edits would lose to edits made on the board since, or overwrite them. */
  changed: string[];
  /** Board settings (`meta` keys) in the same case. */
  settings: string[];
  /**
   * Set aside under an older schema than the board's: merging them would also merge the
   * migration this device made, whose writes can overwrite newer ones on the board.
   */
  older: boolean;
  /** Every card the edits change, which `restoreAsNew` copies. */
  cards: string[];
}

/** Where an item of a board lives: its card and the card's field, or a root's key. */
function placeOf(item: Y.Item): { card?: string; key: string | null } {
  let field: Y.Item | null = null;
  let at: Y.Item = item;
  for (;;) {
    const parent = at.parent as Y.AbstractType<unknown>;
    if (!parent._item) {
      if (Y.findRootTypeKey(parent) === 'elements')
        return { card: at.parentSub ?? undefined, key: field?.parentSub ?? null };
      return { key: at.parentSub };
    }
    field = at;
    at = parent._item;
  }
}

/**
 * Calls `each` with the parts of the structs in `[clock, clock + length)` of a client: items, or
 * GC where content went with a deleted parent (merged into a card deleted and collected, it is).
 */
function eachPart(
  doc: Y.Doc,
  client: number,
  clock: number,
  length: number,
  each: (struct: Y.Item | Y.GC) => void,
) {
  const end = clock + length;
  let at = clock;
  while (at < end) {
    const struct = Y.getItem(doc.store, Y.createID(client, at)) as Y.Item | Y.GC;
    each(struct);
    at = struct.id.clock + struct.length;
  }
}

/** Gone from the document: deleted, or collected as GC. */
const gone = (struct: Y.Item | Y.GC) => !(struct instanceof Y.Item) || struct.deleted;

/** Whether two values of a board read the same, whatever the order of their keys. */
const same = (a: unknown, b: unknown) => {
  const plain = (v: unknown): unknown => {
    const value = v instanceof Y.AbstractType ? v.toJSON() : v;
    if (Array.isArray(value)) return value.map(plain);
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((k) => [k, plain((value as Record<string, unknown>)[k])]),
      );
    return value;
  };
  return JSON.stringify(plain(a)) === JSON.stringify(plain(b));
};

/** The value at a place of a board, as `same` compares it. */
function valueAt(doc: Y.Doc, place: { card?: string; key: string | null }): unknown {
  const { meta, elements } = roots(doc);
  if (place.card === undefined) return place.key === null ? undefined : meta.get(place.key);
  const card = elements.get(place.card);
  return place.key === null ? card : card?.get(place.key);
}

/**
 * What merging edits set aside (`update`, from `restorableUpdate`) into `board` would lose or
 * overwrite, or null when it would keep every one of them and every newer edit of the board.
 * The part the board lacks is merged into a clone: an edit lost is one of its items that ends up
 * deleted there (its card deleted since, or a field written since that wins over it), an edit
 * overwritten is one of the board's items the kept copy never saw that the merge deletes. Only
 * where the value differs: two writes of the same value lose nothing.
 */
export function restoreConflict(board: Y.Doc, update: Uint8Array): RestoreConflict | null {
  const kept = new Y.Doc({ gc: false });
  const clone = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(kept, update);
    const missing = Y.diffUpdate(update, Y.encodeStateVector(board));
    const seen = Y.decodeStateVector(Y.encodeStateVector(kept));
    Y.applyUpdate(clone, Y.encodeStateAsUpdate(board));
    // The board's items the kept copy never saw, alive before the merge.
    const newer: { client: number; clock: number; length: number }[] = [];
    for (const [client, structs] of clone.store.clients) {
      const from = seen.get(client) ?? 0;
      for (const struct of structs)
        if (struct instanceof Y.Item && !struct.deleted && struct.id.clock + struct.length > from)
          newer.push({ client, clock: struct.id.clock, length: struct.length });
    }
    Y.applyUpdate(clone, missing);
    if (clone.store.pendingStructs) throw new RestoreError('invalid');
    const deleted = new Set<string>();
    const changed = new Set<string>();
    const settings = new Set<string>();
    const cards = new Set<string>();
    const note = (place: { card?: string; key: string | null }) => {
      if (place.card === undefined) {
        if (place.key !== null) settings.add(place.key);
      } else if (!roots(clone).elements.has(place.card) && roots(kept).elements.has(place.card))
        deleted.add(place.card);
      // Also a card deleted while set aside that someone edited since: the deletion drops it.
      else changed.add(place.card);
    };
    for (const struct of Y.decodeUpdate(missing).structs) {
      if (!(struct instanceof Y.Item)) continue;
      const { client, clock } = struct.id;
      eachPart(kept, client, clock, struct.length, (item) => {
        // Typed, then deleted again while set aside: nothing to keep.
        if (!(item instanceof Y.Item) || item.deleted) return;
        const place = placeOf(item);
        if (place.card !== undefined && roots(kept).elements.has(place.card)) cards.add(place.card);
        eachPart(clone, client, item.id.clock, item.length, (merged) => {
          if (gone(merged) && !same(valueAt(clone, place), valueAt(kept, place))) note(place);
        });
      });
    }
    for (const { client, clock, length } of newer)
      eachPart(clone, client, clock, length, (item) => {
        if (!(item instanceof Y.Item) || !item.deleted) return;
        const place = placeOf(item);
        if (!same(valueAt(clone, place), valueAt(board, place))) note(place);
      });
    const version = getSchemaVersion(kept);
    const older = version > 0 && version < getSchemaVersion(board);
    if (!older && !deleted.size && !changed.size && !settings.size) return null;
    for (const id of deleted) changed.delete(id);
    return {
      deleted: [...deleted],
      changed: [...changed],
      settings: [...settings],
      older,
      cards: [...cards],
    };
  } finally {
    kept.destroy();
    clone.destroy();
  }
}

/**
 * Restores edits set aside as new cards (#898): a copy of every card they change (`cards` of
 * `restoreConflict`), as the kept copy has it, with new ids and at its place, while the board's
 * own cards stay as they are. Nothing is merged, so nothing on the board is overwritten; one of
 * an older schema is migrated apart first. Returns the ids of the new cards.
 */
export function restoreAsNew(
  board: Y.Doc,
  update: Uint8Array,
  cards: string[],
  opts: { boardId: string; userId: string | null },
): string[] {
  const kept = new Y.Doc();
  try {
    Y.applyUpdate(kept, update);
    const version = getSchemaVersion(kept);
    if (version > 0 && version < CURRENT_SCHEMA_VERSION) migrateBoardDoc(kept, opts.boardId);
    const ids = cards.filter((id) => roots(kept).elements.has(id));
    if (!ids.length) return [];
    const data = copyElements(kept, ids);
    const free = data.elements.filter((e) => e.parent === null);
    // Beside a card still on the board, as Duplicate puts a copy, rather than hiding it.
    const shift = ids.some((id) => roots(board).elements.has(id)) ? 24 : 0;
    const at = {
      x: (free.length ? Math.min(...free.map((e) => e.x)) : 0) + shift,
      y: (free.length ? Math.min(...free.map((e) => e.y)) : 0) + shift,
    };
    try {
      return pasteElements(board, data, at, { userId: opts.userId }).ids;
    } catch (err) {
      if (err instanceof PasteRefusedError) throw new RestoreError('invalid');
      throw err;
    }
  } finally {
    kept.destroy();
  }
}

/** The edits set aside on this device for a board, ready to merge into it (#898). */
export async function keptUpdate(userId: string, boardId: string): Promise<Uint8Array> {
  const doc = await readKept(userId, boardId);
  const update = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return restorableUpdate(update);
}

/**
 * The largest set of edits a file may bring back (#898): the server's default limit of a
 * board's state (BOARD_MAX_STATE_BYTES). shortcut: an instance with a higher limit cannot
 * restore a larger file this way (`keptFile` says so); the copy on the device still can be.
 */
export const KEPT_FILE_MAX_BYTES = 64 * 1024 * 1024;

/** The size a file `keptFile` made may have: the update in base64, and the board readable. */
export const keptFileMaxSize = () => KEPT_FILE_MAX_BYTES * 3;

const fromBase64 = (text: string): Uint8Array => {
  const native = (Uint8Array as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
  if (native) return native(text);
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

/** The bytes a base64 text decodes to, without its padding. */
const base64Size = (text: string) =>
  (text.length / 4) * 3 - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0);

/**
 * The edits in a file `keptFile` made, ready to merge into the board (#898). The file comes from
 * the person's disk: anything but such a file of this board, within the size limit, is refused.
 */
export function keptFileUpdate(text: string, boardId: string): Uint8Array {
  if (text.length > keptFileMaxSize()) throw new RestoreError('tooBig');
  let file: { format?: unknown; version?: unknown; boardId?: unknown; update?: unknown };
  try {
    file = JSON.parse(text);
  } catch {
    throw new RestoreError('invalid');
  }
  if (file?.format !== 'inkadra-kept-changes' || typeof file.update !== 'string')
    throw new RestoreError('invalid');
  if (typeof file.version !== 'number' || file.version > 1) throw new RestoreError('tooNew');
  if (file.boardId !== boardId) throw new RestoreError('otherBoard');
  if (base64Size(file.update) > KEPT_FILE_MAX_BYTES) throw new RestoreError('tooBig');
  let bytes: Uint8Array;
  try {
    bytes = fromBase64(file.update);
  } catch {
    throw new RestoreError('invalid');
  }
  return restorableUpdate(bytes);
}

/**
 * The edits set aside for a board, as a JSON file: the board as this device had it (`content`,
 * readable) and the same document as a Yjs update (`update`, base64), which restores it exactly.
 * `restorable`: within the limits `keptFileUpdate` reads; a larger one can only be consulted.
 * `unstored`: edits the device had no room for, instead of the ones set aside on it.
 */
export async function keptFile(
  userId: string,
  boardId: string,
  unstored?: Uint8Array,
): Promise<{ blob: Blob; name: string; restorable: boolean }> {
  const doc = unstored ? new Y.Doc() : await readKept(userId, boardId);
  if (unstored) Y.applyUpdate(doc, unstored);
  const { meta, elements } = roots(doc);
  const update = Y.encodeStateAsUpdate(doc);
  const file = {
    format: 'inkadra-kept-changes',
    version: 1,
    boardId,
    schemaVersion: getSchemaVersion(doc),
    content: { meta: meta.toJSON(), elements: elements.toJSON() },
    update: base64(update),
  };
  doc.destroy();
  const json = (indent?: number) =>
    new Blob([JSON.stringify(file, null, indent)], { type: 'application/json' });
  let blob = json(2);
  // Long drawings, a number per line: the indentation alone can take it over the limit.
  if (blob.size > keptFileMaxSize()) blob = json();
  return {
    blob,
    name: `inkadra-kept-changes-${boardId}.json`,
    restorable: update.length <= KEPT_FILE_MAX_BYTES && blob.size <= keptFileMaxSize(),
  };
}

/**
 * Downloads the edits set aside for a board (`keptFile`, saved with the export's own download).
 * They stay on the device: the browser never says whether the file was saved, or the person
 * cancelled it. Returns whether the file can be restored from.
 */
export async function downloadKept(
  userId: string,
  boardId: string,
  unstored?: Uint8Array,
): Promise<boolean> {
  // Discarded or restored in another tab: an empty file would pass for the changes.
  if (!unstored && !(await hasKept(userId, boardId)))
    throw new Error('Nothing set aside for this board.');
  const { blob, name, restorable } = await keptFile(userId, boardId, unstored);
  downloadBlob(blob, name);
  return restorable;
}
