// SPDX-License-Identifier: MPL-2.0
// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const popupHtml = readFileSync(resolve(import.meta.dirname, '../popup.html'), 'utf8')
  .replace(/<link[^>]+>/g, '')
  .replace(/<script[^>]*><\/script>/g, '');

const board = {
  id: 'b1',
  title: 'Main board',
  projectName: 'Film',
  section: 'recent',
  depth: 0,
  expandable: false,
};

const hit = {
  id: 'b2',
  title: 'Secret hit',
  projectName: 'Film',
  section: 'search',
  depth: 0,
  expandable: false,
};

function setupPopup(options?: {
  freshLastBoard?: typeof board | null;
  columns?: Array<{ id: string; title: string }>;
  tabUrl?: string;
  startingBoards?: Array<typeof board & { expandable?: boolean }>;
  subBoards?: Array<typeof board>;
  deferBoards?: boolean;
}) {
  document.documentElement.innerHTML = popupHtml;
  (globalThis as unknown as { Option: unknown }).Option = function Option(text = '', value = '') {
    const el = document.createElement('option');
    el.textContent = text;
    el.value = value;
    return el;
  };
  const pendingSearches: Array<{ query: string; resolve: (v: unknown) => void }> = [];
  let resolveBoards: ((v: unknown) => void) | undefined;
  let statusCalls = 0;

  (globalThis as unknown as { chrome: unknown }).chrome = {
    i18n: {
      getMessage: (k: string) => k,
      getUILanguage: () => 'en',
    },
    tabs: {
      query: vi.fn(async () => [
        { id: 1, url: options?.tabUrl ?? 'https://example.com', title: 'Example' },
      ]),
    },
    storage: { local: { get: vi.fn(async () => ({})) } },
    scripting: {
      executeScript: vi.fn(async () => [{ result: '' }]),
    },
    runtime: {
      openOptionsPage: vi.fn(),
      sendMessage: vi.fn(async (msg: { type: string; query?: string; parent?: unknown }) => {
        if (msg.type === 'status') {
          statusCalls++;
          const lastBoard =
            statusCalls === 1
              ? board
              : options && 'freshLastBoard' in options
                ? options.freshLastBoard
                : board;
          return { ok: true, data: { connected: true, revoked: false, lastBoard } };
        }
        if (msg.type === 'boards' && msg.parent) {
          return { ok: true, data: { items: options?.subBoards ?? [], cached: false } };
        }
        if (msg.type === 'boards' && !msg.query) {
          if (options?.deferBoards) {
            return new Promise((resolve) => {
              resolveBoards = resolve;
            });
          }
          return { ok: true, data: { items: options?.startingBoards ?? [board], cached: false } };
        }
        if (msg.type === 'boards' && msg.query) {
          return new Promise((resolve) => {
            pendingSearches.push({ query: msg.query ?? '', resolve });
          });
        }
        if (msg.type === 'columns') return { ok: true, data: options?.columns ?? [] };
        return { ok: true, data: null };
      }),
    },
  };

  return {
    pendingSearches,
    resolveBoards: (value: unknown) => resolveBoards?.(value),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
});

it('shows the normal board list at once when clearing search and ignores superseded searches', async () => {
  vi.useFakeTimers();
  const { pendingSearches } = setupPopup();
  await import('./popup.ts');
  await vi.advanceTimersByTimeAsync(10);

  const search = document.getElementById('board-search') as HTMLInputElement;
  const list = document.getElementById('board-list') as HTMLUListElement;
  const result = document.getElementById('result') as HTMLElement;
  expect(result.hidden, `after start: ${result.textContent}`).toBe(true);

  // 1. Clearing the search drops remote results immediately.
  search.value = 'sec';
  search.dispatchEvent(new Event('input'));
  await vi.advanceTimersByTimeAsync(300);
  pendingSearches[0]?.resolve({ ok: true, data: { items: [hit], cached: false } });
  await vi.advanceTimersByTimeAsync(10);
  expect(list.textContent).toContain('Secret hit');

  search.value = '';
  search.dispatchEvent(new Event('input'));
  await vi.advanceTimersByTimeAsync(10);
  expect(list.textContent).toContain('Main board');
  expect(list.textContent).not.toContain('Secret hit');

  // 2. Clearing while a search is in flight prevents its late response from reappearing.
  search.value = 'sec';
  search.dispatchEvent(new Event('input'));
  await vi.advanceTimersByTimeAsync(300);
  search.value = '';
  search.dispatchEvent(new Event('input'));
  pendingSearches[1]?.resolve({ ok: true, data: { items: [hit], cached: false } });
  await vi.advanceTimersByTimeAsync(10);
  expect(list.textContent).not.toContain('Secret hit');

  // 3. A failed superseded search never overwrites newer results with an error.
  search.value = 'old';
  search.dispatchEvent(new Event('input'));
  await vi.advanceTimersByTimeAsync(300);
  search.value = 'new';
  search.dispatchEvent(new Event('input'));
  await vi.advanceTimersByTimeAsync(300);
  pendingSearches[3]?.resolve({ ok: true, data: { items: [hit], cached: false } });
  await vi.advanceTimersByTimeAsync(10);
  pendingSearches[2]?.resolve({ ok: false, error: { kind: 'network', message: 'stale error' } });
  await vi.advanceTimersByTimeAsync(10);
  expect(result.hidden).toBe(true);
  expect(list.textContent).toContain('Secret hit');
});

it('clears the column list when the refreshed default board is gone', async () => {
  vi.useFakeTimers();
  setupPopup({ freshLastBoard: null, columns: [{ id: 'c1', title: 'References' }] });
  await import('./popup.ts');
  await vi.advanceTimersByTimeAsync(10);

  const column = document.getElementById('column') as HTMLSelectElement;
  const result = document.getElementById('result') as HTMLElement;
  expect(result.hidden).toBe(true);
  expect([...column.options].map((o) => o.value)).toEqual(['']);
  expect(column.disabled).toBe(true);
});

it('focuses search before boards load, shows loading with aria-busy, and does not steal focus', async () => {
  vi.useFakeTimers();
  const { resolveBoards } = setupPopup({ deferBoards: true });
  await import('./popup.ts');
  await vi.advanceTimersByTimeAsync(10);

  const search = document.getElementById('board-search') as HTMLInputElement;
  const note = document.getElementById('note') as HTMLTextAreaElement;
  const list = document.getElementById('board-list') as HTMLUListElement;

  expect(document.head.querySelector('style')?.textContent).toContain('--ink-radius-sm:');
  expect(document.activeElement).toBe(search);
  expect(list.getAttribute('aria-busy')).toBe('true');
  expect(list.textContent).toContain('boards_loading');

  // Moving focus while boards are loading must not be undone when the fetch finishes.
  note.focus();
  expect(document.activeElement).toBe(note);

  resolveBoards({ ok: true, data: { items: [board], cached: false } });
  await vi.advanceTimersByTimeAsync(10);

  expect(list.hasAttribute('aria-busy')).toBe(false);
  expect(list.textContent).toContain('Main board');
  expect(document.activeElement).toBe(note);
});

it('clears aria-busy and loading text when initial board fetch fails', async () => {
  vi.useFakeTimers();
  const { resolveBoards } = setupPopup({ deferBoards: true });
  await import('./popup.ts');
  await vi.advanceTimersByTimeAsync(10);

  const list = document.getElementById('board-list') as HTMLUListElement;
  expect(list.getAttribute('aria-busy')).toBe('true');

  resolveBoards({ ok: false, error: { kind: 'offline', message: 'Offline' } });
  await vi.advanceTimersByTimeAsync(10);

  expect(list.hasAttribute('aria-busy')).toBe(false);
  expect(list.textContent).not.toContain('boards_loading');
});

it('preserves keyboard focus when picking a board or toggling sub-boards', async () => {
  vi.useFakeTimers();
  const parent = {
    ...board,
    id: 'p1',
    title: 'Project root',
    section: 'project',
    expandable: true,
  };
  const child = { ...board, id: 'c1', title: 'Sub board', section: 'project', depth: 1 };
  setupPopup({ startingBoards: [board, parent], subBoards: [child] });
  await import('./popup.ts');
  await vi.advanceTimersByTimeAsync(10);

  const list = document.getElementById('board-list') as HTMLUListElement;
  const pickParent = list.querySelector<HTMLButtonElement>('.board__pick[data-board-id="p1"]');
  expect(pickParent).not.toBeNull();
  pickParent?.focus();
  pickParent?.click();
  await vi.advanceTimersByTimeAsync(10);

  expect(document.activeElement).toBe(list.querySelector('.board__pick[data-board-id="p1"]'));

  const toggleParent = list.querySelector<HTMLButtonElement>('.board__toggle[data-board-id="p1"]');
  expect(toggleParent).not.toBeNull();
  toggleParent?.focus();
  toggleParent?.click();
  await vi.advanceTimersByTimeAsync(10);

  expect(list.textContent).toContain('Sub board');
  expect(document.activeElement).toBe(list.querySelector('.board__toggle[data-board-id="p1"]'));

  // Collapsing also keeps focus on the toggle button.
  (document.activeElement as HTMLButtonElement).click();
  await vi.advanceTimersByTimeAsync(10);
  expect(list.textContent).not.toContain('Sub board');
  expect(document.activeElement).toBe(list.querySelector('.board__toggle[data-board-id="p1"]'));
});

it('links #page-url to #save via aria-describedby only on non-web pages in page mode', async () => {
  vi.useFakeTimers();
  setupPopup({ tabUrl: 'chrome://extensions' });
  await import('./popup.ts');
  await vi.advanceTimersByTimeAsync(10);

  const save = document.getElementById('save') as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  expect(save.getAttribute('aria-describedby')).toBe('page-url');
  expect(document.getElementById('page-url')?.textContent).toBe('page_not_web');

  const imagesMode = document.querySelector<HTMLInputElement>('input[name="mode"][value="images"]');
  if (imagesMode) {
    imagesMode.checked = true;
    imagesMode.dispatchEvent(new Event('change'));
  }
  expect(save.hasAttribute('aria-describedby')).toBe(false);
});

it('omits aria-describedby on #save when the page URL is saveable', async () => {
  vi.useFakeTimers();
  setupPopup({ tabUrl: 'https://example.com/article' });
  await import('./popup.ts');
  await vi.advanceTimersByTimeAsync(10);

  const save = document.getElementById('save') as HTMLButtonElement;
  expect(save.disabled).toBe(false);
  expect(save.hasAttribute('aria-describedby')).toBe(false);
});
