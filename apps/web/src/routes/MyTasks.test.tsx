// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { type TaskList, useMyTasks } from './MyTasks.tsx';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
type Answer = { resolve: (body: unknown) => void; reject: (err: Error) => void };
const asked = vi.hoisted(() => [] as Answer[]);
vi.mock('../lib/api.ts', () => ({
  api: { get: () => new Promise((resolve, reject) => asked.push({ resolve, reject })) },
}));

let list: TaskList | undefined;
function View() {
  list = useMyTasks();
  return null;
}

it('keeps the answer of the latest load when an older one ends after it', async () => {
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<View />));
  await act(async () => void window.dispatchEvent(new Event('online')));
  await act(async () => asked[1]?.resolve({ items: [] }));
  await act(async () => asked[0]?.reject(new Error('offline')));
  expect(list).toEqual({ items: [], error: false });
  await act(async () => void window.dispatchEvent(new Event('focus')));
  await act(async () => asked[2]?.reject(new Error('offline')));
  expect(list?.error).toBe(true);
  await act(async () => root.unmount());
});
