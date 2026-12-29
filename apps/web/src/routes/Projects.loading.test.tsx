// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom
// The real project cache: it announces the list the page itself is loading.
import type { Project } from '@inkadra/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../lib/api.ts';
import { Projects } from './Projects.tsx';
import { deleteProject, refreshProjects, renameProject, setCachedProjects } from './projects.ts';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));
vi.mock('../lib/api.ts', async (original) => ({
  ...(await original<typeof import('../lib/api.ts')>()),
  api: { get: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock('../lib/session.tsx', () => ({ useSession: () => ({ user: { id: 'me' } }) }));
vi.mock('./AppLayout.tsx', () => ({ useProjects: () => ({}) }));
vi.mock('./BoardPreview.tsx', () => ({ BoardPreview: () => null }));

const project = (id: string, name = id) =>
  ({
    id,
    name,
    rootBoardId: `root-${id}`,
    myRole: 'owner',
    icon: { shape: 'circle', color: 'blue', emoji: null },
    createdAt: '2026-10-01T10:00:00Z',
    updatedAt: '2026-10-20T10:00:00Z',
  }) as Project;
const host = document.createElement('div');
document.body.append(host);
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  setCachedProjects(null);
});

it('reads each project once, and takes in what changed while it was loading', async () => {
  let server = [project('a'), project('b')];
  const waiting: Array<() => void> = [];
  vi.mocked(api.get).mockImplementation(async (path) => {
    if (path === '/projects') return { items: server, nextCursor: null };
    if (path.endsWith('/boards') && waiting.length < 2)
      await new Promise<void>((resolve) => waiting.push(resolve));
    return { items: [], nextCursor: null };
  });
  const asked = (path: string) =>
    vi.mocked(api.get).mock.calls.filter(([called]) => called === path).length;
  await act(async () =>
    root.render(
      <MemoryRouter>
        <Projects />
      </MemoryRouter>,
    ),
  );
  expect(asked('/projects/a/boards')).toBe(1);
  // Renamed while the page still waits: no second round, and the new name is the one shown.
  await act(async () => setCachedProjects([project('a', 'Renamed'), project('b')]));
  await act(async () => {
    for (const answer of waiting) answer();
  });
  expect(asked('/projects/a/boards')).toBe(1);
  expect(asked('/projects/b/members')).toBe(1);
  expect(host.textContent).toContain('Renamed');
  // A project made elsewhere afterwards still brings its card.
  server = [...server, project('c')];
  await act(async () => setCachedProjects(server));
  expect(asked('/projects/c/boards')).toBe(1);
  expect(host.textContent).toContain('c');
});

it('leaves out a project deleted while it was loading', async () => {
  const waiting: Array<() => void> = [];
  let server = [project('a', 'Kept'), project('b', 'Deleted')];
  vi.mocked(api.get).mockImplementation(async (path) => {
    if (path === '/projects') return { items: server, nextCursor: null };
    if (path.endsWith('/boards') && waiting.length < 2)
      await new Promise<void>((resolve) => waiting.push(resolve));
    return { items: [], nextCursor: null };
  });
  await act(async () =>
    root.render(
      <MemoryRouter>
        <Projects />
      </MemoryRouter>,
    ),
  );
  // From the sidebar, which has its list before the page has its cards.
  server = server.slice(0, 1);
  await act(async () => setCachedProjects(server));
  await act(async () => {
    for (const answer of waiting) answer();
  });
  expect(host.textContent).toContain('Kept');
  expect(host.textContent).not.toContain('Deleted');
});

it('follows a rename and a delete made in the sidebar once loaded, and keeps archived cards', async () => {
  const archived = { ...project('c', 'Archived'), archivedAt: '2026-11-01T10:00:00Z' };
  let server = [project('a', 'First'), project('b', 'Second')];
  vi.mocked(api.get).mockImplementation(async (path) => {
    if (path === '/projects') return { items: server, nextCursor: null };
    if (path === '/projects?archived=true') return { items: [archived], nextCursor: null };
    return { items: [], nextCursor: null };
  });
  await act(async () =>
    root.render(
      <MemoryRouter>
        <Projects />
      </MemoryRouter>,
    ),
  );
  const cards = () => [...host.querySelectorAll('.project-card h2')].map((h) => h.textContent);
  expect(cards().sort()).toEqual(['Archived', 'First', 'Second']);

  vi.mocked(api.patch).mockResolvedValueOnce(project('a', 'Renamed'));
  await act(async () => void (await renameProject('a', 'Renamed')));
  expect(cards().sort()).toEqual(['Archived', 'Renamed', 'Second']);

  vi.mocked(api.delete).mockResolvedValueOnce(undefined);
  await act(async () => deleteProject('b'));
  expect(cards().sort()).toEqual(['Archived', 'Renamed']);

  // Restored from another device: the refreshed list has it among the active ones.
  server = [project('a', 'Renamed'), project('c', 'Restored')];
  await act(async () => void (await refreshProjects()));
  expect(cards().sort()).toEqual(['Renamed', 'Restored']);
});

it('moves a project archived on another device to Archived, and brings it back when restored', async () => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  let active = [project('a', 'First'), project('b', 'Second')];
  let archived: Project[] = [];
  vi.mocked(api.get).mockImplementation(async (path) => {
    if (path === '/projects') return { items: active, nextCursor: null };
    if (path === '/projects?archived=true') return { items: archived, nextCursor: null };
    return { items: [], nextCursor: null };
  });
  await act(async () =>
    root.render(
      <MemoryRouter>
        <Projects />
      </MemoryRouter>,
    ),
  );
  const cards = () => [...host.querySelectorAll('.project-card h2')].map((h) => h.textContent);
  const filterStatus = async (status: 'all' | 'active' | 'archived') => {
    if (!host.querySelector('[aria-label="projectsPage.status"]')) {
      await act(async () => host.querySelector<HTMLButtonElement>('.filter-bar__button')?.click());
    }
    const trigger = host.querySelector<HTMLElement>('[aria-label="projectsPage.status"]');
    expect(trigger).not.toBeNull();
    await act(async () => trigger?.click());
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (el) => el.textContent === `projectsPage.${status}`,
    );
    expect(option).not.toBeNull();
    await act(async () => option?.click());
  };
  expect(cards().sort()).toEqual(['First', 'Second']);

  // Archived on another device: leaves the active list and appears under Archived.
  active = [project('a', 'First')];
  archived = [{ ...project('b', 'Second'), archivedAt: '2026-12-28T10:00:00Z' }];
  await act(async () => void (await refreshProjects()));
  expect(cards().sort()).toEqual(['First', 'Second']);
  await filterStatus('archived');
  expect(cards()).toEqual(['Second']);
  await filterStatus('active');
  expect(cards()).toEqual(['First']);

  // Restored on another device: leaves Archived and comes back to Active.
  active = [project('a', 'First'), project('b', 'Second')];
  archived = [];
  await act(async () => void (await refreshProjects()));
  expect(cards().sort()).toEqual(['First', 'Second']);
  await filterStatus('archived');
  expect(cards()).toEqual([]);
});
