// @vitest-environment happy-dom
import type { Project } from '@inkadra/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useProjectRows, useRecentBoards } from './home-data.ts';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
const get = vi.hoisted(() => vi.fn());
vi.mock('../lib/api.ts', () => ({ api: { get } }));

const projects = [{ id: 'p1', updatedAt: '2026-10-20T10:00:00Z' }] as Project[];
let states: string[] = [];
function View() {
  states = [useRecentBoards().state, useProjectRows(projects).state];
  return null;
}

it('loads again when the network comes back while the first request is still open', async () => {
  // The first requests hang until they fail; the network is back before that.
  const hung: Array<(err: Error) => void> = [];
  get.mockImplementation(() => new Promise((_resolve, reject) => hung.push(reject)));
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<View />));
  get.mockResolvedValue({ items: [] });
  await act(async () => void window.dispatchEvent(new Event('online')));
  await act(async () => {
    for (const fail of hung) fail(new Error('offline'));
  });
  expect(states).toEqual(['ready', 'ready']);
  await act(async () => root.unmount());
});
