// @vitest-environment happy-dom
import { createElement, updateElement } from '@inkadra/canvas-core';
import type { CommentThread } from '@inkadra/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { api } from '../../lib/api.ts';
import { resetReviews, setReviews } from '../review-store.ts';
import { BoardStore } from '../store.ts';
import { ClientReviewView } from './ClientReviewView.tsx';
import { resolveDroppedShot, ScheduleView, SHOT_DRAG_TYPE } from './ScheduleView.tsx';

vi.mock('../../lib/session.tsx', () => ({ useSession: () => ({ user: null }) }));

vi.mock('react-i18next', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

const disposals: Array<() => void> = [];
afterEach(() => {
  resetReviews();
  vi.restoreAllMocks();
  for (const dispose of disposals.splice(0).reverse()) dispose();
});
async function mount(element: React.ReactNode) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(element));
  disposals.push(() => {
    act(() => root.unmount());
    host.remove();
  });
  return host;
}
function board() {
  const doc = new Y.Doc();
  const store = new BoardStore(doc);
  disposals.push(() => {
    store.destroy();
    doc.destroy();
  });
  return { doc, store };
}

it('shows live frames while loading, without the review rounds that do not exist yet', async () => {
  const { doc, store } = board();
  createElement(
    doc,
    'frame',
    { x: 0, y: 0 },
    { label: '5D', action: 'Actual shot' },
    { userId: null },
  );
  const host = await mount(<ClientReviewView store={store} />);
  expect(host.textContent).not.toContain('submitReview');
  expect(host.textContent).not.toContain('roundsUnavailable');
  expect(host.textContent).toContain('comments.loading');
  expect(host.querySelector('textarea')).toBeNull();
  expect(host.textContent).toContain('Actual shot');
});

it('offers the first shooting day from the empty schedule, with no manual reload', async () => {
  const { store } = board();
  vi.spyOn(api, 'get').mockResolvedValue({ items: [], nextCursor: null });
  const host = await mount(<ScheduleView store={store} boardId="board" />);
  const labels = [...host.querySelectorAll('button')].map((b) => b.textContent);
  expect(host.textContent).toContain('schedule.emptyTitle');
  expect(labels.filter((label) => label === 'schedule.addDay')).toHaveLength(1);
  expect(host.textContent).not.toContain('schedule.reload');
  const viewer = await mount(<ScheduleView store={store} boardId="board" readOnly />);
  expect(viewer.textContent).toContain('schedule.emptyReadOnly');
  expect(viewer.textContent).not.toContain('schedule.addDay');
});

it('renders the dropped shot identity and rejects foreign, malformed and read-only drops', async () => {
  const { doc, store } = board();
  const frame = createElement(
    doc,
    'frame',
    { x: 0, y: 0 },
    { label: '5D', action: 'Dropped shot' },
    { userId: null },
  );
  createElement(doc, 'frame', { x: 100, y: 0 }, { label: '7A' }, { userId: null });
  const payload = JSON.stringify({ boardId: 'board', shotId: frame.id });
  const day = {
    id: crypto.randomUUID(),
    boardId: 'board',
    projectId: crypto.randomUUID(),
    revision: 1,
    date: '2026-11-02',
    callTime: '08:00',
    wrap: null,
    location: '',
    notes: '',
    blocks: [],
  };
  vi.spyOn(api, 'get').mockResolvedValue({ items: [day], nextCursor: null });
  const put = vi
    .spyOn(api, 'put')
    .mockImplementation(async (_path, input) => ({ ...day, ...(input as object), revision: 2 }));
  const host = await mount(<ScheduleView store={store} boardId="board" />);
  const drop = host.querySelector('.schedule__day');
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', {
    value: { getData: (type: string) => (type === SHOT_DRAG_TYPE ? payload : '') },
  });
  await act(async () => {
    drop?.dispatchEvent(event);
  });
  expect(drop?.textContent).toContain('5D');
  // Saved on its own, a moment later.
  await vi.waitFor(() => expect(put).toHaveBeenCalledOnce());
  expect(host.querySelector('.film-shell__badge')).toBeNull();
  expect(drop?.querySelector('.schedule__block')?.textContent).not.toContain('7A');
  expect(resolveDroppedShot(payload, 'board', [frame.id], true)).toBeNull();
  expect(resolveDroppedShot(payload, 'other-board', [frame.id], false)).toBeNull();
  expect(resolveDroppedShot(payload, 'board', [], false)).toBeNull();
  for (const invalid of ['5D', 'null', '{}', '[]', '{"boardId":"board","shotId":5}']) {
    expect(resolveDroppedShot(invalid, 'board', [frame.id], false)).toBeNull();
  }
  const viewer = await mount(<ScheduleView store={store} boardId="board" readOnly />);
  await act(async () => {
    viewer.querySelector('.schedule__day')?.dispatchEvent(event);
  });
  expect(viewer.querySelector('.schedule__day')?.textContent).not.toContain('5D');
  // Read only: no handles, no adding.
  expect(viewer.querySelector('.schedule__resize')).toBeNull();
  expect(viewer.textContent).not.toContain('schedule.addDayShort');
  expect(put).toHaveBeenCalledOnce();
});

it('reviews the cards of a board without shots, in reading order, and leaves out structure', async () => {
  const { doc, store } = board();
  createElement(
    doc,
    'color',
    { x: 0, y: 200 },
    { hex: '#FF0000', label: 'Second card' },
    { userId: null },
  );
  const first = createElement(
    doc,
    'color',
    { x: 0, y: 0 },
    { hex: '#00FF00', label: 'First card' },
    { userId: null },
  );
  createElement(doc, 'section', { x: 0, y: 100 }, { title: 'Part' }, { userId: null });
  resetReviews({
    boardId: 'review-board',
    role: 'viewer',
    status: 'ready',
    reviewsStatus: 'ready',
    reviews: new Map([
      [
        first.id,
        {
          elementId: first.id,
          status: 'approved',
          note: null,
          changedBy: { kind: 'deleted' },
          changedAt: '2026-10-26T00:00:00Z',
        },
      ],
    ]),
  });
  const host = await mount(<ClientReviewView store={store} boardId="review-board" />);
  const rows = [...host.querySelectorAll('.client-review__frame strong')].map((e) => e.textContent);
  expect(rows).toEqual(['First card', 'Second card']);
  expect(host.textContent).toContain('clientReview.allCards');
  expect(host.textContent).not.toContain('shells.noShots');
  expect(host.querySelector('progress')?.value).toBe(1);
  expect(host.querySelector('progress')?.max).toBe(2);
  expect(host.querySelector('.client-review__card h2')?.textContent).toBe('First card');
});

it('reviews no frame of an omitted scene, and finds its approval again when it is restored', async () => {
  const { doc, store } = board();
  const opts = { userId: null };
  const omitted = createElement(
    doc,
    'scene',
    { x: 0, y: 0 },
    { number: '2', title: '', omitted: true },
    opts,
  );
  const approved = createElement(doc, 'frame', { x: 0, y: 0 }, { parent: omitted.id }, opts);
  createElement(doc, 'frame', { x: 100, y: 0 }, { action: 'Kept shot' }, opts);
  resetReviews({
    boardId: 'review-board',
    role: 'viewer',
    status: 'ready',
    reviewsStatus: 'ready',
    reviews: new Map([
      [
        approved.id,
        {
          elementId: approved.id,
          status: 'approved',
          note: null,
          changedBy: { kind: 'deleted' },
          changedAt: '2026-10-26T00:00:00Z',
        },
      ],
    ]),
  });
  const host = await mount(<ClientReviewView store={store} boardId="review-board" />);
  const progress = () => host.querySelector('progress');
  expect([progress()?.value, progress()?.max]).toEqual([0, 1]);
  await act(async () => updateElement(doc, omitted.id, { omitted: undefined }));
  expect([progress()?.value, progress()?.max]).toEqual([1, 2]);
});

it('has nothing to review when every scene is omitted, not the other cards', async () => {
  const { doc, store } = board();
  const opts = { userId: null };
  const at = { x: 0, y: 0 };
  const scene = createElement(doc, 'scene', at, { number: '1', title: '', omitted: true }, opts);
  createElement(doc, 'frame', at, { parent: scene.id }, opts);
  createElement(doc, 'note', at, {}, opts);
  const host = await mount(<ClientReviewView store={store} boardId="review-board" />);
  expect(host.querySelector('.client-review__frame')).toBeNull();
  expect(host.querySelector('.client-review--cards')).toBeNull();
  expect(host.textContent).toContain('shells.noShots');
});

it('filters real review decisions, counts approval progress and respects viewer permissions', async () => {
  const { doc, store } = board();
  const approved = createElement(
    doc,
    'frame',
    { x: 0, y: 0 },
    { action: 'Approved shot' },
    { userId: null },
  );
  createElement(doc, 'frame', { x: 100, y: 0 }, { action: 'Pending shot' }, { userId: null });
  resetReviews({
    boardId: 'review-board',
    role: 'viewer',
    status: 'ready',
    reviewsStatus: 'ready',
    reviews: new Map([
      [
        approved.id,
        {
          elementId: approved.id,
          status: 'approved',
          note: null,
          changedBy: { kind: 'deleted' },
          changedAt: '2026-10-26T00:00:00Z',
        },
      ],
    ]),
  });
  const host = await mount(<ClientReviewView store={store} boardId="review-board" />);
  expect(host.querySelector('progress')?.value).toBe(1);
  expect(host.querySelector('progress')?.max).toBe(2);
  expect(host.textContent).not.toContain('review.change');
  const pending = host.querySelector<HTMLInputElement>('input[value="pending"]');
  await act(async () => pending?.click());
  expect(host.textContent).toContain('Pending shot');
  expect(host.textContent).not.toContain('Approved shot');
  await act(async () => setReviews({ reviewsStatus: 'error' }));
  expect(host.querySelector('progress')).toBeNull();
  expect(host.textContent).toContain('review.loadError');
});

it('shows guest-visible threads and uses the existing resolve API only for commenters', async () => {
  const { doc, store } = board();
  const frame = createElement(doc, 'frame', { x: 0, y: 0 }, {}, { userId: null });
  const thread: CommentThread = {
    id: 'client-thread',
    boardId: 'review-board',
    elementId: frame.id,
    parentId: null,
    pin: null,
    createdAt: '2026-10-26T00:00:00Z',
    editedAt: null,
    deletedAt: null,
    author: {
      kind: 'guest',
      name: 'Client',
      guestId: 'guest',
      shareLinkId: 'link',
      shareLinkLabel: 'Client link',
    },
    body: 'Please brighten this frame',
    mentions: [],
    visibility: 'everyone',
    shareLinkId: 'link',
    shareLinkLabel: 'Client link',
    canEdit: false,
    canDelete: false,
    reactions: [],
    unread: false,
    resolvedAt: null,
    resolvedBy: null,
    replyCount: 0,
    replies: [],
  };
  resetReviews({
    boardId: 'review-board',
    role: 'viewer',
    status: 'ready',
    reviewsStatus: 'ready',
    threads: [thread, { ...thread, id: 'internal', body: 'Internal note', visibility: 'team' }],
  });
  const host = await mount(<ClientReviewView store={store} boardId="review-board" />);
  expect(host.textContent).toContain('Please brighten this frame');
  expect(host.textContent).not.toContain('Internal note');
  expect(host.textContent).not.toContain('comments.reply');
  expect(host.textContent).not.toContain('comments.resolve');
  await act(async () => setReviews({ role: 'commenter' }));
  expect(host.textContent).toContain('comments.reply');
  const post = vi.spyOn(api, 'post').mockResolvedValue({});
  const resolve = [...host.querySelectorAll('button')].find(
    (b) => b.textContent === 'comments.resolve',
  );
  await act(async () => resolve?.click());
  expect(post).toHaveBeenCalledWith('/comments/client-thread/resolve', {});
});

it('keeps review threads read-only for viewers', async () => {
  const { doc, store } = board();
  const frame = createElement(doc, 'frame', { x: 0, y: 0 }, {}, { userId: null });
  const thread: CommentThread = {
    id: 'client-thread',
    boardId: 'review-board',
    elementId: frame.id,
    parentId: null,
    pin: null,
    createdAt: '2026-10-26T00:00:00Z',
    editedAt: null,
    deletedAt: null,
    author: {
      kind: 'guest',
      name: 'Client',
      guestId: 'guest',
      shareLinkId: 'link',
      shareLinkLabel: 'Client link',
    },
    body: 'Please brighten this frame',
    mentions: [],
    visibility: 'everyone',
    shareLinkId: 'link',
    shareLinkLabel: 'Client link',
    canEdit: false,
    canDelete: false,
    reactions: [],
    unread: false,
    resolvedAt: null,
    resolvedBy: null,
    replyCount: 0,
    replies: [],
  };
  resetReviews({
    boardId: 'review-board',
    role: 'viewer',
    status: 'ready',
    reviewsStatus: 'ready',
    threads: [thread],
  });
  const host = await mount(<ClientReviewView store={store} boardId="review-board" readOnly />);
  expect(host.textContent).toContain('Please brighten this frame');
  expect(host.textContent).not.toContain('comments.reply');
  expect(host.textContent).not.toContain('comments.resolve');
});

it('stays on the day it opened on, on a phone, as the hours pass', async () => {
  const { store } = board();
  const dateOf = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = new Date(2026, 9, 22, 12, 0);
  const tomorrow = new Date(2026, 9, 23, 12, 0);
  const day = (id: string, date: Date) => ({
    id,
    revision: 1,
    date: dateOf(date),
    callTime: '08:00',
    wrap: '20:00',
    location: `Location ${id}`,
    notes: '',
    blocks: [],
  });
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: today });
  const realMatchMedia = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
  try {
    vi.spyOn(api, 'get').mockResolvedValue({
      items: [day('a', tomorrow), day('b', today)],
      nextCursor: null,
    });
    const host = await mount(<ScheduleView store={store} boardId="board" />);
    // A phone shows one day at a time, summed up above its hours.
    const shown = () => host.querySelector('.schedule__summary-card')?.textContent;
    expect(shown()).toContain('Location b');
    // A day later the day being shot is the other one: the view stays.
    await act(async () => {
      vi.setSystemTime(tomorrow);
      vi.advanceTimersByTime(30_000);
    });
    expect(shown()).toContain('Location b');
  } finally {
    window.matchMedia = realMatchMedia;
    vi.useRealTimers();
  }
});

it('shows the shapes drawn on a shot, as the storyboard does', async () => {
  const { doc, store } = board();
  const shape = {
    id: 'shapeAAAAAAA',
    kind: 'rect' as const,
    x0: 100,
    y0: 100,
    x1: 400,
    y1: 300,
    color: '#FF0000',
    width: 4,
  };
  createElement(doc, 'frame', { x: 0, y: 0 }, { label: '5D', shapes: [shape] }, { userId: null });
  const host = await mount(<ClientReviewView store={store} />);
  // The frame of the list and the one on the stage.
  expect(host.querySelectorAll('.frame-pic__ink > *')).toHaveLength(2);
  expect(host.querySelector('.frame-pic__empty')).toBeNull();
});
