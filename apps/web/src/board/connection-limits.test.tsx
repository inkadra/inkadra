// @vitest-environment happy-dom
import { createElement, deleteElements, updateElements } from '@inkadra/canvas-core';
import { readElement, roots } from '@inkadra/doc-schema';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { type BoardConnection, cachedBoards, useBoardConnection } from './connection.ts';

const mocks = vi.hoisted(() => ({
  providers: [] as Array<{
    document: Y.Doc;
    options: {
      onStateless: (event: { payload: string }) => void;
      onSynced: () => void;
      onAuthenticated: (event: { scope: string }) => void;
    };
    destroy: ReturnType<typeof vi.fn>;
  }>,
}));
vi.mock('../lib/session.tsx', () => ({ useSession: () => ({ user: { id: 'limit-reader' } }) }));
vi.mock('@hocuspocus/provider', () => ({
  HocuspocusProvider: class {
    document: Y.Doc;
    destroy = vi.fn();
    constructor(
      public options: {
        document: Y.Doc;
        onStateless: (event: { payload: string }) => void;
        onSynced: () => void;
        onAuthenticated: (event: { scope: string }) => void;
      },
    ) {
      this.document = options.document;
      mocks.providers.push(this);
    }
    on() {}
    off() {}
  },
}));

let connection: BoardConnection | null = null;
function Board() {
  connection = useBoardConnection('limited-board', false);
  return null;
}

it('reopens confirmed state after a limit refusal, without caching rejected additions or disabling deletions', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<Board />));
    const first = mocks.providers[0]!;
    first.document.getMap('elements').set('refused-addition', new Y.Map());
    await act(async () =>
      first.options.onStateless({
        payload: JSON.stringify({ type: 'writeRefused', reason: 'frozen' }),
      }),
    );
    expect(first.destroy).toHaveBeenCalledOnce();
    expect(mocks.providers).toHaveLength(2);
    expect(mocks.providers[1]!.document.getMap('elements').has('refused-addition')).toBe(false);
    expect(connection).toMatchObject({ sizeLimited: true, readOnly: false });
  } finally {
    await act(async () => root.unmount());
  }
});

it('makes the deletions of the refused document again once the reopened one has synced', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.providers.length = 0;
  const server = new Y.Doc();
  server.getMap('elements').set('kept', new Y.Map());
  server.getMap('elements').set('deleted', new Y.Map());
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<Board />));
    const first = mocks.providers[0]!;
    Y.applyUpdate(first.document, Y.encodeStateAsUpdate(server));
    // Not yet confirmed when the server refuses the addition sent with it.
    first.document.getMap('elements').delete('deleted');
    first.document.getMap('elements').set('refused-addition', new Y.Map());
    first.document.getMap('elements').delete('refused-addition');
    first.document.getMap('elements').set('refused-again', new Y.Map());
    await act(async () =>
      first.options.onStateless({
        payload: JSON.stringify({ type: 'writeRefused', reason: 'frozen' }),
      }),
    );
    const second = mocks.providers.at(-1)!;
    expect(second).not.toBe(first);
    const sent: Uint8Array[] = [];
    // The provider sends every update it did not apply from the server.
    second.document.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== second) sent.push(update);
    });
    Y.applyUpdate(second.document, Y.encodeStateAsUpdate(server), second);
    await act(async () => second.options.onSynced());
    expect([...second.document.getMap('elements').keys()]).toEqual(['kept']);
    expect(second.document.store.pendingDs).toBeNull();
    // What the provider sends deletes on the server too, and names nothing it lacks.
    expect(sent).toHaveLength(1);
    for (const update of sent) Y.applyUpdate(server, update);
    expect([...server.getMap('elements').keys()]).toEqual(['kept']);
    expect(server.store.pendingDs).toBeNull();
  } finally {
    await act(async () => root.unmount());
    server.destroy();
  }
});

/** Edits a board, has them refused at the size limit, and syncs the reopened one. */
async function refuse(server: Y.Doc, edit: (doc: Y.Doc) => void, scope = 'read-write') {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.providers.length = 0;
  cachedBoards.clear();
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<Board />));
    const first = mocks.providers[0]!;
    Y.applyUpdate(first.document, Y.encodeStateAsUpdate(server), first);
    edit(first.document);
    await act(async () =>
      first.options.onStateless({
        payload: JSON.stringify({ type: 'writeRefused', reason: 'frozen' }),
      }),
    );
    const second = mocks.providers.at(-1)!;
    await act(async () => second.options.onAuthenticated({ scope }));
    second.document.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== second) Y.applyUpdate(server, update);
    });
    Y.applyUpdate(second.document, Y.encodeStateAsUpdate(server), second);
    await act(async () => second.options.onSynced());
    return [...roots(second.document).elements.keys()].sort();
  } finally {
    await act(async () => root.unmount());
  }
}
const by = { userId: null };

it('leaves a card moved or changed in the refused document as the server has it', async () => {
  const server = new Y.Doc();
  const [moved, removed, back] = [0, 1, 2].map(
    (i) => createElement(server, 'note', { x: i * 100, y: 0 }, {}, by).id,
  ) as [string, string, string];
  const shown = await refuse(server, (doc) => {
    updateElements(doc, [{ id: moved, patch: { x: 555, color: 'blue' } }]);
    deleteElements(doc, [removed]);
    // Removed and brought back, as an undo does: still on the board here.
    const copy = roots(doc).elements.get(back)!.clone();
    deleteElements(doc, [back]);
    roots(doc).elements.set(back, copy);
  });
  const cards = roots(server).elements;
  expect(shown).toEqual([moved, back].sort());
  expect([...cards.keys()].sort()).toEqual(shown);
  expect(readElement(cards.get(moved)!)).toMatchObject({ x: 0, y: 0 });
  expect(readElement(cards.get(back)!)).toMatchObject({ x: 200, y: 0 });
});

it('deletes nothing again when the board comes back read only', async () => {
  const server = new Y.Doc();
  const { id } = createElement(server, 'note', { x: 0, y: 0 }, {}, by);
  expect(await refuse(server, (doc) => deleteElements(doc, [id]), 'readonly')).toEqual([id]);
});

it('keeps a deleted card that one left on the board still needs', async () => {
  const server = new Y.Doc();
  const column = createElement(server, 'column', { x: 0, y: 0 }, { title: '' }, by).id;
  const inside = createElement(server, 'note', { x: 0, y: 0 }, { parent: column }, by).id;
  const outer = createElement(server, 'column', { x: 400, y: 0 }, { title: '' }, by).id;
  const base = createElement(server, 'plan', { x: 0, y: 0 }, { parent: outer }, by).id;
  const variant = createElement(server, 'plan', { x: 800, y: 0 }, { variantOf: base }, by).id;
  // Moved out of its column, and given its base's set: both refused, so both still need them.
  const shown = await refuse(server, (doc) => {
    updateElements(doc, [{ id: inside, patch: { parent: null } }]);
    deleteElements(doc, [column, outer]);
  });
  expect(shown).toEqual([column, inside, outer, base, variant].sort());
});

it('keeps a board the demo froze read-only, with the size limit as the reason', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.providers.length = 0;
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<Board />));
    const first = mocks.providers[0]!;
    // The demo freezes the board for everyone, then refuses what an editor still sends.
    await act(async () => {
      first.options.onStateless({ payload: JSON.stringify({ type: 'access', readOnly: true }) });
      first.options.onStateless({
        payload: JSON.stringify({ type: 'writeRefused', reason: 'frozen' }),
      });
    });
    expect(mocks.providers).toHaveLength(1);
    expect(connection).toMatchObject({ sizeLimited: true, readOnly: true });
  } finally {
    await act(async () => root.unmount());
  }
});

const seen = new Set<BoardConnection | null>();
// The board page's effects depend on this object: a new one on every render reruns them.
function Probe(_: { render: number }) {
  seen.add(useBoardConnection('stable-board', false));
  return null;
}

it('keeps the same connection object across renders that change nothing', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  seen.clear();
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<Probe render={1} />));
    await act(async () => root.render(<Probe render={2} />));
    await act(async () => root.render(<Probe render={3} />));
    expect([...seen].filter(Boolean)).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
  }
});
