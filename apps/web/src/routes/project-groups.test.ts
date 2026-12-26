// @vitest-environment happy-dom
import type { Project, ProjectGroup } from '@inkadra/shared';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../lib/api.ts';
import { groupProjects, refreshGroups, updateGroup, useProjectGroups } from './project-groups.ts';
import { setCachedProjects } from './projects.ts';

function GroupsProbe({ onValue }: { onValue: (groups: ProjectGroup[]) => void }) {
  onValue(useProjectGroups(false));
  return null;
}

afterEach(() => {
  setCachedProjects(null);
  vi.restoreAllMocks();
});

const project = (id: string, group?: [string, string]) =>
  ({ id, group: group ? { id: group[0], position: group[1] } : null }) as Project;
const group = (id: string, position: string) =>
  ({ id, name: id, color: 'blue', position, collapsed: false }) as ProjectGroup;

it('splits loose projects from groups, each in its own order', () => {
  const list = [
    project('loose'),
    project('b', ['series', 'a1']),
    // Fractional indexes compare as plain strings: Zz comes before a0.
    project('a', ['series', 'Zz']),
    project('c', ['client', 'a0']),
    project('stale', ['gone', 'a0']),
  ];
  const result = groupProjects(list, [group('series', 'a1'), group('client', 'a0')], (p) => p);
  expect(result.loose.map((p) => p.id)).toEqual(['loose', 'stale']);
  expect(result.groups.map((g) => [g.group.id, g.items.map((p) => p.id)])).toEqual([
    ['client', ['c']],
    ['series', ['a', 'b']],
  ]);
  // The Projects page keeps its own sort inside groups.
  const sorted = groupProjects(list, [group('series', 'a1')], (p) => p, true);
  expect(sorted.groups[0]?.items.map((p) => p.id)).toEqual(['b', 'a']);
});

it('rolls back only the failed group fold without undoing another group that succeeded', async () => {
  const gA = group('a', 'a0');
  const gB = group('b', 'a1');
  vi.spyOn(api, 'get').mockResolvedValueOnce({ items: [gA, gB] });
  await refreshGroups();

  let rejectA!: (err: unknown) => void;
  let resolveB!: (g: ProjectGroup) => void;
  vi.spyOn(api, 'patch')
    .mockImplementationOnce(() => new Promise((_res, rej) => (rejectA = rej)))
    .mockImplementationOnce(() => new Promise((res) => (resolveB = res)));

  const pA = updateGroup('a', { collapsed: true });
  const pB = updateGroup('b', { collapsed: true });

  resolveB({ ...gB, collapsed: true });
  await pB;

  rejectA(new Error('fail'));
  await expect(pA).rejects.toThrow('fail');

  let snapshot: ProjectGroup[] = [];
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () =>
    root.render(createElement(GroupsProbe, { onValue: (g) => (snapshot = g) })),
  );
  expect(snapshot.find((g) => g.id === 'a')?.collapsed).toBe(false);
  expect(snapshot.find((g) => g.id === 'b')?.collapsed).toBe(true);
  await act(async () => root.unmount());
});
