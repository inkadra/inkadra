// @vitest-environment happy-dom
// SPDX-License-Identifier: AGPL-3.0-only
import { addFrame, addScene, createElement } from '@inkadra/canvas-core';
import { createBoardDoc } from '@inkadra/doc-schema';
import type { Board, BoardKind, ModuleId, Project, ProjectRole } from '@inkadra/shared';
import { act, type ReactNode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { i18nReady } from '../i18n/index.ts';
import { HeaderContext, type HeaderParts } from '../lib/header.tsx';
import { updatePreferences } from '../lib/preferences.ts';
import { SessionContext } from '../lib/session-context.ts';
import { ProjectsContext } from '../routes/projects-context.ts';
import { BoardPage } from './BoardPage.tsx';
import { type BoardConnection, createSaveStore } from './connection.ts';
import { BoardStore } from './store.ts';

// New ids each time: the page keeps the lists of boards it has read.
let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const mock = vi.hoisted(() => ({ conn: null as unknown, boards: [] as unknown[] }));

vi.mock('./connection.ts', async (original) => ({
  ...(await original<object>()),
  useBoardConnection: () => mock.conn,
}));
vi.mock('../lib/api.ts', async (original) => ({
  ...(await original<object>()),
  api: {
    get: async (path: string) => {
      const board = (mock.boards as Board[]).find((b) => path === `/boards/${b.id}`);
      if (board) return { ...board, breadcrumb: [] };
      return path.endsWith('/boards') ? { items: mock.boards } : { items: [], revision: 0 };
    },
    patch: async (_path: string, body: unknown) => body,
    post: async () => ({}),
  },
}));
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

let host: HTMLElement;
let root: Root;
let store: BoardStore;
beforeEach(async () => {
  await i18nReady;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1280);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
});
afterEach(async () => {
  await close();
  await updatePreferences({ modulesOff: [] });
  vi.restoreAllMocks();
});
async function close() {
  await act(async () => root.unmount());
  host.remove();
}

function Shell({ children }: { children: ReactNode }) {
  const [header, setHeader] = useState<HeaderParts | null>(null);
  return (
    <HeaderContext.Provider value={setHeader}>
      <header>
        {header?.start}
        {header?.end}
      </header>
      {children}
    </HeaderContext.Provider>
  );
}

async function open(kind: BoardKind, view: string, role: ProjectRole, off: ModuleId[]) {
  await updatePreferences({ modulesOff: off });
  const [P, ROOT, BOARD] = [id(), id(), id()];
  const doc = createBoardDoc(BOARD);
  const opts = { userId: null };
  if (kind === 'storyboard') {
    const scene = addScene(doc, { number: '1', title: 'Kitchen' }, opts);
    addFrame(doc, scene.id, null, { action: 'Anna waits' }, opts);
  } else if (kind !== 'production')
    createElement(doc, 'color', { x: 0, y: 0 }, { hex: '#2F4858' }, opts);
  createElement(doc, 'plan', { x: 400, y: 0 }, { title: 'Studio' }, opts);
  store = new BoardStore(doc);
  mock.conn = {
    store,
    provider: { awareness: null, on: () => {}, off: () => {} },
    status: 'synced',
    readOnly: role === 'viewer',
    accessChangedAt: null,
    saves: createSaveStore(),
  } as unknown as BoardConnection;
  const board = { projectId: P, position: 'a0', coverAssetId: null, docSchemaVersion: 1 };
  const times = { createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
  mock.boards = [
    {
      ...board,
      ...times,
      id: ROOT,
      parentBoardId: null,
      kind: 'board',
      title: 'Film',
      myRole: role,
    },
    {
      ...board,
      ...times,
      id: BOARD,
      parentBoardId: ROOT,
      kind,
      title: 'Open board',
      myRole: role,
      views: kind === 'storyboard' ? ['shotlist'] : kind === 'board' ? ['moodboard'] : [],
    },
  ];
  const project = { id: P, name: 'Film', rootBoardId: ROOT, myRole: role } as Project;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () =>
    root.render(
      <SessionContext.Provider
        value={{
          instance: null,
          user: { id: 'u1', name: 'Anna' } as never,
          loading: false,
          refresh: async () => {},
        }}
      >
        <ProjectsContext.Provider value={{ projects: [project], boardCounts: new Map() } as never}>
          <MemoryRouter initialEntries={[`/p/${P}/b/${BOARD}?view=${view}`]}>
            <Shell>
              <Routes>
                <Route path="/p/:projectId/b/:boardId" element={<BoardPage />} />
              </Routes>
            </Shell>
          </MemoryRouter>
        </ProjectsContext.Provider>
      </SessionContext.Provider>,
    ),
  );
  // The lazy views.
  await act(async () => void (await vi.dynamicImportSettled()));
}

const name = (el: Element) => el.getAttribute('aria-label') ?? el.textContent ?? '';
/** The controls of the open view a person can use, without the line of the module. */
const controls = () =>
  [...host.querySelectorAll<HTMLElement>('button, input, textarea, select, [draggable="true"]')]
    .filter((el) => !el.closest('header, .board-module-off, dialog:not([open])'))
    .filter((el) => !el.matches(':disabled, [readonly]') && !el.closest('fieldset:disabled'))
    .map((el) => `${el.tagName} ${name(el)}`);
const line = () => host.querySelector('.board-module-off');
const button = (label: string, within: ParentNode = document) =>
  [...within.querySelectorAll('button')].find((b) => name(b) === label);

it.each([
  ['storyboard', 'storyboard', 'storyboard'],
  ['storyboard', 'shotlist', 'storyboard'],
  ['production', 'schedule', 'production'],
  ['production', 'troupe', 'production'],
  ['moodboard', 'moodboard', 'moodboard'],
  ['board', 'moodboard', 'moodboard'],
] as const)(
  'a %s, view %s, reads as for a viewer while the module %s is off',
  async (kind, view, module) => {
    await open(kind, view, 'viewer', []);
    const viewer = controls();
    await close();
    await open(kind, view, 'editor', []);
    const editor = controls();
    expect(editor).not.toEqual(viewer);
    await close();

    await open(kind, view, 'editor', [module]);
    expect(controls()).toEqual(viewer);
    expect(line()?.textContent).toContain('module off: read-only.');
    // What an editor exports stays there; what changes the board does not.
    expect(host.querySelector('header .board-header-export')).not.toBeNull();
    expect(!!button('Board versions', host)).toBe(kind === 'board');

    await act(async () => button('Turn on', host)?.click());
    expect(line()).toBeNull();
    expect(controls()).toEqual(editor);
  },
);

it('opens a set plan to read while its module is off, and to edit once it is on', async () => {
  await open('board', 'canvas', 'editor', ['plan']);
  const card = host.querySelector('.card[data-type="plan"]');
  await act(async () => {
    card?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  });
  const dialog = () => document.querySelector('.plan-editor');
  expect(dialog()?.className).toContain('plan-view');
  expect(dialog()?.textContent).toContain('Set plan module off: read-only.');
  // The board itself is not of that module.
  expect(line()).toBeNull();
  await act(async () => button('Turn on')?.click());
  expect(dialog()).not.toBeNull();
  expect(dialog()?.className).not.toContain('plan-view');
});
