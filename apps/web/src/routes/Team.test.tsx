// @vitest-environment happy-dom
import type { InstanceMember, User } from '@inkadra/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { chooseSelect } from '../test/select.ts';
import { countMembers } from './member-count.ts';
import { projectCreationOptions, projectCreationValue, Team } from './Team.tsx';

const { t } = vi.hoisted(() => ({
  t: vi.fn((key: string, _vars?: Record<string, unknown>) => key),
}));
vi.mock('../lib/session.tsx', () => ({ useSession: vi.fn() }));
vi.mock('./member-count.ts', () => ({ countMembers: vi.fn() }));
vi.mock('../lib/api.ts', () => ({
  api: { get: vi.fn(), patch: vi.fn(), post: vi.fn(), delete: vi.fn() },
  RequestError: class extends Error {},
}));
vi.mock('./AppLayout.tsx', () => ({
  useInstanceSetupState: () => ({ checks: null, error: false }),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t, i18n: { language: 'en' } }) }));
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const people: InstanceMember[] = [
  {
    id: 'admin',
    name: 'Ada',
    email: 'ada@example.com',
    role: 'admin',
    lastActiveAt: null,
    projectsCount: 0,
    deactivatedAt: null,
  },
  {
    id: 'member',
    name: 'Bea',
    email: 'bea@example.com',
    role: 'member',
    lastActiveAt: '2026-10-27T12:00:00Z',
    projectsCount: 2,
    deactivatedAt: null,
  },
];
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useSession).mockReturnValue({
    user: { id: 'admin', role: 'admin' } as User,
    instance: null,
    loading: false,
    refresh: vi.fn(async () => {}),
  });
  vi.mocked(api.get).mockImplementation(async (path) =>
    path === '/instance/members'
      ? { items: people }
      : path === '/instance/settings'
        ? { name: 'Inkadra', registration: 'open' }
        : path === '/instance/storage'
          ? { originalBytes: 0, byType: [], byProject: [] }
          : { items: [] },
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const render = () =>
  act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/settings/team']}>
        <Team />
      </MemoryRouter>,
    ),
  );
it('protects admin data and navigation for regular members', async () => {
  vi.mocked(useSession).mockReturnValue({
    user: { role: 'member' } as User,
    instance: null,
    loading: false,
    refresh: async () => {},
  });
  await render();
  expect(api.get).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('admin.forbidden');
  expect(host.querySelector('a[href="/settings?section=instance"]')).toBeNull();
});
it('renders actual members, direct project counts and pending empty state', async () => {
  await render();
  expect(host.textContent).toContain('bea@example.com');
  expect(host.textContent).toContain('admin.never');
  expect(host.textContent).toContain('admin.noInvitations');
  expect(
    host.querySelector<HTMLButtonElement>('.ink-select[aria-label="admin.roleFor"]')?.disabled,
  ).toBe(true);
  expect(host.querySelectorAll('.team-member')).toHaveLength(2);
});
it('changes global roles through the instance endpoint', async () => {
  await render();
  const select = host.querySelectorAll('.team-member .ink-select')[1] as HTMLButtonElement;
  await act(async () => {
    chooseSelect(select, 'admin');
  });
  expect(api.patch).toHaveBeenCalledWith('/instance/members/member', { role: 'admin' });
});
it('requires confirmation before soft deactivation, from the ⋯ menu', async () => {
  await render();
  const more = host.querySelectorAll<HTMLButtonElement>('.team-col--actions button')[1]!;
  await act(async () => more.click());
  const item = [...document.querySelectorAll<HTMLButtonElement>('[role=menuitem]')].find(
    (b) => b.textContent === 'admin.deactivate',
  )!;
  await act(async () => item.click());
  expect(api.patch).not.toHaveBeenCalled();
  const confirm = [...document.querySelectorAll('button')].find(
    (b) => b.textContent === 'admin.deactivate' && b.closest('dialog'),
  ) as HTMLButtonElement;
  expect(confirm).toBeTruthy();
  vi.mocked(countMembers).mockClear();
  await act(async () => confirm.click());
  expect(api.patch).toHaveBeenCalledWith('/instance/members/member', { active: false });
  // The count next to Members follows the list read again.
  expect(countMembers).toHaveBeenCalledWith(people);
});
it('shows the space of each person and saves a limit of their own', async () => {
  vi.mocked(api.get).mockImplementation(async (path) =>
    path === '/instance/members'
      ? {
          items: people.map((p) => ({
            ...p,
            storageBytes: 4.6e9,
            storageLimit: 5e9,
            storageLimitOverride: null,
          })),
        }
      : path === '/instance/storage-limits'
        ? {
            total: null,
            perUser: 5e9,
            warnPercent: 80,
            locked: { total: false, perUser: false },
            uploadMaxSize: 0,
            usedBytes: 0,
            disk: null,
            growthPerMonth: 0,
          }
        : { items: [] },
  );
  await render();
  const meter = host.querySelector('.team-col--space [role=meter]');
  expect(meter?.getAttribute('aria-valuenow')).toBe(String(4.6e9));
  expect(meter?.className).toContain('space-meter--warn');
  const more = host.querySelectorAll<HTMLButtonElement>('.team-col--actions button')[1]!;
  await act(async () => more.click());
  const item = [...document.querySelectorAll<HTMLButtonElement>('[role=menuitem]')].find(
    (b) => b.textContent === 'storageSpace.changeLimit',
  )!;
  await act(async () => item.click());
  const none = document.querySelector<HTMLInputElement>('dialog input[value="none"]')!;
  await act(async () => none.click());
  const save = [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find(
    (b) => b.textContent === 'storageSpace.save',
  )!;
  await act(async () => save.click());
  expect(api.patch).toHaveBeenCalledWith('/instance/members/member', { storageLimit: 0 });
});
it('shows a genuine empty directory and reports loading failures', async () => {
  vi.mocked(api.get).mockResolvedValue({ items: [] });
  await render();
  expect(host.textContent).toContain('admin.noMembers');
  expect(host.textContent).not.toContain('bea@example.com');
  vi.mocked(api.get).mockRejectedValue(new Error('offline'));
  await act(async () => root.unmount());
  root = createRoot(host);
  await render();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('auth.errors.generic');
});
it('unwraps the existing invitation result and shows a private link without SMTP', async () => {
  vi.mocked(api.post).mockResolvedValue({
    status: 'invited',
    invitation: { emailSent: false, url: 'https://studio.example.com/join/private-link' },
  });
  await render();
  const email = host.querySelector<HTMLInputElement>('input[type="email"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      email,
      'guest@example.com',
    );
    email.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () =>
    host
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(api.post).toHaveBeenCalledWith('/invitations', {
    kind: 'email',
    email: 'guest@example.com',
  });
  expect(host.textContent).toContain('admin.shareInvite');
  expect(
    [...host.querySelectorAll('input')].some(
      (input) => input.readOnly && input.value === 'https://studio.example.com/join/private-link',
    ),
  ).toBe(true);
});
it('creates a one-use invite link with no email and offers to copy it', async () => {
  vi.mocked(api.post).mockResolvedValue({
    status: 'invited',
    invitation: {
      kind: 'link',
      email: null,
      emailSent: false,
      maxUses: 1,
      url: 'https://studio.example.com/join/one-use',
      expiresAt: '2026-11-20T12:00:00Z',
    },
  });
  await render();
  const create = [...host.querySelectorAll('button')].find(
    (b) => b.textContent === 'admin.createLink',
  )!;
  await act(async () => create.click());
  expect(api.post).toHaveBeenCalledWith('/invitations', { kind: 'link', expiresInDays: 2 });
  expect(host.textContent).toContain('admin.linkCreated');
  expect(
    [...host.querySelectorAll('input')].some(
      (input) => input.readOnly && input.value === 'https://studio.example.com/join/one-use',
    ),
  ).toBe(true);
  expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'share.copy')).toBe(
    true,
  );
});
it('lists pending instance invitations in their own card under the members', async () => {
  vi.mocked(api.get).mockImplementation(async (path) =>
    path === '/instance/members'
      ? { items: people }
      : path === '/invitations'
        ? {
            items: [
              {
                id: 'inv',
                kind: 'email',
                email: 'new@example.com',
                projectId: null,
                boardId: null,
                expiresAt: '2026-11-03T12:00:00Z',
              },
              {
                id: 'link',
                kind: 'link',
                email: null,
                projectId: null,
                boardId: null,
                url: 'https://studio.example.com/join/one-use',
                expiresAt: '2026-11-03T12:00:00Z',
              },
            ],
          }
        : path === '/instance/settings'
          ? { name: 'Inkadra', registration: 'invite' }
          : { originalBytes: 0, byType: [], byProject: [] },
  );
  await render();
  const pending = host.querySelector('.team-pending');
  expect(pending?.textContent).toContain('new@example.com');
  expect(pending?.closest('.settings-block')?.querySelector('h3')?.textContent).toBe(
    'settingsUi.members.invitations',
  );
  expect(pending?.closest('table')).toBeNull();
  // A link invitation says it works once, and can be copied again.
  const link = host.querySelectorAll('.team-pending')[1];
  expect(link?.textContent).toContain('admin.linkInvite');
  expect(link?.textContent).toContain('admin.linkPending');
  expect(link?.textContent).toContain('share.copy');
  expect(host.textContent).not.toContain('admin.noInvitations');
  const invite = [...host.querySelectorAll('button')].find(
    (b) => b.textContent === 'settingsUi.members.invite',
  );
  expect(invite?.closest('dialog')).toBeNull();
  // Registration and instance status live in their own sections, not beside the table.
  expect(host.querySelector('.ink-segmented')).toBeNull();
  expect(host.querySelector('aside')).toBeNull();
});

it('sets a per-person exception to project creation; the instance rule is on Access', async () => {
  vi.mocked(api.patch).mockResolvedValue({});
  await render();
  // The instance-wide switches moved to Access and permissions (0124).
  expect(host.querySelector('#members-create-projects')).toBeNull();
  expect(host.querySelector('[role="switch"]')).toBeNull();
  // Administrators always can: no control on their row.
  expect(host.querySelector('.ink-select[aria-label="projectCreation.for"]')).not.toBeNull();
  const select = host.querySelector<HTMLButtonElement>(
    '.ink-select[aria-label="projectCreation.for"]',
  );
  expect(select?.getAttribute('aria-haspopup')).toBe('listbox');
  expect(host.querySelectorAll('.ink-select[aria-label="projectCreation.for"]')).toHaveLength(1);
  await act(async () => {
    if (!select) return;
    chooseSelect(select, 'yes');
  });
  expect(api.patch).toHaveBeenCalledWith('/instance/members/member', { canCreateProjects: true });
  await act(async () => {
    if (!select) return;
    chooseSelect(select, 'default');
  });
  expect(api.patch).toHaveBeenCalledWith('/instance/members/member', { canCreateProjects: null });
});

it('shows «Creates projects» as a short value; the menu explains each choice', async () => {
  expect([true, false, null, undefined].map(projectCreationValue)).toEqual([
    'yes',
    'no',
    'default',
    'default',
  ]);
  const text = (allows: boolean) => {
    const options = projectCreationOptions(t, allows);
    const div = document.createElement('div');
    const node = createRoot(div);
    act(() => node.render(<>{options[0]?.label}</>));
    const label = div.textContent;
    act(() => node.unmount());
    return [label, ...options.map((o) => [o.value, o.description])];
  };
  expect(text(true)).toEqual([
    'projectCreation.default · projectCreation.currentYes',
    ['default', 'projectCreation.defaultHintYes'],
    ['yes', 'projectCreation.yesHint'],
    ['no', 'projectCreation.noHint'],
  ]);
  expect(text(false)[0]).toBe('projectCreation.default · projectCreation.currentNo');
  expect(text(false)[1]).toEqual(['default', 'projectCreation.defaultHintNo']);
  // Admins have no choice: the plain «Always», no select.
  await render();
  const adminRow = host.querySelector('.team-member');
  expect(adminRow?.querySelector('.team-create')?.textContent).toContain('projectCreation.always');
  expect(adminRow?.querySelector('.ink-select.team-create')).toBeNull();
  // The column headers name each value of a real table, for screen readers too.
  expect([...host.querySelectorAll('table th')].map((h) => h.textContent)).toEqual([
    'settingsUi.members.person',
    'settingsUi.members.space',
    'admin.role',
    'projectCreation.column',
    'settingsUi.members.actions',
  ]);
  expect(host.querySelectorAll('table tbody tr.team-member')).toHaveLength(2);
});

it('disambiguates control labels with email when two members share a name', async () => {
  const duplicatePeople: InstanceMember[] = [
    people[0]!,
    {
      id: 'luca-1',
      name: 'Luca Regista',
      email: 'luca-1@example.com',
      role: 'member',
      lastActiveAt: null,
      projectsCount: 1,
      deactivatedAt: null,
    },
    {
      id: 'luca-2',
      name: 'Luca Regista',
      email: 'luca-2@example.com',
      role: 'member',
      lastActiveAt: null,
      projectsCount: 1,
      deactivatedAt: null,
    },
  ];
  vi.mocked(api.get).mockImplementation(async (path: string) =>
    path === '/instance/members'
      ? { items: duplicatePeople }
      : path === '/invitations'
        ? { items: [] }
        : path === '/instance/settings'
          ? { name: 'Inkadra', registration: 'invite' }
          : { originalBytes: 0, byType: [], byProject: [] },
  );
  t.mockImplementation((key: string, vars?: Record<string, unknown>) =>
    vars?.name ? `${key}:${String(vars.name)}` : key,
  );
  try {
    await render();
    const labels = [...host.querySelectorAll<HTMLElement>('table tbody [aria-label]')].map(
      (el) => el.getAttribute('aria-label') ?? '',
    );
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels).toContain('admin.roleFor:Ada');
    expect(labels).toContain('admin.roleFor:Luca Regista (luca-1@example.com)');
    expect(labels).toContain('admin.roleFor:Luca Regista (luca-2@example.com)');
    expect(labels).toContain('projectCreation.for:Luca Regista (luca-1@example.com)');
    expect(labels).toContain('projectCreation.for:Luca Regista (luca-2@example.com)');
    expect(labels).toContain('storageSpace.actionsFor:Luca Regista (luca-1@example.com)');
    expect(labels).toContain('storageSpace.actionsFor:Luca Regista (luca-2@example.com)');
  } finally {
    t.mockImplementation((key: string) => key);
  }
});
