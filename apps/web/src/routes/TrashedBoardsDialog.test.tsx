// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TrashedBoard } from '@inkadra/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { restoreBoard } from '../board/boards.ts';
import { api } from '../lib/api.ts';
import { TrashedBoardsDialog } from './TrashedBoardsDialog.tsx';

vi.mock('react-i18next', () => {
  // One function for good, as i18next gives: a new one on every render would not be real.
  const t = (key: string, values?: Record<string, unknown>) =>
    values ? `${key}(${values.name ?? values.count ?? ''})` : key;
  return { useTranslation: () => ({ t }) };
});
vi.mock('../board/boards.ts', () => ({ restoreBoard: vi.fn() }));
vi.mock('../lib/api.ts', () => ({ api: { get: vi.fn() } }));

const trashed = (id: string, over: Partial<TrashedBoard> = {}): TrashedBoard => ({
  id,
  kind: 'board',
  title: id,
  subBoards: 0,
  deletedAt: '2026-12-26T13:20:00.000Z',
  ...over,
});

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(restoreBoard).mockReset().mockResolvedValue(undefined);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const show = (items: TrashedBoard[]) => {
  vi.mocked(api.get).mockResolvedValue({ items });
  return act(async () =>
    root.render(<TrashedBoardsDialog project={{ id: 'p1' }} onClose={vi.fn()} />),
  );
};
const rows = () => [...host.querySelectorAll('li')];
const press = (label: string) =>
  act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)?.click());

it('lists every kind of board with its sub-boards', async () => {
  await show([
    trashed('Second unit', { kind: 'storyboard' }),
    trashed('Locations', { subBoards: 2 }),
    trashed('Plan', { kind: 'production' }),
  ]);
  expect(rows().map((r) => r.querySelector('.trashed-boards__text span')?.textContent)).toEqual([
    'film.views.storyboard · boardTrash.since()',
    'board.types.board · boardTrash.subBoards(2) · boardTrash.since()',
    'film.views.production · boardTrash.since()',
  ]);
});

it('restores one, says so, and moves the focus on, at the end to Close', async () => {
  await show([trashed('A'), trashed('B')]);
  await press('boardTrash.restoreNamed(A)');
  expect(restoreBoard).toHaveBeenCalledWith('p1', 'A');
  expect(host.querySelector('[role="status"]')?.textContent).toBe('boardTrash.restored(A)');
  expect(rows()).toHaveLength(1);
  expect(document.activeElement?.getAttribute('aria-label')).toBe('boardTrash.restoreNamed(B)');
  await press('boardTrash.restoreNamed(B)');
  expect(host.textContent).toContain('boardTrash.empty');
  expect(document.activeElement?.textContent).toBe('transfer.close');
});

it('keeps the row and says why when a restore fails', async () => {
  vi.mocked(restoreBoard).mockRejectedValue(new Error('offline'));
  await show([trashed('A')]);
  await press('boardTrash.restoreNamed(A)');
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('boardTrash.restoreError(A)');
  expect(rows()).toHaveLength(1);
  expect(document.activeElement?.getAttribute('aria-label')).toBe('boardTrash.restoreNamed(A)');
});

it('offers to load again when the list does not arrive', async () => {
  vi.mocked(api.get).mockRejectedValueOnce(new Error('offline'));
  await act(async () =>
    root.render(<TrashedBoardsDialog project={{ id: 'p1' }} onClose={vi.fn()} />),
  );
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('boardTrash.loadError');
  vi.mocked(api.get).mockResolvedValue({ items: [] });
  await act(async () =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'transfer.retry')?.click(),
  );
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain('boardTrash.empty');
});

it('keeps the empty status line where screen readers follow it', async () => {
  await show([trashed('A')]);
  const line = host.querySelector('[role="status"]');
  expect(line?.textContent).toBe('');
  await press('boardTrash.restoreNamed(A)');
  expect(host.querySelector('[role="status"]')).toBe(line);
  const css = readFileSync(join(__dirname, 'trashed-boards.css'), 'utf8');
  expect(css).not.toMatch(/display:\s*none/);
});
