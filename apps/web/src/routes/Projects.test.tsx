// @vitest-environment happy-dom
import type { Project, ProjectMember } from '@inkadra/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, RequestError } from '../lib/api.ts';
import { Projects } from './Projects.tsx';
import { refreshGroups } from './project-groups.ts';
import { deleteProject } from './projects.ts';
import { projectOverviews } from './projects-overview.ts';

const session = vi.hoisted(() => ({ role: 'member' }));
const creation = vi.hoisted(() => ({ allowed: true }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      (values?.bytes as string | undefined) ??
      (values && 'some' in values ? `${key} ${values.some}/${values.total}` : key),
    i18n: { language: 'en' },
  }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));
vi.mock('../lib/api.ts', async (original) => ({
  ...(await original<typeof import('../lib/api.ts')>()),
  api: { get: vi.fn(), put: vi.fn(), patch: vi.fn(), post: vi.fn() },
}));
vi.mock('../lib/session.tsx', () => ({
  useSession: () => ({ user: { id: 'me', role: session.role } }),
}));
vi.mock('./AppLayout.tsx', () => ({
  useProjects: () => ({
    openNewProject: vi.fn(),
    openImportProject: vi.fn(),
    canCreateProjects: creation.allowed,
  }),
}));
vi.mock('./BoardPreview.tsx', () => ({
  BoardPreview: ({ boardId }: { boardId: string }) => <span data-preview={boardId} />,
}));
vi.mock('./projects.ts', () => ({
  getCachedProjects: () => null,
  deleteProject: vi.fn(),
  refreshProjects: vi.fn(async () => []),
  subscribeProjects: () => () => {},
}));
vi.mock('./projects-overview.ts', async (original) => ({
  ...(await original<typeof import('./projects-overview.ts')>()),
  archivedProjects: vi.fn(async () => []),
  projectOverviews: vi.fn(),
}));

const project = {
  id: 'p1',
  name: 'Last Train',
  rootBoardId: 'root1',
  myRole: 'owner',
  type: 'short_film',
  icon: { shape: 'circle', color: 'blue', emoji: null },
  createdAt: '2026-10-01T10:00:00Z',
  updatedAt: '2026-10-20T10:00:00Z',
} as Project;
const member = (id: string, name: string) =>
  ({
    user: { id, name, image: null },
    role: 'owner',
    addedAt: '2026-10-01T10:00:00Z',
  }) as ProjectMember;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(api.get).mockResolvedValue({ items: [] });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
  creation.allowed = true;
});
async function render(members: ProjectMember[], p: Project = project) {
  vi.mocked(projectOverviews).mockResolvedValue([
    { project: p, boards: [], members, activity: p.updatedAt },
  ]);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <Projects />
      </MemoryRouter>,
    ),
  );
}

it('shows the Home card with the actions in its menu', async () => {
  await render([member('me', 'Giulia')]);
  const card = host.querySelector('.project-card');
  expect(card?.querySelector('[data-preview="root1"]')).not.toBeNull();
  expect(card?.querySelector('h2')?.textContent).toBe('Last Train');
  // No inline type .ink-select and no button repeating the click on the card.
  expect(card?.querySelector('.ink-select')).toBeNull();
  expect(
    [...(card?.querySelectorAll('button') ?? [])].map((b) => b.getAttribute('aria-haspopup')),
  ).toEqual(['menu']);
  await act(async () => card?.querySelector<HTMLButtonElement>('.project-card__options')?.click());
  expect(
    [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent),
  ).toEqual([
    'projectsSelect.menuprojectsSelect.space',
    'appearance.title',
    'projectsPage.pin',
    'nav.addStoryboard',
    'nav.addMoodboard',
    'nav.addProduction',
    'projectsPage.details',
    'transfer.exportMenu',
    'boardTrash.menu',
    'projectsPage.archive',
    'projectDelete.menu',
  ]);
  vi.mocked(api.put).mockResolvedValue({ ...project, pinned: true });
  await act(async () =>
    document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[2]?.click(),
  );
  expect(api.put).toHaveBeenCalledWith('/projects/p1/pin', { pinned: true });
  expect(host.querySelector('.project-card__badge')?.textContent).toBe('projectsPage.pinned');
});

const menuItems = () =>
  [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent);
const type = (input: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

it.each(['editor', 'viewer'] as const)(
  'offers Delete project… to owners only, not %s',
  async (myRole) => {
    await render([member('me', 'Giulia')], { ...project, myRole });
    await act(async () => host.querySelector<HTMLButtonElement>('.project-card__options')?.click());
    expect(menuItems()).not.toContain('projectDelete.menu');
    expect(menuItems()).not.toContain('projectsPage.archive');
  },
);

it('deletes a project only once its name is typed, and keeps the dialog on an error', async () => {
  await render([member('me', 'Giulia')]);
  await act(async () => host.querySelector<HTMLButtonElement>('.project-card__options')?.click());
  const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].at(-1);
  expect(item?.className).toBe('ink-menu__item is-danger');
  await act(async () => item?.click());
  const dialog = host.querySelector('dialog');
  const input = dialog?.querySelector('input') as HTMLInputElement;
  const confirm = [...(dialog?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
    (b) => b.textContent === 'projectDelete.confirm',
  );
  expect(dialog?.textContent).toContain('projectDelete.body');
  expect(confirm?.disabled).toBe(true);
  await act(async () => type(input, 'Last'));
  expect(confirm?.disabled).toBe(true);
  await act(async () => type(input, 'Last Train'));
  expect(confirm?.disabled).toBe(false);
  vi.mocked(deleteProject).mockRejectedValueOnce(new Error('offline'));
  await act(async () => dialog?.querySelector('form')?.requestSubmit());
  expect(deleteProject).toHaveBeenCalledWith('p1');
  expect(dialog?.querySelector('[role="alert"]')?.textContent).toBe('projectDelete.error');
  expect(host.querySelector('dialog')).toBe(dialog);
  expect(confirm?.disabled).toBe(false);
  vi.mocked(deleteProject).mockResolvedValueOnce();
  await act(async () => dialog?.querySelector('form')?.requestSubmit());
  expect(host.querySelector('.project-card')).toBeNull();
});

it('shows New project off, with why, to people who cannot create projects', async () => {
  creation.allowed = false;
  await render([member('me', 'Giulia')]);
  const actions = host.querySelector('.projects-page__actions');
  const button = [...(actions?.querySelectorAll('button') ?? [])];
  // New group stays on: groups are personal (decision 0056). New project, off, is in the top bar.
  expect(button.map((b) => [b.textContent, b.disabled])).toEqual([
    ['projectsSelect.button', false],
    ['groups.new', false],
  ]);
  expect(actions?.textContent).toContain('projectCreation.off');
  // No import and no guided setup either.
  expect(actions?.querySelector('a')).toBeNull();
});

it('offers the People filter only when someone else is on a project', async () => {
  // The filters are in the Filters panel.
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  const openFilters = () =>
    act(async () => host.querySelector<HTMLButtonElement>('.filter-bar__button')?.click());
  await render([member('me', 'Giulia')]);
  await openFilters();
  expect(host.textContent).toContain('onboarding.type');
  expect(host.textContent).not.toContain('projectsPage.people');
  await act(async () => root.unmount());
  root = createRoot(host);
  await render([member('me', 'Giulia'), member('andrea', 'Andrea')]);
  await openFilters();
  expect(host.textContent).toContain('projectsPage.people');
});

it('returns focus to the title link when the keyboard menu closes', async () => {
  await render([member('me', 'Giulia')]);
  const link = host.querySelector<HTMLAnchorElement>('.project-card h2 a');
  link?.focus();
  await act(async () =>
    link?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }),
    ),
  );
  const menu = document.querySelector<HTMLElement>('[role="menu"]');
  expect(menu).not.toBeNull();
  await act(async () =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    ),
  );
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(link);
});

it('keeps the Project type dialog open with an error when saving fails', async () => {
  await render([member('me', 'Giulia')]);
  await act(async () => host.querySelector<HTMLButtonElement>('.project-card__options')?.click());
  await act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((item) => item.textContent === 'projectsPage.details')
      ?.click(),
  );
  const dialog = host.querySelector('dialog');
  expect(dialog).not.toBeNull();
  // A right-click in the dialog is the browser's, not the card's project menu.
  const select = dialog?.querySelector('.ink-select');
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  await act(async () => select?.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(false);
  expect(document.querySelector('[role="menu"]')).toBeNull();
  vi.mocked(api.patch).mockRejectedValue(new Error('offline'));
  await act(async () => dialog?.querySelector('form')?.requestSubmit());
  expect(api.patch).toHaveBeenCalledWith('/projects/p1', { type: 'short_film' });
  expect(host.querySelector('dialog')).not.toBeNull();
  expect(dialog?.querySelector('[role="alert"]')?.textContent).toBe('projectsPage.saveError');
});

it('offers UTC once among the time zones, which the platform does not list', async () => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  await render([member('me', 'Giulia')]);
  await act(async () => host.querySelector<HTMLButtonElement>('.project-card__options')?.click());
  await act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((item) => item.textContent === 'projectsPage.details')
      ?.click(),
  );
  const zone = host.querySelectorAll<HTMLButtonElement>('dialog [role="combobox"]')[1];
  await act(async () => zone?.click());
  const utc = [...document.querySelectorAll('[role="option"]')].filter(
    (option) => option.textContent === 'UTC',
  );
  expect(utc).toHaveLength(1);
});

it('formats admin storage in decimal units', async () => {
  session.role = 'admin';
  vi.mocked(api.get).mockResolvedValue({ originalBytes: 11_193_874_222, items: [] });
  try {
    await render([]);
    expect(host.querySelector('.projects-page__storage')?.textContent).toBe('11.19 GB');
  } finally {
    session.role = 'member';
  }
});

it('shows each group of the person with its projects, and folds it', async () => {
  const group = {
    id: 'g1',
    name: 'Caffè Aurora',
    color: 'orange',
    position: 'a0',
    collapsed: false,
  };
  vi.mocked(api.get).mockImplementation(async (path: string) =>
    path === '/project-groups' ? { items: [group] } : { items: [] },
  );
  await act(async () => refreshGroups());
  const inGroup = {
    ...project,
    id: 'p2',
    name: 'Spot Aurora',
    group: { id: 'g1', position: 'a0' },
  };
  vi.mocked(projectOverviews).mockResolvedValue([
    { project, boards: [], members: [], activity: project.updatedAt },
    { project: inGroup, boards: [], members: [], activity: project.updatedAt },
  ]);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <Projects />
      </MemoryRouter>,
    ),
  );
  const section = host.querySelector<HTMLElement>('section[aria-label="Caffè Aurora"]');
  expect(section?.querySelector('h2')?.textContent).toBe('Spot Aurora');
  expect(host.querySelector('.projects-page__items h2')?.textContent).toBe('Last Train');
  const toggle = section?.querySelector<HTMLButtonElement>('[aria-expanded]');
  vi.mocked(api.patch).mockResolvedValue({ ...group, collapsed: true });
  await act(async () => toggle?.click());
  expect(api.patch).toHaveBeenCalledWith('/project-groups/g1', { collapsed: true });
  expect(section?.querySelector('h2')).toBeNull();
  // The project menu now offers Move to group….
  await act(async () => host.querySelector<HTMLButtonElement>('.project-card__options')?.click());
  expect([...document.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent)).toContain(
    'groups.moveTo',
  );
  vi.mocked(api.get).mockResolvedValue({ items: [] });
  await act(async () => refreshGroups());
});

it('shows a single shooting date once', async () => {
  await render([], { ...project, shootingStart: '2026-11-07', shootingEnd: '2026-11-07' });
  expect(host.querySelector('.project-card')?.textContent).not.toContain(' – ');
});

describe('several projects at once (in-app report 34)', () => {
  const owned = (id: string, name: string, myRole: Project['myRole'] = 'owner') =>
    ({ ...project, id, name, rootBoardId: `root-${id}`, myRole }) as Project;
  const a = owned('a', 'Spot');
  const b = owned('b', 'Neon');
  const c = owned('c', 'Lago', 'editor');
  async function renderThree() {
    vi.mocked(projectOverviews).mockResolvedValue(
      [a, b, c].map((p) => ({ project: p, boards: [], members: [], activity: p.updatedAt })),
    );
    await act(async () =>
      root.render(
        <MemoryRouter>
          <Projects />
        </MemoryRouter>,
      ),
    );
  }
  const box = (id: string) =>
    host.querySelector<HTMLInputElement>(`[data-project="${id}"] .project-card__select input`);
  const checked = () => (['a', 'b', 'c'] as const).filter((id) => box(id)?.checked);
  const selectAllKey = (extra: KeyboardEventInit = {}) =>
    new KeyboardEvent('keydown', {
      key: 'a',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
      ...extra,
    });
  const undoButton = () =>
    [...host.querySelectorAll<HTMLButtonElement>('.ink-toast button')].find(
      (button) => button.textContent === 'Undo',
    );
  const barButton = (text: string) =>
    [...host.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')].find((button) =>
      button.textContent?.includes(text),
    );

  it('selects with a card press while selecting, a Shift range, ⌘A, and leaves with Escape', async () => {
    await renderThree();
    await act(async () =>
      [...host.querySelectorAll<HTMLButtonElement>('.projects-page__actions button')]
        .find((button) => button.textContent === 'projectsSelect.button')
        ?.click(),
    );
    expect(host.querySelector('.projects-selection')?.textContent).toContain('projectsSelect.none');
    // The card selects instead of opening, and drags no more.
    const link = host.querySelector<HTMLAnchorElement>('[data-project="a"] .ink-cover-card__link');
    const press = new MouseEvent('click', { bubbles: true, cancelable: true });
    await act(async () => link?.dispatchEvent(press));
    expect(press.defaultPrevented).toBe(true);
    expect(checked()).toEqual(['a']);
    expect(host.querySelector('[data-project="a"]')?.getAttribute('draggable')).toBeNull();
    await act(async () =>
      box('c')?.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })),
    );
    expect(checked()).toEqual(['a', 'b', 'c']);
    expect(host.querySelector('[role="toolbar"]')?.textContent).toContain('projectsSelect.count');
    await act(async () =>
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    expect(checked()).toEqual([]);
    expect(host.querySelector('.projects-selection')).toBeNull();
    // ⌘A / Ctrl+A selects every project on screen.
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true }),
      ),
    );
    expect(checked()).toEqual(['a', 'b', 'c']);
  });

  it('archives the projects the person owns, says which failed, and retries those', async () => {
    await renderThree();
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true }),
      ),
    );
    // Archive reaches the two owned projects of three; Export all three (owner and editor).
    expect(barButton('projectsPage.archive')?.textContent).toContain('projectsBulk.of 2/3');
    expect(barButton('projectsBulk.export')?.textContent).not.toContain('projectsBulk.of');
    vi.mocked(api.patch).mockImplementation(async (path: string) => {
      if (path === '/projects/b') throw new Error('offline');
      return { ...a, archivedAt: '2026-12-01T10:00:00Z' };
    });
    await act(async () => barButton('projectsPage.archive')?.click());
    expect(vi.mocked(api.patch).mock.calls.map(([path]) => path)).toEqual([
      '/projects/a',
      '/projects/b',
    ]);
    const toast = host.querySelector('.ink-toast');
    expect(toast?.textContent).toContain('projectsBulk.partial');
    // Still selected, so nothing is lost; Retry goes again over the one that failed.
    expect(checked()).toEqual(['a', 'b', 'c']);
    vi.mocked(api.patch).mockReset();
    vi.mocked(api.patch).mockResolvedValue({ ...b, archivedAt: '2026-12-01T10:00:00Z' });
    await act(async () =>
      [...(toast?.querySelectorAll('button') ?? [])]
        .find((button) => button.textContent === 'projectsPage.retry')
        ?.click(),
    );
    expect(api.patch).toHaveBeenCalledExactlyOnceWith('/projects/b', { archived: true });
    expect(checked()).toEqual([]);
    // Undo puts back both: the one of the first attempt and the one of the Retry.
    vi.mocked(api.patch).mockClear();
    await act(async () => undoButton()?.click());
    expect(vi.mocked(api.patch).mock.calls).toEqual([
      ['/projects/a', { archived: false }],
      ['/projects/b', { archived: false }],
    ]);
  });

  it('archives only the active ones, so Undo leaves the ones archived before', async () => {
    const old = { ...b, archivedAt: '2026-01-01T10:00:00Z' };
    vi.mocked(projectOverviews).mockResolvedValue(
      [a, old].map((p) => ({ project: p, boards: [], members: [], activity: p.updatedAt })),
    );
    await act(async () =>
      root.render(
        <MemoryRouter>
          <Projects />
        </MemoryRouter>,
      ),
    );
    await act(async () => document.body.dispatchEvent(selectAllKey()));
    vi.mocked(api.patch).mockResolvedValue({ ...a, archivedAt: '2026-12-01T10:00:00Z' });
    await act(async () => barButton('projectsPage.archive')?.click());
    expect(vi.mocked(api.patch).mock.calls).toEqual([['/projects/a', { archived: true }]]);
    vi.mocked(api.patch).mockClear();
    await act(async () => undoButton()?.click());
    expect(vi.mocked(api.patch).mock.calls).toEqual([['/projects/a', { archived: false }]]);
  });

  it('keeps the selection, Escape and a second action still while one runs', async () => {
    await renderThree();
    await act(async () => document.body.dispatchEvent(selectAllKey()));
    let finish = () => {};
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    vi.mocked(api.put).mockImplementation(async () => {
      await gate;
      return { ...a, pinned: true };
    });
    await act(async () => barButton('projectsBulk.pin')?.click());
    await act(async () =>
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    expect(checked()).toEqual(['a', 'b', 'c']);
    expect(barButton('projectsBulk.pin')?.disabled).toBe(true);
    await act(async () => box('a')?.click());
    expect(checked()).toEqual(['a', 'b', 'c']);
    await act(async () => barButton('projectsBulk.pin')?.click());
    await act(async () => finish());
    // One run over the three, not a second one on top.
    expect(api.put).toHaveBeenCalledTimes(3);
  });

  it('tells why an action reaches none of them, and keeps it focusable', async () => {
    await renderThree();
    await act(async () => box('c')?.click());
    const archive = barButton('projectsPage.archive');
    expect(archive?.disabled).toBe(false);
    expect(archive?.getAttribute('aria-disabled')).toBe('true');
    expect(archive?.dataset.inkTooltip).toBe('projectsBulk.only.archive');
    await act(async () => archive?.click());
    expect(api.patch).not.toHaveBeenCalled();
    expect(host.querySelector('.ink-toast')?.textContent).toContain('projectsBulk.only.archive');
  });

  it('ignores ⌘A while the page is covered, and on an empty page', async () => {
    await renderThree();
    host.setAttribute('inert', '');
    await act(async () => document.body.dispatchEvent(selectAllKey()));
    expect(checked()).toEqual([]);
    host.removeAttribute('inert');
    const key = selectAllKey({ shiftKey: true });
    await act(async () => document.body.dispatchEvent(key));
    expect(key.defaultPrevented).toBe(false);
    expect(checked()).toEqual([]);
  });

  it('takes a Shift+arrow range from the box it starts on', async () => {
    await renderThree();
    await act(async () => box('a')?.click());
    await act(async () => box('a')?.click());
    // A fresh start: Shift+Down from a's box selects a and b, then c, and moves to the next box.
    await act(async () => box('a')?.focus());
    await act(async () =>
      box('a')?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true }),
      ),
    );
    expect(checked()).toEqual(['a', 'b']);
    expect(document.activeElement).toBe(box('b'));
    await act(async () =>
      box('b')?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true }),
      ),
    );
    expect(checked()).toEqual(['a', 'b', 'c']);
  });

  it('forgets the anchor once the selection is emptied', async () => {
    await renderThree();
    await act(async () => box('a')?.click());
    await act(async () => box('a')?.click());
    // a was the last anchor; with nothing selected, Shift+Down from b must not reach back to a.
    await act(async () => box('b')?.focus());
    await act(async () =>
      box('b')?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true }),
      ),
    );
    expect(checked()).toEqual(['b', 'c']);
  });

  it('ignores ⌘A while a dialog is open over the page', async () => {
    await renderThree();
    const dialog = document.body.appendChild(document.createElement('dialog'));
    dialog.setAttribute('open', '');
    const key = selectAllKey();
    await act(async () => document.body.dispatchEvent(key));
    expect(key.defaultPrevented).toBe(false);
    expect(checked()).toEqual([]);
    dialog.remove();
  });

  it('drops the projects of a folded group from the selection', async () => {
    const group = { id: 'g1', name: 'Aurora', color: 'orange', position: 'a0', collapsed: false };
    vi.mocked(api.get).mockImplementation(async (path: string) =>
      path === '/project-groups' ? { items: [group] } : { items: [] },
    );
    await act(async () => refreshGroups());
    const inGroup = { ...b, group: { id: 'g1', position: 'a0' } };
    vi.mocked(projectOverviews).mockResolvedValue(
      [a, inGroup].map((p) => ({ project: p, boards: [], members: [], activity: p.updatedAt })),
    );
    await act(async () =>
      root.render(
        <MemoryRouter>
          <Projects />
        </MemoryRouter>,
      ),
    );
    await act(async () => document.body.dispatchEvent(selectAllKey()));
    expect(host.querySelector('[role="toolbar"]')?.textContent).toContain('projectsSelect.count');
    vi.mocked(api.patch).mockResolvedValue({ ...group, collapsed: true });
    await act(async () =>
      host.querySelector<HTMLButtonElement>('.project-group-head__toggle')?.click(),
    );
    const section = host.querySelector('section[aria-label="Aurora"]');
    expect(section?.querySelector('.projects-page__group-box')).toBeNull();
    // Only the loose project is left to act on.
    vi.mocked(api.put).mockResolvedValue({ ...a, pinned: true });
    await act(async () => barButton('projectsBulk.pin')?.click());
    expect(vi.mocked(api.put).mock.calls.map(([path]) => path)).toEqual(['/projects/a/pin']);
    vi.mocked(api.get).mockResolvedValue({ items: [] });
    await act(async () => refreshGroups());
  });

  it('deletes several only once their number is typed, skipping the ones not owned', async () => {
    await renderThree();
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true }),
      ),
    );
    await act(async () => barButton('projectsBulk.delete')?.click());
    const dialog = host.querySelector('dialog');
    expect(dialog?.querySelector('.is-skipped')?.textContent).toContain('Lago');
    const confirm = dialog?.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(confirm?.disabled).toBe(true);
    await act(async () => type(dialog?.querySelector('input') as HTMLInputElement, '2'));
    expect(confirm?.disabled).toBe(false);
    vi.mocked(deleteProject).mockResolvedValue();
    await act(async () => dialog?.querySelector('form')?.requestSubmit());
    expect(vi.mocked(deleteProject).mock.calls).toEqual([['a'], ['b']]);
    expect(
      [...host.querySelectorAll('.project-card h2')].map((title) => title.textContent),
    ).toEqual(['Lago']);
  });

  it('removes each project a Retry deletes, and counts one gone already as deleted', async () => {
    await renderThree();
    await act(async () => document.body.dispatchEvent(selectAllKey()));
    await act(async () => barButton('projectsBulk.delete')?.click());
    const dialog = host.querySelector('dialog');
    await act(async () => type(dialog?.querySelector('input') as HTMLInputElement, '2'));
    vi.mocked(deleteProject).mockImplementation(async (id) => {
      if (id === 'b') throw new Error('offline');
    });
    await act(async () => dialog?.querySelector('form')?.requestSubmit());
    const titles = () =>
      [...host.querySelectorAll('.project-card h2')].map((title) => title.textContent);
    expect(titles()).toEqual(['Neon', 'Lago']);
    // Deleted in another tab meanwhile: the server says 404, which is what Retry wanted.
    vi.mocked(deleteProject).mockRejectedValue(new RequestError(404, 'not_found', 'gone'));
    await act(async () =>
      [...host.querySelectorAll<HTMLButtonElement>('.ink-toast button')]
        .find((button) => button.textContent === 'projectsPage.retry')
        ?.click(),
    );
    expect(titles()).toEqual(['Lago']);
    // The toast before fades out beside the new one.
    expect([...host.querySelectorAll('.ink-toast')].at(-1)?.textContent).toContain(
      'projectsBulk.deleted',
    );
    expect(host.querySelector('.projects-selection')).toBeNull();
  });

  it('never deletes with no project to delete, even with 0 typed', async () => {
    await renderThree();
    await act(async () => box('c')?.click());
    expect(barButton('projectsBulk.delete')?.getAttribute('aria-disabled')).toBe('true');
    await act(async () => barButton('projectsBulk.delete')?.click());
    expect(host.querySelector('dialog')).toBeNull();
  });
});
