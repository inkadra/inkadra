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
import { setCachedProjects } from './projects.ts';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));
vi.mock('../lib/api.ts', async (original) => ({
  ...(await original<typeof import('../lib/api.ts')>()),
  api: { get: vi.fn() },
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
