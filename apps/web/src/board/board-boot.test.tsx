// @vitest-environment happy-dom
// SPDX-License-Identifier: AGPL-3.0-only
import { createBoardDoc } from '@inkadra/doc-schema';
import type { Project } from '@inkadra/shared';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { i18nReady } from '../i18n/index.ts';
import { SessionContext } from '../lib/session-context.ts';
import { ProjectsContext } from '../routes/projects-context.ts';
import { BoardPage } from './BoardPage.tsx';
import { type BoardConnection, createSaveStore } from './connection.ts';
import { BoardStore } from './store.ts';

const P = '00000000-0000-4000-8000-000000000010';
const ROOT = '00000000-0000-4000-8000-000000000011';
const BOARD = '00000000-0000-4000-8000-000000000012';

const mock = vi.hoisted(() => ({
  connected: [] as string[],
  conn: null as BoardConnection | null,
  boardFetch: null as (() => Promise<unknown>) | null,
}));

vi.mock('./connection.ts', async (original) => ({
  ...(await original<object>()),
  useBoardConnection: (boardId: string) => {
    mock.connected.push(boardId);
    return mock.conn;
  },
}));

vi.mock('../lib/api.ts', async (original) => ({
  ...(await original<object>()),
  api: {
    get: async (path: string) => {
      if (path === `/boards/${BOARD}` || path === `/boards/${ROOT}`) {
        if (mock.boardFetch) return mock.boardFetch();
        const isRoot = path === `/boards/${ROOT}`;
        return {
          id: isRoot ? ROOT : BOARD,
          projectId: P,
          parentBoardId: isRoot ? null : ROOT,
          kind: 'board',
          title: isRoot ? 'Film' : 'Scene 1',
          position: 'a0',
          coverAssetId: null,
          docSchemaVersion: 1,
          myRole: 'editor',
          views: [],
          breadcrumb: isRoot ? [] : [{ id: ROOT, title: 'Film' }],
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        };
      }
      if (path.endsWith('/boards')) return { items: [] };
      return { items: [], revision: 0 };
    },
    patch: async () => ({}),
    post: async () => ({}),
  },
}));

let host: HTMLElement;
let root: Root;
let store: BoardStore;

beforeEach(async () => {
  await i18nReady;
  mock.connected = [];
  mock.boardFetch = null;
  const doc = createBoardDoc(BOARD);
  store = new BoardStore(doc);
  mock.conn = {
    store,
    provider: { awareness: null, on: () => {}, off: () => {} },
    status: 'synced',
    readOnly: false,
    accessChangedAt: null,
    saves: createSaveStore(),
  } as unknown as BoardConnection;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  store.destroy();
  store.doc.destroy();
  vi.restoreAllMocks();
});

function renderAt(path: string, projects: Project[] | null) {
  return act(async () =>
    root.render(
      <SessionContext.Provider
        value={{
          instance: null,
          user: { id: 'u1', name: 'Anna' } as never,
          loading: false,
          refresh: async () => {},
        }}
      >
        <ProjectsContext.Provider
          value={{ projects, shared: null, boardCounts: new Map() } as never}
        >
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/p/:projectId" element={<BoardPage />} />
              <Route path="/p/:projectId/b/:boardId" element={<BoardPage />} />
            </Routes>
          </MemoryRouter>
        </ProjectsContext.Provider>
      </SessionContext.Provider>,
    ),
  );
}

it('starts connecting to a direct board URL before the project list finishes loading', async () => {
  await renderAt(`/p/${P}/b/${BOARD}`, null);
  expect(mock.connected).toContain(BOARD);
});

it('still waits for the project list on a project root URL without a board id', async () => {
  await renderAt(`/p/${P}`, null);
  expect(mock.connected).toEqual([]);
  await renderAt(`/p/${P}`, [
    { id: P, name: 'Film', rootBoardId: ROOT, myRole: 'editor' } as Project,
  ]);
  expect(mock.connected).toContain(ROOT);
});

it('does not paint a read-only canvas before board metadata or projects arrive, then renders editable once detail arrives', async () => {
  let resolveBoard!: (v: unknown) => void;
  mock.boardFetch = () => new Promise((r) => (resolveBoard = r));

  await renderAt(`/p/${P}/b/${BOARD}`, null);
  expect(mock.connected).toContain(BOARD);
  expect(host.querySelector('.canvas')).toBeNull();

  await act(async () => {
    resolveBoard({
      id: BOARD,
      projectId: P,
      parentBoardId: ROOT,
      kind: 'board',
      title: 'Scene 1',
      position: 'a0',
      coverAssetId: null,
      docSchemaVersion: 1,
      myRole: 'editor',
      views: [],
      breadcrumb: [{ id: ROOT, title: 'Film' }],
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    });
  });

  expect(host.querySelector('.canvas')).not.toBeNull();
  // Editors get the creation toolbar (absent when Canvas mounts read-only).
  expect(host.querySelector('[role="toolbar"]')).not.toBeNull();
});

it('still renders the board when offline (board metadata fails with network error while projects are null)', async () => {
  mock.boardFetch = () => Promise.reject(new TypeError('offline'));
  await renderAt(`/p/${P}/b/${BOARD}`, null);
  expect(mock.connected).toContain(BOARD);
  expect(host.querySelector('.canvas')).not.toBeNull();
});
