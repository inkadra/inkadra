// @vitest-environment happy-dom
// SPDX-License-Identifier: AGPL-3.0-only
import { addFrame, addScene } from '@inkadra/canvas-core';
import { createBoardDoc } from '@inkadra/doc-schema';
import type { Board, BoardKind, ModuleId, Project } from '@inkadra/shared';
import { act, type ReactNode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, type NavigateFunction, Route, Routes, useNavigate } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { i18nReady } from '../i18n/index.ts';
import { HeaderContext, type HeaderParts } from '../lib/header.tsx';
import { updatePreferences } from '../lib/preferences.ts';
import { SessionContext } from '../lib/session-context.ts';
import { ProjectsContext } from '../routes/projects-context.ts';
import { BoardPage } from './BoardPage.tsx';
import { type BoardConnection, createSaveStore } from './connection.ts';
import { RestoreError } from './local-boards.ts';
import { BoardStore } from './store.ts';
import type { VersionPreview } from './VersionsDialog.tsx';

let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

const mock = vi.hoisted(() => ({
  conn: null as unknown,
  boards: [] as Board[],
  patchImpl: async (_path: string, body: object) => body as unknown,
  failExport: false,
  failShotList: false,
  failScenePlan: false,
  previewHandler: null as ((value: VersionPreview | null) => void) | null,
}));

vi.mock('./connection.ts', async (original) => ({
  ...(await original<object>()),
  useBoardConnection: () => mock.conn,
}));
vi.mock('../lib/api.ts', async (original) => ({
  ...(await original<object>()),
  api: {
    get: async (path: string) => {
      const board = mock.boards.find((b) => path === `/boards/${b.id}`);
      if (board) return { ...board, breadcrumb: [] };
      if (path.endsWith('/boards')) return { items: mock.boards };
      return { items: [], revision: 0 };
    },
    patch: (path: string, body: object) => mock.patchImpl(path, body),
    post: async () => ({}),
  },
}));
vi.mock('./export/ExportDialog.tsx', () => ({
  ExportDialog: ({ onClose }: { onClose: () => void }) => {
    if (mock.failExport) throw new TypeError('Importing a module script failed.');
    return (
      <div data-testid="export-dialog">
        <button type="button" onClick={onClose}>
          Close export
        </button>
      </div>
    );
  },
}));
vi.mock('./film/ShotList.tsx', () => ({
  ShotList: () => {
    if (mock.failShotList) throw new TypeError('Importing a module script failed.');
    return <div data-testid="shotlist-view">Shot list ready</div>;
  },
}));
vi.mock('./plan/ScenePlan.tsx', () => ({
  ScenePlan: () => {
    if (mock.failScenePlan) throw new TypeError('Importing a module script failed.');
    return <div data-testid="scene-plan-ready">Plan ready</div>;
  },
}));
vi.mock('./VersionsDialog.tsx', () => ({
  VersionsDialog: ({ onPreview }: { onPreview: (value: VersionPreview | null) => void }) => {
    mock.previewHandler = onPreview;
    return null;
  },
}));

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

let host: HTMLElement;
let root: Root;
let store: BoardStore;
let ids: { projectId: string; rootBoardId: string; boardId: string };
let nav: NavigateFunction;
/** Renders the open board again for another account, as when another tab signs in. */
let showAs: (userId: string) => Promise<void>;

function Shell({ children }: { children: ReactNode }) {
  const [header, setHeader] = useState<HeaderParts | null>(null);
  nav = useNavigate();
  return (
    <HeaderContext.Provider value={setHeader}>
      <header>
        {header?.start}
        {header?.end}
      </header>
      <textarea data-testid="sibling-draft" defaultValue="Unsaved typing" />
      {children}
    </HeaderContext.Provider>
  );
}

beforeEach(async () => {
  await i18nReady;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1280);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mock.failExport = false;
  mock.failShotList = false;
  mock.failScenePlan = false;
  mock.previewHandler = null;
  mock.patchImpl = async (_path, body) => body;
});

afterEach(async () => {
  mock.patchImpl = async (_path, body) => body;
  if (root) await act(async () => root.unmount());
  host?.remove();
  await updatePreferences({ modulesOff: [] });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openBoard({
  kind = 'storyboard',
  view = 'canvas',
  isRoot = false,
  off = [] as ModuleId[],
  extraQuery = '',
  kept,
  status = 'synced',
  unstored,
}: {
  kind?: BoardKind;
  view?: string;
  isRoot?: boolean;
  off?: ModuleId[];
  extraQuery?: string;
  kept?: BoardConnection['kept'];
  status?: BoardConnection['status'];
  unstored?: BoardConnection['unstored'];
} = {}) {
  await updatePreferences({ modulesOff: off });
  const [P, ROOT, BOARD] = [id(), id(), id()];
  const activeBoardId = isRoot ? ROOT : BOARD;
  ids = { projectId: P, rootBoardId: ROOT, boardId: activeBoardId };
  const doc = createBoardDoc(activeBoardId);
  if (kind === 'storyboard') {
    const scene = addScene(doc, { number: '1', title: 'Kitchen' }, { userId: null });
    addFrame(doc, scene.id, null, { action: 'Anna waits' }, { userId: null });
  }
  store = new BoardStore(doc);
  mock.conn = {
    store,
    provider: { awareness: null, on: () => {}, off: () => {} },
    status,
    readOnly: false,
    accessChangedAt: null,
    saves: createSaveStore(),
    merge: vi.fn(async () => {}),
    ...(kept ? { kept } : {}),
    ...(unstored ? { unstored } : {}),
  } as unknown as BoardConnection;
  const base = { projectId: P, position: 'a0', coverAssetId: null, docSchemaVersion: 1 };
  const times = { createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
  mock.boards = [
    {
      ...base,
      ...times,
      id: ROOT,
      parentBoardId: null,
      kind: isRoot ? kind : 'board',
      title: 'Film',
      myRole: 'owner',
      views: [],
    } as Board,
    {
      ...base,
      ...times,
      id: BOARD,
      parentBoardId: ROOT,
      kind,
      title: 'Open board',
      myRole: 'editor',
      views: kind === 'storyboard' ? ['shotlist'] : [],
    } as Board,
  ];
  const project = { id: P, name: 'Film', rootBoardId: ROOT, myRole: 'owner' } as Project;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const query = [view ? `view=${view}` : '', extraQuery].filter(Boolean).join('&');
  const path = isRoot ? `/p/${P}${query ? `?${query}` : ''}` : `/p/${P}/b/${BOARD}?${query}`;
  showAs = (userId) =>
    act(async () =>
      root.render(
        <SessionContext.Provider
          value={{
            instance: null,
            user: { id: userId, name: 'Anna' } as never,
            loading: false,
            refresh: async () => {},
          }}
        >
          <ProjectsContext.Provider
            value={{ projects: [project], boardCounts: new Map() } as never}
          >
            <MemoryRouter initialEntries={[path]}>
              <Shell>
                <Routes>
                  <Route path="/p/:projectId" element={<BoardPage />} />
                  <Route path="/p/:projectId/b/:boardId" element={<BoardPage />} />
                </Routes>
              </Shell>
            </MemoryRouter>
          </ProjectsContext.Provider>
        </SessionContext.Provider>,
      ),
    );
  await showAs('u1');
  await act(async () => void (await vi.dynamicImportSettled()));
}

const findButton = (label: string, within: ParentNode = document) =>
  [...within.querySelectorAll('button')].find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === label,
  );

// XCHK-01: lazyPart chunk failures stay inside PartBoundary without unmounting BoardPage.
it('renders a closeable retry dialog when ExportDialog chunk fails without unmounting the board', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  mock.failExport = true;
  await openBoard({ kind: 'board', view: 'canvas' });

  const canvasBefore = host.querySelector('.canvas');
  const draft = host.querySelector<HTMLTextAreaElement>('[data-testid="sibling-draft"]')!;
  expect(canvasBefore).not.toBeNull();
  expect(draft.value).toBe('Unsaved typing');

  await act(async () => host.querySelector<HTMLButtonElement>('.board-header-export')?.click());
  await vi.waitFor(() =>
    expect(document.querySelector('dialog[open] [role="alert"]')).not.toBeNull(),
  );

  // The board canvas and sibling draft stay mounted underneath the fallback dialog.
  expect(host.querySelector('.canvas')).toBe(canvasBefore);
  expect(draft.value).toBe('Unsaved typing');

  // Closing via the explicit Close button leaves the canvas alive; reopening after recovery works.
  const dialog = document.querySelector('dialog[open]')!;
  const closeBtn = findButton('Close', dialog);
  expect(closeBtn).toBeDefined();
  await act(async () => closeBtn?.click());
  expect(document.querySelector('dialog[open]')).toBeNull();
  expect(host.querySelector('.canvas')).toBe(canvasBefore);

  // Reopen while still failing, then recover in place via Retry.
  await act(async () => host.querySelector<HTMLButtonElement>('.board-header-export')?.click());
  await vi.waitFor(() =>
    expect(document.querySelector('dialog[open] [role="alert"]')).not.toBeNull(),
  );
  mock.failExport = false;
  const reopened = document.querySelector('dialog[open]')!;
  await act(async () => findButton('Try again', reopened)?.click());
  await vi.waitFor(() =>
    expect(document.querySelector('[data-testid="export-dialog"]')).not.toBeNull(),
  );
  expect(host.querySelector('.canvas')).toBe(canvasBefore);
});

it('renders inline PartError when a lazy film view chunk fails without unmounting the board', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  mock.failShotList = true;
  await openBoard({ kind: 'storyboard', view: 'shotlist' });

  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
  expect(host.querySelector<HTMLTextAreaElement>('[data-testid="sibling-draft"]')?.value).toBe(
    'Unsaved typing',
  );
  // Board header and export controls stay mounted.
  expect(host.querySelector('header .board-header-export')).not.toBeNull();

  // Retrying recovers the view without reloading the page.
  mock.failShotList = false;
  await act(async () => findButton('Try again', host)?.click());
  await vi.waitFor(() =>
    expect(host.querySelector('[data-testid="shotlist-view"]')).not.toBeNull(),
  );
});

it('renders a closeable retry dialog when ScenePlan chunk fails without unmounting the storyboard', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  mock.failScenePlan = true;
  await openBoard({ kind: 'storyboard', view: 'shotlist', extraQuery: 'plan=plan-1' });

  await vi.waitFor(() =>
    expect(document.querySelector('dialog[open] [role="alert"]')).not.toBeNull(),
  );
  expect(host.querySelector('[data-testid="shotlist-view"]')).not.toBeNull();

  // Closing via the explicit Close button unmounts the boundary cleanly despite startTransition.
  const dialog = document.querySelector('dialog[open]')!;
  const closeBtn = findButton('Close', dialog);
  expect(closeBtn).toBeDefined();
  await act(async () => closeBtn?.click());
  await vi.waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
  expect(host.querySelector('[data-testid="shotlist-view"]')).not.toBeNull();

  // Reopening the same plan once the chunk recovers renders ScenePlan cleanly.
  mock.failScenePlan = false;
  await act(async () => {
    void nav(`/p/${ids.projectId}/b/${ids.boardId}?view=shotlist&plan=plan-1`);
  });
  await vi.waitFor(() =>
    expect(document.querySelector('[data-testid="scene-plan-ready"]')).not.toBeNull(),
  );
});

// XCHK-02: kept/conflict restore actions respect editable (kindOff) and !preview.
it('hides kept and conflict restore buttons when the module is turned off', async () => {
  const restore = vi.fn(async () => {
    throw new RestoreError('conflict', {
      older: false,
      deleted: [],
      changed: ['card-1'],
      settings: [],
      cards: ['card-1'],
    });
  });
  const kept = {
    restore,
    download: vi.fn(async () => true),
    discard: vi.fn(async () => {}),
  };
  await openBoard({ kind: 'storyboard', view: 'canvas', kept });

  expect(host.querySelector('[data-tour="kept-restore"]')).not.toBeNull();

  // Turning off Storyboard makes the board read-only: primary Restore disappears.
  await act(async () => updatePreferences({ modulesOff: ['storyboard'] }));
  expect(host.querySelector('[data-tour="kept-restore"]')).toBeNull();
  expect(findButton('Download changes', host)).toBeDefined();

  // Re-enable, trigger conflict banner, then turn off Storyboard again: Restore as new cards hides.
  await act(async () => updatePreferences({ modulesOff: [] }));
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-tour="kept-restore"]')?.click(),
  );
  await vi.waitFor(() => expect(findButton('Restore as new cards', host)).toBeDefined());

  await act(async () => updatePreferences({ modulesOff: ['storyboard'] }));
  expect(findButton('Restore as new cards', host)).toBeUndefined();
  expect(restore).toHaveBeenCalledTimes(1);
});

it('drops the restore conflict of one account when another signs in on the same board', async () => {
  const restore = vi.fn(async () => {
    throw new RestoreError('conflict', {
      older: false,
      deleted: [],
      changed: ['card-1'],
      settings: [],
      cards: ['card-1'],
    });
  });
  await openBoard({
    kept: { restore, download: vi.fn(async () => true), discard: vi.fn(async () => {}) },
  });
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-tour="kept-restore"]')?.click(),
  );
  await vi.waitFor(() => expect(findButton('Restore as new cards', host)).toBeDefined());

  mock.conn = { ...(mock.conn as BoardConnection), kept: null };
  await showAs('u2');
  expect(host.querySelector('.canvas')).not.toBeNull();
  expect(findButton('Restore as new cards', host)).toBeUndefined();
});

it('hides restore and discard actions on kept banners while version preview is open', async () => {
  const restore = vi.fn(async () => {});
  const discard = vi.fn(async () => {});
  const kept = {
    restore,
    download: vi.fn(async () => true),
    discard,
  };
  await openBoard({ kind: 'board', view: 'canvas', kept });

  expect(host.querySelector('[data-tour="kept-restore"]')).not.toBeNull();
  expect(findButton('Discard', host)).toBeDefined();

  const previewDoc = createBoardDoc(ids.boardId);
  const previewStore = new BoardStore(previewDoc);
  await act(async () => {
    mock.previewHandler?.({
      version: { id: 'v1', name: 'Draft', createdAt: '2026-01-01T00:00:00Z' } as never,
      store: previewStore,
    });
  });

  expect(host.querySelector('[data-tour="kept-restore"]')).toBeNull();
  expect(findButton('Discard', host)).toBeUndefined();
  // Download remains available during read-only preview.
  expect(findButton('Download changes', host)).toBeDefined();
  // The ⋯ menu also omits "Restore from file" while previewing.
  await act(async () => host.querySelector<HTMLButtonElement>('#board-header-menu')?.click());
  expect(document.body.textContent).not.toContain('Restore changes from file');

  expect(restore).not.toHaveBeenCalled();
  expect(discard).not.toHaveBeenCalled();
});

// QUAL-01: user mutations surface error toasts instead of failing silently.
it('shows an error toast when toggling views, renaming board/project, or discarding kept edits fails', async () => {
  const discard = vi.fn(async () => {
    throw new Error('storage failed');
  });
  await openBoard({
    kind: 'storyboard',
    view: 'canvas',
    kept: { restore: vi.fn(async () => {}), download: vi.fn(async () => true), discard },
  });

  const dismissToast = async () => {
    const closeBtn = host.querySelector<HTMLButtonElement>('.ink-toast__close');
    if (closeBtn) await act(async () => closeBtn.click());
  };

  // 1. Failed kept.discard()
  await act(async () => findButton('Discard', host)?.click());
  await vi.waitFor(() =>
    expect(host.querySelector('.ink-toast__text')?.textContent).toBe(
      'That did not work. Try again.',
    ),
  );
  await dismissToast();

  // 2. Failed setBoardViews (toggle Shot list in ⋯ menu)
  const patchSpy = vi.fn(async () => {
    throw new Error('network failed');
  });
  mock.patchImpl = patchSpy;
  await act(async () => host.querySelector<HTMLButtonElement>('#board-header-menu')?.click());
  const shotListToggle = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]'),
  ].find((el) => el.textContent?.includes('Shot list'));
  expect(shotListToggle).toBeDefined();
  await act(async () => shotListToggle?.click());
  await vi.waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
  await vi.waitFor(() =>
    expect(host.querySelector('.ink-toast__text')?.textContent).toBe(
      'The change could not be saved. Try again.',
    ),
  );
  await dismissToast();

  // 3. Failed renameBoard via breadcrumb
  await act(async () => host.querySelector<HTMLButtonElement>('.crumb--editable')?.click());
  const input = host.querySelector<HTMLInputElement>('.crumb__input')!;
  await act(async () => {
    input.focus();
    input.value = 'Renamed board';
    input.blur();
  });
  await vi.waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(2));
  await vi.waitFor(() =>
    expect(host.querySelector('.ink-toast__text')?.textContent).toBe(
      'The change could not be saved. Try again.',
    ),
  );
  // Displayed title stays unchanged.
  expect(host.querySelector('.crumb--current')?.textContent).toBe('Open board');

  // 4. Failed renameProject via root board breadcrumb
  mock.patchImpl = async (_path, body) => body;
  await act(async () => root.unmount());
  host.remove();
  await openBoard({ kind: 'board', view: 'canvas', isRoot: true });
  mock.patchImpl = patchSpy;
  await act(async () => host.querySelector<HTMLButtonElement>('.crumb--editable')?.click());
  const projectInput = host.querySelector<HTMLInputElement>('.crumb__input')!;
  await act(async () => {
    projectInput.focus();
    projectInput.value = 'Renamed film';
    projectInput.blur();
  });
  await vi.waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(3));
  await vi.waitFor(() =>
    expect(host.querySelector('.ink-toast__text')?.textContent).toBe(
      'The change could not be saved. Try again.',
    ),
  );
  expect(host.querySelector('.crumb--current')?.textContent).toBe('Film');
});

it.each([
  ['one view', 'board'],
  ['several views', 'storyboard'],
] as const)('on a phone, with %s, only ⋯ → Rename opens the name field', async (_, kind) => {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (media) =>
      ({
        matches: media === '(width < 768px)',
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
  const patch = vi.fn(async (_path: string, body: object) => body);
  mock.patchImpl = patch;
  await openBoard({ kind });
  const name = () => host.querySelector<HTMLElement>('.ink-header__crumbs .crumb--current');
  const field = () => host.querySelector<HTMLInputElement>('.crumb__input');
  expect(!!host.querySelector('.ink-header__crumbs ~ [role="tablist"]')).toBe(
    kind === 'storyboard',
  );

  // The name is text: a tap on it renames nothing.
  expect(name()?.tagName).toBe('SPAN');
  await act(async () => name()?.click());
  expect(field()).toBeNull();

  await act(async () => host.querySelector<HTMLButtonElement>('#board-header-menu')?.click());
  const rename = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (el) => el.textContent === 'Rename',
  );
  await act(async () => rename?.click());
  expect(document.activeElement).toBe(field());
  await act(async () => {
    field()!.value = 'Renamed on a phone';
    field()!.blur();
  });
  expect(patch).toHaveBeenCalledWith(`/boards/${ids.boardId}`, { title: 'Renamed on a phone' });
  expect(name()?.tagName).toBe('SPAN');
});

it('shows signed-out unstored copy rather than back-online wording when the session ends', async () => {
  await openBoard({
    status: 'signedOut',
    unstored: { why: 'full', download: async () => true },
  });
  const alert = host.querySelector('[role="alert"]')?.textContent ?? '';
  expect(alert).not.toContain('back online');
  expect(alert).not.toContain('torni online');
  expect(alert).toMatch(/sign in again|accedere di nuovo/i);
});
