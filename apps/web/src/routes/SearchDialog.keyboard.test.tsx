// @vitest-environment happy-dom
import { DEFAULT_CLASSIFICATIONS, type SearchHit } from '@inkadra/shared';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PaletteAction } from '../commands/actions.ts';
import { api } from '../lib/api.ts';
import { SearchDialog } from './SearchDialog.tsx';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../lib/api.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api.ts')>()),
  api: { get: vi.fn() },
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.mocked(api.get).mockResolvedValue(DEFAULT_CLASSIFICATIONS);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.mocked(api.get).mockReset();
});

const close = vi.fn();
afterEach(() => close.mockReset());

const render = (actions: PaletteAction[], open = true) =>
  act(async () =>
    root.render(
      <MemoryRouter>
        <button type="button" id="opener">
          open
        </button>
        {open && <SearchDialog projects={[]} shared={[]} onClose={close} actions={actions} />}
      </MemoryRouter>,
    ),
  );
const input = () => host.querySelector<HTMLInputElement>('input.search__input');
const key = (k: string) =>
  act(async () => {
    input()?.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  });
async function type(text: string) {
  await act(async () => {
    const field = input();
    if (!field) return;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  // Past the search debounce, with the response settled.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 250)));
}

const hit: SearchHit = {
  kind: 'project',
  projectId: 'p1',
  projectName: 'Newsroom',
  title: 'Newsroom',
  tags: [],
} as unknown as SearchHit;

it('runs an action with Enter only once it is selected, and closes with Escape', async () => {
  const first = vi.fn();
  const second = vi.fn();
  await render([
    { id: 'first', label: 'New project', run: first },
    { id: 'second', label: 'Switch theme', run: second, hint: 'T' },
  ]);
  expect(document.activeElement).toBe(input());
  expect(input()?.getAttribute('aria-activedescendant')).toBeNull();
  await key('Enter');
  expect(first).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  await key('ArrowDown');
  await key('ArrowDown');
  expect(input()?.getAttribute('aria-activedescendant')).toBe('search-option-1');
  expect(host.querySelector('#search-option-1')?.getAttribute('aria-selected')).toBe('true');
  expect(host.querySelector('[role="listbox"] > [role="group"] [role="option"]')).not.toBeNull();
  expect(host.querySelector('dialog')?.hasAttribute('aria-modal')).toBe(false);
  await key('Enter');
  expect(second).toHaveBeenCalledOnce();
  expect(first).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
  await key('Escape');
  expect(close).toHaveBeenCalledTimes(2);
});

it('does nothing on Enter when the search finds nothing, even if actions match', async () => {
  vi.mocked(api.get).mockResolvedValue({ items: [] });
  const create = vi.fn();
  await render([{ id: 'new', label: 'New project', run: create }]);
  await type('new');
  expect(host.textContent).toContain('New project');
  await key('Enter');
  expect(create).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it('keeps the matching actions in place while the search runs', async () => {
  // The search never answers: its "loading" note stays up.
  vi.mocked(api.get).mockImplementation((path: string) =>
    path.startsWith('/search') ? new Promise(() => {}) : Promise.resolve(DEFAULT_CLASSIFICATIONS),
  );
  await render([{ id: 'new', label: 'New project', run: vi.fn() }]);
  await type('new');
  const action = host.querySelector('[role="option"]');
  const note = [...host.querySelectorAll('.search__note')].find(
    (n) => n.textContent === 'search.loading',
  );
  expect(action?.textContent).toContain('New project');
  // Below the actions, so the note going away cannot move them under a click (#971).
  expect(note && action?.compareDocumentPosition(note)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

it('lists search results before actions and selects the first result', async () => {
  vi.mocked(api.get).mockResolvedValue({ items: [hit] });
  const create = vi.fn();
  await render([{ id: 'new', label: 'New project', run: create }]);
  await type('new');
  const options = [...host.querySelectorAll('[role="option"]')].map((o) => o.textContent);
  expect(options[0]).toContain('Newsroom');
  expect(options[1]).toContain('New project');
  expect(input()?.getAttribute('aria-activedescendant')).toBe('search-option-0');
  await key('ArrowDown');
  await key('Enter');
  expect(create).toHaveBeenCalledOnce();
});

it('returns focus to the element that opened it', async () => {
  await render([], false);
  host.querySelector<HTMLButtonElement>('#opener')?.focus();
  await render([]);
  expect(document.activeElement).toBe(input());
  await render([], false);
  expect(document.activeElement).toBe(host.querySelector('#opener'));
});

function Where() {
  const location = useLocation();
  return <output id="where">{location.pathname + location.search}</output>;
}

it.each([
  ['crew', 'troupe'],
  ['shootingDay', 'schedule'],
])('opens a %s result on its own view', async (elementType, view) => {
  const found = {
    ...hit,
    kind: 'element',
    boardId: 'b1',
    boardKind: 'board',
    elementId: 'x1',
    elementType,
    title: 'Paolo Riva',
  } as unknown as SearchHit;
  vi.mocked(api.get).mockResolvedValue({ items: [found] });
  await act(async () =>
    root.render(
      <MemoryRouter>
        <SearchDialog projects={[]} shared={[]} onClose={close} />
        <Where />
      </MemoryRouter>,
    ),
  );
  await type('paolo');
  await act(async () => host.querySelector<HTMLElement>('[role="option"]')?.click());
  expect(host.querySelector('#where')?.textContent).toBe(`/p/p1/b/b1?view=${view}`);
});

const note = () => host.querySelector('.search__list > [role="status"]')?.textContent;
/** Answers `/search` by its text: a list of results, or an error for anything else. */
const answer = (items: Record<string, SearchHit[]>) =>
  vi.mocked(api.get).mockImplementation((path: string) => {
    if (!path.startsWith('/search')) return Promise.resolve(DEFAULT_CLASSIFICATIONS);
    const found = items[new URLSearchParams(path.split('?')[1]).get('q') ?? ''];
    return found ? Promise.resolve({ items: found }) : Promise.reject(new Error('offline'));
  });

it('drops the results of the text before when the new search fails, and keeps the actions', async () => {
  answer({ news: [hit] });
  const create = vi.fn();
  await render([{ id: 'new', label: 'newsletter', run: create }]);
  await type('news');
  expect(host.textContent).toContain('Newsroom');
  await type('newsl');
  await key('ArrowDown');
  await key('Enter');
  expect(create).toHaveBeenCalledOnce();
  expect(host.textContent).not.toContain('Newsroom');
  expect(note()).toBe('search.error');
});

it('shows the error alone after a search that found nothing', async () => {
  answer({ zzz: [] });
  await render([]);
  await type('zzz');
  expect(note()).toBe('search.none');
  await type('zzzz');
  expect(note()).toBe('search.error');
});

it('never opens a result of the text before while the new search runs', async () => {
  let reply: (value: unknown) => void = () => {};
  answer({ news: [hit] });
  const create = vi.fn();
  await render([{ id: 'new', label: 'newsletter', run: create }]);
  await type('news');
  vi.mocked(api.get).mockImplementation(
    () =>
      new Promise((resolve) => {
        reply = resolve as typeof reply;
      }),
  );
  await type('newsl');
  // The earlier result stays in sight, but the keys go past it to the action.
  expect(host.textContent).toContain('Newsroom');
  await key('ArrowDown');
  await key('ArrowUp');
  expect(input()?.getAttribute('aria-activedescendant')).toBe('search-option-1');
  expect(note()).toBe('search.loading');
  // Nor does the mouse: hovering does not pick it, a click does not open it.
  const row = () => host.querySelector<HTMLElement>('#search-option-0');
  expect(row()?.getAttribute('aria-disabled')).toBe('true');
  await act(async () => row()?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
  expect(input()?.getAttribute('aria-activedescendant')).toBe('search-option-1');
  await act(async () => row()?.click());
  expect(close).not.toHaveBeenCalled();
  await act(async () => reply({ items: [hit] }));
  expect(input()?.getAttribute('aria-activedescendant')).toBe('search-option-0');
  expect(note()).toBe('');
  expect(row()?.hasAttribute('aria-disabled')).toBe(false);
  await act(async () => row()?.click());
  expect(close).toHaveBeenCalledOnce();
});

it('opens as a modal dialog via showModal() and closes on Escape even when focus leaves the input', async () => {
  const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal');
  await render([{ id: 'first', label: 'New project', run: vi.fn() }]);
  const dialog = host.querySelector<HTMLDialogElement>('dialog.search');
  expect(dialog?.open).toBe(true);
  expect(showModal).toHaveBeenCalledOnce();
  // Dispatch Escape directly on the dialog (simulating focus outside the input).
  await act(async () => {
    dialog?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
  });
  expect(close).toHaveBeenCalledOnce();
  showModal.mockRestore();
});

const buttons = () => [
  ...host.querySelectorAll<HTMLButtonElement>('.search__modes button[aria-pressed]'),
];
const pressed = () => buttons().findIndex((b) => b.getAttribute('aria-pressed') === 'true');
const options = () => [...host.querySelectorAll('[role="option"]')].map((o) => o.textContent);
const searched = () =>
  vi
    .mocked(api.get)
    .mock.calls.map(([path]) => path)
    .filter((path) => path.startsWith('/search'));
const show = (props: Partial<Parameters<typeof SearchDialog>[0]>) =>
  act(async () =>
    root.render(
      <MemoryRouter>
        <SearchDialog projects={[]} shared={[]} onClose={close} {...props} />
      </MemoryRouter>,
    ),
  );

it('opens on the commands with ">", the first one selected, and goes back to all without it', async () => {
  const fit = vi.fn();
  await show({
    initial: '>',
    actions: [
      { id: 'home', label: 'Home', run: vi.fn() },
      { id: 'fit', label: 'Fit to view', group: 'view', run: fit },
    ],
  });
  expect(input()?.value).toBe('>');
  expect(input()?.selectionStart).toBe(1);
  expect(pressed()).toBe(1);
  // The view's commands come before General.
  expect(options()).toEqual(['Fit to view', 'Home']);
  expect(input()?.getAttribute('aria-activedescendant')).toBe('search-option-0');
  await type('>zzz');
  expect(options()).toEqual([]);
  expect(note()).toBe('board.palette.none');
  await key('Enter');
  expect(close).not.toHaveBeenCalled();
  await type('/fit');
  await key('Enter');
  expect(fit).toHaveBeenCalledOnce();
  expect(searched()).toEqual([]);
  await type('');
  expect(pressed()).toBe(0);
  expect(input()?.getAttribute('aria-activedescendant')).toBeNull();
  await key('Enter');
  expect(fit).toHaveBeenCalledOnce();
});

it('writes and takes away the prefix from the three buttons, and gives the field the focus', async () => {
  await show({ actions: [{ id: 'home', label: 'Home', run: vi.fn() }] });
  await type('ho');
  const press = (i: number) => act(async () => buttons()[i]?.click());
  await press(1);
  expect(input()?.value).toBe('>ho');
  expect(document.activeElement).toBe(input());
  await press(0);
  expect(input()?.value).toBe('ho');
  await press(2);
  expect(input()?.value).toBe('#');
  expect(pressed()).toBe(2);
  await press(0);
  expect(input()?.value).toBe('');
});

it('suggests tags with the first one selected, then searches the tag with a word', async () => {
  vi.mocked(api.get).mockImplementation((path: string) =>
    Promise.resolve(
      path.endsWith('/tags')
        ? { items: [{ tag: 'luce', count: 3 }] }
        : path.startsWith('/search')
          ? { items: [hit] }
          : DEFAULT_CLASSIFICATIONS,
    ),
  );
  const projects = [{ id: 'p1' }] as unknown as Parameters<typeof SearchDialog>[0]['projects'];
  await show({ projects: projects!, actions: [{ id: 'n', label: 'Notte', run: vi.fn() }] });
  await type('#');
  expect(options()).toEqual(['#lucesearch.tagCardCount']);
  expect(input()?.getAttribute('aria-activedescendant')).toBe('search-option-0');
  await type('#lu');
  expect(searched()).toEqual([]);
  await key('Enter');
  expect(input()?.value).toBe('#luce');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 250)));
  expect(searched()).toEqual(['/search?tag=luce&limit=30']);
  // A tag alone matches cards, not commands; the word after it matches both.
  expect(options()).toHaveLength(1);
  await type('#luce notte');
  expect(new URLSearchParams(searched()[1]?.split('?')[1]).get('q')).toBe('notte');
  expect(options().at(-1)).toBe('Notte');
});

it('never runs a command with Enter before the results of a tag and a word are there', async () => {
  const run = vi.fn();
  await show({ actions: [{ id: 'n', label: 'Notte', run }] });
  vi.mocked(api.get).mockReturnValue(new Promise(() => {}));
  await type('#luce notte');
  expect(options()).toEqual(['Notte']);
  await key('Enter');
  expect(run).not.toHaveBeenCalled();
});

it('offers a guest the commands alone and asks the server for nothing to search', async () => {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <SearchDialog
          commandsOnly
          onClose={close}
          actions={[{ id: 'fit', label: 'Fit to view', group: 'view', run: vi.fn() }]}
        />
      </MemoryRouter>,
    ),
  );
  expect(buttons()).toEqual([]);
  expect(host.querySelector('dialog')?.getAttribute('aria-label')).toBe('board.palette.title');
  await type('fit');
  expect(options()).toEqual(['Fit to view']);
  await type('#fit');
  expect(options()).toEqual([]);
  await type('>fit');
  expect(options()).toEqual(['Fit to view']);
  const asked = vi.mocked(api.get).mock.calls.map(([path]) => path);
  expect(asked.filter((path) => /^\/(search|projects)/.test(path))).toEqual([]);
});

it('aborts a search still running when the text changes, without an error', async () => {
  const signals: AbortSignal[] = [];
  vi.mocked(api.get).mockImplementation((path: string, signal?: AbortSignal) => {
    if (!path.startsWith('/search') || !signal) return Promise.resolve(DEFAULT_CLASSIFICATIONS);
    signals.push(signal);
    return new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
    );
  });
  await show({});
  await type('news');
  expect(signals.map((s) => s.aborted)).toEqual([false]);
  await type('newsl');
  expect(signals.map((s) => s.aborted)).toEqual([true, false]);
  expect(note()).toBe('search.loading');
  await type('');
  expect(signals.map((s) => s.aborted)).toEqual([true, true]);
  expect(note()).toBe('');
});
