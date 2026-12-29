// @vitest-environment happy-dom
// SPDX-License-Identifier: AGPL-3.0-only
import { createBoardDoc } from '@inkadra/doc-schema';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { i18nReady } from '../i18n/index.ts';
import { BoardPresence } from './BoardPage.tsx';
import { type BoardConnection, createSaveStore } from './connection.ts';
import { HeaderPath } from './HeaderFolded.tsx';
import { FOLD_STEPS, foldHeader } from './header-fold.ts';
import { BoardStore } from './store.ts';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

/** What the fake layout below frees for the title at each step taken. */
const FREED = 50;
/** The title's room with nothing folded, its natural width, and whether the window is a phone. */
const page = { room: 0, title: 300, phone: false };
let resized: Array<() => void> = [];
let host: HTMLElement;
let root: Root;

const header = () => host.querySelector('header') as HTMLElement;
const steps = () => (header().dataset.fold ?? '').split(' ').filter(Boolean);
/** The selectors board.css hides at a step, as far as these tests look at them. */
const HIDDEN: Array<[string, string]> = [
  ['.versions', 'versions'],
  ['.crumbs__above, .crumbs__above *', 'path'],
  ['.demo-pill__install', 'demo'],
];
function shown(el: Element) {
  if (el.closest('.crumbs__more')) return steps().includes('path');
  return !HIDDEN.some(([selector, step]) => el.matches(selector) && steps().includes(step));
}

beforeEach(async () => {
  await i18nReady;
  Object.assign(page, { room: 0, title: 300, phone: false });
  resized = [];
  vi.stubGlobal('matchMedia', () => ({
    matches: page.phone,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(run: () => void) {
        resized.push(run);
      }
      observe() {}
      disconnect() {}
    },
  );
  // happy-dom has no layout: the title gets the room left by the steps taken.
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.matches('.crumb--current')) {
      // As a browser may: what a step hides loses the focus at the next layout.
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== document.body && !shown(active))
        active.blur();
      return Math.min(page.title, page.room + steps().length * FREED);
    }
    if (this.matches('nav')) return 2000;
    return shown(this) ? 20 : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.matches('.crumb--current') ? page.title : 0;
  });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const openAncestor = vi.fn();
async function show(title = 'Night storyboard', menu = true) {
  await act(async () =>
    root.render(
      <header>
        <div>
          <HeaderPath
            ancestors={[{ label: 'Film', action: openAncestor }]}
            above={
              <a className="crumb" href="/film">
                Film
              </a>
            }
          >
            <span className="crumb crumb--current">{title}</span>
          </HeaderPath>
          {menu && (
            <button type="button" id="board-header-menu">
              Menu
            </button>
          )}
        </div>
        <button type="button" className="versions">
          Versions
        </button>
        <span className="sync">saved</span>
        <div className="demo-pill">
          <button type="button" className="demo-pill__install">
            Install
          </button>
          <button type="button" className="ink-iconbtn">
            More
          </button>
        </div>
        <button type="button" className="comments-button">
          Comments
        </button>
      </header>,
    ),
  );
}
const press = (el: Element | null | undefined, key: string) =>
  act(async () => void el?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));

it('folds in the agreed order', () => {
  expect(FOLD_STEPS.slice(0, 9)).toEqual([
    'words',
    'people',
    'report',
    'present',
    'path',
    'versions',
    'export',
    'comments',
    'count',
  ]);
});

it('folds nothing when the title fits, and stops as soon as it has 160 px', async () => {
  page.room = 160;
  await show();
  expect(steps()).toEqual([]);
  for (const [room, taken] of [
    [159, 1],
    [60, 2],
    [10, 3],
    [-300, 10],
    [-5000, FOLD_STEPS.length],
  ] as const) {
    page.room = room;
    foldHeader(header());
    expect(steps(), `room ${room}`).toEqual(FOLD_STEPS.slice(0, taken));
  }
});

it('a shorter title needs only its own width', async () => {
  page.title = 90;
  page.room = 90;
  await show();
  expect(steps()).toEqual([]);
});

it('measures again when the header is resized and when its content changes', async () => {
  page.room = 10;
  await show();
  expect(steps()).toHaveLength(3);
  page.room = 200;
  act(() => {
    for (const run of resized) run();
  });
  expect(steps()).toEqual([]);
  page.room = 110;
  await show('A longer title');
  expect(steps()).toEqual(['words']);
});

it('the saved timer never unfolds the bar, and folds it only when it takes the title’s room', async () => {
  page.room = 10;
  await show();
  const tick = async (text: string) => {
    (host.querySelector('.sync')?.firstChild as Text).data = text;
    await Promise.resolve();
  };
  page.room = 200;
  await tick('saved 4s ago');
  expect(steps()).toHaveLength(3);
  page.room = -40;
  await tick('saved 10s ago');
  expect(steps()).toHaveLength(4);
});

it('leaves the phone header alone, also when the window shrinks to one', async () => {
  await show();
  expect(steps().length).toBeGreaterThan(0);
  page.phone = true;
  foldHeader(header());
  expect(header().hasAttribute('data-fold')).toBe(false);
});

it('stays as it is while the title is being renamed', async () => {
  page.room = 200;
  await show();
  const field = document.createElement('input');
  field.className = 'crumb crumb--current crumb__input';
  host.querySelector('nav')?.append(field);
  page.room = 0;
  foldHeader(header());
  expect(steps()).toEqual([]);
});

it('gives the focus of a folded button to the ⋯ menu, and of the path to its button', async () => {
  page.room = 200;
  await show();
  host.querySelector<HTMLElement>('.versions')?.focus();
  page.room = -200;
  foldHeader(header());
  expect(steps()).toContain('versions');
  expect(document.activeElement?.id).toBe('board-header-menu');

  page.room = 200;
  foldHeader(header());
  host.querySelector<HTMLElement>('.crumbs__above a')?.focus();
  page.room = -200;
  foldHeader(header());
  expect(document.activeElement?.className).toBe('crumbs__more');
  // And back to a link of the path when there is room for it again.
  page.room = 200;
  foldHeader(header());
  expect(document.activeElement?.textContent).toBe('Film');
});

it('keeps the focus of a button that only the measuring hides for a moment', async () => {
  page.room = -200;
  await show();
  const more = host.querySelector<HTMLElement>('.crumbs__more');
  more?.focus();
  page.room = -180;
  foldHeader(header());
  expect(document.activeElement).toBe(more);
});

it('Install, folded, hands the focus to the menu of the demo bar', async () => {
  page.room = 200;
  await show();
  host.querySelector<HTMLElement>('.demo-pill__install')?.focus();
  page.room = -5000;
  foldHeader(header());
  expect(document.activeElement?.textContent).toBe('More');
});

it('without a board menu the focus goes to Comments', async () => {
  page.room = 200;
  await show('Night storyboard', false);
  host.querySelector<HTMLElement>('.versions')?.focus();
  page.room = -200;
  foldHeader(header());
  expect(document.activeElement?.className).toBe('comments-button');
});

it('opening the path menu does not measure again; unfolded, it closes on the first link', async () => {
  page.room = -100;
  await show();
  const taken = steps().length;
  page.room = 200;
  await act(async () => host.querySelector<HTMLElement>('.crumbs__more')?.click());
  expect(steps()).toHaveLength(taken);
  expect(document.activeElement?.getAttribute('role')).toBe('menuitem');
  await act(async () => {
    for (const run of resized) run();
  });
  expect(host.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(host.querySelector('.crumbs__above a'));
});

it('the "…" opens the boards above as a menu, from the keyboard too', async () => {
  page.room = -100;
  await show();
  const more = host.querySelector<HTMLButtonElement>('.crumbs__more');
  expect(more?.getAttribute('aria-label')).toBe('Show path');
  expect(more?.getAttribute('aria-haspopup')).toBe('menu');
  expect(more?.getAttribute('aria-expanded')).toBe('false');
  await act(async () => more?.click());
  expect(more?.getAttribute('aria-expanded')).toBe('true');
  const item = host.querySelector('[role="menu"] [role="menuitem"]');
  expect(item?.textContent).toBe('Film');
  expect(document.activeElement).toBe(item);
  await press(item, 'Escape');
  expect(host.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(more);
  await act(async () => more?.click());
  await act(async () => host.querySelector<HTMLElement>('[role="menuitem"]')?.click());
  expect(openAncestor).toHaveBeenCalledOnce();
});

function connection(count: number) {
  const states = new Map(
    Array.from({ length: count }, (_, i) => [
      i + 2,
      {
        user: { id: `u${i}`, name: `Person ${i}`, image: null },
        readOnly: i === 1,
        cursor: null,
        selection: [],
        editing: i === 0 ? '00000000-0000-4000-8000-000000000001' : null,
      },
    ]),
  );
  return {
    provider: { awareness: { clientID: 1, getStates: () => states, on() {}, off() {} } },
    status: 'synced',
    readOnly: false,
    saves: createSaveStore(),
    store: new BoardStore(createBoardDoc('b')),
  } as unknown as BoardConnection;
}
const people = (count: number) =>
  act(async () =>
    root.render(
      <header>
        <BoardPresence conn={connection(count)} selfId="me" />
      </header>,
    ),
  );

it('the people without an avatar are a button that lists everyone', async () => {
  await people(7);
  expect(host.querySelectorAll('.peers__one')).toHaveLength(5);
  // +2 beside five avatars, +4 beside three, 7 alone: board.css shows one of them.
  expect([...host.querySelectorAll('.peers__rest')].map((el) => el.textContent)).toEqual([
    '+2',
    '+4',
    '7',
  ]);
  const button = host.querySelector<HTMLButtonElement>('.peers__button');
  expect(button?.getAttribute('aria-label')).toBe('7 people on the board');
  expect(button?.getAttribute('aria-haspopup')).toBe('dialog');
  await act(async () => button?.click());
  expect(button?.getAttribute('aria-expanded')).toBe('true');
  const dialog = host.querySelector('[role="dialog"]');
  expect(dialog?.getAttribute('aria-label')).toBe('7 people on the board');
  expect(document.activeElement).toBe(dialog);
  const rows = [...(dialog?.querySelectorAll('.header-people__name') ?? [])];
  expect(rows).toHaveLength(7);
  expect(
    rows.filter((row) => row.querySelector('small')?.textContent?.startsWith('is editing')),
  ).toHaveLength(1);
  expect(rows.filter((row) => row.textContent === 'Person 1 (view only)')).toHaveLength(1);
  await press(dialog, 'Escape');
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(button?.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(button);
});

it('one person keeps the avatar: there is nothing to fold', async () => {
  await people(1);
  expect(host.querySelectorAll('.peers__one')).toHaveLength(1);
  expect(host.querySelector('.peers__button')).toBeNull();
});
