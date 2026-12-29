// @vitest-environment happy-dom
import { initBoardDoc } from '@inkadra/doc-schema';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  OpenPaletteContext,
  OpenShortcutsContext,
  type PaletteAction,
  useContextActions,
} from '../commands/actions.ts';
import { Canvas } from './Canvas.tsx';
import { type BoardConnection, createSaveStore } from './connection.ts';
import { GuestModeContext } from './context.ts';
import { NO_PEERS } from './presence.ts';
import { BoardStore } from './store.ts';

const modules = vi.hoisted(() => ({ off: [] as string[] }));
vi.mock('react-i18next', () => {
  const translation = { t: (key: string) => key, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
vi.mock('../lib/session.tsx', () => ({ useSession: () => ({ user: null, instance: null }) }));
vi.mock('../lib/preferences.ts', async (original) => ({
  ...(await original<typeof import('../lib/preferences.ts')>()),
  usePreferences: () => ({ modulesOff: modules.off }),
}));
vi.mock('../lib/api.ts', async (original) => ({
  ...(await original<typeof import('../lib/api.ts')>()),
  api: { get: async () => ({ items: [] }) },
}));
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

let store: BoardStore;
let host: HTMLElement;
let root: Root;
let actions: PaletteAction[] = [];
const openPalette = vi.fn();
const openShortcuts = vi.fn();
const boards: [] = [];
const openBoard = () => {};

function Registered() {
  actions = useContextActions();
  return null;
}
const ids = () => actions.map((a) => a.id);

beforeEach(() => {
  modules.off = [];
  openPalette.mockReset();
  openShortcuts.mockReset();
  localStorage.setItem('inkadra.viewport.b1', JSON.stringify({ x: 0, y: 0, zoom: 2 }));
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
  const doc = new Y.Doc();
  initBoardDoc(doc, 'b1');
  store = new BoardStore(doc);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  store.destroy();
  host.remove();
  localStorage.clear();
  vi.restoreAllMocks();
});

async function render({ canEdit = true, guest = false } = {}) {
  const conn = {
    store,
    provider: { awareness: null },
    status: 'synced',
    readOnly: false,
    accessChangedAt: null,
    saves: createSaveStore(),
  } as unknown as BoardConnection;
  await act(async () =>
    root.render(
      <MemoryRouter>
        <OpenPaletteContext.Provider value={openPalette}>
          <OpenShortcutsContext.Provider value={openShortcuts}>
            <GuestModeContext.Provider value={guest}>
              <Canvas
                conn={conn}
                projectId="p1"
                boardId="b1"
                userId="u1"
                boards={boards}
                canEdit={canEdit}
                peers={NO_PEERS}
                onOpenBoard={openBoard}
              />
            </GuestModeContext.Provider>
          </OpenShortcutsContext.Provider>
        </OpenPaletteContext.Provider>
        <Registered />
      </MemoryRouter>,
    ),
  );
}
const press = (key: string) =>
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

it('registers adding, undo and the view for editors, without the tools of a module that is off', async () => {
  await render();
  expect(ids()).toEqual(
    expect.arrayContaining(['add-note', 'add-frame', 'undo', 'redo', 'fit', 'snap-to-grid']),
  );
  await act(async () => root.unmount());
  root = createRoot(host);
  modules.off = ['storyboard'];
  await render();
  expect(ids()).toContain('add-note');
  expect(ids()).not.toContain('add-storyboard');
});

it('keeps the zoom in read-only, where it still works', async () => {
  await render({ canEdit: false });
  expect(ids()).toEqual(['fit', 'selection', 'reset', 'unsorted']);
  const zoom = () => host.querySelector('.zoom__value, .zoom')?.textContent;
  expect(zoom()).toContain('200');
  await act(async () => actions.find((a) => a.id === 'reset')?.run());
  expect(zoom()).toContain('100');
});

it('offers guests no Unsorted tray', async () => {
  await render({ canEdit: false, guest: true });
  expect(ids()).toEqual(['fit', 'selection', 'reset']);
});

it('opens the commands with "/" and the keyboard shortcuts with "?"', async () => {
  await render();
  await act(async () => press('/'));
  await act(async () => press('?'));
  expect(openPalette.mock.calls).toEqual([['>']]);
  expect(openShortcuts).toHaveBeenCalledOnce();
  // Typed in a field, or with something open over the board, it is not a command.
  const field = host.appendChild(document.createElement('input'));
  await act(async () =>
    field.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true })),
  );
  const menu = host.appendChild(document.createElement('div'));
  menu.setAttribute('role', 'menu');
  await act(async () => press('?'));
  expect(openShortcuts).toHaveBeenCalledOnce();
});

it('keeps a "/" and a "?" typed right after a new note as its text', async () => {
  await render();
  await act(async () => {
    press('n');
    press('/');
    press('?');
  });
  expect(openPalette).not.toHaveBeenCalled();
  expect(openShortcuts).not.toHaveBeenCalled();
  expect(store.getSnapshot().canvas).toHaveLength(1);
});
