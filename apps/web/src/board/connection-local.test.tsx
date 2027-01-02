// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { createElement, deleteElements } from '@inkadra/canvas-core';
import { createBoardDoc } from '@inkadra/doc-schema';
import { act } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { authApi, RequestError } from '../lib/api.ts';
import { signOut } from '../lib/sign-out.ts';
import { fillDisk, freeDisk, holdLock, lockFree, onDevice } from '../test/local-copy.ts';
import { installWebLocks } from '../test/web-locks.ts';
import {
  type BoardConnection,
  cachedBoards,
  MERGE_TIMEOUT_MS,
  RESET_BACKOFF_MS,
  RESET_LIMIT,
  RESET_PAUSE_MS,
  RESET_REASON,
  RESET_RESUME_MS,
  RESET_WINDOW_MS,
  refusalStatus,
  STORE_RETRY_MAX_MS,
  STORE_RETRY_MS,
  useBoardConnection,
} from './connection.ts';
import {
  clearLocalBoards,
  keepAside,
  keptBoards,
  keptFileUpdate,
  localBoardName,
  openLocalBoard,
  RestoreError,
  signedOut,
  sweepLocalBoards,
  unkept,
  unsavedLocalBoards,
  unstoredHere,
} from './local-boards.ts';

/** The copy of a board on the device (#791): a reload, a second account, signing out. */
type Options = {
  document: Y.Doc;
  onAuthenticated: (event: { scope: string }) => void;
  onSynced: () => void;
  onDisconnect: () => void;
  onAuthenticationFailed: (event: { reason: string }) => void;
  onStateless: (event: { payload: string }) => void;
  onClose: (event: { event: { code: number; reason: string; wasClean?: boolean } }) => void;
};
type Provider = Options & {
  emit: (event: string, payload: unknown) => void;
  /** How often it signed in again over its socket. */
  reattached: () => number;
  /** Whether its socket routes the document's messages, both ways. */
  attached: () => boolean;
  /** Edits it sent to the server as they were made, not with a sign-in's handshake. */
  sent: () => number;
  /** How often it told the server the document is left. */
  closesSent: () => number;
  /** The server confirms the last change: as Hocuspocus 4.8 counts back to zero. */
  confirm: () => void;
  /** The server's sync step 2 of a sign-in's handshake. */
  handshake: () => void;
  /** The server closes the document, keeping the socket. */
  closeDocument: (reason: string) => void;
  /** The socket itself closes (it reconnects on its own). */
  closeSocket: (code: number, reason?: string) => void;
  /** The provider itself: updates it applies are the server's. */
  self: unknown;
};
const person = vi.hoisted(() => ({ id: 'person-a' }));
const providers = vi.hoisted(() => [] as Provider[]);
const me = vi.hoisted(() => ({ get: vi.fn(async () => ({})) }));
vi.mock('../lib/api.ts', async (original) => ({
  ...(await original<typeof import('../lib/api.ts')>()),
  api: me,
}));
// A full disk: setting refused edits aside fails.
const diskFull = vi.hoisted(() => ({ on: false }));
const keepAsideHook = vi.hoisted(() => ({
  before: null as (() => Promise<void>) | null,
}));
const openHook = vi.hoisted(() => ({
  after: null as ((doc: Y.Doc) => Promise<void> | void) | null,
}));
vi.mock('./local-boards.ts', async (original) => {
  const actual = await original<typeof import('./local-boards.ts')>();
  return {
    ...actual,
    openLocalBoard: async (...args: Parameters<typeof actual.openLocalBoard>) => {
      const opened = await actual.openLocalBoard(...args);
      if (openHook.after) await openHook.after(args[2]);
      return opened;
    },
    keepAside: async (...args: Parameters<typeof actual.keepAside>) => {
      if (keepAsideHook.before) await keepAsideHook.before();
      if (diskFull.on) throw new Error('QuotaExceededError');
      return actual.keepAside(...args);
    },
  };
});
vi.mock('../lib/session.tsx', () => ({ useSession: () => ({ user: person }) }));
/**
 * As Hocuspocus 4.8 does: a provider sends only while attached, and its socket's map lists it;
 * `synced` emits on its change to true, and a count back to zero sets it before it is emitted.
 */
vi.mock('@hocuspocus/provider', () => {
  class Socket {
    configuration = { providerMap: new Map<string, unknown>() };
    destroy() {}
  }
  return {
    HocuspocusProvider: class {
      document: Y.Doc;
      options: Options & { name: string };
      listeners = new Map<string, (payload: unknown) => void>();
      // What the provider says after sending an edit: the server has not confirmed it yet.
      hasUnsyncedChanges = true;
      effectiveName: string;
      isAttached: boolean;
      isSynced = false;
      attaches = 0;
      sent = 0;
      closes = 0;
      configuration: { websocketProvider: Socket };
      constructor(options: Options & { name: string; websocketProvider?: Socket }) {
        this.options = options;
        this.document = options.document;
        this.effectiveName = options.name;
        // Its own socket attaches it at once; a shared one when it is told to.
        this.isAttached = !options.websocketProvider;
        this.configuration = { websocketProvider: options.websocketProvider ?? new Socket() };
        if (this.isAttached) this.providerMap.set(this.effectiveName, this);
        this.document.on('update', (_update: Uint8Array, origin: unknown) => {
          if (origin !== this && this.isAttached) this.sent++;
        });
        const emit = (event: string, payload: unknown) => this.listeners.get(event)?.(payload);
        providers.push({
          ...options,
          emit,
          reattached: () => this.attaches,
          attached: () => this.isAttached,
          sent: () => this.sent,
          closesSent: () => this.closes,
          // `decrementUnsyncedChanges`: synced first, then the count.
          confirm: () => {
            this.synced = true;
            emit('unsyncedChanges', { number: 0 });
          },
          // The server's sync step 2: the provider hears the message, then applies it.
          handshake: () => {
            const parts = [0, 1];
            emit('message', {
              message: {
                readVarString: () => this.effectiveName,
                readVarUint: () => parts.shift(),
              },
            });
            this.synced = true;
          },
          closeDocument: (reason) => {
            this.isSynced = false;
            options.onClose({ event: { code: 1000, reason } });
          },
          closeSocket: (code, reason = '') => {
            this.isSynced = false;
            options.onDisconnect();
            options.onClose({ event: { code, reason, wasClean: true } });
          },
          self: this,
        });
      }
      get providerMap() {
        return this.configuration.websocketProvider.configuration.providerMap;
      }
      get synced() {
        return this.isSynced;
      }
      set synced(state: boolean) {
        if (this.isSynced === state) return;
        this.isSynced = state;
        if (state) this.options.onSynced();
      }
      on(event: string, listener: (payload: unknown) => void) {
        this.listeners.set(event, listener);
      }
      off() {}
      attach() {
        if (this.isAttached) return;
        this.isAttached = true;
        this.attaches++;
        this.providerMap.set(this.effectiveName, this);
      }
      detach() {
        // The socket tells the server the document is left while its map lists it.
        if (this.providerMap.has(this.effectiveName)) this.closes++;
        this.providerMap.delete(this.effectiveName);
        this.isAttached = false;
      }
      destroy() {
        this.detach();
      }
    },
    HocuspocusProviderWebsocket: Socket,
    MessageType: { Sync: 0 },
  };
});
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
installWebLocks();
// Longer than `until` waits on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

let root: ReturnType<typeof createRoot> | undefined;
let connection: BoardConnection | null = null;
afterEach(async () => {
  await close();
  signedOut.clear();
  person.id = 'person-a';
  diskFull.on = false;
  keepAsideHook.before = null;
  openHook.after = null;
  freeDisk();
  unkept.clear();
  vi.restoreAllMocks();
});
function Board({ id }: { id: string }) {
  connection = useBoardConnection(id, false);
  return null;
}
/** IndexedDB answers on later turns of the event loop. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));
async function open(id: string) {
  const div = document.createElement('div');
  document.body.append(div);
  root = createRoot(div);
  await act(async () => root!.render(<Board id={id} />));
  await settle();
  return providers.at(-1)!;
}
async function close() {
  await act(async () => root?.unmount());
  root = undefined;
  await settle();
}
/** A new page: what the tab kept in memory is gone. */
async function reload() {
  await close();
  signedOut.clear();
  cachedBoards.clear();
}
const title = () => connection?.store.doc.getMap('meta').get('title');
/** An edit made while the server cannot be reached. */
async function editOffline(id: string, text: string) {
  const provider = await open(id);
  await act(async () => {
    provider.onAuthenticated({ scope: 'read-write' });
    provider.onDisconnect();
    connection!.store.doc.getMap('meta').set('title', text);
  });
  await settle();
}

it('brings back offline edits after a reload and lets them go once the server has them', async () => {
  await editOffline('trip', 'Written on the train');
  await reload();
  const provider = await open('trip');
  // The provider is given the document with them: its handshake sends them to the server.
  expect(provider.document.getMap('meta').get('title')).toBe('Written on the train');
  await act(async () => {
    provider.onSynced();
    provider.emit('unsyncedChanges', { number: 1 });
    provider.emit('unsyncedChanges', { number: 0 });
  });
  await settle();
  // Confirmed: the copy stays while a view may have it open, and goes at the next sweep.
  await reload();
  await sweepLocalBoards();
  await open('trip');
  expect(title()).toBeUndefined();
});

it('keeps the copy while the server has not confirmed it, across several reloads', async () => {
  await editOffline('tunnel', 'Still offline');
  await reload();
  await open('tunnel');
  await reload();
  await open('tunnel');
  expect(title()).toBe('Still offline');
});

it("never shows one person's copy to another account on the same browser", async () => {
  await editOffline('shared-laptop', 'Private notes');
  await reload();
  person.id = 'person-b';
  await open('shared-laptop');
  expect(title()).toBeUndefined();
  await reload();
  person.id = 'person-a';
  await open('shared-laptop');
  expect(title()).toBe('Private notes');
});

it("deletes the person's copies when they sign out", async () => {
  await editOffline('signed-out', 'Left behind');
  await reload();
  vi.spyOn(authApi, 'signOut').mockResolvedValueOnce(null);
  const reloadPage = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
  await signOut(person.id);
  expect(reloadPage).toHaveBeenCalledOnce();
  await reload();
  await open('signed-out');
  expect(title()).toBeUndefined();
});

it('deletes the copy of a board the person can no longer open', async () => {
  await editOffline('revoked', 'No longer mine');
  await reload();
  const provider = await open('revoked');
  expect(title()).toBe('No longer mine');
  await act(async () => provider.onAuthenticationFailed({ reason: 'Forbidden' }));
  expect(connection?.status).toBe('denied');
  await settle();
  await reload();
  await open('revoked');
  expect(title()).toBeUndefined();
  // Its unsaved edits were set aside first: the board may be in the trash and come back.
  expect(await keptBoards(person.id)).toContain('revoked');
  expect(connection?.kept).toBeTruthy();
});

it('deletes the copy of a lost board at once when nothing in it is unsaved', async () => {
  const provider = await open('revoked-clean');
  await act(async () => {
    provider.onAuthenticated({ scope: 'read-write' });
    provider.onSynced();
  });
  await settle();
  await act(async () => provider.onAuthenticationFailed({ reason: 'Forbidden' }));
  await settle();
  expect(await keptBoards(person.id)).not.toContain('revoked-clean');
});

it('keeps the copy when the refusal does not say the access is lost', async () => {
  await editOffline('flaky-auth', 'Kept through a refusal');
  await reload();
  // The collab server's generic refusal (a database error, say), and the account still works.
  const provider = await open('flaky-auth');
  await act(async () => provider.onAuthenticationFailed({ reason: 'permission-denied' }));
  await settle();
  expect(connection?.status).toBe('denied');
  await reload();
  await sweepLocalBoards();
  await open('flaky-auth');
  expect(title()).toBe('Kept through a refusal');
});

it('keeps edits a read-only connection was answered without applying', async () => {
  const provider = await open('read-only');
  await act(async () => {
    provider.onAuthenticated({ scope: 'readonly' });
    provider.onSynced();
    connection!.store.doc.getMap('meta').set('title', 'Typed as the role changed');
    provider.emit('unsyncedChanges', { number: 1 });
    provider.emit('unsyncedChanges', { number: 0 });
  });
  await settle();
  await reload();
  await sweepLocalBoards();
  await open('read-only');
  expect(title()).toBe('Typed as the role changed');
});

it('sets edits refused at the size limit aside and says so', async () => {
  await editOffline('too-big', 'Does not fit');
  await reload();
  const provider = await open('too-big');
  await act(async () =>
    provider.onStateless({ payload: JSON.stringify({ type: 'writeRefused', reason: 'frozen' }) }),
  );
  await settle();
  // Reopened from what the server confirmed, with the person told the edits are on the device:
  // read back from there, which can take longer than one `settle` on a busy machine.
  expect(providers.at(-1)).not.toBe(provider);
  expect(title()).toBeUndefined();
  await vi.waitFor(async () => {
    await settle();
    expect(connection?.kept).toBeTruthy();
  });
  expect(await unsavedLocalBoards(person.id)).toContain('too-big');
  // Discarded: it no longer counts, and the notice goes.
  await act(async () => connection!.kept!.discard());
  expect(connection?.kept).toBeNull();
  expect(await unsavedLocalBoards(person.id)).not.toContain('too-big');
});

it('keeps the copy when refused edits cannot be set aside, without reopening into them', async () => {
  await editOffline('too-big-full', 'Does not fit either');
  await reload();
  const provider = await open('too-big-full');
  diskFull.on = true;
  await act(async () =>
    provider.onStateless({ payload: JSON.stringify({ type: 'writeRefused', reason: 'frozen' }) }),
  );
  await settle();
  // Reopened once, from the server: the copy is not merged again, so no refusal loop.
  const reopened = providers.at(-1)!;
  expect(reopened).not.toBe(provider);
  expect(title()).toBeUndefined();
  await settle();
  expect(providers.at(-1)).toBe(reopened);
  expect(connection?.kept).toBeFalsy();
  // Still on the device, still unsaved: signing out asks first.
  await reload();
  await sweepLocalBoards();
  expect(await unsavedLocalBoards(person.id)).toContain('too-big-full');
});

it('keeps the copy when the server fails rather than refuses', async () => {
  me.get.mockRejectedValueOnce(new RequestError(503, 'unavailable', 'Down'));
  expect(await refusalStatus()).toBe('offline');
  me.get.mockRejectedValueOnce(new RequestError(403, 'forbidden', 'No'));
  expect(await refusalStatus()).toBe('denied');
});

/** Edits the server refused earlier, set aside on the device, then a board that takes them. */
async function openWithKept(id: string, title: string) {
  const aside = new Y.Doc();
  aside.getMap('meta').set('title', title);
  await keepAside(person.id, id, aside);
  const provider = await open(id);
  await act(async () => {
    provider.onAuthenticated({ scope: 'read-write' });
    provider.onSynced();
  });
  await settle();
  expect(connection?.kept).toBeTruthy();
  return provider;
}

it('merges edits set aside into the board, deleting them once the server confirms (#898)', async () => {
  const provider = await openWithKept('back', 'Restored from the trash');
  let restored = false;
  let restoring: Promise<void> = Promise.resolve();
  await act(async () => {
    restoring = connection!.kept!.restore().then(() => {
      restored = true;
    });
  });
  await settle();
  expect(title()).toBe('Restored from the trash');
  // Sent, not confirmed: still set aside.
  expect(restored).toBe(false);
  expect(await keptBoards(person.id)).toContain('back');
  await act(async () => provider.emit('unsyncedChanges', { number: 0 }));
  await act(async () => restoring);
  await settle();
  expect(restored).toBe(true);
  expect(await keptBoards(person.id)).not.toContain('back');
  expect(connection?.kept).toBeNull();
});

it('keeps edits set aside when the server refuses them again, or cannot take them (#898)', async () => {
  const provider = await openWithKept('still-full', 'Still too big');
  let error: unknown;
  let restoring: Promise<void> = Promise.resolve();
  await act(async () => {
    restoring = connection!.kept!.restore().catch((err) => {
      error = err;
    });
  });
  await settle();
  await act(async () =>
    provider.onStateless({ payload: JSON.stringify({ type: 'writeRefused', reason: 'frozen' }) }),
  );
  await act(async () => restoring);
  await settle();
  expect(error).toBeInstanceOf(RestoreError);
  expect((error as RestoreError).reason).toBe('refused');
  expect(await keptBoards(person.id)).toContain('still-full');
  expect(connection?.kept).toBeTruthy();
  // Offline: nothing is merged, and they stay.
  const reopened = providers.at(-1)!;
  await act(async () => reopened.onDisconnect());
  await act(async () => {
    restoring = connection!.kept!.restore().catch((err) => {
      error = err;
    });
  });
  await act(async () => restoring);
  expect((error as RestoreError).reason).toBe('notWritable');
  expect(await keptBoards(person.id)).toContain('still-full');
});

it('keeps edits set aside that merging would lose, and restores them as new cards (#898)', async () => {
  const base = createBoardDoc('lost-card');
  const note = createElement(base, 'note', { x: 0, y: 0 }, {}, { userId: 'someone' });
  const aside = new Y.Doc();
  Y.applyUpdate(aside, Y.encodeStateAsUpdate(base));
  aside.getMap<Y.Map<unknown>>('elements').get(note.id)?.set('x', 120);
  await keepAside(person.id, 'lost-card', aside);
  const provider = await open('lost-card');
  await act(async () => {
    // The board as the server has it: the card was deleted since, to make room.
    Y.applyUpdate(provider.document, Y.encodeStateAsUpdate(base), provider);
    deleteElements(provider.document, [note.id], provider);
    provider.onAuthenticated({ scope: 'read-write' });
    provider.onSynced();
  });
  await settle();
  let error: unknown;
  await act(async () => {
    await connection!.kept!.restore().catch((err) => {
      error = err;
    });
  });
  // Nothing merged, nothing discarded: the person is told what would be lost.
  expect((error as RestoreError).reason).toBe('conflict');
  expect((error as RestoreError).conflict?.deleted).toEqual([note.id]);
  expect(provider.document.getMap('elements').size).toBe(0);
  expect(await keptBoards(person.id)).toContain('lost-card');
  let restoring: Promise<void> = Promise.resolve();
  await act(async () => {
    restoring = connection!.kept!.restore([note.id]);
  });
  await settle();
  const cards = [...provider.document.getMap<Y.Map<unknown>>('elements').values()];
  expect(cards.map((card) => [card.get('id') === note.id, card.get('x')])).toEqual([[false, 120]]);
  expect(await keptBoards(person.id)).toContain('lost-card');
  await act(async () => provider.emit('unsyncedChanges', { number: 0 }));
  await act(async () => restoring);
  await settle();
  expect(await keptBoards(person.id)).not.toContain('lost-card');
});

it('stops waiting for a merge the server never answers, and keeps the edits (#898)', async () => {
  await openWithKept('silent', 'Never answered');
  const timers = vi.spyOn(globalThis, 'setTimeout');
  let error: unknown;
  let restoring: Promise<void> = Promise.resolve();
  await act(async () => {
    restoring = connection!.kept!.restore().catch((err) => {
      error = err;
    });
  });
  await settle();
  const wait = timers.mock.calls.find(([, ms]) => ms === MERGE_TIMEOUT_MS);
  const giveUp = wait?.[0] as (() => void) | undefined;
  expect(giveUp).toBeDefined();
  await act(async () => giveUp?.());
  await act(async () => restoring);
  expect((error as RestoreError).reason).toBe('refused');
  expect(await keptBoards(person.id)).toContain('silent');
  expect(connection?.kept).toBeTruthy();
});

/** An edit on a synced board that the server has not confirmed yet. */
async function editSynced(id: string, text: string) {
  const provider = await open(id);
  await act(async () => {
    provider.onAuthenticated({ scope: 'read-write' });
    provider.onSynced();
    connection!.store.doc.getMap('meta').set('title', text);
    provider.emit('unsyncedChanges', { number: 1 });
  });
  await settle();
  return provider;
}
const resetBy = (provider: Provider) => act(async () => provider.closeDocument(RESET_REASON));
/** Past the longest wait before the `attempt`th retry: up to twice its base, spread at random. */
const retryWait = (attempt: number) =>
  act(() => new Promise((resolve) => setTimeout(resolve, 2 * RESET_BACKOFF_MS * attempt + 30)));

it('says a board went to the trash while open and sets its unsaved edits aside (#951)', async () => {
  const provider = await editSynced('trashed', 'Typed as it went');
  await act(async () =>
    provider.onStateless({ payload: JSON.stringify({ type: 'boardGone', reason: 'trash' }) }),
  );
  await settle();
  expect(connection?.status).toBe('denied');
  expect(connection?.gone).toBe('trash');
  expect(connection?.kept).toBeTruthy();
  // The close that follows changes nothing.
  await act(async () => provider.onClose({ event: { code: 1000, reason: 'Forbidden' } }));
  expect(connection?.gone).toBe('trash');
});

it('syncs again after a reset, and sets the edits aside once resets repeat', async () => {
  const now = vi.spyOn(Date, 'now');
  let clock = 1_000_000;
  now.mockImplementation(() => clock);
  const provider = await editSynced('reset', 'Refused each time');
  // A socket closing with the same reason reconnects on its own: not a refusal.
  await act(async () => provider.closeSocket(4205, RESET_REASON));
  expect(provider.reattached()).toBe(0);
  for (let attempt = 1; attempt < RESET_LIMIT; attempt++) {
    await resetBy(provider);
    // Not at once: a short blip would use up every attempt.
    expect(provider.reattached()).toBe(attempt - 1);
    expect(connection?.status).toBe('connecting');
    expect(connection?.retrying).toBe(true);
    await retryWait(attempt);
    expect(provider.reattached()).toBe(attempt);
    // Signed in again: synced, then the server refuses the edit the handshake carries.
    await act(async () => provider.handshake());
    clock += 1000;
  }
  expect(connection?.status).toBe('synced');
  expect(connection?.retrying).toBe(false);
  expect(providers.at(-1)).toBe(provider);
  await resetBy(provider);
  await settle();
  // Reopened from the server, the edits set aside with the notice for them.
  expect(providers.at(-1)).not.toBe(provider);
  expect(title()).toBeUndefined();
  expect(connection?.kept).toBeTruthy();
  expect(connection?.updateRefused).toBe(true);
  await act(async () => connection!.kept!.discard());
  expect(connection?.updateRefused).toBe(false);
});

it('counts only the resets of the last minute', async () => {
  const now = vi.spyOn(Date, 'now');
  let clock = 5_000_000;
  now.mockImplementation(() => clock);
  const provider = await editSynced('slow-resets', 'Now and then');
  for (let i = 0; i < RESET_LIMIT + 1; i++) {
    await resetBy(provider);
    // Two in the window at most: the second attempt's wait.
    await retryWait(2);
    clock += RESET_WINDOW_MS / 2 + 1;
  }
  expect(providers.at(-1)).toBe(provider);
  expect(provider.reattached()).toBe(RESET_LIMIT + 1);
});

/** A board as the server has it, with a title. */
async function openFromServer(id: string, serverTitle: string) {
  const server = new Y.Doc();
  server.getMap('meta').set('title', serverTitle);
  const state = Y.encodeStateAsUpdate(server);
  const provider = await open(id);
  await act(async () => {
    provider.onAuthenticated({ scope: 'read-write' });
    Y.applyUpdate(provider.document, state, provider.self);
    provider.onSynced();
  });
  await settle();
  return { provider, state };
}

it('reloads a board reset again and again from the server with its values intact', async () => {
  const { provider, state } = await openFromServer('reset-key', 'Original');
  await act(async () => {
    connection!.store.doc.getMap('meta').set('title', 'Changed here');
    provider.emit('unsyncedChanges', { number: 1 });
  });
  for (let i = 0; i < RESET_LIMIT; i++) await resetBy(provider);
  await settle();
  const reopened = providers.at(-1)!;
  expect(reopened).not.toBe(provider);
  await act(async () => {
    reopened.onAuthenticated({ scope: 'read-write' });
    Y.applyUpdate(reopened.document, state, reopened.self);
    reopened.onSynced();
  });
  await settle();
  // The refused change of the title is set aside; the server's title stays.
  expect(title()).toBe('Original');
  expect(connection?.kept).toBeTruthy();

  // Reset again with nothing unconfirmed: no reload loop, the board waits offline.
  for (let i = 1; i <= RESET_LIMIT; i++) {
    await resetBy(reopened);
    if (i < RESET_LIMIT) await retryWait(i);
  }
  await settle();
  expect(providers.at(-1)).toBe(reopened);
  expect(reopened.reattached()).toBe(RESET_LIMIT - 1);
  expect(connection?.status).toBe('offline');
  expect(connection?.retrying).toBe(false);
});

it('does not reload a board reset again and again without unconfirmed edits', async () => {
  const { provider } = await openFromServer('reset-clean', 'Server title');
  for (let i = 0; i < RESET_LIMIT; i++) await resetBy(provider);
  await settle();
  expect(providers.at(-1)).toBe(provider);
  expect(connection?.status).toBe('offline');
  expect(connection?.kept).toBeFalsy();
  expect(connection?.updateRefused).toBeFalsy();
  expect(title()).toBe('Server title');
});

it('counts a merge of set-aside edits refused when the server resets the board', async () => {
  const { provider } = await openFromServer('reset-merge', 'Merged into');
  const other = new Y.Doc();
  other.getMap('meta').set('subtitle', 'From the device');
  let merging!: Promise<void>;
  await act(async () => {
    merging = connection!.merge!(Y.encodeStateAsUpdate(other));
  });
  const outcome = merging.then(
    () => 'resolved',
    (err: { reason?: string }) => err.reason,
  );
  await resetBy(provider);
  // The retry's handshake counts back to zero: that is not the server taking the merge.
  await act(async () => {
    provider.onSynced();
    provider.emit('unsyncedChanges', { number: 0 });
  });
  expect(await outcome).toBe('refused');
});

it('stays gone when the socket of a deleted board syncs again (#951)', async () => {
  const { provider } = await openFromServer('gone-sync', 'Gone');
  await act(async () =>
    provider.onStateless({ payload: JSON.stringify({ type: 'boardGone', reason: 'deleted' }) }),
  );
  await act(async () => provider.onSynced());
  expect(connection?.status).toBe('denied');
  expect(connection?.gone).toBe('deleted');
});

it('waits offline after resets without edits, then tries again on its own or when back online', async () => {
  const { provider } = await openFromServer('reset-pause', 'Paused');
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const run = async () => {
      for (let i = 1; i <= RESET_LIMIT; i++) {
        await resetBy(provider);
        if (i < RESET_LIMIT)
          await act(async () => vi.advanceTimersByTime(2 * RESET_BACKOFF_MS * i));
      }
    };
    await run();
    expect(connection?.status).toBe('offline');
    const before = provider.reattached();
    // The socket stays open, so nothing else would bring the board back.
    await act(async () => vi.advanceTimersByTime(2 * RESET_PAUSE_MS));
    expect(provider.reattached()).toBe(before + 1);
    expect(connection?.status).toBe('connecting');
    // A fresh count: the next reset is retried, not the end of the run.
    await resetBy(provider);
    expect(connection?.retrying).toBe(true);
    await act(async () => vi.advanceTimersByTime(2 * RESET_BACKOFF_MS));
    await act(async () => provider.handshake());
    // A minute later, a new run of resets.
    await act(async () => vi.advanceTimersByTime(RESET_WINDOW_MS));
    await run();
    expect(connection?.status).toBe('offline');
    const paused = provider.reattached();
    await act(async () => vi.advanceTimersByTime(RESET_RESUME_MS));
    await act(async () => window.dispatchEvent(new Event('online')));
    await act(async () => vi.advanceTimersByTime(2 * RESET_BACKOFF_MS));
    expect(provider.reattached()).toBe(paused + 1);
  } finally {
    vi.useRealTimers();
  }
});

it('forgets an edit reset long ago once it was saved', async () => {
  const now = vi.spyOn(Date, 'now');
  let clock = 9_000_000;
  now.mockImplementation(() => clock);
  const { provider } = await openFromServer('reset-latch', 'Saved long ago');
  await act(async () => {
    connection!.store.doc.getMap('meta').set('title', 'Edited once');
    provider.emit('unsyncedChanges', { number: 1 });
  });
  await resetBy(provider);
  await retryWait(1);
  // The retry took it: saved.
  await act(async () => {
    provider.handshake();
    provider.confirm();
  });
  clock += RESET_WINDOW_MS * 60;
  for (let i = 1; i <= RESET_LIMIT; i++) {
    await resetBy(provider);
    if (i < RESET_LIMIT) await retryWait(i);
  }
  await settle();
  expect(providers.at(-1)).toBe(provider);
  expect(connection?.kept).toBeFalsy();
  expect(connection?.status).toBe('offline');
});

it('stays signed out when a reset follows the end of the session', async () => {
  const { provider } = await openFromServer('reset-signed-out', 'Signed out');
  await act(async () => provider.onClose({ event: { code: 1000, reason: 'Unauthorized' } }));
  for (let i = 0; i < RESET_LIMIT; i++) await resetBy(provider);
  expect(connection?.status).toBe('signedOut');
  expect(provider.reattached()).toBe(0);
});

it('leaves a socket that drops while signing in again to sign the board in on its return', async () => {
  const { provider } = await openFromServer('reset-drop', 'Dropped');
  await resetBy(provider);
  await retryWait(1);
  expect(provider.reattached()).toBe(1);
  expect(connection?.retrying).toBe(true);
  await act(async () => provider.onDisconnect());
  expect(connection?.status).toBe('offline');
  expect(connection?.retrying).toBe(false);
  // Attached again: the socket's own reconnection signs it in, nothing else attaches it.
  await retryWait(2);
  expect(provider.reattached()).toBe(1);
  expect(provider.attached()).toBe(true);
});

it('tells the server nothing more about a board it closed, so a later visit is not closed (#951)', async () => {
  const { provider } = await openFromServer('closed-by-server', 'Closed');
  await act(async () =>
    provider.onStateless({ payload: JSON.stringify({ type: 'boardGone', reason: 'trash' }) }),
  );
  await act(async () => provider.onClose({ event: { code: 1000, reason: 'Forbidden' } }));
  await close();
  // A close the server queues for a document it no longer has is replayed on the next sign-in
  // of that board on a shared socket, and closes it.
  expect(provider.closesSent()).toBe(0);

  // A board still open on the server is told it is left, as before.
  const open = await openFromServer('left-by-us', 'Open');
  await close();
  expect(open.provider.closesSent()).toBe(1);
});

it('tells the server nothing about a reset board until it signs in again (B2)', async () => {
  const { provider } = await openFromServer('reset-leave', 'Reset');
  await resetBy(provider);
  // Left while waiting to try again: the server already closed it.
  await close();
  expect(provider.closesSent()).toBe(0);

  // Signed in again, it is open on the server: leaving it says so.
  const again = await openFromServer('reset-back', 'Back');
  await resetBy(again.provider);
  await retryWait(1);
  await act(async () => again.provider.handshake());
  await close();
  expect(again.provider.closesSent()).toBe(1);
});

it('sends nothing for a reset board until it signs in again, whose handshake carries the edits (B1)', async () => {
  const { provider } = await openFromServer('reset-quiet', 'Quiet');
  await resetBy(provider);
  expect(provider.attached()).toBe(false);
  const sent = provider.sent();
  // Sent now, the server would queue it and replay it before the next handshake.
  await act(async () => connection!.store.doc.getMap('meta').set('title', 'While waiting'));
  expect(provider.sent()).toBe(sent);
  await retryWait(1);
  expect(provider.attached()).toBe(true);
});

it('sets aside edits made while signing in again, even when a late answer counts back to zero (B1)', async () => {
  const { provider } = await openFromServer('reset-late', 'Late');
  // A reset with nothing of ours unconfirmed.
  await resetBy(provider);
  await act(async () => {
    connection!.store.doc.getMap('meta').set('title', 'Typed while retrying');
    provider.emit('unsyncedChanges', { number: 1 });
  });
  await retryWait(1);
  // The server answers for a message it got after closing the document, before the handshake:
  // Hocuspocus 4.8 says synced, then counts back to zero.
  await act(async () => provider.confirm());
  expect(connection?.retrying).toBe(true);
  // Then refuses the edit again, and again.
  await resetBy(provider);
  await retryWait(2);
  await resetBy(provider);
  await settle();
  expect(providers.at(-1)).not.toBe(provider);
  expect(connection?.kept).toBeTruthy();
  expect(connection?.updateRefused).toBe(true);
});

it('stops trying again once the session ended or the access was lost (M3)', async () => {
  const { provider } = await openFromServer('reset-ended', 'Ended');
  await resetBy(provider);
  await act(async () => provider.onClose({ event: { code: 1000, reason: 'Unauthorized' } }));
  await retryWait(1);
  expect(provider.reattached()).toBe(0);
  expect(connection?.status).toBe('signedOut');

  await close();
  me.get.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  const lost = await openFromServer('pause-lost', 'Lost');
  await act(async () => lost.provider.onAuthenticationFailed({ reason: 'permission-denied' }));
  await settle();
  expect(connection?.status).toBe('offline');
  await act(async () => lost.provider.onClose({ event: { code: 1000, reason: 'Forbidden' } }));
  await act(async () => window.dispatchEvent(new Event('online')));
  expect(lost.provider.reattached()).toBe(0);
  expect(connection?.status).toBe('denied');
});

it('spreads the retries of boards on a shared socket over twice the wait (M4)', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.9);
  const { provider } = await openFromServer('reset-spread', 'Spread');
  await resetBy(provider);
  await act(() => new Promise((resolve) => setTimeout(resolve, RESET_BACKOFF_MS * 1.5)));
  expect(provider.reattached()).toBe(0);
  await act(() => new Promise((resolve) => setTimeout(resolve, RESET_BACKOFF_MS * 0.5)));
  expect(provider.reattached()).toBe(1);
});

it('tries again later after a sign-in refused for a passing reason, the socket staying open (M4)', async () => {
  me.get.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  const { provider } = await openFromServer('auth-pause', 'Paused');
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await act(async () => provider.onAuthenticationFailed({ reason: 'permission-denied' }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(connection?.status).toBe('offline');
    // Nothing more goes to the server for a document it refused.
    expect(provider.attached()).toBe(false);
    await act(async () => vi.advanceTimersByTime(2 * RESET_PAUSE_MS));
    expect(provider.reattached()).toBe(1);
    expect(connection?.status).toBe('connecting');
  } finally {
    vi.useRealTimers();
  }
});

it('keeps saying a board went whatever the connection says after (#951)', async () => {
  const { provider } = await openFromServer('gone-after', 'Gone');
  await act(async () =>
    provider.onStateless({ payload: JSON.stringify({ type: 'boardGone', reason: 'trash' }) }),
  );
  await act(async () => provider.onAuthenticationFailed({ reason: 'Unauthorized' }));
  await act(async () =>
    provider.onStateless({ payload: JSON.stringify({ type: 'access', readOnly: true }) }),
  );
  expect(connection?.status).toBe('denied');
  expect(connection?.gone).toBe('trash');
});

it('takes a late answer before the handshake for nothing saved, as Hocuspocus 4.8 orders it', async () => {
  const provider = await editSynced('reset-order', 'Not saved yet');
  await resetBy(provider);
  await retryWait(1);
  // Synced, then zero: the answer to a message sent before the server closed the document.
  await act(async () => provider.confirm());
  expect(connection?.status).toBe('connecting');
  expect(connection?.retrying).toBe(true);
  expect(await unsavedLocalBoards(person.id)).toContain('reset-order');
  // The handshake's own sync step 2, then the server takes the edits it carried.
  await act(async () => provider.handshake());
  expect(connection?.status).toBe('synced');
  expect(await unsavedLocalBoards(person.id)).toContain('reset-order');
  await act(async () => provider.confirm());
  await settle();
  expect(await unsavedLocalBoards(person.id)).not.toContain('reset-order');
});

it('takes a socket closing normally for a socket that reconnects, not a board closed by the server', async () => {
  const provider = await editSynced('socket-close', 'Not saved yet');
  for (let i = 1; i <= RESET_LIMIT; i++) {
    await act(async () => provider.closeSocket(1000));
    await retryWait(i);
  }
  await settle();
  expect(providers.at(-1)).toBe(provider);
  expect(provider.attached()).toBe(true);
  expect(provider.reattached()).toBe(0);
  expect(connection?.kept).toBeFalsy();
  expect(connection?.status).toBe('offline');
  // A socket closed because the session ended still says so.
  await act(async () => provider.closeSocket(4401, 'Unauthorized'));
  expect(connection?.status).toBe('signedOut');
});

it('does not set a board aside for resets after its reset edits were saved', async () => {
  const now = vi.spyOn(Date, 'now');
  let clock = 7_000_000;
  now.mockImplementation(() => clock);
  const provider = await editSynced('reset-saved', 'Saved after a reset');
  await resetBy(provider);
  await retryWait(1);
  await act(async () => {
    provider.handshake();
    provider.confirm();
  });
  // Within the minute, resets with nothing of ours unconfirmed.
  for (let i = 2; i <= RESET_LIMIT; i++) {
    clock += 1000;
    await resetBy(provider);
    if (i < RESET_LIMIT) await retryWait(i);
  }
  await settle();
  expect(providers.at(-1)).toBe(provider);
  expect(connection?.kept).toBeFalsy();
  expect(connection?.updateRefused).toBeFalsy();
  expect(connection?.status).toBe('offline');
});

it('waits a while before the network or the tab coming back cuts a pause short, then spreads it', async () => {
  const { provider } = await openFromServer('resume-spread', 'Resume');
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    for (let i = 1; i <= RESET_LIMIT; i++) {
      await resetBy(provider);
      if (i < RESET_LIMIT) await act(async () => vi.advanceTimersByTime(2 * RESET_BACKOFF_MS * i));
    }
    expect(connection?.status).toBe('offline');
    const paused = provider.reattached();
    // Just paused: the tab shown again does not end it.
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => vi.advanceTimersByTime(2 * RESET_BACKOFF_MS));
    expect(provider.reattached()).toBe(paused);
    await act(async () => vi.advanceTimersByTime(RESET_RESUME_MS));
    // Every board on a shared socket hears it: not all at once.
    await act(async () => window.dispatchEvent(new Event('online')));
    expect(provider.reattached()).toBe(paused);
    await act(async () => vi.advanceTimersByTime(2 * RESET_BACKOFF_MS));
    expect(provider.reattached()).toBe(paused + 1);
  } finally {
    vi.useRealTimers();
  }
});

let views: (BoardConnection | null)[] = [];
function TwoViews({ id }: { id: string }) {
  views = [useBoardConnection(id, false), useBoardConnection(id, false)];
  return null;
}
let shared: Record<string, BoardConnection | null> = {};
function SharedBoards({ a, b }: { a: string; b: string }) {
  shared = { [a]: useBoardConnection(a, false, true), [b]: useBoardConnection(b, false, true) };
  return null;
}
async function mount(element: React.ReactElement) {
  const div = document.createElement('div');
  document.body.append(div);
  root = createRoot(div);
  await act(async () => root!.render(element));
  await settle();
  const opened = providers.slice(-2);
  await act(async () => {
    for (const provider of opened) {
      provider.onAuthenticated({ scope: 'read-write' });
      provider.onSynced();
    }
  });
  return opened;
}

it('counts the resets of each view of a board on its own', async () => {
  const [first, second] = await mount(<TwoViews id="two-views" />);
  // The server closing both views at once is one reset for each.
  await resetBy(first!);
  await resetBy(second!);
  await retryWait(1);
  await resetBy(first!);
  expect(views[0]?.status).toBe('connecting');
  expect(views[0]?.retrying).toBe(true);
});

it('resets one board of a shared socket and leaves the other open on the server', async () => {
  const [a, b] = await mount(<SharedBoards a="shared-a" b="shared-b" />);
  expect(a!.attached()).toBe(true);
  expect(b!.attached()).toBe(true);
  await resetBy(a!);
  expect(a!.attached()).toBe(false);
  expect(b!.attached()).toBe(true);
  expect(shared['shared-a']?.retrying).toBe(true);
  expect(shared['shared-b']?.status).toBe('synced');
  await close();
  // Only the board the server still has open is told it is left.
  expect(a!.closesSent()).toBe(0);
  expect(b!.closesSent()).toBe(1);
});

it('says the server refused the edits only once they are set aside', async () => {
  // Edits set aside earlier are still on the device.
  const earlier = new Y.Doc();
  earlier.getMap('meta').set('subtitle', 'Set aside earlier');
  await keepAside(person.id, 'refused-full', earlier);
  const provider = await editSynced('refused-full', 'Refused, the disk full');
  expect(connection?.kept).toBeTruthy();
  diskFull.on = true;
  for (let i = 1; i <= RESET_LIMIT; i++) {
    await resetBy(provider);
    if (i < RESET_LIMIT) await retryWait(i);
  }
  await settle();
  expect(providers.at(-1)).not.toBe(provider);
  expect(connection?.updateRefused).toBe(false);
});

it('sends the offline edits of a closed tab from the tab still open', async () => {
  // Two tabs on one board, both opened before the network went.
  const mount = async () => {
    const tab = createRoot(document.createElement('div'));
    await act(async () => tab.render(<Board id="two-tabs" />));
    await settle();
    const provider = providers.at(-1) as Provider;
    await act(async () => {
      provider.onAuthenticated({ scope: 'read-write' });
      provider.onSynced();
      provider.confirm();
      provider.onDisconnect();
    });
    return { tab, provider, meta: provider.document.getMap('meta') };
  };
  const closed = await mount();
  const open = await mount();
  await act(async () => closed.meta.set('first', 'Offline, in the closed tab'));
  await act(async () => open.meta.set('second', 'Offline, in the open tab'));
  await act(async () => closed.tab.unmount());
  cachedBoards.clear();
  await settle();
  // The network is back, and the server confirms what the open tab holds.
  const sent = open.provider.sent();
  await act(async () => {
    open.provider.onSynced();
    open.provider.confirm();
  });
  await act(() =>
    vi.waitFor(() => expect(open.meta.get('first')).toBe('Offline, in the closed tab')),
  );
  expect(open.provider.sent()).toBe(sent + 1);
  expect(await unsavedLocalBoards(person.id)).toContain('two-tabs');
  // Confirmed too: nothing is unsaved any more.
  await act(async () => open.provider.confirm());
  await vi.waitFor(async () =>
    expect(await unsavedLocalBoards(person.id)).not.toContain('two-tabs'),
  );
  await act(async () => open.tab.unmount());
});

it('leaves no copy unsaved once the server confirmed the edits while it opened', async () => {
  const provider = await openHeld('confirmed-early');
  // Confirmed right after the copy was flagged, before the board is stored in it.
  let flagged = false;
  const { put } = IDBObjectStore.prototype;
  const set = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    ...args
  ) {
    set.mockRestore();
    flagged = args[0] === 1;
    this.transaction.addEventListener('complete', () => provider.confirm());
    return put.apply(this, args);
  });
  await act(async () => provider.letGo());
  await settle();
  expect(flagged).toBe(true);
  await reload();
  expect(await unsavedLocalBoards(person.id)).not.toContain('confirmed-early');
  await sweepLocalBoards();
  await open('confirmed-early');
  expect(title()).toBeUndefined();
});

/** An edit made while the copy waits for its lock, as on a slow device, until `letGo`. */
async function openHeld(id: string) {
  const letGo = holdLock(copyOf(id));
  const provider = await open(id);
  await act(async () => {
    provider.onAuthenticated({ scope: 'read-write' });
    provider.document.getMap('meta').set('title', 'Confirmed');
    provider.emit('unsyncedChanges', { number: 1 });
  });
  return { confirm: provider.confirm, letGo };
}

const FROZEN = { payload: JSON.stringify({ type: 'writeRefused', reason: 'frozen' }) };
const copyOf = (id: string) => localBoardName(person.id, id);
const asideOf = async (id: string) => (await onDevice(`inkadra-kept:${person.id}:${id}`))?.meta;
const until = (check: () => unknown) =>
  vi.waitFor(
    async () => {
      await settle();
      await check();
    },
    { timeout: 10_000 },
  );
const show = (id: string) => root!.render(<Board id={id} />);
const typeIn = (provider: Provider, key: string, value: string) =>
  provider.document.getMap('meta').set(key, value);
/** Opens a board with offline edits in its copy, its lock held, and types an edit meanwhile. */
async function openSlow(id: string) {
  await editOffline(id, 'In the copy');
  await reload();
  const letGo = holdLock(copyOf(id));
  const provider = await open(id);
  await act(async () => {
    provider.onAuthenticated({ scope: 'read-write' });
    typeIn(provider, 'author', 'Typed');
  });
  return { provider, letGo };
}
const everything = { title: 'In the copy', author: 'Typed' };
/** Runs `then` as the copy reaches the board, or once it stores the board, before it has. */
function atOpening(provider: Provider, moment: 'merged' | 'storing', then: () => void) {
  const { document: doc } = provider;
  if (moment === 'merged') {
    const merged = (_update: Uint8Array, origin: unknown) => {
      if (typeof origin !== 'symbol') return;
      doc.off('update', merged);
      then();
    };
    doc.on('update', merged);
    return;
  }
  // The persistence that stores the board follows its end.
  const on = doc.on.bind(doc) as (...args: unknown[]) => unknown;
  (doc as { on: unknown }).on = (...args: unknown[]) => {
    if (args[0] === 'destroy') queueMicrotask(then);
    return on(...args);
  };
}

/** The server refuses the board while its copy still opens. */
it.each([
  ['at the size limit, before the copy is read', 'unread', 'frozen'],
  ['again and again, before the copy is read', 'unread', 'reset'],
  ['at the size limit, as the copy reaches the board', 'merged', 'frozen'],
  ['at the size limit, as the copy stores the board', 'storing', 'frozen'],
] as const)('sets all edits aside once when refused %s', async (_name, moment, refusal) => {
  const id = `opening-${moment}-${refusal}`;
  const { provider, letGo } = await openSlow(id);
  const opened = providers.length;
  const refuse = () => {
    if (refusal === 'frozen') provider.onStateless(FROZEN);
    else for (let i = 0; i < RESET_LIMIT; i++) provider.closeDocument(RESET_REASON);
  };
  if (moment === 'unread') await act(async () => refuse());
  else atOpening(provider, moment, refuse);
  if (moment === 'unread') {
    await settle();
    // Reopened at once, whatever the copy waits for.
    expect(providers.length).toBe(opened + 1);
  }
  const sent = provider.sent();
  await act(async () => letGo());
  await until(async () => expect(await asideOf(id)).toMatchObject(everything));
  await until(async () => expect((await onDevice(copyOf(id)))?.unsaved).not.toBe(1));
  await until(() => expect(connection?.kept).toBeTruthy());
  // One reload. Neither the refused board nor the reopened one sends any of it again.
  expect(providers.length).toBe(opened + 1);
  if (moment === 'unread') expect(provider.sent()).toBe(sent);
  expect(connection?.store.doc.getMap('meta').toJSON()).toEqual({});
  expect((await onDevice(copyOf(id)))?.meta ?? {}).toEqual({});
});

it('is refused only once by a server that takes none of the edits', async () => {
  await editOffline('refuses-all', 'In the copy');
  await reload();
  let refusals = 0;
  const { push } = providers;
  vi.spyOn(providers, 'push').mockImplementation((...added) => {
    for (const provider of added)
      provider.document.on('update', (_update: Uint8Array, origin: unknown) => {
        const held = Object.keys(provider.document.getMap('meta').toJSON()).length > 0;
        if (origin === provider.self || !held || refusals > 10) return;
        refusals++;
        provider.onStateless(FROZEN);
      });
    return push.apply(providers, added);
  });
  await open('refuses-all');
  await until(async () => expect(await asideOf('refuses-all')).toEqual({ title: 'In the copy' }));
  await until(() => expect(connection?.kept).toBeTruthy());
  await settle();
  expect(refusals).toBe(1);
});

it('sets all edits aside when the board is left right after a refusal', async () => {
  const { provider, letGo } = await openSlow('refused-left');
  await act(async () => {
    provider.onStateless(FROZEN);
    show('elsewhere');
  });
  await act(async () => letGo());
  await until(async () => expect(await asideOf('refused-left')).toEqual(everything));
  await until(async () => expect(await onDevice(copyOf('refused-left'))).toBeNull());
  // Not this board's edits.
  expect(connection?.kept).toBeNull();
});

it('sets all edits aside when the copy never opens, and still signs out', async () => {
  const { provider, letGo } = await openSlow('never-opens');
  await act(async () => provider.onStateless(FROZEN));
  await until(async () => expect(await asideOf('never-opens')).toEqual(everything));
  await until(() => expect(connection?.kept).toBeTruthy());
  await clearLocalBoards(person.id);
  expect(await onDevice(copyOf('never-opens'))).toBeNull();
  await act(async () => letGo());
});

it('sets what was typed aside when the device never answers for the copy', async () => {
  await editOffline('blocked', 'In the copy');
  await reload();
  const provider = await open('blocked');
  await act(async () => typeIn(provider, 'author', 'Typed'));
  await until(async () => expect((await onDevice(copyOf('blocked')))?.meta).toEqual(everything));
  const { open: answer } = indexedDB;
  const silent = vi
    .spyOn(indexedDB, 'open')
    .mockImplementation((...args) =>
      args[0] === copyOf('blocked') ? ({} as IDBOpenDBRequest) : answer.apply(indexedDB, args),
    );
  const opened = providers.length;
  await act(async () => provider.onStateless(FROZEN));
  await until(() => expect(connection?.kept).toBeTruthy());
  expect(providers.length).toBe(opened + 1);
  expect(title()).toBeUndefined();
  silent.mockRestore();
  expect(await asideOf('blocked')).toEqual(everything);
  await clearLocalBoards(person.id);
});

it('keeps what a board left while its copy stores it had', async () => {
  const { provider, letGo } = await openSlow('left-storing');
  atOpening(provider, 'storing', () => flushSync(() => show('elsewhere')));
  await act(async () => letGo());
  await until(async () =>
    expect(await onDevice(copyOf('left-storing'))).toEqual({ meta: everything, unsaved: 1 }),
  );
  await until(async () => expect(await lockFree(copyOf('left-storing'))).toBe(true));
});

it('sets the copy of a lost board aside when the board is left as its copy opens', async () => {
  for (const moment of ['merged', 'storing'] as const) {
    const id = `lost-${moment}`;
    const { provider, letGo } = await openSlow(id);
    atOpening(provider, moment, () => {
      provider.onAuthenticationFailed({ reason: 'Forbidden' });
      flushSync(() => show('elsewhere'));
    });
    await act(async () => letGo());
    await until(async () => expect(await asideOf(id)).toEqual(everything));
    await until(async () => expect(await onDevice(copyOf(id))).toBeNull());
    expect(await lockFree(copyOf(id))).toBe(true);
    await close();
  }
});

it('sets a copy of a newer build aside whole, lost while it opens or refused beside it', async () => {
  for (const refusal of ['lost', 'frozen'] as const) {
    const id = `newer-${refusal}`;
    const ahead = new Y.Doc();
    const writer = await openLocalBoard(copyOf(id), id, ahead, () => {});
    ahead.getMap('meta').set('schemaVersion', 9999);
    ahead.getMap('meta').set('title', 'Newer build');
    writer.mark(true);
    await until(async () => expect((await onDevice(copyOf(id)))?.unsaved).toBe(1));
    await writer.close();
    const letGo = holdLock(copyOf(id));
    const provider = await open(id);
    await act(async () => {
      if (refusal === 'lost') provider.onAuthenticationFailed({ reason: 'Forbidden' });
      else {
        provider.onAuthenticated({ scope: 'read-write' });
        typeIn(provider, 'author', 'Typed');
      }
    });
    await act(async () => letGo());
    if (refusal === 'frozen') {
      await until(() => expect(connection?.schemaTooNew).toBe(true));
      await act(async () => provider.onStateless(FROZEN));
    }
    await until(async () =>
      expect(await asideOf(id)).toMatchObject({
        title: 'Newer build',
        ...(refusal === 'frozen' && { author: 'Typed' }),
      }),
    );
    await close();
  }
});

it('sets aside what a closed tab left in the copy of a refused board', async () => {
  const tab = createRoot(document.createElement('div'));
  await act(async () => tab.render(<Board id="closed-tab" />));
  await settle();
  const closed = providers.at(-1)!;
  const provider = await open('closed-tab');
  await act(async () => typeIn(closed, 'title', 'In the copy'));
  await until(async () => expect((await onDevice(copyOf('closed-tab')))?.unsaved).toBe(1));
  await act(async () => tab.unmount());
  cachedBoards.clear();
  await act(async () => {
    provider.onAuthenticated({ scope: 'read-write' });
    typeIn(provider, 'author', 'Typed');
    provider.onStateless(FROZEN);
  });
  await until(async () => expect(await asideOf('closed-tab')).toEqual(everything));
});

it('sets a withheld copy aside at the next refusal, then keeps later edits on the device', async () => {
  await editOffline('withheld', 'In the copy');
  await reload();
  const provider = await open('withheld');
  diskFull.on = true;
  await act(async () => provider.onStateless(FROZEN));
  await settle();
  diskFull.on = false;
  const again = providers.at(-1)!;
  expect(again).not.toBe(provider);
  await act(async () => {
    again.onAuthenticated({ scope: 'read-write' });
    typeIn(again, 'author', 'Typed');
    again.onStateless(FROZEN);
  });
  await until(async () => expect(await asideOf('withheld')).toEqual(everything));
  await until(async () => expect((await onDevice(copyOf('withheld')))?.unsaved).not.toBe(1));
  await act(async () => typeIn(providers.at(-1)!, 'title', 'Edited later'));
  await until(async () =>
    expect(await onDevice(copyOf('withheld'))).toEqual({
      meta: { title: 'Edited later' },
      unsaved: 1,
    }),
  );
});

it('leaves the notice of the board on screen to what ends late on another one', async () => {
  for (const id of ['on-screen', 'discarded']) {
    const aside = new Y.Doc();
    aside.getMap('meta').set('title', id);
    await keepAside(person.id, id, aside);
  }
  await editOffline('left-behind', 'In the copy');
  await reload();
  const provider = await open('left-behind');
  await act(async () => {
    provider.onStateless(FROZEN);
    show('on-screen');
  });
  await until(async () => expect(await asideOf('left-behind')).toEqual({ title: 'In the copy' }));
  await until(() => expect(connection?.kept).toBeTruthy());
  await close();

  await open('discarded');
  await until(() => expect(connection?.kept).toBeTruthy());
  // Another tab has it open: the deletion waits.
  const reading = await new Promise<IDBDatabase>((resolve) => {
    const request = indexedDB.open(`inkadra-kept:${person.id}:discarded`);
    request.onsuccess = () => resolve(request.result);
  });
  const discarding = connection!.kept!.discard();
  await act(async () => show('on-screen'));
  await until(() => expect(connection?.kept).toBeTruthy());
  reading.close();
  await act(async () => discarding);
  await settle();
  expect(connection?.kept).toBeTruthy();
});

it('sets a refused board aside once, also when its access is lost right after', async () => {
  await editOffline('refused-lost', 'In the copy');
  await reload();
  const provider = await open('refused-lost');
  const deletions = vi.spyOn(indexedDB, 'deleteDatabase');
  await act(async () => {
    provider.onStateless(FROZEN);
    provider.onStateless({ payload: JSON.stringify({ type: 'boardGone', reason: 'trash' }) });
  });
  await until(async () => expect(await asideOf('refused-lost')).toEqual({ title: 'In the copy' }));
  await settle();
  expect(deletions).toHaveBeenCalledOnce();
});

it('leaves no copy unsaved when an edit typed as it stores the board is confirmed at once', async () => {
  await editOffline('typed-storing', 'Saved');
  await reload();
  await open('typed-storing');
  await act(async () => providers.at(-1)!.confirm());
  await until(async () => expect((await onDevice(copyOf('typed-storing')))?.unsaved).toBe(0));
  await reload();
  const letGo = holdLock(copyOf('typed-storing'));
  const provider = await open('typed-storing');
  await act(async () => {
    provider.onAuthenticated({ scope: 'read-write' });
    provider.onSynced();
  });
  atOpening(provider, 'storing', () => {
    typeIn(provider, 'author', 'Typed');
    provider.confirm();
  });
  await act(async () => letGo());
  await until(async () =>
    expect(await onDevice(copyOf('typed-storing'))).toEqual({
      meta: { title: 'Saved', author: 'Typed' },
      unsaved: 0,
    }),
  );
});

it('lets the lock of a lost board go while its screen stays, its copy just open', async () => {
  await editOffline('lost-stays', 'In the copy');
  await reload();
  const letGo = holdLock(copyOf('lost-stays'));
  const provider = await open('lost-stays');
  // The copy cannot be set aside, so nothing else closes it.
  diskFull.on = true;
  openHook.after = (doc) => {
    if (doc === provider.document) provider.onAuthenticationFailed({ reason: 'Forbidden' });
  };
  await act(async () => letGo());
  await until(() => expect(connection?.status).toBe('denied'));
  openHook.after = null;
  await until(async () => expect(await lockFree(copyOf('lost-stays'))).toBe(true));
  expect(await onDevice(copyOf('lost-stays'))).toMatchObject({ unsaved: 1 });
});

it('ends the session quietly when the copies cannot be listed', async () => {
  const provider = await open('unlisted');
  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);
  vi.spyOn(indexedDB, 'databases').mockRejectedValue(new DOMException('List failed'));
  await act(async () => provider.onClose({ event: { code: 1000, reason: 'Unauthorized' } }));
  await settle();
  process.off('unhandledRejection', unhandled);
  expect(connection?.status).toBe('signedOut');
  expect(unhandled).not.toHaveBeenCalled();
});

/**
 * The device has no room for the edits: the waits between its retries, and nothing else, run on a
 * clock of the test. IndexedDB goes on by itself.
 */
function retryClock() {
  const { setTimeout: wait, clearTimeout: clear } = globalThis;
  let now = 0;
  let last = 1e9;
  const timers = new Map<unknown, { at: number; run: () => void }>();
  /** How long each wait was, but for those given up. */
  const waits = new Map<unknown, number>();
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms = 0) => {
    if (ms < STORE_RETRY_MS || ms > STORE_RETRY_MAX_MS) return wait(run, ms);
    timers.set(++last, { at: now + ms, run });
    waits.set(last, ms);
    return last;
  }) as typeof setTimeout);
  vi.spyOn(globalThis, 'clearTimeout').mockImplementation((id) => {
    if (timers.delete(id)) waits.delete(id);
    else clear(id as number);
  });
  const fire = (ms: number) => {
    now += ms;
    for (const [id, { at, run }] of [...timers]) if (at <= now && timers.delete(id)) run();
  };
  const pass = async (ms: number) => {
    await act(async () => fire(ms));
    await settle();
  };
  return { waits: () => [...waits.values()], fire, pass, armed: () => timers.size };
}
/** A board the server and the device have, then offline. */
async function openedOffline(id: string) {
  const provider = await open(id);
  await act(async () => {
    provider.onAuthenticated({ scope: 'read-write' });
    provider.onSynced();
    provider.confirm();
    provider.onDisconnect();
  });
  return provider;
}
/** What the file handed to the browser brings back into the board. */
async function downloaded(id: string) {
  let blob: Blob | undefined;
  vi.spyOn(URL, 'createObjectURL').mockImplementation((file) => {
    blob = file as Blob;
    return 'blob:edits';
  });
  expect(await connection?.unstored?.download()).toBe(true);
  const board = new Y.Doc();
  Y.applyUpdate(board, keptFileUpdate(await (blob as Blob).text(), id));
  return board.getMap('meta').toJSON();
}

it('says offline edits do not fit on the device, until there is room again', async () => {
  const clock = retryClock();
  const provider = await openedOffline('full-later');
  await act(async () => typeIn(provider, 'title', 'Fits'));
  await settle();
  expect(connection?.unstored).toBeNull();
  const free = fillDisk();
  await act(async () => typeIn(provider, 'author', 'Does not fit'));
  await until(() => expect(connection?.unstored?.why).toBe('full'));
  const said = connection?.unstored;
  // Read from the board: nothing of it is on the device.
  expect(await downloaded('full-later')).toEqual({ title: 'Fits', author: 'Does not fit' });
  // Tried again in vain, it is still the same failure.
  await clock.pass(STORE_RETRY_MS);
  expect(connection?.unstored).toBe(said);
  free();
  await clock.pass(2 * STORE_RETRY_MS);
  await until(() => expect(connection?.unstored).toBeNull());
  expect(await onDevice(copyOf('full-later'))).toEqual({
    meta: { title: 'Fits', author: 'Does not fit' },
    unsaved: 1,
  });
  // A new failure is another one.
  const freeAgain = fillDisk();
  await act(async () => typeIn(provider, 'title', 'Does not fit either'));
  await until(() => expect(connection?.unstored?.why).toBe('full'));
  expect(connection?.unstored).not.toBe(said);
  freeAgain();
});

it('says edits typed before the copy opened do not fit, then stores them', async () => {
  const clock = retryClock();
  const { provider, letGo } = await openSlow('full-early');
  const free = fillDisk();
  await act(async () => provider.onDisconnect());
  // Not stored yet, but nothing has failed.
  expect(connection?.unstored?.why).toBeNull();
  await act(async () => letGo());
  await until(() => expect(connection?.unstored?.why).toBe('full'));
  expect((await onDevice(copyOf('full-early')))?.meta).toEqual({ title: 'In the copy' });
  free();
  await clock.pass(STORE_RETRY_MS);
  await until(() => expect(connection?.unstored).toBeNull());
  expect((await onDevice(copyOf('full-early')))?.meta).toEqual(everything);
});

it('says nothing of a full device once the server has the edits, or without any', async () => {
  const free = fillDisk();
  const provider = await openedOffline('full-online');
  await settle();
  expect(connection?.unstored).toBeNull();
  await act(async () => provider.onSynced());
  // Online: the server is about to have it.
  await act(async () => {
    typeIn(provider, 'title', 'Confirmed');
    provider.emit('unsyncedChanges', { number: 1 });
  });
  await settle();
  expect(connection?.unstored).toBeNull();
  await act(async () => provider.confirm());
  await act(async () => provider.onDisconnect());
  await settle();
  expect(connection?.unstored).toBeNull();
  await act(async () => typeIn(provider, 'title', 'Offline'));
  await until(() => expect(connection?.unstored?.why).toBe('full'));
  // Back online, it goes with the confirmation, not before.
  await act(async () => provider.onSynced());
  expect(connection?.unstored?.why).toBe('full');
  await act(async () => provider.confirm());
  expect(connection?.unstored).toBeNull();
  free();
});

it('says nothing when the device is full but its copy already has the edits', async () => {
  await editOffline('full-held', 'Stored before');
  await reload();
  const free = fillDisk();
  await openedOffline('full-held');
  await settle();
  expect(title()).toBe('Stored before');
  expect(connection?.unstored).toBeNull();
  free();
});

/** What the browsers say when they do not allow it. */
const refusesToOpen =
  (error: DOMException, throws = false) =>
  () => {
    if (throws) throw error;
    const request = { error } as unknown as IDBOpenDBRequest;
    queueMicrotask(() => request.onerror?.({ target: request } as unknown as Event));
    return request;
  };
it.each([
  ['no IndexedDB', 'blocked', undefined],
  [
    'Chromium refuses',
    'blocked',
    refusesToOpen(
      new DOMException('The user denied permission to access the database.', 'UnknownError'),
    ),
  ],
  [
    'Firefox refuses',
    'blocked',
    refusesToOpen(
      new DOMException(
        'A mutation operation was attempted on a database that did not allow mutations.',
        'InvalidStateError',
      ),
    ),
  ],
  ['insecure', 'blocked', refusesToOpen(new DOMException('Insecure', 'SecurityError'), true)],
  ['broken', 'failed', refusesToOpen(new DOMException('Internal error.', 'UnknownError'))],
] as const)('says why edits are not on the device: %s, %s', async (_, why, opens) => {
  const reported = process.listeners('unhandledRejection');
  // y-indexeddb leaves a promise of its own rejected.
  process.removeAllListeners('unhandledRejection').on('unhandledRejection', () => {});
  if (opens) vi.spyOn(indexedDB, 'open').mockImplementation(opens);
  else vi.stubGlobal('indexedDB', undefined);
  const provider = await openedOffline('not-allowed');
  await settle();
  // Nothing unsaved.
  expect(connection?.unstored).toBeNull();
  await act(async () => provider.onSynced());
  await act(async () => {
    typeIn(provider, 'title', 'Only here');
    provider.emit('unsyncedChanges', { number: 1 });
  });
  // Online, the server is about to have it.
  expect(connection?.unstored).toBeNull();
  await act(async () => provider.onDisconnect());
  expect(connection?.unstored?.why).toBe(why);
  await act(async () => provider.onSynced());
  await act(async () => provider.confirm());
  expect(connection?.unstored).toBeNull();
  if (!opens) vi.unstubAllGlobals();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  process.removeAllListeners('unhandledRejection');
  for (const listener of reported) process.on('unhandledRejection', listener);
});

it('says edits are not on the device when its copy fails as it is read', async () => {
  const { transaction } = IDBDatabase.prototype;
  vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (
    this: IDBDatabase,
    ...args
  ) {
    const tx = transaction.apply(this, args);
    if (args[1] === 'readwrite') queueMicrotask(() => tx.abort());
    return tx;
  });
  const reported = process.listeners('unhandledRejection');
  // y-indexeddb leaves a promise of its own rejected.
  process.removeAllListeners('unhandledRejection').on('unhandledRejection', () => {});
  const provider = await openedOffline('fails-reading');
  await act(async () => typeIn(provider, 'title', 'Only here'));
  await settle();
  expect(connection?.unstored?.why).toBe('failed');
  process.removeAllListeners('unhandledRejection');
  for (const listener of reported) process.on('unhandledRejection', listener);
});

it('says another reason for the same edits, until they are stored', async () => {
  const provider = await openedOffline('other-reason');
  const free = fillDisk('UnknownError');
  await act(async () => typeIn(provider, 'title', 'Does not fit'));
  await until(() => expect(connection?.unstored?.why).toBe('failed'));
  const first = connection?.unstored;
  fillDisk();
  // The transaction, not the first failure, says why.
  await act(async () => typeIn(provider, 'title', 'Nor does this'));
  await until(() => expect(connection?.unstored?.why).toBe('full'));
  expect(connection?.unstored?.download).toBe(first?.download);
  await act(async () => void indexedDB.deleteDatabase(copyOf('other-reason')));
  await until(() => expect(connection?.unstored?.why).toBe('failed'));
  expect(connection?.unstored?.download).toBe(first?.download);
  free();
});

it('holds refused edits a full device cannot set aside, typed before the copy opened', async () => {
  const clock = retryClock();
  const { provider, letGo } = await openSlow('full-refused');
  const free = fillDisk();
  await act(async () => provider.onStateless(FROZEN));
  await act(async () => letGo());
  await until(() => expect(connection?.unstored?.why).toBe('full'));
  // The board was reopened without them.
  expect(connection?.store.doc.getMap('meta').get('author')).toBeUndefined();
  expect(await downloaded('full-refused')).toEqual({ author: 'Typed' });
  // Still there after a visit elsewhere, and only on its board.
  await act(async () => show('elsewhere'));
  await settle();
  expect(connection?.unstored).toBeNull();
  await act(async () => show('full-refused'));
  await until(() => expect(connection?.unstored?.why).toBe('full'));
  free();
  await clock.pass(STORE_RETRY_MS);
  await until(() => expect(connection?.unstored).toBeNull());
  expect(await asideOf('full-refused')).toMatchObject({ author: 'Typed' });
  expect(connection?.kept).toBeTruthy();
  expect(unkept.size).toBe(0);
});

it('sets nothing aside when a flagged copy holds only an empty Yjs update', async () => {
  const letGo = holdLock(copyOf('empty-flagged'));
  const provider = await open('empty-flagged');
  await act(async () => {
    provider.onAuthenticated({ scope: 'read-write' });
    typeIn(provider, 'title', 'Confirmed early');
    provider.emit('unsyncedChanges', { number: 1 });
  });
  // Right after `openLocalBoard` flags `unsaved = 1` on the still-empty database (before
  // `new IndexeddbPersistence` stores `doc`), the server confirms the edit and revokes access.
  let flagged = false;
  const { put } = IDBObjectStore.prototype;
  const set = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    ...args
  ) {
    set.mockRestore();
    flagged = args[0] === 1;
    this.transaction.addEventListener('complete', () => {
      provider.confirm();
      provider.onAuthenticationFailed({ reason: 'Forbidden' });
    });
    return put.apply(this, args);
  });
  await act(async () => letGo());
  await until(() => expect(connection?.status).toBe('denied'));
  await until(async () => expect(await onDevice(copyOf('empty-flagged'))).toBeNull());
  expect(flagged).toBe(true);
  expect(await keptBoards(person.id)).not.toContain('empty-flagged');
  expect(connection?.kept).toBeNull();
});

/** Fills the disk only once the edit's own write has started: the write is what finds it full. */
async function typeAsItFills(provider: Provider, then: () => void) {
  const free = fillDisk();
  await act(async () => {
    typeIn(provider, 'author', 'Typed as it filled');
    provider.emit('unsyncedChanges', { number: 1 });
    then();
  });
  return free;
}

it.each(['frozen', 'Forbidden'])(
  'holds an edit the server refuses (%s) before the device has said it does not fit',
  async (why) => {
    const id = `full-race-${why}`;
    const provider = await open(id);
    await act(async () => {
      provider.onAuthenticated({ scope: 'read-write' });
      provider.onSynced();
      typeIn(provider, 'title', 'Stored');
      provider.confirm();
    });
    await settle();
    const free = await typeAsItFills(provider, () =>
      why === 'frozen'
        ? provider.onStateless(FROZEN)
        : provider.onAuthenticationFailed({ reason: 'Forbidden' }),
    );
    await until(() => expect(connection?.unstored?.why).toBe('full'));
    expect(await downloaded(id)).toMatchObject({ author: 'Typed as it filled' });
    free();
    unkept.clear();
  },
);

it('does not hold refused edits the copy on the device has', async () => {
  await editOffline('full-has', 'In the copy');
  const free = fillDisk();
  await act(async () => providers.at(-1)?.onStateless(FROZEN));
  await until(async () => expect(await lockFree(copyOf('full-has'))).toBe(true));
  await settle();
  expect(unkept.size).toBe(0);
  expect((await onDevice(copyOf('full-has')))?.meta).toEqual({ title: 'In the copy' });
  free();
});

it('says an edit typed as the copy is flagged does not fit, and tries again', async () => {
  const clock = retryClock();
  await editOffline('full-flagging', 'In the copy');
  // Left and opened again in the same tab: the copy has every edit so far.
  await act(async () => show('elsewhere'));
  await settle();
  let free = () => {};
  const { put } = IDBObjectStore.prototype;
  const flag = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    ...args
  ) {
    flag.mockRestore();
    this.transaction.addEventListener('complete', () => {
      typeIn(providers.at(-1) as Provider, 'author', 'Typed meanwhile');
      free = fillDisk();
    });
    return put.apply(this, args);
  });
  await act(async () => show('full-flagging'));
  await act(async () => providers.at(-1)?.onDisconnect());
  await until(() => expect(connection?.unstored?.why).toBe('full'));
  free();
  await clock.pass(STORE_RETRY_MS);
  await until(() => expect(connection?.unstored).toBeNull());
  expect((await onDevice(copyOf('full-flagging')))?.meta).toMatchObject({
    author: 'Typed meanwhile',
  });
});

it('opens the copy once at a time, and never after the board was left', async () => {
  const clock = retryClock();
  await openedOffline('full-slow');
  // The next opening tells it failed, then takes longer than the wait before a retry.
  await act(async () => show('elsewhere'));
  await settle();
  const late: Array<() => void> = [];
  openHook.after = (doc) =>
    doc === providers.at(-1)?.document
      ? new Promise<void>((resolve) => {
          late.push(resolve);
        })
      : undefined;
  const free = fillDisk();
  await act(async () => show('full-slow'));
  await act(async () => providers.at(-1)?.onDisconnect());
  await until(() => expect(late).toHaveLength(1));
  await act(async () => typeIn(providers.at(-1) as Provider, 'title', 'Does not fit'));
  await until(() => expect(connection?.unstored?.why).toBe('full'));
  free();
  await clock.pass(STORE_RETRY_MS);
  // Still the first one: the second waits for it.
  expect(late).toHaveLength(1);
  await act(async () => late[0]?.());
  await until(() => expect(late).toHaveLength(2));
  openHook.after = null;
  await act(async () => late[1]?.());
  await until(() => expect(connection?.unstored).toBeNull());
  // Left: nobody holds the copy any more.
  await act(async () => show('elsewhere'));
  await until(async () => expect(await lockFree(copyOf('full-slow'))).toBe(true));
});

it('opens nothing again once the board was left', async () => {
  const clock = retryClock();
  const provider = await openedOffline('full-left');
  const free = fillDisk();
  await act(async () => typeIn(provider, 'title', 'Does not fit'));
  await until(() => expect(connection?.unstored?.why).toBe('full'));
  const opened = vi.spyOn(indexedDB, 'open');
  // The board is left as the retry lets the copy go.
  await act(async () => {
    clock.fire(STORE_RETRY_MS);
    show('elsewhere');
  });
  await settle();
  await settle();
  expect(opened.mock.calls.filter(([name]) => name === copyOf('full-left'))).toEqual([]);
  expect(await lockFree(copyOf('full-left'))).toBe(true);
  free();
});

it('tries again less and less often, soon after a new edit, and not without edits', async () => {
  const clock = retryClock();
  const provider = await openedOffline('full-backoff');
  const free = fillDisk();
  await act(async () => typeIn(provider, 'title', 'Does not fit'));
  await until(() => expect(connection?.unstored?.why).toBe('full'));
  for (const wait of [1, 2, 4, 8, 8]) await clock.pass(wait * STORE_RETRY_MS);
  expect(clock.waits()).toEqual([1, 2, 4, 8, 8, 8].map((n) => n * STORE_RETRY_MS));
  await act(async () => typeIn(provider, 'title', 'Edited again'));
  await settle();
  expect(clock.waits().at(-1)).toBe(STORE_RETRY_MS);
  expect(clock.armed()).toBe(1);
  // Hidden, it waits without touching the device.
  const opened = vi.spyOn(indexedDB, 'open');
  const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await clock.pass(STORE_RETRY_MS);
  expect(opened).not.toHaveBeenCalled();
  hidden.mockRestore();
  // Confirmed by the server, then offline again: nothing to store.
  await act(async () => {
    provider.onSynced();
    provider.confirm();
    provider.onDisconnect();
  });
  await clock.pass(STORE_RETRY_MAX_MS);
  expect(opened).not.toHaveBeenCalled();
  expect(clock.armed()).toBe(0);
  free();
});

it('tries to set refused edits aside less and less often, soon after a new edit', async () => {
  const clock = retryClock();
  const { provider, letGo } = await openSlow('full-aside');
  const free = fillDisk();
  await act(async () => provider.onStateless(FROZEN));
  await act(async () => letGo());
  await until(() => expect(connection?.unstored?.why).toBe('full'));
  await clock.pass(STORE_RETRY_MS);
  await clock.pass(2 * STORE_RETRY_MS);
  expect(clock.waits()).toEqual([1, 2, 4].map((n) => n * STORE_RETRY_MS));
  await act(async () => typeIn(providers.at(-1) as Provider, 'title', 'Edited again'));
  expect(clock.waits()).toEqual([1, 2, 1].map((n) => n * STORE_RETRY_MS));
  free();
  await clock.pass(STORE_RETRY_MS);
  await until(() => expect(unkept.size).toBe(0));
  expect(await asideOf('full-aside')).toMatchObject({ author: 'Typed' });
});

it("never shows, nor stores, one person's unstored edits to another account", async () => {
  const clock = retryClock();
  const { provider, letGo } = await openSlow('full-account');
  const free = fillDisk();
  await act(async () => provider.onStateless(FROZEN));
  await act(async () => letGo());
  await until(() => expect(connection?.unstored?.why).toBe('full'));
  // The account changes in place, as a refresh of the session does.
  person.id = 'person-b';
  await act(async () => show('full-account'));
  await settle();
  expect(connection?.unstored).toBeNull();
  free();
  await clock.pass(STORE_RETRY_MAX_MS);
  expect(await asideOf('full-account')).toBeUndefined();
  expect(connection?.kept).toBeNull();
  expect([...unkept.keys()]).toEqual(['person-a:full-account']);
  unkept.clear();
});

it('counts edits only this tab has until they are somewhere else, the board open or left', async () => {
  const clock = retryClock();
  const provider = await openedOffline('full-count');
  expect(unstoredHere.has('person-a:full-count')).toBe(false);
  const free = fillDisk();
  await act(async () => typeIn(provider, 'title', 'Only here'));
  await until(() => expect(unstoredHere.has('person-a:full-count')).toBe(true));
  await act(async () => show('elsewhere'));
  await settle();
  const doc = new Y.Doc();
  Y.applyUpdate(doc, unstoredHere.get('person-a:full-count')?.() as Uint8Array);
  expect(doc.getMap('meta').get('title')).toBe('Only here');
  await act(async () => show('full-count'));
  await act(async () => providers.at(-1)?.onDisconnect());
  await until(() => expect(connection?.unstored?.why).toBe('full'));
  free();
  await clock.pass(STORE_RETRY_MS);
  await until(() => expect(unstoredHere.has('person-a:full-count')).toBe(false));
});

it.each(['the device', 'the server'])(
  'counts edits of a board left on a full disk until %s has them, the board open again',
  async (who) => {
    const id = `full-again-${who.slice(4)}`;
    const key = `person-a:${id}`;
    const provider = await openedOffline(id);
    const free = fillDisk();
    await act(async () => typeIn(provider, 'title', 'Only here'));
    await until(() => expect(unstoredHere.has(key)).toBe(true));
    await act(async () => show('elsewhere'));
    await settle();
    free();
    const letGo = holdLock(copyOf(id));
    await act(async () => show(id));
    await settle();
    // Open again, but neither has them yet.
    const doc = new Y.Doc();
    Y.applyUpdate(doc, unstoredHere.get(key)?.() as Uint8Array);
    expect(doc.getMap('meta').get('title')).toBe('Only here');
    if (who === 'the server')
      await act(async () => {
        providers.at(-1)?.onAuthenticated({ scope: 'read-write' });
        providers.at(-1)?.onSynced();
        providers.at(-1)?.confirm();
      });
    else await act(async () => letGo());
    await until(() => expect(unstoredHere.has(key)).toBe(false));
    await act(async () => letGo());
  },
);

it('leaves the edits of another view of the board counted when it lacks them', async () => {
  const theirs = new Y.Doc();
  theirs.getMap('meta').set('title', 'In the other view');
  const entry = () => Y.encodeStateAsUpdate(theirs);
  unstoredHere.set('person-a:two-views', entry);
  const provider = await openedOffline('two-views');
  await settle();
  expect(provider.document.getMap('meta').get('title')).toBeUndefined();
  expect(unstoredHere.get('person-a:two-views')).toBe(entry);
  unstoredHere.delete('person-a:two-views');
});

/** The browser does not let the page open IndexedDB (y-indexeddb leaves a rejected promise). */
function blockStorage() {
  const reported = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection').on('unhandledRejection', () => {});
  vi.spyOn(indexedDB, 'open').mockImplementation(
    refusesToOpen(new DOMException('Insecure', 'SecurityError'), true),
  );
  return () => {
    process.removeAllListeners('unhandledRejection');
    for (const listener of reported) process.on('unhandledRejection', listener);
  };
}
const refusals = {
  frozen: (provider: Provider) => provider.onStateless(FROZEN),
  resets: (provider: Provider) => {
    for (let i = 0; i < RESET_LIMIT; i++) provider.closeDocument(RESET_REASON);
  },
  Forbidden: (provider: Provider) => provider.onAuthenticationFailed({ reason: 'Forbidden' }),
  gone: (provider: Provider) =>
    provider.onStateless({ payload: JSON.stringify({ type: 'boardGone', reason: 'trash' }) }),
};
it.each(
  (['blocked', 'failed'] as const).flatMap((why) =>
    (Object.keys(refusals) as (keyof typeof refusals)[]).map((refusal) => [why, refusal] as const),
  ),
)('holds edits the server refuses while the device storage is %s: %s', async (why, refusal) => {
  const id = `held-${why}-${refusal}`;
  const clock = retryClock();
  const restore = why === 'blocked' ? blockStorage() : fillDisk('UnknownError');
  const provider = await open(id);
  await act(async () => {
    provider.onAuthenticated({ scope: 'read-write' });
    provider.onSynced();
    typeIn(provider, 'title', 'Refused');
    provider.emit('unsyncedChanges', { number: 1 });
  });
  await settle();
  await act(async () => refusals[refusal](provider));
  await until(() => expect(connection?.unstored?.why).toBe(why));
  expect(await downloaded(id)).toEqual({ title: 'Refused' });
  // Signing out asks about them.
  expect(unkept.has(`person-a:${id}`)).toBe(true);
  // Trying again is of no use where the browser does not allow it.
  expect(clock.armed()).toBe(why === 'blocked' ? 0 : 1);
  restore();
  if (why === 'blocked') return;
  await clock.pass(STORE_RETRY_MS);
  await until(() => expect(unkept.size).toBe(0));
  expect(await asideOf(id)).toMatchObject({ title: 'Refused' });
});

it('does not hold refused edits of a person who signed out', async () => {
  const restore = blockStorage();
  const provider = await openedOffline('held-signed-out');
  await act(async () => typeIn(provider, 'title', 'Given up'));
  signedOut.add('person-a');
  await act(async () => provider.onStateless(FROZEN));
  await settle();
  expect(unkept.size).toBe(0);
  restore();
});

it('says the browser does not allow it when even looking for IndexedDB throws', async () => {
  const native = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB') as PropertyDescriptor;
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    get: () => {
      throw new DOMException('Access is denied for this document.', 'SecurityError');
    },
  });
  const provider = await openedOffline('no-getter');
  await act(async () => typeIn(provider, 'title', 'Only here'));
  await settle();
  const why = connection?.unstored?.why;
  Object.defineProperty(globalThis, 'indexedDB', native);
  expect(why).toBe('blocked');
});

it('does not say a stored edit is not, after only the flag of the copy failed', async () => {
  const provider = await open('flag-failed');
  await settle();
  await act(async () => {
    provider.onAuthenticated({ scope: 'read-write' });
    provider.onSynced();
    typeIn(provider, 'title', 'Confirmed');
  });
  await settle();
  const { put } = IDBObjectStore.prototype;
  let failed = 0;
  const flag = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    ...args
  ) {
    const request = put.apply(this, args);
    if (args[0] === 0) {
      failed++;
      request.addEventListener('error', (event) => event.preventDefault());
      this.transaction.abort();
    }
    return request;
  });
  await act(async () => provider.confirm());
  await settle();
  flag.mockRestore();
  expect(failed).toBe(1);
  await act(async () => provider.onDisconnect());
  await act(async () => typeIn(provider, 'author', 'Stored'));
  await settle();
  expect(connection?.unstored).toBeNull();
  expect(await onDevice(copyOf('flag-failed'))).toEqual({
    meta: { title: 'Confirmed', author: 'Stored' },
    unsaved: 1,
  });
});

it('stores an edit that failed with the next one, and only then says so', async () => {
  const provider = await openedOffline('failed-once');
  await settle();
  const free = fillDisk('UnknownError');
  await act(async () => typeIn(provider, 'title', 'Failed'));
  await until(() => expect(connection?.unstored?.why).toBe('failed'));
  free();
  // The server's own updates do not bring it.
  const server = new Y.Doc();
  server.getMap('meta').set('from', 'server');
  await act(async () =>
    Y.applyUpdate(provider.document, Y.encodeStateAsUpdate(server), provider.self),
  );
  await settle();
  expect(connection?.unstored?.why).toBe('failed');
  await act(async () => typeIn(provider, 'author', 'Stored'));
  await until(() => expect(connection?.unstored).toBeNull());
  expect(await onDevice(copyOf('failed-once'))).toEqual({
    meta: { title: 'Failed', author: 'Stored', from: 'server' },
    unsaved: 1,
  });
});

it('ends its opening, and lets the lock go, when the copy fails as it is stored', async () => {
  const seeded = new Y.Doc();
  seeded.getMap('meta').set('seed', '1');
  cachedBoards.set(`${person.id}:fails-storing`, {
    update: Y.encodeStateAsUpdate(seeded),
    readOnly: false,
    unsaved: false,
  });
  const { transaction } = IDBDatabase.prototype;
  let writes = 0;
  vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (
    this: IDBDatabase,
    ...args
  ) {
    const tx = transaction.apply(this, args);
    // The first readwrite transaction stores the board on open.
    if (this.name === copyOf('fails-storing') && args[1] === 'readwrite' && ++writes === 1)
      queueMicrotask(() => tx.abort());
    return tx;
  });
  const provider = await openedOffline('fails-storing');
  await settle();
  expect(writes).toBe(1);
  await act(async () => typeIn(provider, 'title', 'Stored after all'));
  await settle();
  expect(connection?.unstored).toBeNull();
  expect((await onDevice(copyOf('fails-storing')))?.meta).toMatchObject({
    title: 'Stored after all',
  });
  await act(async () => show('elsewhere'));
  await until(async () => expect(await lockFree(copyOf('fails-storing'))).toBe(true));
});

it('says so when the session ends online with an edit neither has', async () => {
  const restore = blockStorage();
  const provider = await open('expired');
  await act(async () => {
    provider.onAuthenticated({ scope: 'read-write' });
    provider.onSynced();
    typeIn(provider, 'title', 'Not sent');
    provider.emit('unsyncedChanges', { number: 1 });
  });
  await settle();
  expect(connection?.status).toBe('synced');
  expect(connection?.unstored).toBeNull();
  await act(async () => provider.onClose({ event: { code: 1000, reason: 'Unauthorized' } }));
  await settle();
  expect(connection?.status).toBe('signedOut');
  expect(connection?.unstored?.why).toBe('blocked');
  expect(await downloaded('expired')).toEqual({ title: 'Not sent' });
  restore();
});

it('does not get stuck in opening when migrating an older unsaved copy fails on a full disk', async () => {
  const id = 'migrated-full-disk';
  const old = new Y.Doc();
  old.getMap('meta').set('schemaVersion', 25);
  old.getMap('meta').set('title', 'Older unsaved');
  const writer = await openLocalBoard(copyOf(id), id, old, () => {});
  writer.mark(true);
  await settle();
  await writer.close();

  const free = fillDisk();
  try {
    const provider = await open(id);
    await act(async () => provider.onDisconnect());
    await settle();
    expect(title()).toBe('Older unsaved');
    // The disk copy already holds all edits (only writing the deterministic migration failed),
    // so `unstored` must resolve to null instead of staying stuck at `{ why: null }` ('opening').
    expect(connection?.unstored).toBeNull();
  } finally {
    free();
  }
});

it('does not leak limited, kept, or refused board state when another tab switches accounts', async () => {
  // 1. Size-limited + kept state from person-a must not carry over to person-b on the same board.
  const limitedId = 'acct-switch-limited';
  const provider = await editSynced(limitedId, 'Limited draft');
  await act(async () =>
    provider.onStateless({ payload: JSON.stringify({ type: 'writeRefused', reason: 'frozen' }) }),
  );
  await settle();
  expect(connection?.sizeLimited).toBe(true);
  expect(connection?.kept).toBeTruthy();

  person.id = 'person-b';
  await act(async () => root!.render(<Board id={limitedId} />));
  await settle();
  expect(connection?.sizeLimited).toBe(false);
  expect(connection?.kept).toBeNull();
  expect(connection?.updateRefused).toBe(false);
  await close();

  // 2. Repeated-reset refused + kept state from person-a must not carry over to person-b,
  // even when person-a's keepAside write finishes after the account switch.
  person.id = 'person-a';
  const refusedId = 'acct-switch-refused';
  const now = vi.spyOn(Date, 'now');
  let clock = 9_000_000;
  now.mockImplementation(() => clock);
  const refusedProvider = await editSynced(refusedId, 'Refused draft');
  for (let attempt = 1; attempt < RESET_LIMIT; attempt++) {
    await resetBy(refusedProvider);
    await retryWait(attempt);
    await act(async () => refusedProvider.handshake());
    clock += 1000;
  }
  let releaseKeepAside!: () => void;
  const keepAsidePaused = new Promise<void>((resolve) => {
    releaseKeepAside = resolve;
  });
  keepAsideHook.before = () => keepAsidePaused;

  await resetBy(refusedProvider);
  await settle();

  // Switch accounts on the same mounted board while person-a's keepAside is still in flight.
  person.id = 'person-b';
  await act(async () => root!.render(<Board id={refusedId} />));
  await settle();
  releaseKeepAside();
  keepAsideHook.before = null;
  await settle();

  expect(connection?.kept).toBeNull();
  expect(connection?.updateRefused).toBe(false);
  expect(connection?.sizeLimited).toBe(false);
});
