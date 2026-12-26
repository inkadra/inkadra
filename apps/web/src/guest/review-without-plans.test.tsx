// @vitest-environment happy-dom
// SPDX-License-Identifier: AGPL-3.0-only
import type { GuestBoardSnapshot, GuestSession, ShareLinkPreview } from '@inkadra/shared';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { i18nReady } from '../i18n/index.ts';
import { chooseSelect } from '../test/select.ts';
import { guestApi } from './api.ts';
import { GuestBoardScreen } from './GuestBoard.tsx';
import { shotsToReview } from './model.ts';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const BOARD = '00000000-0000-4000-8000-0000000000b1';
const card = { parent: null, z: 'a', w: 280, createdBy: null, createdAt: 0 };
const plan = { ...card, type: 'plan', x: 0, y: 40, strokes: [], shapes: [], icons: [] };
const elements = [
  { ...card, id: 'scene_00001', type: 'scene', x: 0, y: 0, number: '1', title: '' },
  { ...card, id: 'frame_00001', type: 'frame', x: 0, y: 40, parent: 'scene_00001' },
  { ...plan, id: 'plan_scene1', title: 'Kitchen', sceneIds: ['scene_00001'] },
  { ...plan, id: 'plan_setup1', x: 400, variantOf: 'plan_scene1', variant: 'Night' },
  { ...plan, id: 'plan_loose1', x: 800, title: 'Car park' },
  {
    ...card,
    id: 'arrow_00001',
    type: 'arrow',
    x: 0,
    y: 0,
    from: { x: 900, y: 900 },
    to: { x: 0, y: 0, elementId: 'plan_scene1' },
  },
] as GuestBoardSnapshot['elements'];

let host: HTMLElement;
let root: Root;
beforeEach(async () => {
  await i18nReady;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(900);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

async function open(kind: 'board' | 'storyboard', over: Partial<GuestBoardSnapshot> = {}) {
  const board = { id: BOARD, title: 'Night train', kind, parentBoardId: null };
  const snapshot = {
    version: 'v1',
    generatedAt: '2026-01-01T00:00:00.000Z',
    board: { ...board, aspect: null, animaticAudio: null },
    breadcrumb: [],
    elements,
    assets: [],
    reviews: [],
    commentCounts: [],
    picks: [],
    ...over,
  } as unknown as GuestBoardSnapshot;
  const session = {
    linkId: 'link1',
    boardId: BOARD,
    role: 'guest_comment',
    proofing: false,
    allowDownload: false,
    guest: { name: 'Anna' },
    boards: [board],
  } as unknown as GuestSession;
  vi.spyOn(guestApi, 'snapshot').mockResolvedValue(snapshot);
  vi.spyOn(guestApi, 'session').mockResolvedValue(session);
  const threads = vi.spyOn(guestApi, 'threads').mockResolvedValue({ items: [], nextCursor: null });
  await act(async () =>
    root.render(
      <MemoryRouter>
        <GuestBoardScreen
          preview={{ instanceName: 'Inkadra', sharedBy: null } as unknown as ShareLinkPreview}
          session={session}
          onSession={() => {}}
          onStop={() => {}}
          onPasswordChanged={() => {}}
        />
      </MemoryRouter>,
    ),
  );
  return threads;
}
const drawn = () =>
  [...host.querySelectorAll<HTMLElement>('.guest__canvas [data-el]')]
    .map((el) => el.dataset.el)
    .filter((id, i, all) => all.indexOf(id) === i)
    .sort();
const picker = () => host.querySelector<HTMLElement>('.guest-panel__select');
async function options() {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  HTMLElement.prototype.scrollIntoView ??= () => {};
  await act(async () => picker()?.click());
  const found = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
  await act(async () => picker()?.click());
  return found;
}

it('leaves the set plans of the scenes out of a shared storyboard', async () => {
  await open('storyboard');
  // Without the plan, its setup and the arrow to it; a plan of no scene stays.
  expect(drawn()).toEqual(['frame_00001', 'plan_loose1', 'scene_00001']);
  expect(await options()).toEqual(['Whole board', '1A']);
});

it('draws every set plan of another kind of board', async () => {
  await open('board');
  expect(drawn()).toEqual(expect.arrayContaining(['plan_scene1', 'plan_setup1', 'arrow_00001']));
});

it('keeps the comments already made on a plan it does not draw within reach', async () => {
  const threads = await open('storyboard', {
    commentCounts: [{ elementId: 'plan_scene1', open: 1, resolved: 1 }],
  });
  expect(drawn()).not.toContain('plan_scene1');
  expect(await options()).toEqual(['Whole board', '1A', 'Kitchen · 2 comments']);
  await act(async () => chooseSelect(picker(), 'plan_scene1'));
  expect(threads).toHaveBeenLastCalledWith(
    'link1',
    BOARD,
    { elementId: 'plan_scene1' },
    expect.anything(),
  );
});

it('says the decision on a plan it does not draw', async () => {
  await open('storyboard', {
    reviews: [
      {
        elementId: 'plan_scene1',
        status: 'approved',
        note: null,
        changedAt: '2026-01-01T00:00:00.000Z',
        changedBy: { kind: 'guest', name: 'Anna', isYou: true },
      },
    ],
  });
  expect(drawn()).not.toContain('plan_scene1');
  expect(await options()).toEqual(['Whole board', '1A', 'Kitchen · Approved']);
});

it('leaves out a setup whose base plan the team hid, unless it was discussed', async () => {
  const withoutBase = elements.filter((e) => e.id !== 'plan_scene1');
  await open('storyboard', { elements: withoutBase });
  expect(drawn()).not.toContain('plan_setup1');
  expect(await options()).toEqual(['Whole board', '1A']);
});

it('names a discussed setup without a title by its variant', async () => {
  const withoutBase = elements.filter((e) => e.id !== 'plan_scene1');
  await open('storyboard', {
    elements: withoutBase,
    commentCounts: [{ elementId: 'plan_setup1', open: 1, resolved: 0 }],
  });
  expect(drawn()).not.toContain('plan_setup1');
  expect(await options()).toEqual(['Whole board', '1A', 'Night · 1 comment']);
});

it('leaves out the plan of an omitted scene as well, unless it was discussed', async () => {
  const omitted = elements.map((e) => (e.type === 'scene' ? { ...e, omitted: true } : e));
  expect(shotsToReview(omitted)).toEqual([]);
  await open('storyboard', { elements: omitted });
  expect(drawn()).toEqual(['frame_00001', 'plan_loose1', 'scene_00001']);
  expect((await options()).join()).not.toMatch(/Kitchen|Night/);

  await act(async () => root.unmount());
  root = createRoot(host);
  await open('storyboard', {
    elements: omitted,
    commentCounts: [{ elementId: 'plan_scene1', open: 1, resolved: 0 }],
  });
  expect(drawn()).not.toContain('plan_scene1');
  expect(await options()).toContain('Kitchen · 1 comment');
});
