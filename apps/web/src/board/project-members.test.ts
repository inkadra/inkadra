import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadProjectMembers } from './project-members.ts';

const get = vi.hoisted(() => vi.fn());
vi.mock('../lib/api.ts', () => ({ api: { get } }));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
  get.mockReset();
});

const member = (id: string) => ({
  items: [{ role: 'editor', user: { id, name: id, image: null } }],
});

it('asks once for many cards, and again for a reload or after a minute', async () => {
  get.mockResolvedValueOnce(member('a')).mockResolvedValue(member('b'));
  const lists = await Promise.all(Array.from({ length: 30 }, () => loadProjectMembers('p1')));
  expect(get).toHaveBeenCalledTimes(1);
  expect(lists.at(-1)?.map((p) => p.id)).toEqual(['a']);
  expect((await loadProjectMembers('p1', true)).map((p) => p.id)).toEqual(['b']);
  // The cards mounted after a reload get its list.
  expect((await loadProjectMembers('p1')).map((p) => p.id)).toEqual(['b']);
  expect(get).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(60_000);
  await loadProjectMembers('p1');
  expect(get).toHaveBeenCalledTimes(3);
});

it('asks again after a failure', async () => {
  get.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(member('a'));
  await expect(loadProjectMembers('p1')).rejects.toThrow('offline');
  await expect(loadProjectMembers('p1')).resolves.toHaveLength(1);
});
