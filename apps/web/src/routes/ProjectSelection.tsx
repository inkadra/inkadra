import type { Project, ProjectGroup } from '@inkadra/shared';
import {
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  Icon,
  IconButton,
  type IconName,
  Input,
  KeyCap,
  Menu,
  Toast,
  Tooltip,
} from '@inkadra/ui';
import { type FormEvent, type ReactNode, useCallback, useId, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api } from '../lib/api.ts';
import { DeleteProjectDialog } from './DeleteProjectDialog.tsx';
import { GroupDot, ProjectGroupDialog } from './ProjectGroups.tsx';
import { moveToGroup } from './project-groups.ts';
import {
  type BulkAction,
  bulkTargets,
  canBulk,
  failedNames,
  goneAlready,
  runBulk,
} from './project-selection.ts';
import { deleteProject, refreshProjects } from './projects.ts';
import type { ProjectOverview } from './projects-overview.ts';

/** While selecting, it takes the place of the page's header: the count, select all, Done. */
export function SelectionHeader({
  count,
  total,
  phone,
  busy,
  onAll,
  onExit,
}: {
  count: number;
  total: number;
  phone: boolean;
  /** An action is running: the selection stays as it is until it ends. */
  busy: boolean;
  onAll: (all: boolean) => void;
  onExit: () => void;
}) {
  const { t } = useTranslation();
  const all = count === total && total > 0;
  return (
    <section className="projects-selection" aria-label={t('projectsSelect.region')}>
      {/* The page keeps its heading for screen readers while the bar stands in for it. */}
      <h1 className="ink-sr-only">{t('nav.projects')}</h1>
      <IconButton icon="close" label={t('projectsSelect.exit')} disabled={busy} onClick={onExit} />
      <span className="projects-selection__count" aria-hidden="true">
        {count === 0 ? t('projectsSelect.none') : t('projectsSelect.count', { count })}
      </span>
      <span className="ink-sr-only" aria-live="polite">
        {t('projectsSelect.announce', { count })}
      </span>
      <Button variant="ghost" disabled={busy || total === 0} onClick={() => onAll(!all)}>
        {all
          ? t('projectsSelect.clear')
          : phone
            ? t('projectsSelect.allShort')
            : t('projectsSelect.all', { total })}
      </Button>
      {!phone && <KeyCap>Esc</KeyCap>}
      <Button variant="ghost" className="projects-selection__done" disabled={busy} onClick={onExit}>
        {t('projectsSelect.done')}
      </Button>
    </section>
  );
}

type ToastState = {
  text: string;
  ok?: boolean;
  retry?: () => void;
  undo?: () => void;
};

/**
 * The floating bar of the selected projects (in-app report 34): Pin, Move to group, Export,
 * Archive and Delete, each over the projects it reaches ("Archive 2 of 3"), one request per
 * project (see `runBulk`), with a summary and Retry when some fail.
 */
export function BulkBar({
  rows,
  total,
  groups,
  phone,
  busy,
  onBusy,
  onAll,
  onExit,
  onSaved,
  onDeleted,
}: {
  rows: ProjectOverview[];
  /** How many projects are on screen, for the select-all box. */
  total: number;
  groups: ProjectGroup[];
  phone: boolean;
  /** An action is running (`onBusy`): the page holds the selection and its keys meanwhile. */
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onAll: (all: boolean) => void;
  onExit: () => void;
  onSaved: (project: Project) => void;
  onDeleted: (ids: string[]) => void;
}) {
  const { t, i18n } = useTranslation();
  const running = useRef(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  // The projects a dialog acts on are the ones selected when it opened.
  const [dialog, setDialog] = useState<{
    kind: 'export' | 'delete' | 'deleteOne' | 'newGroup';
    rows: ProjectOverview[];
  } | null>(null);
  const open = (kind: 'export' | 'delete' | 'deleteOne' | 'newGroup') => setDialog({ kind, rows });
  const [menu, setMenu] = useState<{ kind: 'move' | 'more'; left: number; bottom: number } | null>(
    null,
  );
  const opener = useRef<HTMLElement | null>(null);
  const projects = rows.map((r) => r.project);
  const n = projects.length;
  const closeToast = useCallback(() => setToast(null), []);
  /** The projects the open dialog's action reaches, among the ones selected when it opened. */
  const frozen = (action: 'export' | 'delete') =>
    bulkTargets(
      action,
      (dialog?.rows ?? []).map((r) => r.project),
    );

  /**
   * Runs one action over `targets`, one at a time and never two at once; says how it went, with
   * Retry on the ones that failed. `prior` are the ones a run before this Retry already did, so
   * the count and Undo cover them too.
   */
  async function run(
    targets: Project[],
    work: (p: Project) => Promise<Project | undefined>,
    done: (count: number) => string,
    after?: { exit?: boolean; undo?: (done: Project[]) => () => void },
    prior: Project[] = [],
  ) {
    if (running.current || targets.length === 0) return;
    running.current = true;
    onBusy(true);
    setToast(null);
    const result = await runBulk(targets, async (p) => {
      const updated = await work(p);
      if (updated) onSaved(updated);
    });
    await refreshProjects().catch(() => {});
    running.current = false;
    onBusy(false);
    const all = [...prior, ...result.done];
    if (result.failed.length > 0) {
      setToast({
        text: t('projectsBulk.partial', {
          done: all.length,
          total: prior.length + targets.length,
          names: failedNames(
            result.failed.map((p) => p.name),
            i18n.language,
          ),
        }),
        retry: () => void run(result.failed, work, done, after, all),
      });
      return;
    }
    setToast({ text: done(all.length), ok: true, undo: after?.undo?.(all) });
    if (after?.exit) onExit();
  }

  const allPinned = n > 0 && projects.every((p) => p.pinned);
  const pin = () => {
    const pinned = !allPinned;
    void run(
      projects.filter((p) => !!p.pinned !== pinned),
      (p) => api.put<Project>(`/projects/${p.id}/pin`, { pinned }),
      (count) => t(pinned ? 'projectsBulk.pinned' : 'projectsBulk.unpinned', { count }),
    );
  };

  const move = (groupId: string | null, among: Project[] = projects) =>
    void run(
      among.filter((p) => (p.group?.id ?? null) !== groupId),
      (p) => moveToGroup(p.id, groupId),
      (count) => t('projectsBulk.moved', { count }),
    );

  // Archive skips the ones archived already (and Restore the active ones), so Undo puts back
  // only what this changed.
  const owned = bulkTargets('archive', projects);
  const restore = owned.length > 0 && owned.every((p) => p.archivedAt);
  const archiving = owned.filter((p) => !!p.archivedAt === restore);
  const setArchived = (archived: boolean) => (p: Project) =>
    api.patch<Project>(`/projects/${p.id}`, { archived });
  const archive = () =>
    void run(
      archiving,
      setArchived(!restore),
      (count) => t(restore ? 'projectsBulk.unarchived' : 'projectsBulk.archived', { count }),
      {
        exit: true,
        undo: (done) => () =>
          void run(done, setArchived(restore), (count) =>
            t(restore ? 'projectsBulk.archived' : 'projectsBulk.unarchived', { count }),
          ),
      },
    );

  const exporting = bulkTargets('export', projects);
  const deleting = rows.filter((r) => canBulk('delete', r.project));
  const remove = () => open(n === 1 && deleting.length === 1 ? 'deleteOne' : 'delete');
  /** Deletes one project; one deleted elsewhere already counts as done (no endless Retry). */
  const deleteOne = async (p: Project) => {
    try {
      await deleteProject(p.id);
    } catch (error) {
      if (!goneAlready(error)) throw error;
    }
    onDeleted([p.id]);
    return undefined;
  };

  const openMenu = (kind: 'move' | 'more') => (event: { currentTarget: HTMLElement }) => {
    if (menu?.kind === kind) return setMenu(null);
    opener.current = event.currentTarget;
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu({
      kind,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 260)),
      bottom: window.innerHeight - rect.top + 8,
    });
  };
  const closeMenu = (focus = true) => {
    setMenu(null);
    if (focus) opener.current?.focus();
  };

  /** "2 of 3" after an action that reaches only some of the selected projects (none: its reason). */
  const part = (count: number) =>
    count > 0 && count < n && !phone ? (
      <span className="projects-bulk__part">{t('projectsBulk.of', { some: count, total: n })}</span>
    ) : null;
  const action = (
    key: BulkAction,
    icon: IconName,
    label: string,
    count: number,
    onClick: (event: { currentTarget: HTMLElement }) => void,
    extra: { short?: string; danger?: boolean; menu?: boolean } = {},
  ) => {
    // An action none of them allows stays focusable with its reason: in the tooltip on hover
    // and focus, and said in a toast when pressed (on a phone there is no hover).
    const why = count === 0 ? t(`projectsBulk.only.${key}`) : undefined;
    return (
      <span key={key} className="projects-bulk__why">
        <Tooltip content={why}>
          <Button
            variant="ghost"
            className={`projects-bulk__btn${extra.danger ? ' is-danger' : ''}`}
            disabled={busy}
            aria-disabled={why ? true : undefined}
            aria-haspopup={extra.menu ? 'menu' : undefined}
            aria-expanded={extra.menu ? menu?.kind === key : undefined}
            onClick={(event) => (why ? setToast({ text: why }) : onClick(event))}
          >
            <Icon name={icon} size={16} />
            <span>{phone && extra.short ? extra.short : label}</span>
            {part(count)}
          </Button>
        </Tooltip>
      </span>
    );
  };

  const moveMenu = menu?.kind === 'move' && (
    <Menu
      label={t('projectsBulk.moveTitle', { count: n })}
      className="project-context-menu projects-bulk__menu"
      style={{ left: menu.left, bottom: menu.bottom }}
      anchor={opener}
      onClose={(reason) => closeMenu(reason !== 'outside')}
    >
      <div className="project-context-menu__label" aria-hidden="true">
        {t('projectsBulk.moveTitle', { count: n })}
      </div>
      {groups.map((g) => {
        const here = projects.filter((p) => p.group?.id === g.id).length;
        return (
          <button
            key={g.id}
            type="button"
            role="menuitem"
            className="ink-menu__item"
            disabled={here === n}
            onClick={() => {
              closeMenu();
              move(g.id);
            }}
          >
            <GroupDot color={g.color} />
            {g.name}
            {here > 0 && (
              <span className="projects-bulk__here">
                {t('projectsBulk.alreadyHere', { count: here })}
              </span>
            )}
          </button>
        );
      })}
      <button
        type="button"
        role="menuitem"
        className="ink-menu__item"
        disabled={projects.every((p) => !p.group)}
        onClick={() => {
          closeMenu();
          move(null);
        }}
      >
        <span className="projects-bulk__nogroup" aria-hidden="true" />
        {t('groups.none')}
      </button>
      <hr className="project-context-menu__separator" />
      <button
        type="button"
        role="menuitem"
        className="ink-menu__item"
        onClick={() => {
          closeMenu(false);
          open('newGroup');
        }}
      >
        <Icon name="plus" size={14} />
        {t('projectsBulk.newGroup')}
      </button>
    </Menu>
  );

  const moreMenu = menu?.kind === 'more' && (
    <Menu
      label={t('projectsBulk.more')}
      className="project-context-menu projects-bulk__menu"
      style={{ right: 16, bottom: menu.bottom }}
      anchor={opener}
      onClose={(reason) => closeMenu(reason !== 'outside')}
    >
      <button
        type="button"
        role="menuitem"
        className="ink-menu__item is-danger"
        // Stays in the menu's walk so its reason is read; the reason is written out too.
        aria-disabled={deleting.length === 0 || undefined}
        onClick={() => {
          if (deleting.length === 0) return;
          closeMenu(false);
          remove();
        }}
      >
        <Icon name="trash" size={14} />
        {deleting.length === 0
          ? t('projectsBulk.delete')
          : deleting.length < n
            ? t('projectsBulk.deleteSome', { some: deleting.length, total: n })
            : t('projectsBulk.delete')}
        {deleting.length === 0 && (
          <span className="projects-bulk__here">{t('projectsBulk.only.delete')}</span>
        )}
      </button>
    </Menu>
  );

  return (
    <div className="projects-bulk">
      {n > 0 && (
        <div
          className="projects-bulk__bar"
          role="toolbar"
          aria-label={t('projectsBulk.toolbar')}
          data-tour="projects-bulkbar"
        >
          {!phone && (
            <>
              <span className="projects-bulk__count">
                <Checkbox
                  aria-label={t('projectsBulk.selectAll')}
                  checked={n === total}
                  indeterminate={n < total}
                  disabled={busy}
                  onChange={() => onAll(n < total)}
                />
                {t('projectsSelect.count', { count: n })}
              </span>
              <span className="projects-bulk__sep" aria-hidden="true" />
            </>
          )}
          {action('pin', 'pin', t(allPinned ? 'projectsBulk.unpin' : 'projectsBulk.pin'), n, pin)}
          {action('move', 'groupItems', t('groups.moveTo'), n, openMenu('move'), {
            short: t('projectsBulk.moveShort'),
            menu: true,
          })}
          {action(
            'export',
            'upload',
            t('projectsBulk.export'),
            exporting.length,
            () => open('export'),
            { short: t('projectsBulk.exportShort') },
          )}
          {action(
            'archive',
            'archive',
            t(restore ? 'projectsPage.unarchive' : 'projectsPage.archive'),
            archiving.length,
            archive,
          )}
          {phone ? (
            <Button
              variant="ghost"
              className="projects-bulk__btn"
              aria-haspopup="menu"
              aria-expanded={menu?.kind === 'more'}
              disabled={busy}
              onClick={openMenu('more')}
            >
              <Icon name="more" size={16} />
              <span>{t('projectsBulk.more')}</span>
            </Button>
          ) : (
            <>
              <span className="projects-bulk__sep" aria-hidden="true" />
              {action('delete', 'trash', t('projectsBulk.delete'), deleting.length, remove, {
                danger: true,
              })}
              <IconButton
                icon="close"
                className="projects-bulk__close"
                label={t('projectsBulk.cancel')}
                disabled={busy}
                onClick={onExit}
              />
            </>
          )}
        </div>
      )}
      {/* A menu goes with the bar: no actions on an emptied selection or during a run. */}
      {n > 0 && !busy && moveMenu}
      {n > 0 && !busy && moreMenu}
      {toast && (
        <Toast
          text={toast.text}
          ok={toast.ok}
          warning={toast.retry ? 'danger' : undefined}
          error={!!toast.retry}
          showLabel={t('projectsPage.retry')}
          onShow={
            toast.retry
              ? () => {
                  const retry = toast.retry;
                  setToast(null);
                  retry?.();
                }
              : undefined
          }
          onUndo={
            toast.undo
              ? () => {
                  const undo = toast.undo;
                  setToast(null);
                  undo?.();
                }
              : undefined
          }
          onClose={closeToast}
        />
      )}
      {dialog?.kind === 'newGroup' && (
        <ProjectGroupDialog
          onClose={() => setDialog(null)}
          onCreated={(group) =>
            move(
              group.id,
              dialog.rows.map((r) => r.project),
            )
          }
        />
      )}
      {dialog?.kind === 'export' && (
        <BulkConfirmDialog
          title={t('projectsBulk.exportTitle', { count: frozen('export').length })}
          rows={dialog.rows}
          reaches={(p) => canBulk('export', p)}
          skipped={t('projectsBulk.skipped.export')}
          confirm={t('projectsBulk.exportConfirm', { count: frozen('export').length })}
          count={frozen('export').length}
          onClose={() => setDialog(null)}
          onConfirm={() => {
            const targets = frozen('export');
            setDialog(null);
            void run(
              targets,
              async (p) => {
                await api.post(`/projects/${p.id}/exports`, {});
                return undefined;
              },
              (count) => t('projectsBulk.exported', { count }),
            );
          }}
        >
          <p className="ink-muted">{t('transfer.exportLead')}</p>
          <p className="ink-muted">
            {t('projectsBulk.exportNote', { count: frozen('export').length })}
          </p>
        </BulkConfirmDialog>
      )}
      {dialog?.kind === 'delete' && (
        <BulkConfirmDialog
          title={t('projectsBulk.deleteTitle', { count: frozen('delete').length })}
          rows={dialog.rows}
          reaches={(p) => canBulk('delete', p)}
          skipped={t('projectsBulk.skipped.delete')}
          confirm={t('projectsBulk.deleteConfirm', { count: frozen('delete').length })}
          count={frozen('delete').length}
          typeCount
          danger
          onClose={() => setDialog(null)}
          onConfirm={() => {
            const targets = frozen('delete');
            setDialog(null);
            void run(targets, deleteOne, (count) => t('projectsBulk.deleted', { count }), {
              exit: true,
            });
          }}
        >
          <p>{t('projectsBulk.deleteBody', { count: frozen('delete').length })}</p>
        </BulkConfirmDialog>
      )}
      {dialog?.kind === 'deleteOne' && dialog.rows[0] && (
        <DeleteProjectDialog
          project={dialog.rows[0].project}
          onClose={() => setDialog(null)}
          onDeleted={() => {
            const id = dialog.rows[0]?.project.id;
            setDialog(null);
            if (id) onDeleted([id]);
            onExit();
          }}
        />
      )}
    </div>
  );
}

/**
 * Export… and Delete… of several projects: the ones it reaches, the skipped ones struck through
 * with why, and for deleting the number of projects typed before the button turns on.
 */
function BulkConfirmDialog({
  title,
  rows,
  reaches,
  skipped,
  confirm,
  count,
  typeCount,
  danger,
  children,
  onClose,
  onConfirm,
}: {
  title: string;
  rows: ProjectOverview[];
  reaches: (project: Project) => boolean;
  skipped: string;
  confirm: string;
  /** How many projects it reaches; with none there is nothing to confirm. */
  count: number;
  /** The number has to be typed before the button turns on (deleting). */
  typeCount?: boolean;
  danger?: boolean;
  children: ReactNode;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const [typed, setTyped] = useState('');
  const id = useId();
  const ok = count > 0 && (!typeCount || typed.trim() === String(count));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ok) onConfirm();
  };
  const sorted = [
    ...rows.filter((r) => reaches(r.project)),
    ...rows.filter((r) => !reaches(r.project)),
  ];
  return (
    <Dialog open title={title} onClose={onClose}>
      <form className="settings-form" onSubmit={submit}>
        {children}
        <ul className="projects-bulk__list" aria-label={t('nav.projects')}>
          {sorted.map((r) =>
            reaches(r.project) ? (
              <li key={r.project.id}>
                <span>{r.project.name}</span>
                <span className="ink-muted">
                  {r.boards && t('projectsPage.boards', { count: r.boards.length })}
                </span>
              </li>
            ) : (
              <li key={r.project.id} className="is-skipped">
                <s>{r.project.name}</s>
                <span className="ink-muted">{skipped}</span>
              </li>
            ),
          )}
        </ul>
        {typeCount && (
          <>
            <p className="projects-bulk__warning">
              <b>{t('projectDelete.irreversible')}</b>{' '}
              {t('projectsBulk.deleteAlternatives', { count })}
            </p>
            <div className="ink-field">
              <label className="ink-field__label" htmlFor={id}>
                <Trans
                  i18nKey="projectsBulk.typeCount"
                  values={{ number: count }}
                  components={{ b: <b /> }}
                />
              </label>
              <Input
                id={id}
                inputMode="numeric"
                placeholder={t('projectsBulk.typePlaceholder')}
                value={typed}
                autoComplete="off"
                autoFocus
                onChange={(e) => setTyped(e.target.value)}
              />
            </div>
          </>
        )}
        <DialogActions>
          <Button onClick={onClose}>{t('project.cancel')}</Button>
          <Button type="submit" variant={danger ? 'danger' : 'primary'} disabled={!ok}>
            {confirm}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
