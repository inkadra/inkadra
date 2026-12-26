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
import { emptyCrewMember } from './film/TroupeView.tsx';
import { openComments } from './review-store.ts';
import { BoardStore } from './store.ts';

// New ids each time: the page keeps the lists of boards it has read.
let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const mock = vi.hoisted(() => ({
  conn: null as unknown,
  boards: [] as unknown[],
  /** What the lists of a Production board hold, by the end of their path. */
  lists: {} as Record<string, unknown[]>,
  saved: {} as object,
}));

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
      if (path.endsWith('/boards')) return { items: mock.boards };
      return { items: mock.lists[path.split('/').at(-1) ?? ''] ?? [], revision: 0 };
    },
    // The server answers with every preference, not only those of the patch.
    patch: async (_path: string, body: object) => (mock.saved = { ...mock.saved, ...body }),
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
  mock.lists = {};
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
      views: kind === 'storyboard' ? ['shotlist', 'review'] : kind === 'board' ? ['moodboard'] : [],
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

const turnOff = (...off: ModuleId[]) => act(async () => updatePreferences({ modulesOff: off }));
const key = (k: string, over: KeyboardEventInit = {}) =>
  act(
    async () =>
      void window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...over })),
  );
const type = (field: HTMLInputElement | HTMLTextAreaElement | null, value: string) =>
  act(async () => {
    if (!field) throw new Error('no field to type in');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
const cards = (type: string) =>
  [...store.getSnapshot().byId.values()].filter((el) => el.type === type);
const viewPlan = () =>
  act(async () => {
    host
      .querySelector('.card[data-type="plan"]')
      ?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  });

it('closes the selection of a moodboard when its module goes off', async () => {
  await open('moodboard', 'moodboard', 'editor', []);
  await act(async () =>
    host.querySelector<HTMLElement>('.moodboard input[type=checkbox]')?.click(),
  );
  expect(host.querySelector('.moodboard__selection')).not.toBeNull();
  await turnOff('moodboard');
  expect(host.querySelector('.moodboard__selection')).toBeNull();
  // Turning it on does not start the view again.
  const view = host.querySelector('.moodboard');
  await turnOff();
  expect(host.querySelector('.moodboard')).toBe(view);
});

it('closes the dialog of a new crew member when Production goes off', async () => {
  await open('production', 'troupe', 'editor', []);
  await act(async () => button('Add person', host)?.click());
  const field = () => document.querySelector('dialog[open] form input');
  expect(field()).not.toBeNull();
  await turnOff('production');
  expect(field()).toBeNull();
});

const dialogText = () => document.querySelector('dialog[open]')?.textContent ?? '';

it('does not bring back the removal of a person when Production is on again', async () => {
  mock.lists.crew = [{ ...emptyCrewMember('Anna', 0), id: id(), projectId: id(), revision: 1 }];
  await open('production', 'troupe', 'editor', []);
  await act(async () => host.querySelector<HTMLElement>('.troupe__person')?.click());
  const role = () => host.querySelector<HTMLInputElement>('.troupe__panel input[id$="-role"]');
  await type(role(), 'DIT');
  await act(async () => button('Remove from crew', host)?.click());
  expect(dialogText()).toContain('Anna');
  await turnOff('production');
  expect(dialogText()).toBe('');
  await turnOff();
  expect(dialogText()).toBe('');
  // The draft of the row is still there.
  expect(role()?.value).toBe('DIT');
});

it.each([
  ['Move to another date…', 'Move Day 1'],
  ['Delete day', 'Delete this shooting day?'],
])('does not bring back "%s" of a day when Production is on again', async (action, title) => {
  const day = { id: id(), boardId: id(), projectId: id(), revision: 1, date: '2026-11-02' };
  mock.lists.schedule = [
    { ...day, callTime: '08:00', wrap: null, location: '', notes: '', blocks: [] },
  ];
  await open('production', 'schedule', 'editor', []);
  await act(async () => host.querySelector<HTMLElement>('input[type=radio][value=day]')?.click());
  await act(async () => button(action, host)?.click());
  expect(dialogText()).toContain(title);
  await turnOff('production');
  expect(dialogText()).toBe('');
  await turnOff();
  expect(dialogText()).toBe('');
});

it('keeps a review note being typed in Client review when the module goes off', async () => {
  await open('storyboard', 'review', 'editor', []);
  await act(async () => button('Change status', host)?.click());
  const note = () => host.querySelector<HTMLTextAreaElement>('.review-form textarea');
  await type(note(), 'Too dark');
  await turnOff('storyboard');
  expect(line()).not.toBeNull();
  expect(note()?.value).toBe('Too dark');
});

it.each(['storyboard', 'shotlist'])(
  'keeps a review note being typed beside the %s when the module goes off',
  async (view) => {
    await open('storyboard', view, 'editor', []);
    const elementId = cards('frame')[0]?.id ?? '';
    await act(async () => openComments({ elementId }));
    const panel = () => document.querySelector('.comments-panel') as HTMLElement;
    await act(async () =>
      panel().querySelector<HTMLElement>('.review-context [aria-expanded]')?.click(),
    );
    const note = () => panel().querySelector<HTMLTextAreaElement>('.review-form textarea');
    await type(note(), 'Too dark');
    await turnOff('storyboard');
    expect(line()).not.toBeNull();
    expect(note()?.value).toBe('Too dark');
  },
);

it('closes a link being added to the canvas when the module of the board goes off', async () => {
  await open('storyboard', 'canvas', 'editor', []);
  await key('l');
  const field = () => host.querySelector('.canvas__linkdraft');
  expect(field()).not.toBeNull();
  await turnOff('storyboard');
  expect(field()).toBeNull();
});

it('says why a plan opened on the canvas of a storyboard is read-only', async () => {
  await open('storyboard', 'canvas', 'editor', ['storyboard']);
  await viewPlan();
  const plan = document.querySelector('.plan-view');
  expect(plan?.textContent).toContain('Storyboard module off: read-only.');
  // The words are announced, the button is not part of them.
  expect(button('Turn on', plan as Element)?.closest('[role=status]')).toBeNull();
  await act(async () => button('Turn on', plan as Element)?.click());
  expect(document.querySelector('.plan-editor:not(.plan-view)')).not.toBeNull();
});

async function clipboard(type: 'copy' | 'cut' | 'paste', data = new DataTransfer()) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: data });
  await act(async () => void document.body.dispatchEvent(event));
  return data;
}

it('makes no copy of a set plan while its module is off, and says so once', async () => {
  await updatePreferences({ moduleNotices: [] });
  await open('board', 'canvas', 'editor', ['plan']);
  await key('a', { ctrlKey: true, metaKey: true });
  await key('d', { ctrlKey: true, metaKey: true });
  // The other card is copied, the plan is not.
  expect([cards('plan').length, cards('color').length]).toEqual([1, 2]);
  expect(host.textContent).toContain('Set plans are not copied while Set plan is off.');

  await key('a', { ctrlKey: true, metaKey: true });
  await clipboard('paste', await clipboard('copy'));
  expect([cards('plan').length, cards('color').length]).toEqual([1, 4]);
  // The toast before it is still fading out.
  const toast = [...host.querySelectorAll('.ink-toast')].at(-1);
  expect(toast?.textContent).toContain('Set plan module off: read-only.');
  // Cut, it could not come back.
  await key('a', { ctrlKey: true, metaKey: true });
  await clipboard('cut');
  expect([cards('plan').length, cards('color').length]).toEqual([1, 4]);

  await turnOff();
  await key('a', { ctrlKey: true, metaKey: true });
  await key('d', { ctrlKey: true, metaKey: true });
  expect(cards('plan')).toHaveLength(2);
});

it('copies a column without the set plan in it while the module is off', async () => {
  await open('board', 'canvas', 'editor', ['plan']);
  const opts = { userId: null };
  const column = createElement(store.doc, 'column', { x: 0, y: 400 }, { title: 'Day 1' }, opts);
  const parent = column.id;
  await act(async () => {
    createElement(store.doc, 'plan', { x: 0, y: 0 }, { title: 'In it', parent }, opts);
    createElement(store.doc, 'link', { x: 0, y: 0 }, { url: 'https://a.b', parent }, opts);
  });
  await key('a', { ctrlKey: true, metaKey: true });
  await key('d', { ctrlKey: true, metaKey: true });
  expect(cards('column').map((c) => [c.x, c.y])).toContainEqual([0, 400]);
  expect(cards('column')).toHaveLength(2);
  expect([cards('plan').length, cards('link').length]).toEqual([2, 2]);
  expect(new Set(cards('link').map((el) => el.parent)).size).toBe(2);
});
