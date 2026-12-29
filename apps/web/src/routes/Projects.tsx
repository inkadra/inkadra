import { formatBytes, type Project, type ProjectGroup } from '@inkadra/shared';
import {
  Avatar,
  Button,
  Checkbox,
  CoverCard,
  Dialog,
  DialogActions,
  Icon,
  IconButton,
  Input,
  ProjectGlyph,
  Select,
} from '@inkadra/ui';
import {
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { api } from '../lib/api.ts';
import { useClassifications } from '../lib/classifications.ts';
import { FilterButton, FilterField, MenuButton, MenuChoices } from '../lib/filter-bar.tsx';
import { useIsPhone } from '../lib/phone.ts';
import { usePreferences } from '../lib/preferences.ts';
import { useSession } from '../lib/session.tsx';
import { relativeTime } from '../notifications/Notifications.tsx';
import { useProjects } from './AppLayout.tsx';
import { addBoardItems } from './add-storyboard.ts';
import { BoardPreview } from './BoardPreview.tsx';
import { useProjectMenu } from './ProjectAppearance.tsx';
import {
  GroupChevron,
  GroupDot,
  GroupSaveError,
  ProjectGroupDialog,
  useDropTarget,
  useGroupMenu,
  useProjectDrag,
} from './ProjectGroups.tsx';
import { BulkBar, SelectionHeader } from './ProjectSelection.tsx';
import { ProjectTips } from './ProjectTips.tsx';
import {
  groupProjects,
  moveToGroup,
  reportGroupError,
  updateGroup,
  useDragging,
  useProjectGroups,
} from './project-groups.ts';
import { groupState, keepShown, rangeIds, toggleAll } from './project-selection.ts';
import { getCachedProjects, refreshProjects, subscribeProjects } from './projects.ts';
import {
  archivedProjects,
  filterProjects,
  type ProjectOverview,
  projectOverviews,
} from './projects-overview.ts';
import './home.css';
import './projects.css';
import { formatDateTime } from '../lib/datetime.ts';

export function Projects() {
  const { catalogs, typeLabel } = useClassifications();
  const { t, i18n } = useTranslation();
  const { user } = useSession();
  const { openNewProject, openImportProject, canCreateProjects } = useProjects();
  // The sidebar says when a group change was not saved; on a phone it is out of sight.
  const phone = useIsPhone();
  const [items, setItems] = useState<ProjectOverview[] | null>(null);
  const rows = useRef<ProjectOverview[] | null>(null);
  const loading = useRef(false);
  useEffect(() => {
    rows.current = items;
  }, [items]);
  useEffect(() => {
    let alive = true;
    const unsubscribe = subscribeProjects(() => {
      const cached = getCachedProjects();
      // The list the page itself is loading: `load` reads the cache again when it is done.
      if (loading.current) return;
      const before = rows.current;
      // A project created elsewhere (an import that just finished) needs its overview.
      if (cached?.some((p) => !before?.some((row) => row.project.id === p.id))) {
        void loadRef.current();
        return;
      }
      if (!cached) return;
      const left =
        before?.filter(
          (row) => !row.project.archivedAt && !cached.some((p) => p.id === row.project.id),
        ) ?? [];
      setItems(
        (current) =>
          current?.flatMap((row) => {
            const project = cached.find((p) => p.id === row.project.id);
            if (project) return [{ ...row, project }];
            // The cache holds the active projects only: an archived one keeps its card, any
            // other that left it was deleted or archived elsewhere.
            return row.project.archivedAt ? [row] : [];
          }) ?? null,
      );
      // An active project that left the cache may have been archived on another device: check the
      // archived list so it moves to the Archived filter instead of disappearing.
      if (left.length > 0) {
        void archivedProjects().then(
          (archived) => {
            if (!alive) return;
            const nowArchived = left.flatMap((row) => {
              const project = archived.find((p) => p.id === row.project.id);
              return project ? [{ ...row, project }] : [];
            });
            if (nowArchived.length === 0) return;
            const active = getCachedProjects();
            setItems((current) => {
              if (!current) return current;
              const add = nowArchived.filter(
                (row) =>
                  !current.some((c) => c.project.id === row.project.id) &&
                  !active?.some((p) => p.id === row.project.id),
              );
              return add.length > 0 ? [...current, ...add] : current;
            });
          },
          () => {},
        );
      }
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [usage, setUsage] = useState<number | null>(null);
  const [usageError, setUsageError] = useState(false);
  const [view, setView] = useState('grid');
  const groups = useProjectGroups();
  const [newGroup, setNewGroup] = useState(false);
  // Several projects selected (in-app report 34): `picking` once Select was pressed.
  const [picking, setPicking] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<string | null>(null);
  // A bulk action is running: the selection, Escape and Done wait for it (one run at a time).
  const [running, setRunning] = useState(false);
  const runningNow = useRef(false);
  const onBusy = (now: boolean) => {
    runningNow.current = now;
    setRunning(now);
  };
  const page = useRef<HTMLDivElement>(null);
  /** Where the focus goes once the page has drawn the next state (entering or leaving). */
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    // With no project left, Select is gone too: the empty state's first button takes it.
    (
      page.current?.querySelector<HTMLElement>(target) ??
      page.current?.querySelector<HTMLElement>(
        '.project-tips button, .projects-page__actions button',
      )
    )?.focus();
  });
  const [query, setQuery] = useState({
    search: '',
    status: 'all',
    type: 'all',
    person: 'all',
    sort: 'activity',
  });
  const load = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    setError(false);
    let missed = false;
    try {
      const [active, archived] = await Promise.all([refreshProjects(), archivedProjects()]);
      const result = await projectOverviews([...active, ...archived]);
      // What changed meanwhile: a rename is taken from the cache; a project made, deleted or
      // archived since loads again, without the ones that are gone.
      const cached = getCachedProjects();
      const here = result.filter(
        ({ project }) => !cached || !!project.archivedAt || cached.some((p) => p.id === project.id),
      );
      setItems(
        here.map((row) => ({
          ...row,
          project: cached?.find((p) => p.id === row.project.id) ?? row.project,
        })),
      );
      missed =
        here.length < result.length ||
        !!cached?.some((p) => !result.some((row) => row.project.id === p.id));
    } catch {
      setError(true);
    } finally {
      loading.current = false;
    }
    if (missed) void loadRef.current();
  }, []);
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (user?.role !== 'admin') return;
    let alive = true;
    api
      .get<{ originalBytes: number }>('/instance/storage')
      .then((body) => {
        if (alive) setUsage(body.originalBytes);
      })
      .catch(() => {
        if (alive) setUsageError(true);
      });
    return () => {
      alive = false;
    };
  }, [user?.role]);
  const replace = (updated: Project) =>
    setItems(
      (current) =>
        current?.map((row) =>
          row.project.id === updated.id ? { ...row, project: updated } : row,
        ) ?? null,
    );
  /** Resolves to whether the change was saved. */
  async function mutate(project: Project, change: Change): Promise<boolean> {
    setBusy(true);
    setError(false);
    try {
      const updated =
        change === 'pin'
          ? await api.put<Project>(`/projects/${project.id}/pin`, { pinned: !project.pinned })
          : await api.patch<Project>(
              `/projects/${project.id}`,
              change === 'archive' ? { archived: !project.archivedAt } : change,
            );
      replace(updated);
      await refreshProjects();
      return true;
    } catch {
      setError(true);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const people = new Map(
    items?.flatMap((row) => row.members.map((m) => [m.user.id, m.user] as const)),
  );
  // Filtering by people means nothing while the person works alone.
  const others = [...people.keys()].some((id) => id !== user?.id);
  const visible = filterProjects(items ?? [], query);
  // The page's sort applies inside every group; the groups keep their own order.
  const grouped = groupProjects(visible, groups, (row) => row.project, true);
  const filtered =
    query.search.trim() !== '' ||
    query.status !== 'all' ||
    query.type !== 'all' ||
    query.person !== 'all';
  // The order on screen, for Shift ranges, the arrows and select all: folded groups are out.
  const shownGroups = grouped.groups.filter(({ items: inside }) => !filtered || inside.length > 0);
  const order = [
    ...grouped.loose,
    ...shownGroups.filter(({ group }) => !group.collapsed).flatMap(({ items: inside }) => inside),
  ].map((row) => row.project.id);
  // Only what is on screen counts: a project in a folded group, filtered out or deleted from
  // another tab is no longer selected, so no action reaches it unseen.
  const orderKey = order.join(' ');
  useEffect(() => {
    if (items === null) return;
    const shownIds = orderKey ? orderKey.split(' ') : [];
    setSelected((current) => keepShown(current, shownIds));
    // A range never starts from a project that left the screen.
    if (anchor.current && !shownIds.includes(anchor.current)) anchor.current = null;
  }, [orderKey, items]);
  const shown = new Set(order);
  const selectedRows = visible.filter(
    (row) => selected.has(row.project.id) && shown.has(row.project.id),
  );
  const selecting = picking || selectedRows.length > 0;
  /** A new selection; on a computer the last project unselected ends it, as Done does. */
  const select = (next: ReadonlySet<string>) => {
    if (runningNow.current) return;
    setSelected(next);
    // An empty selection has no anchor: the next Shift range starts afresh.
    if (next.size === 0) anchor.current = null;
    if (next.size === 0 && !phone) {
      setPicking(false);
      // The bars go away with the selection: the focus in them goes back to Select.
      if (document.activeElement?.closest('.projects-selection, .projects-bulk'))
        focusNext.current = '[data-tour="projects-select"]';
    }
  };
  const exitSelection = () => {
    if (runningNow.current) return;
    setPicking(false);
    setSelected(new Set());
    anchor.current = null;
    // Back to Select, which takes the place of the selection bar.
    focusNext.current = '[data-tour="projects-select"]';
  };
  /** Selecting starts; the focus goes to the box of `id`, else of the first project. */
  const startSelection = (id?: string) => {
    if (runningNow.current) return;
    setPicking(true);
    const first = id ?? order[0];
    if (id) {
      anchor.current = id;
      select(new Set([...selected, id]));
    }
    focusNext.current = first
      ? `[data-project="${first}"] .project-card__select input`
      : '.projects-selection__done';
  };
  /** A press on a project's box, or on the card while selecting: Shift takes the range. */
  const pick = (id: string, range: boolean) => {
    if (runningNow.current) return;
    if (range && anchor.current && order.includes(anchor.current)) {
      select(new Set([...selected, ...rangeIds(order, anchor.current, id)]));
      return;
    }
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    anchor.current = id;
    select(next);
  };
  const selectAll = (all: boolean) => select(all ? new Set(order) : new Set());
  /**
   * The arrows go from card to card in the order on screen, from the box to the next box and
   * from the title to the next title; with Shift they select the range from the anchor, which
   * the first Shift+arrow sets.
   */
  const step = (id: string, delta: number, extend: boolean, part: string) => {
    const next = order[Math.max(0, Math.min(order.length - 1, order.indexOf(id) + delta))];
    if (!next) return;
    if (extend && !runningNow.current) {
      if (!anchor.current || !order.includes(anchor.current)) anchor.current = id;
      select(new Set([...selected, ...rangeIds(order, anchor.current, next)]));
    }
    page.current?.querySelector<HTMLElement>(`[data-project="${next}"] ${part}`)?.focus();
  };
  const keys = useRef({ selecting, order, exitSelection, select });
  keys.current = { selecting, order, exitSelection, select };
  // ⌘A / Ctrl+A selects every project on screen, Escape ends the selection; not in fields,
  // dialogs or menus, which have their own, nor while something covers the page (the Inbox).
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const target = event.target;
      if (
        event.defaultPrevented ||
        !(target instanceof Element) ||
        (target instanceof HTMLElement && target.isContentEditable) ||
        target.closest(
          'input:not([type="checkbox"]), textarea, select, [contenteditable="true"], dialog, [role="menu"]',
        ) ||
        !page.current ||
        page.current.closest('[inert], [aria-hidden="true"]') ||
        // A modal dialog or a menu is open even when the focus fell to the body.
        document.querySelector('dialog[open], [role="menu"]')
      )
        return;
      const now = keys.current;
      if (event.key === 'Escape' && now.selecting) now.exitSelection();
      else if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'a' &&
        now.order.length > 0
      ) {
        event.preventDefault();
        now.select(new Set(now.order));
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  /** A project dropped on a group (or, with null, outside any) goes last there. */
  const drop = (groupId: string | null) => (projectId: string) => {
    setError(false);
    moveToGroup(projectId, groupId)
      .then(replace)
      .catch(() => setError(true));
  };
  const removeRows = (ids: string[]) =>
    setItems((current) => current?.filter((r) => !ids.includes(r.project.id)) ?? null);
  const card = (row: ProjectOverview) => (
    <ProjectCard
      key={row.project.id}
      row={row}
      selecting={selecting}
      checked={selected.has(row.project.id)}
      onPick={pick}
      onStep={step}
      onStartSelection={() => startSelection(row.project.id)}
      busy={busy || running}
      mutate={mutate}
      onAppearanceSaved={replace}
      onDeleted={() => removeRows([row.project.id])}
      onError={() => setError(true)}
    />
  );
  const storageNote =
    usage !== null
      ? t('projectsPage.storage', { bytes: formatBytes(usage, i18n.language, { exact: true }) })
      : '';
  const change = (key: keyof typeof query, value: string) =>
    setQuery((q) => ({ ...q, [key]: value }));
  const filterCount = [query.status, query.type, query.person].filter((v) => v !== 'all').length;
  const groupBox = (ids: string[], label: string) => (
    <span className="projects-page__group-box">
      <Checkbox
        aria-label={label}
        checked={groupState(selected, ids) === true}
        indeterminate={groupState(selected, ids) === 'mixed'}
        disabled={ids.length === 0 || running}
        onChange={() => select(toggleAll(selected, ids))}
      />
    </span>
  );
  const noProjects = items !== null && items.length === 0;
  return (
    <div ref={page} className={`projects-page${selecting ? ' is-selecting' : ''}`}>
      {selecting ? (
        <SelectionHeader
          count={selectedRows.length}
          total={order.length}
          phone={phone}
          busy={running}
          onAll={selectAll}
          onExit={exitSelection}
        />
      ) : (
        <header className="projects-page__head">
          <div>
            <h1>{t('nav.projects')}</h1>
            {items && (
              <p className="ink-muted">
                {t('projectsPage.counts', {
                  active: items.filter((r) => !r.project.archivedAt).length,
                  archived: items.filter((r) => r.project.archivedAt).length,
                })}
                {/* What the instance keeps, for the administrator: once known, in the same line. */}
                {user?.role === 'admin' && (usage !== null || usageError) && ' '}
                {user?.role === 'admin' && (usage !== null || usageError) && (
                  <span
                    className="projects-page__storage"
                    title={usage !== null ? storageNote : undefined}
                  >
                    {usage !== null
                      ? t('projectsPage.storageShort', {
                          bytes: formatBytes(usage, i18n.language, { exact: true }),
                        })
                      : t('projectsPage.storageError')}
                  </span>
                )}
              </p>
            )}
          </div>
          <div className="projects-page__actions">
            {items && items.length > 0 && (
              <Button
                variant="ghost"
                icon="check"
                data-tour="projects-select"
                onClick={() => startSelection()}
              >
                {t('projectsSelect.button')}
              </Button>
            )}
            {canCreateProjects ? (
              <Button variant="ghost" onClick={openImportProject}>
                {t('transfer.importMenu')}
              </Button>
            ) : (
              // Decision 0041: New project in the top bar is off; this says why. A screen reader
              // already hears it as that button's description.
              <span className="ink-muted projects-page__off" aria-hidden="true">
                {t('projectCreation.off')}
              </span>
            )}
            {/* Groups are personal: everyone sorts their own list (decision 0056). */}
            <Button onClick={() => setNewGroup(true)}>{t('groups.new')}</Button>
          </div>
        </header>
      )}
      {!selecting && (
        <div className="projects-page__filters">
          <label className="projects-page__search">
            <Icon name="search" size={15} />
            <Input
              type="search"
              aria-label={t('projectsPage.search')}
              placeholder={t('projectsPage.search')}
              value={query.search}
              onChange={(e) => change('search', e.target.value)}
            />
          </label>
          <FilterButton
            count={filterCount}
            summary={t('filterBar.shownProjects', {
              shown: visible.length,
              count: items?.length ?? 0,
            })}
            showLabel={t('filterBar.showProjects', { count: visible.length })}
            onClear={() => setQuery((q) => ({ ...q, status: 'all', type: 'all', person: 'all' }))}
          >
            <FilterField label={t('projectsPage.status')} set={query.status !== 'all'}>
              <Select
                aria-label={t('projectsPage.status')}
                value={query.status}
                onChange={(e) => change('status', e)}
              >
                {['all', 'active', 'archived'].map((v) => (
                  <option key={v} value={v}>
                    {t(`projectsPage.${v}`)}
                  </option>
                ))}
              </Select>
            </FilterField>
            <FilterField label={t('onboarding.type')} set={query.type !== 'all'}>
              <Select
                aria-label={t('onboarding.type')}
                value={query.type}
                onChange={(e) => change('type', e)}
              >
                <option value="all">{t('projectsPage.all')}</option>
                {catalogs.projectTypes.map(({ id: v }) => (
                  <option key={v} value={v}>
                    {typeLabel(v)}
                  </option>
                ))}
              </Select>
            </FilterField>
            {others && (
              <FilterField label={t('projectsPage.people')} set={query.person !== 'all'}>
                <Select
                  aria-label={t('projectsPage.people')}
                  value={query.person}
                  onChange={(e) => change('person', e)}
                >
                  <option value="all">{t('projectsPage.all')}</option>
                  {[...people].map(([id, person]) => (
                    <option key={id} value={id}>
                      {person.name}
                    </option>
                  ))}
                </Select>
              </FilterField>
            )}
          </FilterButton>
          <MenuButton
            icon="sort"
            className="projects-page__sort"
            menuLabel={t('projectsPage.sort')}
            label={
              <>
                <span>{t('projectsPage.sort')}:</span> {t(`projectsPage.sorts.${query.sort}`)}
              </>
            }
          >
            <MenuChoices
              title={t('projectsPage.sort')}
              value={query.sort}
              options={['activity', 'name', 'created'].map((v) => ({
                value: v,
                label: t(`projectsPage.sorts.${v}`),
              }))}
              onChange={(v) => change('sort', v)}
            />
          </MenuButton>
          <div className="projects-page__view">
            {(['grid', 'list'] as const).map((v) => (
              <IconButton
                key={v}
                icon={v === 'grid' ? 'tiles' : 'list'}
                label={t(`projectsPage.${v}`)}
                aria-pressed={view === v}
                onClick={() => setView(v)}
              />
            ))}
          </div>
        </div>
      )}
      {phone && <GroupSaveError />}
      {error && (
        <p role="alert">
          {t('home.loadError')}{' '}
          <Button onClick={() => void load()}>{t('projectsPage.retry')}</Button>
        </p>
      )}
      {!items && !error && <p role="status">{t('comments.loading')}</p>}
      {/* No project at all: the first steps beside New project, where the guided setup was. */}
      {noProjects && <ProjectTips />}
      {items && !noProjects && visible.length === 0 && (
        <div className="projects-page__empty">
          <h2>{t('projectsPage.empty')}</h2>
          <p className="ink-muted">
            {t(canCreateProjects ? 'projectsPage.emptyBody' : 'projectCreation.emptyBody')}
          </p>
        </div>
      )}
      {selecting && grouped.loose.length > 0 && shownGroups.length > 0 && (
        <div className="project-group-head projects-page__loose-head">
          {groupBox(
            grouped.loose.map((row) => row.project.id),
            t('projectsSelect.loose'),
          )}
          <span className="project-group-head__count">
            {t('projectsSelect.looseTitle')} · {grouped.loose.length}
          </span>
        </div>
      )}
      <LooseProjects view={view} empty={grouped.loose.length === 0} onDrop={drop(null)}>
        {grouped.loose.map(card)}
      </LooseProjects>
      {items &&
        shownGroups.map(({ group, items: inside }) => {
          const ids = inside.map((row) => row.project.id);
          const chosen = ids.filter((id) => selected.has(id)).length;
          return (
            <GroupSection
              key={group.id}
              group={group}
              count={inside.length}
              chosen={chosen}
              // A folded group's projects are out of the selection: no box until it opens.
              selectBox={
                group.collapsed
                  ? null
                  : groupBox(ids, t('projectsSelect.group', { name: group.name }))
              }
              view={view}
              onDrop={drop(group.id)}
              onNewProject={canCreateProjects ? () => openNewProject(group.id) : undefined}
            >
              {inside.map(card)}
            </GroupSection>
          );
        })}
      {newGroup && <ProjectGroupDialog onClose={() => setNewGroup(false)} />}
      <BulkBar
        rows={selectedRows}
        total={order.length}
        groups={groups}
        phone={phone}
        busy={running}
        onBusy={onBusy}
        onAll={selectAll}
        onExit={exitSelection}
        onSaved={replace}
        onDeleted={removeRows}
      />
    </div>
  );
}

type Change = 'pin' | 'archive' | { type: string | null; timeZone?: string | null };

/** The projects outside any group; one dropped here leaves its group. */
function LooseProjects({
  view,
  empty,
  onDrop,
  children,
}: {
  view: string;
  empty: boolean;
  onDrop: (projectId: string) => void;
  children: ReactNode;
}) {
  const target = useDropTarget('loose', onDrop);
  const dragging = useDragging();
  return (
    <div className={`projects-page__items projects-page__items--${view}`} {...target.props}>
      {children}
      {/* With every project in a group, the slot is the way out of them. */}
      {dragging && (target.isOver || empty) && (
        <div className="project-group-slot" aria-hidden="true" />
      )}
    </div>
  );
}

/** One group: a header that folds it and takes dropped projects, over its own grid or list. */
function GroupSection({
  group,
  count,
  chosen,
  selectBox,
  view,
  onDrop,
  onNewProject,
  children,
}: {
  group: ProjectGroup;
  count: number;
  /** How many of its projects are selected. */
  chosen: number;
  /** The box that selects all its projects. */
  selectBox: ReactNode;
  view: string;
  onDrop: (projectId: string) => void;
  onNewProject?: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { trigger, onContextMenu, layer } = useGroupMenu(group, onNewProject);
  const target = useDropTarget(group.id, onDrop);
  const dragging = useDragging();
  const open = !group.collapsed;
  const body = `project-group-${group.id}`;
  return (
    <section className="project-group-section" aria-label={group.name} {...target.props}>
      <div className={`project-group-head${target.isOver ? ' is-drop' : ''}`}>
        {selectBox}
        <button
          type="button"
          className="project-group-head__toggle"
          onContextMenu={onContextMenu}
          aria-expanded={open}
          aria-controls={body}
          onClick={() => void updateGroup(group.id, { collapsed: open }).catch(reportGroupError)}
        >
          <GroupChevron />
          <GroupDot color={group.color} />
          {group.name}
        </button>
        <span className="project-group-head__count">
          {t('groups.count', { count })}
          {chosen > 0 && ` · ${t('projectsSelect.count', { count: chosen })}`}
        </span>
        {trigger('project-navigation__options project-group-head__options')}
      </div>
      {open && (
        <div id={body} className={`projects-page__items projects-page__items--${view}`}>
          {children}
          {target.isOver && dragging && <div className="project-group-slot" aria-hidden="true" />}
        </div>
      )}
      {layer}
    </section>
  );
}

function ProjectCard({
  row,
  selecting,
  checked,
  onPick,
  onStep,
  onStartSelection,
  busy,
  mutate,
  onAppearanceSaved,
  onDeleted,
  onError,
}: {
  row: ProjectOverview;
  selecting: boolean;
  checked: boolean;
  /** Its box, or the card while selecting, was pressed; `range` with Shift. */
  onPick: (id: string, range: boolean) => void;
  /** An arrow key on the card: to the one before or after (its `part`), with Shift selecting. */
  onStep: (id: string, delta: number, extend: boolean, part: string) => void;
  onStartSelection: () => void;
  onError: () => void;
  onAppearanceSaved: (project: Project) => void;
  onDeleted: () => void;
  busy: boolean;
  mutate: (p: Project, change: Change) => Promise<boolean>;
}) {
  const { typeLabel } = useClassifications();
  const { t, i18n } = useTranslation();
  const { user } = useSession();
  const { modulesOff } = usePreferences();
  const navigate = useNavigate();
  const [typing, setTyping] = useState(false);
  const p = row.project;
  const drag = useProjectDrag(p);
  const dragging = useDragging() === p.id;
  const editor = p.myRole === 'owner' || p.myRole === 'editor';
  // The actions the sidebar menu has for the same project, plus the ones of this page.
  const {
    trigger,
    targetProps,
    layer,
  }: {
    trigger: (className: string) => ReactNode;
    targetProps: {
      onClickCapture?: (event: MouseEvent<HTMLElement>) => void;
      onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
    };
    layer: ReactNode;
  } = useProjectMenu(
    p,
    [
      {
        label: t('projectsSelect.menu'),
        icon: 'check',
        keys: t('projectsSelect.space'),
        leading: true,
        action: onStartSelection,
      },
      {
        label: t(p.pinned ? 'projectsPage.unpin' : 'projectsPage.pin'),
        disabled: busy,
        action: () => void mutate(p, 'pin'),
      },
      ...(user ? addBoardItems(p, t, navigate, modulesOff, onError) : []),
      ...(editor
        ? [{ label: t('projectsPage.details'), disabled: busy, action: () => setTyping(true) }]
        : []),
      ...(p.myRole === 'owner'
        ? [
            {
              label: t(p.archivedAt ? 'projectsPage.unarchive' : 'projectsPage.archive'),
              trailing: true,
              disabled: busy,
              action: () => void mutate(p, 'archive'),
            },
          ]
        : []),
    ],
    onAppearanceSaved,
    onDeleted,
  );
  const year = new Date().getFullYear();
  const date = (value: string) =>
    formatDateTime(`${value}T12:00:00`, {
      day: 'numeric',
      month: 'short',
      ...(value.startsWith(String(year)) ? {} : { year: 'numeric' }),
    });
  const dates = [...new Set([p.shootingStart, p.shootingEnd])]
    .filter((d): d is string => !!d)
    .map(date)
    .join(' – ');
  // Type and dates only once they are set (decision 0124).
  const meta = [
    p.type && typeLabel(p.type),
    row.boards && t('projectsPage.boards', { count: row.boards.length }),
    dates,
  ]
    .filter(Boolean)
    .join(', ');
  // While selecting, a right click, a long press or Shift+F10 select like a press: no menu.
  const menuProps = selecting ? {} : targetProps;
  // While selecting, or with ⌘/Ctrl or Shift, a press on the card selects instead of opening.
  const onClickCapture = (event: MouseEvent<HTMLElement>) => {
    menuProps.onClickCapture?.(event);
    const target = event.target as Element;
    if (
      event.defaultPrevented ||
      !event.currentTarget.contains(target) ||
      target.closest('dialog, .project-card__select, .project-card__options')
    )
      return;
    if (!selecting && !event.metaKey && !event.ctrlKey && !event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    onPick(p.id, event.shiftKey);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    menuProps.onKeyDown?.(event);
    const target = event.target as Element;
    // The same keys on the title link and on the project's box.
    const part = target.matches('.ink-cover-card__link')
      ? '.ink-cover-card__link'
      : target.matches('.project-card__select input')
        ? '.project-card__select input'
        : null;
    if (event.defaultPrevented || !part) return;
    const delta = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (event.key === ' ') {
      // The box's own Space would toggle it again on release, without the Shift range.
      event.preventDefault();
      onPick(p.id, event.shiftKey);
    } else if (delta) {
      event.preventDefault();
      onStep(p.id, delta, event.shiftKey, part);
    }
  };
  const onKeyUp = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === ' ' && (event.target as Element).matches('.project-card__select input'))
      event.preventDefault();
  };
  return (
    <CoverCard
      className={`project-card${dragging ? ' is-dragging' : ''}${checked ? ' is-selected' : ''}`}
      data-project={p.id}
      {...menuProps}
      onClickCapture={onClickCapture}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      // No dragging while selecting: a press there selects.
      {...(selecting ? {} : drag)}
      cover={<BoardPreview boardId={p.rootBoardId} project={p} />}
      overlay={
        <>
          <span className="project-card__select">
            <Checkbox
              aria-label={t('projectsSelect.project', { name: p.name })}
              checked={checked}
              disabled={busy}
              onChange={() => {}}
              onClick={(event) => onPick(p.id, event.shiftKey)}
            />
          </span>
          {(p.pinned || p.archivedAt) && (
            <span className="project-card__badge">
              {t(p.archivedAt ? 'projectsPage.archived' : 'projectsPage.pinned')}
            </span>
          )}
          {!selecting && trigger('project-card__options')}
        </>
      }
      name={
        <>
          <ProjectGlyph {...p.icon} />
          <h2 className="project-card__title">
            <Link to={`/p/${p.id}`} className="ink-cover-card__link">
              {p.name}
            </Link>
          </h2>
        </>
      }
      meta={meta}
      foot={
        <>
          <span className="project-card__members">
            {row.members.map((m) => (
              <span key={m.user.id} title={m.user.name}>
                <Avatar image={m.user.image} name={m.user.name} size={22} />
              </span>
            ))}
          </span>
          <time dateTime={row.activity}>{relativeTime(row.activity, i18n.language)}</time>
        </>
      }
    >
      {layer}
      {typing && (
        <ProjectTypeDialog
          project={p}
          onClose={() => setTyping(false)}
          onSave={(change) => mutate(p, change)}
        />
      )}
    </CoverCard>
  );
}

/** The device's own zone: what the call sheet uses while the project has none. */
const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const zoneLabel = (zone: string) => zone.replaceAll('_', ' ');

function ProjectTypeDialog({
  project,
  onClose,
  onSave,
}: {
  project: Project;
  onClose: () => void;
  /** Resolves to whether the change was saved; on failure the dialog stays open. */
  onSave: (change: { type: string | null; timeZone?: string | null }) => Promise<boolean>;
}) {
  const { catalogs, typeLabel } = useClassifications();
  const { t } = useTranslation();
  const [type, setType] = useState(project.type ?? '');
  const [zone, setZone] = useState(project.timeZone ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  // The platform lists only geographic zones: UTC is added once, so a project can be set to it.
  const zones = ['UTC', ...Intl.supportedValuesOf('timeZone').filter((z) => z !== 'UTC')];
  const hintId = useId();
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(false);
    const saved = await onSave({
      type: type || null,
      ...(zone !== (project.timeZone ?? '') ? { timeZone: zone || null } : {}),
    });
    setBusy(false);
    if (saved) onClose();
    else setError(true);
  }
  return (
    <Dialog
      open
      title={`${t('projectsPage.details')} · ${project.name}`}
      onClose={onClose}
      onCancel={(e) => {
        if (busy) e.preventDefault();
      }}
    >
      <form className="settings__form" onSubmit={submit}>
        {/* biome-ignore lint/a11y/noLabelWithoutControl: Select renders a labelable button. */}
        <label className="project-type-field">
          {t('onboarding.type')}
          <Select className="ink-input" value={type} disabled={busy} onChange={(e) => setType(e)}>
            <option value="">—</option>
            {project.type && !catalogs.projectTypes.some((o) => o.id === project.type) && (
              <option value={project.type}>{project.type}</option>
            )}
            {catalogs.projectTypes
              .filter((o) => !o.archived || o.id === project.type)
              .map((o) => (
                <option key={o.id} value={o.id}>
                  {typeLabel(o.id)}
                </option>
              ))}
          </Select>
        </label>
        {/* biome-ignore lint/a11y/noLabelWithoutControl: Select renders a labelable button. */}
        <label className="project-type-field">
          {t('projectsPage.timeZone')}
          <Select
            className="ink-input"
            value={zone}
            disabled={busy}
            aria-describedby={hintId}
            onChange={(e) => setZone(e)}
          >
            <option value="">
              {t('projectsPage.timeZoneAuto', { zone: zoneLabel(deviceZone()) })}
            </option>
            {project.timeZone && !zones.includes(project.timeZone) && (
              <option value={project.timeZone}>{zoneLabel(project.timeZone)}</option>
            )}
            {zones.map((z) => (
              <option key={z} value={z}>
                {zoneLabel(z)}
              </option>
            ))}
          </Select>
        </label>
        <small id={hintId} className="ink-muted">
          {t('projectsPage.timeZoneHint')}
        </small>
        {error && <p role="alert">{t('projectsPage.saveError')}</p>}
        <DialogActions>
          <Button disabled={busy} onClick={onClose}>
            {t('project.cancel')}
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {t('settings.save')}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
