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
}) {
  document.documentElement.innerHTML = popupHtml;
  (globalThis as unknown as { Option: unknown }).Option = function Option(text = '', value = '') {
    const el = document.createElement('option');
    el.textContent = text;
    el.value = value;
    return el;
  };
  const pendingSearches: Array<{ query: string; resolve: (v: unknown) => void }> = [];
  let statusCalls = 0;

  (globalThis as unknown as { chrome: unknown }).chrome = {
    i18n: {
      getMessage: (k: string) => k,
      getUILanguage: () => 'en',
    },
    tabs: {
      query: vi.fn(async () => [{ id: 1, url: 'https://example.com', title: 'Example' }]),
    },
    scripting: {
      executeScript: vi.fn(async () => [{ result: '' }]),
    },
    runtime: {
      openOptionsPage: vi.fn(),
      sendMessage: vi.fn(async (msg: { type: string; query?: string }) => {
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
        if (msg.type === 'boards' && !msg.query) return { ok: true, data: [board] };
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

  return { pendingSearches };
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
  pendingSearches[0]?.resolve({ ok: true, data: [hit] });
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
  pendingSearches[1]?.resolve({ ok: true, data: [hit] });
  await vi.advanceTimersByTimeAsync(10);
  expect(list.textContent).not.toContain('Secret hit');

  // 3. A failed superseded search never overwrites newer results with an error.
  search.value = 'old';
  search.dispatchEvent(new Event('input'));
  await vi.advanceTimersByTimeAsync(300);
  search.value = 'new';
  search.dispatchEvent(new Event('input'));
  await vi.advanceTimersByTimeAsync(300);
  pendingSearches[3]?.resolve({ ok: true, data: [hit] });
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
