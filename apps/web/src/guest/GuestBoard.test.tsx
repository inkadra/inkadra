// @vitest-environment happy-dom
import type { GuestBoardSnapshot, GuestSession, ShareLinkPreview } from '@inkadra/shared';
import { act, useContext } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenPaletteContext, OpenShortcutsContext } from '../commands/actions.ts';
import { api } from '../lib/api.ts';
import { type GuestActions, useGuestActions } from './actions.ts';
import { GuestRequestError, guestApi } from './api.ts';
import { GuestBoardScreen } from './GuestBoard.tsx';

const { stableT, stableI18n } = vi.hoisted(() => ({
  stableT: (key: string) => key,
  stableI18n: { language: 'en' },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: stableT, i18n: stableI18n }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../board/Canvas.tsx', () => ({
  Canvas: () => {
    const openPalette = useContext(OpenPaletteContext);
    const openShortcuts = useContext(OpenShortcutsContext);
    return (
      <>
        <button type="button" data-testid="canvas" onClick={() => openPalette('>')} />
        <button type="button" data-testid="help" onClick={openShortcuts} />
      </>
    );
  },
}));
vi.mock('../tutorial/GuestTutorial.tsx', () => ({
  GuestTutorial: () => null,
}));

const latestActions = vi.hoisted(() => ({ current: null as GuestActions | null }));
const switchBoard = vi.hoisted(() => ({ open: null as ((id: string) => void) | null }));
vi.mock('./GuestPanel.tsx', () => ({
  GuestPanel: ({
    snapshot,
    onOpenBoard,
  }: {
    snapshot: GuestBoardSnapshot | null;
    onOpenBoard: (id: string) => void;
  }) => {
    const actions = useGuestActions();
    latestActions.current = actions;
    switchBoard.open = onOpenBoard;
    return (
      <div data-testid="panel">
        <span data-testid="board">{snapshot?.board.id ?? 'none'}</span>
        <span data-testid="picks">{snapshot?.picks.map((p) => p.elementId).join(',') ?? ''}</span>
        <span data-testid="notice">{actions.notice ?? ''}</span>
      </div>
    );
  },
}));

const preview: ShareLinkPreview = {
  linkId: 'link-1',
  instanceName: 'Inkadra',
  boardTitle: 'Board A',
  sharedBy: null,
  needsPassword: false,
  role: 'guest_approve',
  expiresAt: null,
};

const baseSession = (name: string | null): GuestSession => ({
  linkId: 'link-1',
  boardId: 'b1',
  role: 'guest_approve',
  allowDownload: false,
  proofing: false,
  linkExpiresAt: null,
  sessionExpiresAt: '2027-01-01T00:00:00Z',
  guest: { id: 'g1', name },
  boards: [
    { id: 'b1', parentBoardId: null, kind: 'board', title: 'Board A', coverUrl: null },
    { id: 'b2', parentBoardId: 'b1', kind: 'board', title: 'Board B', coverUrl: null },
  ],
  maps: null,
});

const makeSnapshot = (id: string): GuestBoardSnapshot => ({
  version: `v-${id}`,
  generatedAt: '2026-12-01T00:00:00Z',
  board: {
    id,
    parentBoardId: id === 'b1' ? null : 'b1',
    title: id,
    kind: 'board',
    coverUrl: null,
    aspect: null,
    animaticAudio: null,
  },
  breadcrumb: [],
  elements: [],
  assets: [],
  picks: [],
  reviews: [],
  commentCounts: [],
});

beforeEach(() => {
  vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (
    this: HTMLDialogElement,
  ) {
    this.open = true;
  });
  vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (
    this: HTMLDialogElement,
  ) {
    this.open = false;
  });
});

afterEach(() => {
  latestActions.current = null;
  switchBoard.open = null;
  vi.restoreAllMocks();
});

describe('GuestBoardScreen', () => {
  it('opens the palette on the commands alone, without asking for a search', async () => {
    vi.spyOn(guestApi, 'snapshot').mockResolvedValue(makeSnapshot('b1'));
    const get = vi.spyOn(api, 'get').mockRejectedValue(new Error('no account'));
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <MemoryRouter>
            <GuestBoardScreen
              preview={preview}
              session={baseSession('Ada')}
              onSession={vi.fn()}
              onStop={vi.fn()}
              onPasswordChanged={vi.fn()}
            />
          </MemoryRouter>,
        ),
      );
      const canvas = host.querySelector<HTMLElement>('[data-testid="canvas"]');
      await act(async () => canvas?.click());
      expect(host.querySelector('dialog.search')?.getAttribute('aria-label')).toBe(
        'board.palette.title',
      );
      expect(host.querySelector('.search__modes')).toBeNull();
      expect(get.mock.calls.filter(([path]) => /^\/(search|projects)/.test(path))).toEqual([]);
      // The keyboard shortcuts are one of them; "?" on the canvas opens the same list.
      const option = host.querySelector<HTMLElement>('[role="option"]');
      expect(option?.textContent).toBe('shortcuts.title?');
      await act(async () => option?.click());
      const tabs = () => [...host.querySelectorAll('.shortcuts [role="tab"]')];
      expect(tabs().map((tab) => tab.textContent)).toEqual([
        'film.views.canvas shortcuts.here',
        'board.types.plan',
      ]);
      // Nothing a guest cannot do: no editing, no search, no navigation.
      const shown = host.querySelector('.shortcuts')?.textContent;
      for (const key of ['board.types.note', 'shortcuts.searchAll', 'feedback.title'])
        expect(shown).not.toContain(key);
      await act(async () => host.querySelector<HTMLElement>('.shortcuts__close')?.click());
      expect(tabs()).toEqual([]);
      await act(async () => host.querySelector<HTMLElement>('[data-testid="help"]')?.click());
      expect(tabs()).toHaveLength(2);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('shows the error notice when a pick resumed after NameDialog fails', async () => {
    vi.spyOn(guestApi, 'snapshot').mockResolvedValue(makeSnapshot('b1'));
    vi.spyOn(guestApi, 'setName').mockResolvedValue(baseSession('Ada'));
    vi.spyOn(guestApi, 'pick')
      .mockRejectedValueOnce(
        new GuestRequestError(
          400,
          'validation',
          'Name required',
          { reason: 'name_required' },
          null,
        ),
      )
      .mockRejectedValueOnce(
        new GuestRequestError(400, 'bad_request', 'Cannot pick', undefined, null),
      );

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <MemoryRouter>
            <GuestBoardScreen
              preview={preview}
              session={baseSession(null)}
              onSession={vi.fn()}
              onStop={vi.fn()}
              onPasswordChanged={vi.fn()}
            />
          </MemoryRouter>,
        ),
      );
      await act(async () => {
        await latestActions.current!.pick('el-1', { pick: 'picked' });
      });
      const dialog = host.querySelector<HTMLDialogElement>('dialog[open]')!;
      expect(dialog).not.toBeNull();
      const input = dialog.querySelector<HTMLInputElement>('input')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          input,
          'Ada',
        );
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        dialog
          .querySelector('form')
          ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      // Let the resumed pick rejection propagate to notice
      await act(async () => {
        await Promise.resolve();
      });
      expect(host.querySelector('[data-testid="notice"]')?.textContent).toBe(
        'guest.errors.generic',
      );
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('ignores a pick answer from a previous board after switching boards', async () => {
    vi.spyOn(guestApi, 'snapshot').mockImplementation(async (_link, boardId) =>
      makeSnapshot(boardId),
    );
    let resolvePick!: (v: never) => void;
    vi.spyOn(guestApi, 'pick').mockImplementation(() => new Promise((res) => (resolvePick = res)));

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <MemoryRouter>
            <GuestBoardScreen
              preview={preview}
              session={baseSession('Ada')}
              onSession={vi.fn()}
              onStop={vi.fn()}
              onPasswordChanged={vi.fn()}
            />
          </MemoryRouter>,
        ),
      );
      expect(host.querySelector('[data-testid="board"]')?.textContent).toBe('b1');

      const pendingPick = latestActions.current!.pick('el-from-b1', { pick: 'picked' });
      await act(async () => switchBoard.open!('b2'));
      expect(host.querySelector('[data-testid="board"]')?.textContent).toBe('b2');

      await act(async () => {
        resolvePick({ elementId: 'el-from-b1', pick: 'picked', stars: 0 } as never);
        await pendingPick;
      });
      expect(host.querySelector('[data-testid="board"]')?.textContent).toBe('b2');
      expect(host.querySelector('[data-testid="picks"]')?.textContent).toBe('');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('exposes a single main landmark on the canvas and keeps the panel outside it', async () => {
    vi.spyOn(guestApi, 'snapshot').mockResolvedValue(makeSnapshot('b1'));

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <MemoryRouter>
            <GuestBoardScreen
              preview={preview}
              session={baseSession('Ada')}
              onSession={vi.fn()}
              onStop={vi.fn()}
              onPasswordChanged={vi.fn()}
            />
          </MemoryRouter>,
        ),
      );
      const mains = host.querySelectorAll('main');
      expect(mains).toHaveLength(1);
      expect(mains[0]?.classList.contains('guest__canvas')).toBe(true);
      expect(mains[0]?.querySelector('[data-testid="panel"]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
