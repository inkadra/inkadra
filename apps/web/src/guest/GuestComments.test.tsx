// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type GuestActions, GuestActionsContext } from './actions.ts';
import { guestApi } from './api.ts';
import { GuestComments } from './GuestComments.tsx';

const { stableT, stableI18n } = vi.hoisted(() => ({
  stableT: (key: string) => key,
  stableI18n: { language: 'en' },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: stableT, i18n: stableI18n }),
}));

function makeActions(): GuestActions {
  return {
    linkId: 'l1',
    boardId: 'b1',
    rights: { comments: true, review: false, pick: false, download: false },
    guestName: 'Ada',
    version: 'v1',
    assets: new Map(),
    picks: new Map(),
    reviews: new Map(),
    counts: new Map(),
    pick: vi.fn(),
    review: vi.fn(),
    withName: (fn) => void fn(),
    refresh: vi.fn(),
    fail: () => 'err',
    select: vi.fn(),
    view: vi.fn(),
    notify: vi.fn(),
    notice: null,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GuestComments submission guards', () => {
  it('sends a comment only once when Ctrl+Enter is pressed twice rapidly', async () => {
    vi.spyOn(guestApi, 'threads').mockResolvedValue({ items: [], nextCursor: null });
    let resolveComment!: (v: never) => void;
    const commentSpy = vi
      .spyOn(guestApi, 'comment')
      .mockImplementation(() => new Promise((res) => (resolveComment = res)));

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <GuestActionsContext.Provider value={makeActions()}>
            <GuestComments elementId={null} />
          </GuestActionsContext.Provider>,
        ),
      );
      const textarea = host.querySelector<HTMLTextAreaElement>('textarea')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
          textarea,
          'Great frame!',
        );
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        textarea.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
        );
        textarea.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
        );
      });
      expect(commentSpy).toHaveBeenCalledTimes(1);
      await act(async () => resolveComment({} as never));
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('sends comment deletion only once when confirmed twice rapidly', async () => {
    vi.spyOn(guestApi, 'threads').mockResolvedValue({
      items: [
        {
          id: 'c1',
          boardId: 'b1',
          elementId: null,
          parentId: null,
          body: 'My note',
          createdAt: '2026-12-01T10:00:00Z',
          editedAt: null,
          deletedAt: null,
          resolvedAt: null,
          author: { kind: 'guest', name: 'Ada', isYou: true },
          reactions: [],
          pin: null,
          canEdit: true,
          canDelete: true,
          resolvedBy: null,
          replies: [],
          replyCount: 0,
        },
      ],
      nextCursor: null,
    });
    let resolveDelete!: () => void;
    const deleteSpy = vi
      .spyOn(guestApi, 'deleteComment')
      .mockImplementation(() => new Promise((res) => (resolveDelete = () => res(null))));

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <GuestActionsContext.Provider value={makeActions()}>
            <GuestComments elementId={null} />
          </GuestActionsContext.Provider>,
        ),
      );
      const findButton = (label: string) =>
        [...host.querySelectorAll<HTMLButtonElement>('button')].find(
          (b) => b.textContent === label,
        )!;
      await act(async () => findButton('guest.comments.delete').click());
      const confirmBtn = findButton('guest.comments.delete');
      await act(async () => {
        confirmBtn.click();
        confirmBtn.click();
      });
      expect(deleteSpy).toHaveBeenCalledTimes(1);
      await act(async () => resolveDelete());
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
