import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
  MessageType,
  type onMessageParameters,
  type onUnsyncedChangesParameters,
} from '@hocuspocus/provider';
import {
  boardDocName,
  CURRENT_SCHEMA_VERSION,
  getSchemaVersion,
  readBoardNotice,
  roots,
} from '@inkadra/doc-schema';
import { COLLAB_PATH } from '@inkadra/shared/constants';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as Y from 'yjs';
import { api, RequestError } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { setBusy, setUnsaved } from '../pwa/busy.ts';
import { refetchAsset } from './assets.ts';
import {
  discardKept,
  downloadKept,
  dropLocalBoard,
  hasAll,
  hasKept,
  isBlocked,
  isFull,
  isSignedOut,
  keepAside,
  keptUpdate,
  LOCAL_ORIGIN,
  type LocalBoard,
  localBoardName,
  openLocalBoard,
  RestoreError,
  restoreAsNew,
  restoreConflict,
  sweepLocalBoards,
  unkept,
  unsavedCopy,
  unstoredHere,
  within,
} from './local-boards.ts';
import { BoardStore } from './store.ts';
import { flushCancels } from './uploads.ts';

/**
 * `denied`: no access to this board (refused, or removed while open). `signedOut`: the
 * session or token ended while the board was open.
 */
export type ConnectionStatus = 'connecting' | 'synced' | 'offline' | 'denied' | 'signedOut';

/**
 * Reasons the collab server gives when it closes or refuses a board (decision 0011). `Forbidden`
 * is an explicit loss of access (removed, an expired grant, or the board is in the trash and may
 * come back): the only refusal that deletes the board's copy on this device (#791), with the
 * edits it holds set aside first. A refusal without a reason of its own may be a passing
 * failure, so the copy stays.
 */
const CLOSE_REASONS: Record<string, ConnectionStatus> = {
  Unauthorized: 'signedOut',
  Forbidden: 'denied',
};

/**
 * Hocuspocus closes a document, not the socket, with this reason when handling an update failed:
 * the server refused it (a check on the update), or failed for a moment. The document signs in
 * and syncs again on its own; refused that often within the window, the unconfirmed edits are set
 * aside and the board is reopened from what the server has, as for a board at its size limit.
 * A document close with a reason of no status of its own is handled the same way.
 */
export const RESET_REASON = 'Reset Connection';
export const RESET_LIMIT = 3;
export const RESET_WINDOW_MS = 60_000;
/** The wait before the nth retry of a reset document: n times this, up to twice that (`spread`). */
export const RESET_BACKOFF_MS = 250;
/**
 * After RESET_LIMIT resets without our edits, or a sign-in refused for a passing reason, how long
 * the board waits offline to try again: this, up to twice this (`spread`).
 */
export const RESET_PAUSE_MS = 30_000;
/** How long that wait lasts at least before the network or the tab coming back cuts it short. */
export const RESET_RESUME_MS = 5_000;
/** A wait between `ms` and twice it: boards on a shared socket do not all try again at once. */
const spread = (ms: number) => ms * (1 + Math.random());
/** How long after the device had no room for the edits they are stored again: twice as long each time. */
export const STORE_RETRY_MS = 15_000;
export const STORE_RETRY_MAX_MS = 120_000;
/** Runs `again` after a wait, once per `arm`; `reset` goes back to the shortest wait. */
function backoff(again: () => void) {
  let wait = STORE_RETRY_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const arm = () => {
    timer ??= setTimeout(() => {
      timer = undefined;
      if (document.visibilityState === 'hidden') return arm();
      wait = Math.min(2 * wait, STORE_RETRY_MAX_MS);
      again();
    }, wait);
  };
  const reset = () => {
    if (wait === STORE_RETRY_MS) return;
    wait = STORE_RETRY_MS;
    if (timer === undefined) return;
    stop();
    arm();
  };
  return { arm, stop, reset };
}
/** `messageYjsSyncStep2` of y-protocols: the server's answer to a sign-in's sync step 1. */
const SYNC_STEP_2 = 1;

export interface BoardConnection {
  store: BoardStore;
  provider: HocuspocusProvider;
  status: ConnectionStatus;
  readOnly: boolean;
  schemaTooNew?: boolean;
  sizeLimited?: boolean;
  /** Edits of this board the server would not take are set aside on this device (#791). */
  kept?: KeptChanges | null;
  /** The edits were set aside because the server refused them again and again. */
  updateRefused?: boolean;
  /**
   * Edits made here are neither on the server nor on this device: said from when the board is
   * offline until one of them has them. The same `download` for as long as it lasts.
   */
  unstored?: UnstoredEdits | null;
  /** The board was deleted or moved to the trash while open (#951); `status` is `denied`. */
  gone?: 'deleted' | 'trash' | null;
  /** Signing in again after the server reset the document (`RESET_REASON`), until synced. */
  retrying?: boolean;
  /** When the server last changed our access while the board was open. */
  accessChangedAt: number | null;
  /** Save progress, kept out of this object so an edit does not re-render the board. */
  saves: SaveStore;
  /**
   * Merges edits set aside (#898) into the board (`restorableUpdate`): resolves once the server
   * has confirmed them, rejects with a `RestoreError` when it cannot take them, and with
   * `conflict` (nothing merged) when merging would lose some or overwrite newer edits
   * (`restoreConflict`). With `asNew`, those cards are copied in as new ones (`restoreAsNew`).
   */
  merge?: (update: Uint8Array, asNew?: string[]) => Promise<void>;
}

/**
 * Edits set aside on this device for a board (#791): the person restores them into the board
 * (#898), downloads or discards them.
 */
export interface KeptChanges {
  /**
   * Deletes them once the server confirmed them; refused, or in conflict with the board, they
   * stay (`RestoreError`). With `asNew`, the cards `conflict.cards` names come back as new ones.
   */
  restore(asNew?: string[]): Promise<void>;
  /** They stay on the device. Resolves to whether the file can be restored from. */
  download(): Promise<boolean>;
  discard(): Promise<void>;
}

/** Edits only this tab has: the device could not store them. */
export interface UnstoredEdits {
  /**
   * It has no room left, the browser does not allow it, or anything else; null while the copy is
   * still opening, which may store them.
   */
  why: 'full' | 'blocked' | 'failed' | null;
  /** Reads nothing from the device. Resolves to whether the file can be restored from. */
  download(): Promise<boolean>;
}

export function collabUrl(): string {
  const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
  // `reasons=1`: refusals say `Forbidden` or `Unauthorized` when they are (#791).
  return `${scheme}://${window.location.host}${COLLAB_PATH}?schemaVersion=${CURRENT_SCHEMA_VERSION}&reasons=1`;
}

export interface SaveState {
  /** The provider's count of changes the server has not confirmed. */
  pending: number;
  /** When the server last confirmed a change made here; null until it does. */
  savedAt: number | null;
}

export interface SaveStore {
  get: () => SaveState;
  subscribe: (listener: () => void) => () => void;
  set: (next: SaveState) => void;
}

/** A tiny external store for `useSyncExternalStore`; it only notifies when a value changes. */
export function createSaveStore(): SaveStore {
  let state: SaveState = { pending: 0, savedAt: null };
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set: (next) => {
      if (next.pending === state.pending && next.savedAt === state.savedAt) return;
      state = next;
      for (const l of listeners) l();
    },
  };
}

/**
 * Follows what the server has confirmed of the changes made in this tab. The provider's
 * unsynced count is not enough on its own: every handshake (first connection, reconnection,
 * forced sync) sets it to one and the server's reply brings it back to zero, edits or not. So
 * a return to zero is a save only when this tab changed the document since the last save;
 * edits made offline count, because the reconnection handshake is what sends them.
 */
export function watchSaves(
  provider: HocuspocusProvider,
  onChange: (state: SaveState) => void,
  now: () => number = Date.now,
): () => void {
  const doc = provider.document;
  let edited = false;
  let savedAt: number | null = null;
  // The provider sends every update it did not apply itself from the server: those are ours.
  const onUpdate = (_update: Uint8Array, origin: unknown) => {
    if (origin !== provider) edited = true;
  };
  const onUnsynced = ({ number }: onUnsyncedChangesParameters) => {
    if (number === 0 && edited) {
      edited = false;
      savedAt = now();
    }
    onChange({ pending: number, savedAt });
  };
  doc.on('update', onUpdate);
  provider.on('unsyncedChanges', onUnsynced);
  return () => {
    doc.off('update', onUpdate);
    provider.off('unsyncedChanges', onUnsynced);
  };
}

/**
 * Watch the live document, rather than only guarding saved-version previews. A client that runs
 * the strict card check and declares it (decision 0102) may pass `writers`, the pair the server
 * advertises (`docSchemaVersion`, `minWriterSchema`): it then also writes a document of exactly
 * that newer schema down to its minimum. The web app does not, so it reads any newer document.
 */
export function watchDocumentSchema(
  doc: Y.Doc,
  changed: (tooNew: boolean) => void,
  supported = CURRENT_SCHEMA_VERSION,
  writers?: { schemaVersion: number; minWriterSchema: number },
): () => void {
  const meta = doc.getMap('meta');
  const check = () => {
    const version = getSchemaVersion(doc);
    const allowed = writers?.schemaVersion === version && supported >= writers.minWriterSchema;
    changed(version > supported && !allowed);
  };
  meta.observe(check);
  check();
  return () => meta.unobserve(check);
}

/**
 * Why the collab server refused the board when it gives no reason of its own. A reconnection
 * after sleep or a network loss reaches the server with an expired session, and the server
 * answers that with its generic "permission denied": ask the API which one it is. Signed out
 * (401) is not a lost access, and an unreachable API is an offline board, not a denied one.
 */
export async function refusalStatus(): Promise<ConnectionStatus> {
  try {
    await api.get('/me');
    return 'denied';
  } catch (err) {
    // A server error is not a lost access. Denied or not, a refusal without the collab server's
    // own `Forbidden` (a proxy's 403 here) keeps the board's copy on this device (#791).
    if (err instanceof RequestError)
      return err.status === 401 ? 'signedOut' : err.status >= 500 ? 'offline' : 'denied';
    return 'offline';
  }
}

// Keep reopened boards and their last authenticated role available while this tab is offline.
// Edits the server has not confirmed are also kept on the device (`local-boards.ts`, #791).
// #777: only the last few boards are kept, so a long session does not hold every board it opened.
// A board with edits the server has not confirmed is never dropped.
// Signing out reloads the page (#831), which empties it.
export const CACHED_BOARDS = 8;
export const CACHED_BOARD_BYTES = 32 * 1000 * 1000;
type CachedBoard = { update: Uint8Array; readOnly: boolean; unsaved: boolean };
export const cachedBoards = new Map<string, CachedBoard>();
/** Keeps a closed board as the most recent one, then drops the oldest saved ones past the cap. */
export function cacheBoard(key: string, entry: CachedBoard) {
  cachedBoards.delete(key);
  cachedBoards.set(key, entry);
  let savedBytes = 0;
  for (const item of cachedBoards.values()) {
    if (!item.unsaved) savedBytes += item.update.byteLength;
  }
  for (const [oldKey, old] of cachedBoards) {
    if (oldKey === key) continue;
    if (cachedBoards.size <= CACHED_BOARDS && savedBytes <= CACHED_BOARD_BYTES) break;
    if (!old.unsaved) {
      cachedBoards.delete(oldKey);
      savedBytes -= old.update.byteLength;
    }
  }
}
/**
 * Shared WebSockets for the connections that ask for them (#826): the Production board opens every
 * storyboard of a project, each its own document over the same socket (Hocuspocus multiplexing).
 * A socket closes only after the last provider on it was destroyed and flushed.
 * A socket carries a board at most once: Hocuspocus routes messages by document name, so a second
 * view of the same board (two Production views) gets another socket and its own document.
 * shortcut: Hocuspocus closes a socket with more than 100 documents waiting to sign in
 * (`maxPendingDocuments`), so a socket carries at most SOCKET_DOCS boards and more open another;
 * load storyboards on demand if projects reach hundreds of them.
 * Known limits, kept as they are: an Unauthorized close (an expired session) closes every board on
 * the socket, which all show signed out, as each would on its own socket; and the server reads the
 * session cookie of the request that opened the socket, so a board attached later signs in with
 * that one. Both only matter after the session changed, and signing in again reloads the page
 * (#831), which opens new sockets.
 */
export const SOCKET_DOCS = 50;
const sharedSockets: Array<{ socket: HocuspocusProviderWebsocket; names: Set<string> }> = [];
export function acquireSharedSocket(name: string): HocuspocusProviderWebsocket {
  let shared = sharedSockets.find((s) => s.names.size < SOCKET_DOCS && !s.names.has(name));
  if (!shared) {
    shared = { socket: new HocuspocusProviderWebsocket({ url: collabUrl() }), names: new Set() };
    sharedSockets.push(shared);
  }
  shared.names.add(name);
  return shared.socket;
}
export function releaseSharedSocket(socket: HocuspocusProviderWebsocket, name: string) {
  const index = sharedSockets.findIndex((s) => s.socket === socket);
  const shared = sharedSockets[index];
  if (!shared) return;
  shared.names.delete(name);
  if (shared.names.size > 0) return;
  sharedSockets.splice(index, 1);
  socket.destroy();
}
/**
 * What was deleted in a document that was reopened after a refusal, and the cards it still had:
 * the cards deleted there are deleted again once the reopened one has synced, as a deletion is
 * what still passes on a board at its size limit. Only whole cards: a field set again deletes its
 * old value, and that half alone would leave a moved card without its position.
 * shortcut: other edits sent with or just after the refused update are not carried over, only set
 * aside; it would need telling them apart from the refused additions.
 */
type Deletions = { deleted: ReturnType<typeof Y.createDeleteSet>; cards: ReadonlySet<string> };
const refusedDeletions = new Map<string, Deletions>();
/** Why the device did not store the edits held in `unkept`. */
const unkeptWhy = new Map<string, UnstoredEdits['why']>();
const whyNot = (err: unknown) => (isFull(err) ? 'full' : isBlocked(err) ? 'blocked' : 'failed');
/** Holds refused edits here, tried again while the board is on screen, or lets them go. */
const holdUnkept = (key: string, update: Uint8Array | null) => {
  if (update) unkept.set(key, update);
  else unkept.delete(key);
  setUnsaved(`unkept:${key}`, !!update);
};
/** How long a merge of edits set aside (#898) waits for the server before it counts refused. */
export const MERGE_TIMEOUT_MS = 60_000;

/** Opens the board document over the collaboration WebSocket; the session cookie signs in. */
/** `shareSocket`: open the document over the socket shared with other such boards (#826). */
export function useBoardConnection(
  boardId: string,
  trackBusy = true,
  shareSocket = false,
): BoardConnection | null {
  const { user } = useSession();
  const userId = user?.id ?? '';
  const boardKey = `${userId}:${boardId}`;
  const [conn, setConn] = useState<BoardConnection | null>(null);

  const [reload, setReload] = useState(0);
  const [limitedBoard, setLimitedBoard] = useState<string | null>(null);
  const [keptBoard, setKeptBoard] = useState<string | null>(null);
  const [refusedBoard, setRefusedBoard] = useState<string | null>(null);
  const [, setUnkeptChanges] = useState(0);
  const retryUnkept = useRef<ReturnType<typeof backoff> | null>(null);
  const merger = useRef<BoardConnection['merge']>(undefined);
  /** The board and account on screen: what is set aside may be stored only after a switch. */
  const shown = useRef(boardKey);

  // biome-ignore lint/correctness/useExhaustiveDependencies: A refusal must reopen the document even though its board id is unchanged.
  useEffect(() => {
    const cacheKey = boardKey;
    shown.current = cacheKey;
    let refused = false;
    // A refusal at the size limit carries the deleted cards over to the reopened board; a reset
    // does not.
    let carryDeletions = false;
    const cached = cachedBoards.get(cacheKey);
    let deletions = refusedDeletions.get(cacheKey);
    refusedDeletions.delete(cacheKey);
    const doc = new Y.Doc();
    if (cached) Y.applyUpdate(doc, cached.update);
    const store = new BoardStore(doc);
    let state: Omit<BoardConnection, 'store' | 'provider' | 'saves'> = {
      status: 'connecting',
      readOnly: cached?.readOnly ?? false,
      schemaTooNew: false,
      accessChangedAt: null,
      gone: null,
      retrying: false,
    };
    const saves = createSaveStore();
    // Changes the server has not confirmed yet: a reload for a new version waits for them.
    const busy = {};
    let unsynced = 0;
    // Edits made here that the server has not confirmed: closing the tab would lose them.
    // Kept under the board's key, so edits cached when the board closed still warn.
    let edited = cached?.unsaved ?? false;
    let alive = true;
    // The board's copy on this device (#791): opened once a deletion of it is done.
    const localName = userId ? localBoardName(userId, boardId) : '';
    let local: LocalBoard | null = null;
    let marked = false;
    // The person lost access: the copy is deleted.
    let dropped = false;
    // Why the copy does not hold the edits made here; one still opening does not either.
    let unstored: UnstoredEdits['why'] | 'opening' = 'opening';
    const unstoredEdits = (): UnstoredEdits | null => {
      if (!edited || !unstored || refused || dropped) return null;
      // Online, the server is about to have them.
      if (state.status !== 'offline' && state.status !== 'signedOut' && !state.unstored)
        return null;
      const why = unstored === 'opening' ? null : unstored;
      if (state.unstored?.why === why) return state.unstored;
      const download = () => downloadKept(userId, boardId, onlyHere());
      return { why, download: state.unstored?.download ?? download };
    };
    const onlyHere = () => Y.encodeStateAsUpdate(doc);
    // Edits a closed view of the board left in this tab are here now: to be counted until stored.
    const left = unstoredHere.get(cacheKey);
    if (left && Y.snapshotContainsUpdate(Y.snapshot(doc), left()))
      unstoredHere.set(cacheKey, onlyHere);
    const tellUnstored = () => {
      if (edited && unstored && !refused && !dropped) unstoredHere.set(cacheKey, onlyHere);
      // Not what another view of the board has.
      else if (unstoredHere.get(cacheKey) === onlyHere) unstoredHere.delete(cacheKey);
      if (alive && unstoredEdits() !== (state.unstored ?? null)) update({});
    };
    /** The copy holds the edits made here (null), or why it does not. */
    const onStored = (err: unknown) => {
      if (!alive || refused || dropped) return;
      unstored = err === null ? null : whyNot(err);
      if (err === null) {
        storing.stop();
        storing.reset();
      } else if (isFull(err) && edited) storing.arm();
      tellUnstored();
    };
    /** Opens the copy again, which stores the whole board: later rows alone would have a gap. */
    const storing = backoff(() => {
      if (!edited || state.status === 'denied' || state.status === 'signedOut') return;
      // One at a time: an opening still under way ends first, then lets the copy go.
      const last = Promise.resolve(copy).then(
        (opened) => {
          local = null;
          return opened?.close();
        },
        () => {},
      );
      copy = last.then(() => (alive && !refused && !dropped ? openCopy() : undefined));
      // Why it failed is said by `onStored`.
      copy.catch(() => {});
    });
    /** Says on the device whether the copy holds edits the server has not confirmed. */
    const mark = () => {
      if (!local || marked === edited) return;
      marked = edited;
      local.mark(edited);
    };
    /**
     * Deletes the copy, unsaved edits set aside first (`keepAside`), as the server will not take
     * them: the board's (`unsaved`), and what the copy holds as stored, which may not have reached
     * the board. If they cannot be set aside (a full disk), the copy stays, still unsaved.
     */
    const setAside = (unsaved: boolean, why?: () => void) => {
      if (!localName) return;
      // Apart: reading the copy may have to wait for another tab.
      const edits = unsaved ? Y.encodeStateAsUpdate(doc) : null;
      const live = edits ? keepAside(userId, boardId, edits).then(() => true) : false;
      const inStore = unsavedCopy(localName);
      // Nor in the copy, once its writes under way are over: held here, as the board on screen
      // reopens without them.
      if (live && edits)
        live.catch(async (err) => {
          // Signed out, the person chose to leave them.
          if (isSignedOut(localName)) return;
          if (hasAll(await within(inStore).catch(() => null), edits)) return;
          const before = unkept.get(cacheKey);
          unkeptWhy.set(cacheKey, whyNot(err));
          holdUnkept(cacheKey, before ? Y.mergeUpdates([before, edits]) : edits);
          setUnkeptChanges((value) => value + 1);
        });
      const stored = inStore.then(
        (held) => !!held && keepAside(userId, boardId, held).then(() => true),
      );
      for (const kept of [live, stored])
        void Promise.resolve(kept).then(
          (done) => {
            if (!done || shown.current !== cacheKey) return;
            setKeptBoard(cacheKey);
            why?.();
          },
          () => {},
        );
      void dropLocalBoard(localName, Promise.all([local?.close(), live, stored]));
      local = null;
      storing.stop();
      tellUnstored();
    };
    /**
     * The server said the person can no longer open the board (removed, or the board is in the
     * trash and may come back): the copy goes, and edits it holds are set aside.
     */
    const drop = () => {
      if (dropped || refused) return;
      dropped = true;
      setAside(edited);
    };
    // A merge of edits set aside (#898), until the server confirms or refuses it.
    let merging: {
      resolve: () => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    } | null = null;
    const settleMerge = (err?: Error) => {
      const pending = merging;
      merging = null;
      if (pending) clearTimeout(pending.timer);
      if (err) pending?.reject(err);
      else pending?.resolve();
    };
    const merge: NonNullable<BoardConnection['merge']> = (update, asNew) =>
      new Promise<void>((resolve, reject) => {
        if (state.readOnly || state.status !== 'synced' || refused || dropped || merging) {
          reject(new RestoreError('notWritable'));
          return;
        }
        try {
          if (!asNew) {
            // Checked against the board as it is now, in the same turn as the merge.
            const conflict = restoreConflict(doc, update);
            if (conflict) throw new RestoreError('conflict', conflict);
          }
          // A refusal the server does not say again, or an answer that never comes: the edits
          // stay set aside rather than wait forever.
          const timer = setTimeout(
            () => settleMerge(new RestoreError('refused')),
            MERGE_TIMEOUT_MS,
          );
          merging = { resolve, reject, timer };
          // An edit made here: sent, stored in the copy and counted unsaved like any other.
          if (asNew) restoreAsNew(doc, update, asNew, { boardId, userId: userId || null });
          else Y.applyUpdate(doc, update);
        } catch (err) {
          if (merging) settleMerge(err instanceof RestoreError ? err : new RestoreError('invalid'));
          else reject(err instanceof RestoreError ? err : new RestoreError('invalid'));
          return;
        }
        // Nothing the board lacked: nothing for the server to confirm.
        if (!provider.hasUnsyncedChanges) settleMerge();
      });
    merger.current = merge;
    const hold = () => {
      if (!trackBusy) return;
      setBusy(busy, unsynced > 0 || state.status === 'connecting' || state.status === 'offline');
      setUnsaved(cacheKey, edited && state.status !== 'denied');
    };
    const openCopy = () => {
      const opening = openLocalBoard(
        localName,
        boardId,
        doc,
        () => {
          local = null;
          // Deleted elsewhere, not to be written again: from here on only this tab has the edits.
          storing.stop();
          onStored(new Error('Deleted while open.'));
        },
        // The same updates `onEdit` counts as edits made here.
        {
          before: () => edited,
          is: (origin) => origin !== provider && origin !== LOCAL_ORIGIN,
          refused: () => refused || dropped,
          stored: onStored,
        },
      );
      opening.then(adopt).catch(onStored);
      return opening;
    };
    const adopt = (opened: Awaited<ReturnType<typeof openLocalBoard>>) => {
      if (!alive || refused || dropped) {
        void opened.close();
        return;
      }
      // Written by a newer build: kept for it, and this one only reads the board.
      if (opened.tooNew) {
        copyTooNew = true;
        onStored(new Error('Written by a newer build.'));
        update({});
        return;
      }
      local = opened;
      marked = opened.unsaved;
      // Edits a closed tab left on the device: the server confirms them once it has them.
      if (marked && !edited && (state.status !== 'synced' || unsynced > 0)) {
        edited = true;
        hold();
      }
      mark();
    };
    // No IndexedDB (a private window may refuse it): the board works from memory, and says so.
    let copy: Promise<Awaited<ReturnType<typeof openCopy>> | undefined> | undefined = localName
      ? openCopy()
      : undefined;
    const socket = shareSocket ? acquireSharedSocket(boardDocName(boardId)) : undefined;
    // Shared-socket providers use sessionAwareness so reloading or remounting the same board on an
    // open socket gets a fresh routing key and never collides with the closing server connection.
    const provider = new HocuspocusProvider({
      ...(socket ? { websocketProvider: socket, sessionAwareness: true } : { url: collabUrl() }),
      name: boardDocName(boardId),
      document: doc,
      onSynced: () => {
        // A board that went stays gone, even if its socket syncs again (restored meanwhile).
        if (state.gone) return;
        // Signing in again, Hocuspocus also says synced when an answer brings the count of
        // unsynced changes to zero: the server may answer messages it got after it closed the
        // document before its sync step 2. Not synced yet: the handshake's step 2 says it again.
        if (state.retrying && !handshook) {
          provider.synced = false;
          return;
        }
        if (deletions) {
          const { deleted, cards } = deletions;
          deletions = undefined;
          const { elements } = roots(doc);
          const gone = new Set<unknown>();
          // By item, not by name: a card a colleague brought back meanwhile stays.
          for (const [id, item] of elements._map)
            if (!item.deleted && !cards.has(id) && Y.isDeleted(deleted, item.id)) gone.add(id);
          // So does one a card left here still needs: its column or scene, the base of its plan.
          const keep = (card: unknown) => {
            if (!(card instanceof Y.Map)) return;
            for (const id of [card.get('parent'), card.get('variantOf')])
              if (gone.delete(id)) keep(elements.get(id as string));
          };
          for (const [id, card] of elements.entries()) if (!gone.has(id)) keep(card);
          // Reopened read only: the server would take none of it.
          if (!state.readOnly)
            doc.transact(() => {
              for (const id of gone) elements.delete(id as string);
            });
        }
        stopRetry();
        update({ status: 'synced' });
      },
      onDisconnect: () => {
        // Only an attached document hears this: the socket reconnects on its own, and its
        // handshake signs the document in again.
        stopRetry();
        if (state.status !== 'denied' && state.status !== 'signedOut')
          update({ status: 'offline' });
      },
      // The server says when the role changes between editing and reading (decision 0011).
      onStateless: ({ payload }) => {
        const msg = readBoardNotice(payload);
        if (msg?.type === 'writeRefused') settleMerge(new RestoreError('refused'));
        if (msg?.type === 'writeRefused' && msg.reason === 'frozen') {
          setLimitedBoard(cacheKey);
          // A rejected Yjs struct leaves a clock gap. Reopen from confirmed state before
          // sending further edits; never cache the unaccepted additions.
          if (!roleReadOnly && !refused) {
            refused = true;
            carryDeletions = true;
            // The refused edits stay on the device, set aside, and the person is told.
            setAside(edited);
            setReload((value) => value + 1);
          }
        }
        if (msg?.type === 'asset') refetchAsset(msg.assetId);
        // The board went (#951): the `Forbidden` close follows; this says why.
        if (msg?.type === 'boardGone') {
          drop();
          update({ status: 'denied', gone: msg.reason });
        }
        if (msg?.type === 'access') update({ readOnly: msg.readOnly, accessChangedAt: Date.now() });
      },
      onClose: ({ event }) => {
        const status = CLOSE_REASONS[event.reason];
        if (status === 'denied') drop();
        if (status) update({ status });
        // Hocuspocus reports the server's close of the document as `{ code: 1000, reason }`; the
        // socket's own close is a CloseEvent, whatever its code, and the socket reconnects.
        if (event.code !== 1000 || 'wasClean' in event) return;
        // The server no longer has the document open.
        detachQuietly();
        if (!status) resetByServer();
      },
      onAuthenticated: ({ scope }) => {
        const readOnly = scope === 'readonly';
        // A reconnection with another role is an access change like an `access` message: the
        // server's periodic check may not have told us before the socket dropped.
        const changed = authenticated && readOnly !== roleReadOnly;
        authenticated = true;
        update(changed ? { readOnly, accessChangedAt: Date.now() } : { readOnly });
      },
      onAuthenticationFailed: ({ reason }) => {
        // Refused: the server holds nothing of this document either.
        detachQuietly();
        const status = CLOSE_REASONS[reason];
        if (status === 'denied') drop();
        if (status) update({ status });
        else
          void refusalStatus().then((next) => {
            if (!alive || !detached) return;
            update({ status: next });
            // A passing failure: the socket may stay open, so nothing else would sign in again.
            if (state.status === 'offline') pause();
          });
      },
    });
    // Edits the server reset the document for in this run of resets, not confirmed since: the
    // handshake of the next attempt may count back to zero before the server refuses them again.
    let resetEdits = false;
    // When this view of the board was last reset by the server; each view counts its own.
    let resets: number[] = [];
    // The server's sync step 2 of the current sign-in arrived: synced from then on.
    let handshook = false;
    provider.on('message', ({ message }: onMessageParameters) => {
      if (handshook) return;
      message.readVarString();
      handshook =
        message.readVarUint() === MessageType.Sync && message.readVarUint() === SYNC_STEP_2;
    });
    // The next attempt after a reset, and whether the board waits offline for it.
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let paused = false;
    let pausedAt = 0;
    const stopRetry = () => {
      clearTimeout(retryTimer);
      retryTimer = undefined;
      paused = false;
    };
    /**
     * The server closed the document or refused to sign it in, so it no longer has it open. The
     * provider stops sending (edits wait for the next sign-in's handshake) without telling the
     * server the document is left: on a shared socket, the server queues whatever comes for a
     * document it does not have and replays it on that board's next sign-in, a close included,
     * which would close it again.
     */
    let detached = false;
    const detachQuietly = () => {
      if (detached) return;
      detached = true;
      const { providerMap } = provider.configuration.websocketProvider.configuration;
      if (providerMap.get(provider.effectiveName) === provider)
        providerMap.delete(provider.effectiveName);
      provider.detach();
    };
    /** Signs in and syncs again over the same socket, which stayed open. */
    const retry = () => {
      stopRetry();
      if (!alive || refused || dropped || state.gone) return;
      if (state.status === 'denied' || state.status === 'signedOut') return;
      update({ status: 'connecting', retrying: true });
      detached = false;
      handshook = false;
      provider.attach();
    };
    /** Waits offline, then tries again: after a while, or when the network or the tab is back. */
    const pause = () => {
      stopRetry();
      paused = true;
      pausedAt = Date.now();
      retryTimer = setTimeout(retry, spread(RESET_PAUSE_MS));
    };
    // Waiting offline: the network coming back, or the tab shown again, tries soon, not at once:
    // every board on a shared socket hears it. Not right after pausing either, so switching tabs
    // does not undo the pause.
    const retryNow = () => {
      if (!paused || document.visibilityState === 'hidden') return;
      if (Date.now() - pausedAt < RESET_RESUME_MS) return;
      stopRetry();
      retryTimer = setTimeout(retry, spread(RESET_BACKOFF_MS));
    };
    window.addEventListener('online', retryNow);
    document.addEventListener('visibilitychange', retryNow);
    /** The server closed the document over an update (`RESET_REASON`). */
    const resetByServer = () => {
      if (!alive || refused || dropped || state.status === 'denied') return;
      if (state.status === 'signedOut') return;
      // A merge in flight is what the server refused, whatever the retry's handshake counts.
      settleMerge(new RestoreError('refused'));
      const now = Date.now();
      resets = resets.filter((at) => now - at < RESET_WINDOW_MS);
      // A new run of resets: edits of an earlier one were saved since, or set aside.
      if (resets.length === 0) resetEdits = false;
      resetEdits ||= edited;
      resets.push(now);
      stopRetry();
      if (resets.length < RESET_LIMIT) {
        update({ status: 'connecting', retrying: true });
        // Not at once: a blip of a few milliseconds would use up every attempt.
        retryTimer = setTimeout(retry, spread(RESET_BACKOFF_MS * resets.length));
        return;
      }
      resets = [];
      if (!(resetEdits || edited)) {
        // Nothing of ours to set aside: the server refuses the board itself. It waits offline
        // and tries again later, rather than retry or reload in a loop.
        update({ status: 'offline' });
        pause();
        return;
      }
      // Our edits refused every time: set aside, and reopened from what the server confirmed.
      // The reopened board holds none of them, so it reloads at most once per run of resets.
      refused = true;
      // Said once they are set aside: earlier edits set aside are not what the server refused.
      setAside(true, () => setRefusedBoard(cacheKey));
      setReload((value) => value + 1);
    };
    const onEdit = (_update: Uint8Array, origin: unknown) => {
      // The copy on the device loading is not an edit: its own flag says if it holds some.
      if (origin === provider || origin === LOCAL_ORIGIN) return;
      storing.reset();
      retryUnkept.current?.reset();
      if (edited) return;
      edited = true;
      if (unstored === 'full') storing.arm();
      mark();
      hold();
      tellUnstored();
    };
    doc.on('update', onEdit);
    // A provider on a shared socket is not attached by itself.
    if (socket) provider.attach();
    let roleReadOnly = cached?.readOnly ?? false;
    let authenticated = false;
    let docTooNew = false;
    let copyTooNew = false;
    function update(patch: Partial<typeof state>) {
      if (patch.readOnly !== undefined) roleReadOnly = patch.readOnly;
      const was = state.status;
      state = { ...state, ...patch };
      // A board that went stays so, whatever the connection says after (#951).
      if (state.gone) state.status = 'denied';
      // Retrying is a kind of connecting only.
      if (state.status !== 'connecting') state.retrying = false;
      // Nothing to try again for: signing in again is for the person to do, or of no use.
      if (state.status === 'denied' || state.status === 'signedOut') stopRetry();
      state.schemaTooNew = docTooNew || copyTooNew;
      state.readOnly = roleReadOnly || state.schemaTooNew;
      state.unstored = unstoredEdits();
      if (state.status === 'denied') settleMerge(new RestoreError('refused'));
      if (state.status === 'signedOut') settleMerge(new RestoreError('notWritable'));
      // The session ended: copies with nothing unsaved go, so none stays on a shared computer.
      if (state.status === 'signedOut' && was !== 'signedOut')
        void sweepLocalBoards().catch(() => {});
      hold();
      setConn({ store, provider, saves, merge, ...state });
    }
    const stopSchema = watchDocumentSchema(doc, (tooNew) => {
      docTooNew = tooNew;
      update({});
    });
    // The provider sends nothing before the socket opens, so no count is missed here.
    const stopSaves = watchSaves(provider, (next) => {
      unsynced = next.pending;
      // While signing in again, a zero is not our edits taken: they go with the handshake, which
      // syncs first. Before it, the server may answer for messages it got after it closed the
      // document, and refuse the edits after.
      const confirmed = unsynced === 0 && !state.retrying;
      // A read-only connection is answered without its edits being applied: they stay unsaved.
      if (confirmed && !state.readOnly) {
        edited = false;
        // Saved: a reset later in the window is not about them.
        resetEdits = false;
      }
      if (confirmed) settleMerge(state.readOnly ? new RestoreError('refused') : undefined);
      mark();
      saves.set(next);
      hold();
      tellUnstored();
    });
    update({});
    return () => {
      alive = false;
      stopRetry();
      storing.stop();
      window.removeEventListener('online', retryNow);
      document.removeEventListener('visibilitychange', retryNow);
      flushCancels(boardId);
      settleMerge(new RestoreError('notWritable'));
      if (merger.current === merge) merger.current = undefined;
      // Kept: another view may have it open. Once all is confirmed, `sweepLocalBoards` deletes it.
      mark();
      if (carryDeletions)
        refusedDeletions.set(cacheKey, {
          deleted: Y.createDeleteSetFromStructStore(doc.store),
          cards: new Set(roots(doc).elements.keys()),
        });
      // Signed out keeps the edits: the same person signing in again in this tab gets them back.
      if (refused || state.status === 'denied') cachedBoards.delete(cacheKey);
      else
        cacheBoard(cacheKey, {
          update: Y.encodeStateAsUpdate(doc),
          readOnly: roleReadOnly,
          unsaved: edited,
        });
      doc.off('update', onEdit);
      stopSchema();
      stopSaves();
      setBusy(busy, false);
      // Destroying flushes what is still buffered: the shared socket closes only after that.
      provider.destroy();
      if (socket) releaseSharedSocket(socket, boardDocName(boardId));
      store.destroy();
      // A copy still opening first stores what was typed meanwhile.
      void Promise.resolve(copy)
        .then((opened) => opened?.close())
        .catch(() => {})
        .then(() => doc.destroy());
      setConn(null);
    };
  }, [boardId, trackBusy, userId, reload]);

  // Edits set aside earlier, in this tab or another session (#791).
  useEffect(() => {
    if (!userId) return;
    let alive = true;
    void hasKept(userId, boardId).then((has) => {
      if (alive && has) setKeptBoard(boardKey);
    });
    return () => {
      alive = false;
    };
  }, [userId, boardId, boardKey]);
  // Refused edits the device had no room for: set aside once it has.
  const held = unkept.get(boardKey);
  const heldWhy = unkeptWhy.get(boardKey) ?? 'failed';
  useEffect(() => {
    // Of no use where the browser does not allow it.
    if (!held || heldWhy === 'blocked') return;
    let current = true;
    const retry = backoff(() => {
      void keepAside(userId, boardId, held).then(
        () => {
          // Others may have joined them meanwhile.
          if (unkept.get(boardKey) === held) holdUnkept(boardKey, null);
          setUnkeptChanges((value) => value + 1);
          // Not on another board, nor for another account.
          if (current) setKeptBoard(boardKey);
        },
        () => current && retry.arm(),
      );
    });
    retry.arm();
    retryUnkept.current = retry;
    return () => {
      current = false;
      retry.stop();
      retryUnkept.current = null;
    };
  }, [held, heldWhy, boardKey, userId, boardId]);
  const refusedEdits = useMemo<UnstoredEdits | null>(
    () => (held ? { why: heldWhy, download: () => downloadKept(userId, boardId, held) } : null),
    [held, heldWhy, userId, boardId],
  );
  const sizeLimited = limitedBoard === boardKey;
  // Said with the edits it set aside; once they are dealt with, the next notice is the usual one.
  const updateRefused = refusedBoard === boardKey && keptBoard === boardKey;
  const kept = useMemo<KeptChanges | null>(() => {
    if (keptBoard !== boardKey || !userId) return null;
    const settled = () => {
      setKeptBoard((kept) => (kept === boardKey ? null : kept));
      setRefusedBoard((refused) => (refused === boardKey ? null : refused));
    };
    return {
      // Deleted only once the server has them: refused, they stay set aside.
      restore: async (asNew?: string[]) => {
        const update = await keptUpdate(userId, boardId);
        if (!merger.current) throw new RestoreError('notWritable');
        await merger.current(update, asNew);
        await discardKept(userId, boardId);
        settled();
      },
      download: () => downloadKept(userId, boardId),
      discard: () => discardKept(userId, boardId).then(settled),
    };
  }, [keptBoard, boardKey, boardId, userId]);
  // The same object until something changes: the board page's effects depend on it.
  return useMemo(
    () =>
      conn
        ? { ...conn, sizeLimited, kept, updateRefused, unstored: conn.unstored ?? refusedEdits }
        : null,
    [conn, sizeLimited, kept, updateRefused, refusedEdits],
  );
}
