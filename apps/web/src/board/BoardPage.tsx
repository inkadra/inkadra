import {
  listElements,
  placeProductionCard,
  type Rect,
  storyboardOf as sceneGroups,
} from '@inkadra/canvas-core';
import {
  atLeast,
  type Board,
  type BoardCount,
  type BoardDetail,
  type BoardOptionalView,
  defaultProjectIcon,
  moduleOf,
  type Project,
  type ProjectRole,
} from '@inkadra/shared';
import {
  Avatar,
  Button,
  Dialog,
  DialogActions,
  EmptyState,
  Icon,
  IconButton,
  ProjectGlyph,
  Tabs,
  Toast,
} from '@inkadra/ui';
import {
  Fragment,
  type MouseEvent,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { useRegisterActions } from '../commands/actions.ts';
import { setFeedbackConnection } from '../feedback/diagnostics.ts';
import { openFeedback, useFeedbackStatus } from '../feedback/state.ts';
import { api, RequestError } from '../lib/api.ts';
import { useHeaderContent } from '../lib/header.tsx';
import { lazyPart } from '../lib/lazy-part.tsx';
import { useMissingPart } from '../lib/missing-part.ts';
import { MODULE_GLYPHS, setModule, useModules } from '../lib/modules.ts';
import { Loading, PartBoundary, PartError } from '../lib/Part.tsx';
import { useIsPhone } from '../lib/phone.ts';
import { useRetryOnline } from '../lib/retry-online.ts';
import { useSession } from '../lib/session.tsx';
import { useProjects } from '../routes/AppLayout.tsx';
import { addBoard } from '../routes/add-storyboard.ts';
import { NotFound } from '../routes/NotFound.tsx';
import { ProjectAppearanceDialog } from '../routes/ProjectAppearance.tsx';
import { refreshProjects, renameProject } from '../routes/projects.ts';
import { BOARD_CARD_SIZE } from './BoardCardPreview.tsx';
import { useBoardPreview } from './board-previews.ts';
import {
  boardPath,
  canDeleteBoard,
  canRenameBoard,
  createBoard,
  descendantIds,
  fetchBoard,
  productionOf,
  refreshBoards,
  refreshSharedBoards,
  renameBoard,
  setBoardIcon,
  setBoardViews,
  useProjectBoards,
} from './boards.ts';
import { Canvas } from './Canvas.tsx';
import { CommentsButton, useCardLabel } from './CommentsPanel.tsx';
import { saveLastStoryboard } from './canvas-prefs.ts';
import { ContextMenu, type MenuItem } from './chrome.tsx';
import { type BoardConnection, useBoardConnection } from './connection.ts';
import { DeleteBoardDialog } from './DeleteBoardDialog.tsx';
import { DeniedState, GoneState } from './DeniedState.tsx';
import type { ExportWhat } from './export/engine.ts';
import type { ExportSource } from './export/settings.ts';
import { LostScenes } from './film/LostScenes.tsx';
import { useDaysPointingAt } from './film/production-days.ts';
import { dayElements, type ScheduleSources } from './film/schedule-sources.tsx';
import { createScreenplayStoryboard } from './film/screenplay/new-storyboard.ts';
import { applyImport, type ImportPlan } from './film/screenplay/plan.ts';
import { applyRevision, revisionCounts } from './film/screenplay/revision.ts';
import {
  type ImportTarget,
  type RevisionChoice,
  ScreenplayImportDialog,
} from './film/screenplay/ScreenplayImportDialog.tsx';
import { shootingZone } from './film/sun.ts';
import { HeaderPath, MorePeople } from './HeaderFolded.tsx';
import {
  boardPeople,
  EditingLine,
  editingPeople,
  SyncStatus,
  sameBoardPeople,
} from './header-status.tsx';
import { useLiveBoardCounts } from './live-board-counts.ts';
import {
  keptFileMaxSize,
  keptFileUpdate,
  type RestoreConflict,
  RestoreError,
} from './local-boards.ts';
import { RestoredToast } from './RestoredToast.tsx';
import { useRoleRecheck } from './role-recheck.ts';
import { isMac } from './shortcuts.ts';
import { LOCAL, REPAIR } from './store.ts';
import { useUnstoredNotice } from './UnstoredNotice.tsx';
import { type VersionPreview, VersionsDialog } from './VersionsDialog.tsx';
import { beginViewSwitch, slideTabPill, type ViewSwitchMotion } from './view-switch.ts';
import {
  type BoardView,
  boardViews,
  defaultView,
  headerViews,
  isBoardView,
  kindIcon,
  movedView,
  offeredViews,
  openView,
  viewHref,
  viewIcon,
  viewLabelKey,
  viewsOn,
} from './views.ts';
import './film/film.css';
import { CrewEditorContext } from './context.ts';
import { ModuleOff } from './ModuleOff.tsx';
import { NO_PEERS, type Peer, usePeerSource, usePeers } from './presence.ts';
import { missingOwnedBoard, projectLanding } from './project-landing.ts';
import { ShareDialog } from './ShareDialog.tsx';
import { useBoardReviews } from './use-board-reviews.ts';
import './board.css';
import { useSceneMoveBusy } from './film/data-moves.ts';

// The film views, the set plan and the export dialog (with pdf-lib) load when first shown,
// not with the board (#827). Each waits behind its own Suspense: the rest of the page stays.
const StoryboardView = lazyPart(async () => ({
  default: (await import('./film/StoryboardView.tsx')).StoryboardView,
}));
const ShotList = lazyPart(async () => ({
  default: (await import('./film/ShotList.tsx')).ShotList,
}));
const ClientReviewView = lazyPart(async () => ({
  default: (await import('./film/ClientReviewView.tsx')).ClientReviewView,
}));
const MoodboardView = lazyPart(async () => ({
  default: (await import('./film/MoodboardView.tsx')).MoodboardView,
}));
const ScheduleView = lazyPart(async () => ({
  default: (await import('./film/ScheduleView.tsx')).ScheduleView,
}));
const TroupeView = lazyPart(async () => ({
  default: (await import('./film/TroupeView.tsx')).TroupeView,
}));
const ScenePlan = lazyPart(async () => ({
  default: (await import('./plan/ScenePlan.tsx')).ScenePlan,
}));
const ExportDialog = lazyPart(async () => ({
  default: (await import('./export/ExportDialog.tsx')).ExportDialog,
}));

const canEdit = (role: ProjectRole | null | undefined) => role === 'owner' || role === 'editor';

export { type BoardView, VIEWS } from './views.ts';

/**
 * A board opens on the view of its kind; `?view=` picks another of its views (decision 0121).
 * An address that asks for a view the board does not have opens its first view.
 */
export function useBoardView(
  board: Pick<Board, 'kind' | 'views'> | undefined,
  counts: Parameters<typeof openView>[2],
): [BoardView, (v: BoardView, motion?: ViewSwitchMotion) => void] {
  const [params, setParams] = useSearchParams();
  const kind = board?.kind;
  const view: BoardView = openView(params.get('view'), board, counts) ?? defaultView(kind);
  const setView = useCallback(
    (v: BoardView, motion?: ViewSwitchMotion) =>
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          if (v === defaultView(kind)) next.delete('view');
          else next.set('view', v);
          return next;
        },
        { replace: true, ...motion },
      ),
    [kind, setParams],
  );
  return [view, setView];
}

/** /p/:projectId shows the root board, /p/:projectId/b/:boardId a nested one. */
export function BoardPage() {
  const { projectId, boardId: param } = useParams();
  const { user } = useSession();
  const { projects, shared } = useProjects();
  const project = projects?.find((p) => p.id === projectId);
  // A project deleted while its root board is open leaves the list: the board stays, to say so
  // (#951). Only while the address stays the project's.
  const openRoot = useRef<{ projectId: string; boardId: string } | null>(null);
  if (project && !param) openRoot.current = { projectId: project.id, boardId: project.rootBoardId };
  const root = openRoot.current;
  const goneRoot =
    !project && !param && root && root.projectId === projectId ? root.boardId : undefined;
  if (!projectId || (!param && !projects)) return null;
  const landing = param || goneRoot ? null : projectLanding(projectId, projects, shared);
  if (landing?.kind === 'loading') return null;
  if (landing?.kind === 'notFound') return <NotFound />;
  if (landing?.kind === 'shared')
    return <Navigate to={boardPath(projectId, landing.boardId)} replace />;
  const boardId = param ?? project?.rootBoardId ?? goneRoot;
  if (!boardId) return null;
  // People with access to some boards only are not project members: their breadcrumb starts at
  // the top board shared with them.
  return (
    <BoardScreen
      // Another tab may sign in as someone else: nothing on screen is theirs.
      key={`${user?.id}:${boardId}`}
      projectId={projectId}
      projectName={project?.name ?? ''}
      projectIcon={project?.icon}
      rootBoardId={project?.rootBoardId}
      projectRole={project?.myRole ?? null}
      projectTimeZone={project?.timeZone}
      boardId={boardId}
    />
  );
}

function CurrentCrumb({
  title,
  ariaLabel,
  maxLength,
  canRename,
  editing,
  setEditing,
  onRename,
}: {
  title: string;
  ariaLabel?: string;
  maxLength: number;
  canRename: boolean;
  editing: boolean;
  setEditing: (editing: boolean) => void;
  onRename: (title: string) => void;
}) {
  const { t } = useTranslation();
  const cancelledRef = useRef(false);
  const isPhone = useIsPhone();

  // On a phone the name is only read (a tap there opens the views): ⋯ → Rename opens the field.
  if (!canRename || (isPhone && !editing)) {
    return (
      <span className="crumb crumb--current" aria-current="page" title={title}>
        {title}
      </span>
    );
  }

  if (editing) {
    return (
      <input
        className="crumb crumb--current crumb__input"
        defaultValue={title}
        maxLength={maxLength}
        // biome-ignore lint/a11y/noAutofocus: opened explicitly by user click to rename
        autoFocus
        onFocus={(e) => {
          cancelledRef.current = false;
          e.currentTarget.select();
        }}
        onBlur={(e) => {
          const cancelled = cancelledRef.current;
          cancelledRef.current = false;
          setEditing(false);
          if (cancelled) return;
          const value = e.target.value.trim();
          if (value && value !== title) {
            onRename(value);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            cancelledRef.current = true;
            setEditing(false);
            return;
          }
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
        aria-label={ariaLabel ?? t('board.board.title')}
      />
    );
  }

  return (
    <button
      type="button"
      className="crumb crumb--current crumb--editable"
      aria-current="page"
      title={title}
      onClick={() => setEditing(true)}
    >
      {title}
    </button>
  );
}

/** A dialog whose chunk did not load: Retry asks again, Close leaves the board underneath intact. */
function DialogMissing({
  title,
  onRetry,
  onClose,
}: {
  title: string;
  onRetry: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [failure] = useState(() => ({}));
  const why = useMissingPart(failure, onRetry);
  return (
    <Dialog open title={title} onClose={onClose}>
      {why ? <PartError why={why} onRetry={onRetry} /> : <Loading />}
      <DialogActions>
        <Button onClick={onClose}>{t('export.close')}</Button>
      </DialogActions>
    </Dialog>
  );
}

/**
 * "Views of this board" in the ⋯ menu (decision 0121): the view of its kind, ticked and fixed,
 * then the views it may turn on, ticked when on. A view of a module that is off is offered only
 * while it is on, so it can be turned off.
 */
function viewItems(
  board: Pick<Board, 'kind' | 'views'>,
  counts: BoardCount | undefined,
  toggle: (view: BoardOptionalView) => void,
  t: (key: string) => string,
  off: readonly string[],
): MenuItem[] {
  const on = viewsOn(board, counts);
  const optional = offeredViews(board, counts, off);
  return [
    { heading: t('board.views.title') },
    ...boardViews({ kind: board.kind, views: [] }, counts).map(
      (v): MenuItem => ({
        label: t(`film.views.${v}`),
        icon: viewIcon(v),
        kind: v,
        checked: true,
        toggle: true,
        disabled: true,
        hint: t('board.views.always'),
      }),
    ),
    ...optional.map(
      (v): MenuItem => ({
        label: t(`film.views.${v}`),
        icon: viewIcon(v),
        kind: v,
        checked: on.includes(v),
        toggle: true,
        action: () => toggle(v),
      }),
    ),
    ...(optional.length === 0 ? [{ label: t('board.views.none'), disabled: true }] : []),
    { note: t('board.views.note') },
    { divider: true },
  ];
}

/** The bar of a board's views in the header. */
function ViewTabs({
  id,
  kind,
  tabs,
  view,
  onChoose,
}: {
  /** Names the tabs `${id}-${view}` and the view they control `${id}-panel`. */
  id: string;
  kind: Board['kind'] | undefined;
  tabs: BoardView[];
  view: BoardView;
  onChoose: (view: BoardView) => void;
}) {
  const { t } = useTranslation();
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => slideTabPill(list.current, view), [view]);
  return (
    <Tabs
      id={id}
      listRef={list}
      variant="segmented"
      className="view-tabs"
      data-tour="views"
      label={t('film.views.label')}
      value={view}
      onChange={onChoose}
      items={tabs.map((v) => ({
        id: v,
        label: t(viewLabelKey(v, kind)),
        icon: <Icon name={viewIcon(v)} contentKind={v} size={14} />,
        props: {
          // On narrow desktops only the open tab keeps its name: the rest say it on hover.
          'aria-label': t(viewLabelKey(v, kind)),
          'data-ink-tooltip': t(viewLabelKey(v, kind)),
          // Focus on press would scroll a tab cut off by the strip out from under the
          // pointer: the release lands on its neighbour and the click is lost.
          onMouseDown: (e) => e.preventDefault(),
          onClick: (e) => e.currentTarget.focus({ preventScroll: true }),
        },
      }))}
    />
  );
}

function BoardScreen({
  projectId,
  projectName,
  projectIcon,
  rootBoardId,
  projectRole,
  projectTimeZone,
  boardId,
}: {
  projectId: string;
  projectName: string;
  projectIcon?: Project['icon'] | undefined;
  rootBoardId: string | undefined;
  projectRole: ProjectRole | null;
  /** The clock of the shooting times (decision 0061), for sunrise and sunset. */
  projectTimeZone?: string | undefined;
  boardId: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { user } = useSession();
  // The counts the sidebar reads, so the header never disagrees with it on a board's views.
  const { boardCounts, projects } = useProjects();
  // The project's dates for the schedule. The page waits for the list; a grant on one board has
  // no project in it, so its dates are unavailable rather than loading forever.
  const listed = projects?.find((p) => p.id === projectId);
  const datesStatus = !projects ? 'loading' : listed ? 'ready' : 'unavailable';
  const { items: boards, error: boardsError } = useProjectBoards(projectId);
  const conn = useBoardConnection(boardId);
  useEffect(() => {
    if (!conn) return;
    return setFeedbackConnection(() => ({
      sync: `${conn.status} · pending changes: ${conn.saves.get().pending}`,
      flags: `readOnly: ${conn.readOnly} · schemaTooNew: ${!!conn.schemaTooNew}`,
    }));
  }, [conn]);
  useLiveBoardCounts(conn, boardId);
  const [detail, setDetail] = useState<BoardDetail | null>(null);
  // The list follows a change of views at once; the detail stands in for a board not in it.
  const board = boards?.find((b) => b.id === boardId) ?? detail ?? undefined;
  const kind = board?.kind;
  const { off: modulesOff, isOn } = useModules();
  /** The module of this board's kind, when this person turned it off (decision 0121). */
  const offModule = kind ? moduleOf('kinds', kind) : null;
  const kindOff = offModule && !isOn(offModule) ? offModule : null;
  const counts = boardCounts.get(boardId);
  // The project's Production board (decision 0123), when the person can see it.
  const production = productionOf(boards);
  const [view, setView] = useBoardView(board, counts);
  /** The same for the open view: the Moodboard of an ordinary board belongs to its module. */
  const moduleOff = kindOff ?? (view === 'moodboard' && !isOn('moodboard') ? 'moodboard' : null);
  // A storyboard's Schedule and Troupe are the Production board's now: old links follow them.
  const [params, setParams] = useSearchParams();
  const planParam = params.get('plan');
  const [scenePlanOpened, setScenePlanOpened] = useState(planParam !== null);
  // setParams runs inside React.startTransition, so planParam stays non-null on the urgent render
  // after closing DialogMissing; remember the dismissed param until the URL update commits.
  const [dismissedPlan, setDismissedPlan] = useState<string | null>(null);
  if (planParam === null && dismissedPlan !== null) setDismissedPlan(null);
  if (planParam !== null && planParam !== dismissedPlan && !scenePlanOpened)
    setScenePlanOpened(true);
  const closeScenePlanMissing = useCallback(() => {
    setDismissedPlan(planParam);
    setScenePlanOpened(false);
    setParams(
      (p) => {
        if (!p.has('plan')) return p;
        const next = new URLSearchParams(p);
        next.delete('plan');
        return next;
      },
      { replace: true },
    );
  }, [planParam, setParams]);
  const moved = movedView(params.get('view'), board, !!production);
  useEffect(() => {
    if (moved && production)
      navigate(viewHref(projectId, production, moved, rootBoardId), { replace: true });
  }, [moved, production, projectId, rootBoardId, navigate]);
  const [openedFilmViews, setOpenedFilmViews] = useState({ schedule: false, troupe: false });
  // On the Production board the calendar stays open behind Troupe too: its Export reads the
  // storyboards the calendar opened (decision 0123). A ref, read when the export runs: the
  // calendar reports them on every edit of any storyboard, and the page must not re-render.
  const scheduleSources = useRef<ScheduleSources | null>(null);
  const setScheduleSources = useCallback((sources: ScheduleSources) => {
    scheduleSources.current = sources;
  }, []);
  // A storyboard's ⋯ menu leads to the Production board that plans it.
  const pointing = useDaysPointingAt(boardId, kind === 'storyboard' ? production?.id : undefined);
  // Without a live one, a member of a project that has days or a crew, which its card counts
  // then (decision 0123), is told where they are: the move switched off, a project it skipped,
  // or the board in the trash, which comes back with its days. Editors can add it; the entry
  // shows with the Production module off too, since it leads to data that exists (0121).
  const mayMissProduction =
    kind === 'storyboard' && !!boards && !production && !!rootBoardId && !!projectRole;
  const waiting = useBoardPreview(mayMissProduction ? boardId : null, 'production');
  const waitingPreview = waiting && 'preview' in waiting ? waiting.preview : undefined;
  const productionMissing =
    mayMissProduction && (waitingPreview?.dayCount ?? 0) + (waitingPreview?.crewCount ?? 0) > 0;
  const addsProduction = productionMissing && !!projectRole && atLeast(projectRole, 'editor');
  useEffect(() => {
    if (view === 'schedule' || view === 'troupe')
      setOpenedFilmViews((opened) => (opened[view] ? opened : { ...opened, [view]: true }));
  }, [view]);
  const [sharing, setSharing] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [headerMenu, setHeaderMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [iconBoard, setIconBoard] = useState<Board | null>(null);
  const [deletingBoard, setDeletingBoard] = useState(false);
  const reportingOn = !!useFeedbackStatus()?.enabled;
  const isPhone = useIsPhone();
  const tabsId = useId();
  const liveSelection = useRef<ReadonlySet<string>>(new Set());
  const [exporting, setExporting] = useState<{
    source: ExportSource;
    what?: ExportWhat;
    imageEntry?: boolean;
    pdfEntry?: boolean;
    selection: ReadonlySet<string>;
    visible: Rect | null;
  } | null>(null);
  const visibleRef = useRef<(() => Rect | null) | null>(null);
  // Selection and visible area are read when the dialog opens, not followed afterwards.
  const openExport = useCallback((source: ExportSource, what?: ExportWhat, pdfEntry?: boolean) => {
    const content = what ?? (source === 'production' ? 'callsheets' : undefined);
    setExporting({
      source,
      ...(content ? { what: content } : {}),
      ...(pdfEntry ? { pdfEntry } : {}),
      selection: liveSelection.current,
      visible: visibleRef.current?.() ?? null,
    });
  }, []);
  const exportSelection = useCallback(() => {
    setExporting({
      source: 'canvas',
      what: 'selection',
      imageEntry: true,
      selection: liveSelection.current,
      visible: visibleRef.current?.() ?? null,
    });
  }, []);
  // The Storyboard has no selection of its own: its menu names the frame.
  const exportFrame = useCallback((id: string) => {
    setExporting({
      source: 'storyboard',
      what: 'selection',
      imageEntry: true,
      selection: new Set([id]),
      visible: null,
    });
  }, []);
  const exportStoryboard = useCallback(
    () => openExport('storyboard', undefined, true),
    [openExport],
  );
  const exportShotList = useCallback(() => openExport('shotlist', undefined, true), [openExport]);
  const [importingScript, setImportingScript] = useState(false);
  const openScriptImport = useCallback(() => setImportingScript(true), []);
  const [scriptToast, setScriptToast] = useState<string | null>(null);
  const closeScriptToast = useCallback(() => setScriptToast(null), []);
  // Edits set aside, back into the board (#898): from this device or from a downloaded file.
  const [restoring, setRestoring] = useState(false);
  const toastId = useRef(0);
  const [restoreToast, setRestoreToast] = useState<{
    id: number;
    text: string;
    ok: boolean;
    error?: boolean;
  } | null>(null);
  const showToast = useCallback(
    (text: string, ok: boolean, error?: boolean) =>
      setRestoreToast({ id: ++toastId.current, text, ok, ...(error ? { error: true } : {}) }),
    [],
  );
  const showErrorToast = useCallback((text: string) => showToast(text, false, true), [showToast]);
  // Merging would lose some of them or overwrite newer edits: nothing merged, the person picks.
  const [conflict, setConflict] = useState<{
    found: RestoreConflict;
    /** Copies the cards they change as new ones. */
    asNew: () => Promise<void>;
    /** From a file: nothing kept on the device to download or discard. */
    fromFile: boolean;
  } | null>(null);
  const restoreKept = useCallback(
    (
      run: () => Promise<void>,
      onConflict?: { asNew: (cards: string[]) => () => Promise<void>; fromFile: boolean },
      done?: string,
    ) => {
      setRestoring(true);
      run()
        .then(
          () => {
            setConflict(null);
            showToast(done ?? t('board.contextual.keptRestored'), true);
          },
          (err) => {
            const reason = err instanceof RestoreError ? err.reason : 'refused';
            if (err instanceof RestoreError && err.conflict && onConflict) {
              const found = err.conflict;
              setConflict({
                found,
                asNew: onConflict.asNew(found.cards),
                fromFile: onConflict.fromFile,
              });
              return;
            }
            const text = {
              refused: t('board.contextual.keptRestoreRefused'),
              notWritable: t('board.contextual.keptRestoreNotWritable'),
              tooNew: t('board.contextual.keptRestoreTooNew'),
              invalid: t('board.contextual.keptRestoreInvalid'),
              otherBoard: t('board.contextual.keptRestoreOtherBoard'),
              tooBig: t('board.contextual.keptRestoreTooBig'),
              conflict: t('board.contextual.keptRestoreRefused'),
            }[reason];
            showToast(text, false);
          },
        )
        .finally(() => setRestoring(false));
    },
    [t, showToast],
  );
  const kept = conn?.kept;
  const downloadChanges = useCallback(() => {
    void kept?.download().then(
      (restorable) =>
        showToast(
          t(
            restorable
              ? 'board.contextual.keptDownloaded'
              : 'board.contextual.keptDownloadedReadOnly',
          ),
          restorable,
        ),
      () => showErrorToast(t('board.contextual.keptDownloadFailed')),
    );
  }, [kept, t, showToast, showErrorToast]);
  const merge = conn?.merge;
  // A picker made when asked: no file input stays on the page beside the board's own.
  const restoreFromFile = useCallback(() => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      let update: Uint8Array | undefined;
      restoreKept(
        async () => {
          if (!merge) throw new RestoreError('notWritable');
          // Refused before it is read: a file far larger than a board can be.
          if (file.size > keptFileMaxSize()) throw new RestoreError('tooBig');
          update = keptFileUpdate(await file.text(), boardId);
          await merge(update);
        },
        {
          asNew: (cards) => async () => {
            if (!merge || !update) throw new RestoreError('notWritable');
            await merge(update, cards);
          },
          fromFile: true,
        },
      );
    };
    input.click();
  }, [merge, boardId, restoreKept]);
  const [preview, setPreview] = useState<VersionPreview | null>(null);
  const rememberSelection = useCallback((ids: ReadonlySet<string>) => {
    liveSelection.current = ids;
  }, []);
  const previewStore = preview?.store;
  useEffect(
    () => () => {
      previewStore?.destroy();
      previewStore?.doc.destroy();
    },
    [previewStore],
  );
  const mayEdit = !!conn && !conn.readOnly && !conn.gone && canEdit(detail?.myRole ?? projectRole);
  // A board of a module that is off reads as it does for a viewer, until it is on (0121).
  const editable = mayEdit && !kindOff;
  // A view that becomes read-only starts again, so no selection, menu or field opened before still
  // writes. Schedule and Crew stay, for their unsaved drafts, and close theirs themselves; Client
  // review stays too: it holds only comments and reviews, which are still allowed.
  const locked = !editable || !!moduleOff;
  const [lock, setLock] = useState({ locked, count: 0 });
  if (lock.locked !== locked) setLock({ locked, count: lock.count + (locked ? 1 : 0) });
  const viewKey = preview?.version.id ?? `live-${lock.count}`;
  // The Production board's document holds nothing: no versions to offer (decision 0123).
  const versionable = editable && kind !== 'production';
  // Every view is one of the open board's: choosing one changes the address of this board only.
  const chooseView = useCallback(
    (next: BoardView) => setView(next, beginViewSwitch(view, next)),
    [setView, view],
  );

  /** Opens the storyboard and starts its presentation, which StoryboardView reads from the URL. */
  const startPresentation = useCallback(() => {
    const href = viewHref(projectId, { id: boardId, kind }, 'storyboard', rootBoardId);
    navigate(
      `${href}${href.includes('?') ? '&' : '?'}present=1`,
      beginViewSwitch(view, 'storyboard'),
    );
  }, [boardId, kind, rootBoardId, navigate, projectId, view]);

  // The counts change with every edit: the tabs depend on what they decide, so the palette's
  // actions below are not registered again each time.
  const tabKey = headerViews(board, counts, view).join();
  const tabs = useMemo(() => (tabKey ? (tabKey.split(',') as BoardView[]) : []), [tabKey]);
  // Optional views on and off, for the ⋯ menu; editors only (decision 0121).
  const viewsKey = board ? viewsOn(board, counts).join() : '';
  const toggleView = useCallback(
    (v: BoardOptionalView) => {
      if (!board) return;
      const on = viewsKey ? (viewsKey.split(',') as BoardOptionalView[]) : [];
      const next = on.includes(v) ? on.filter((x) => x !== v) : [...on, v];
      void setBoardViews(projectId, boardId, next)
        .then((b) => setDetail((prev) => (prev && prev.id === b.id ? { ...prev, ...b } : prev)))
        .catch(() => showErrorToast(t('projectsPage.saveError')));
    },
    [board, viewsKey, projectId, boardId, showErrorToast, t],
  );
  // On a storyboard, the cards other than its scenes and frames: its old canvas shows them.
  const outside = kind === 'storyboard' ? (counts?.looseCount ?? 0) : 0;
  const openOutside = useCallback(
    () => setView('canvas', beginViewSwitch(view, 'canvas')),
    [setView, view],
  );
  // The Move dialog chooses the storyboard opened last first (decision 0140).
  useEffect(() => {
    if (kind === 'storyboard' && user) saveLastStoryboard(user.id, projectId, boardId);
  }, [kind, user, projectId, boardId]);
  /** Scenes of this board that could move to a storyboard, as the canvas counts them. */
  const [looseScenes, setLooseScenes] = useState(0);
  /** Scenes an update from an unnumbered script took off this board (decision 0153). */
  const [lostCount, setLostCount] = useState(0);
  const [recovering, setRecovering] = useState(false);
  const closeRecovering = useCallback(() => setRecovering(false), []);
  // One scene move at a time on the board, also while the canvas is not shown (0141).
  const sceneMoveBusy = useSceneMoveBusy(boardId);
  const moveScenesItem = useCallback(() => {
    if (view !== 'canvas') setView('canvas', beginViewSwitch(view, 'canvas'));
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        next.set('moveScenes', '1');
        return next;
      },
      { replace: true },
    );
  }, [view, setView, setParams]);
  // Send to storyboard asks which one when the project has several (decision 0121).
  const storyboards = useMemo(
    () => (boards ?? []).filter((b) => b.kind === 'storyboard' && b.id !== boardId),
    [boards, boardId],
  );
  const newStoryboard = useCallback(
    async () =>
      (
        await createBoard(
          projectId,
          rootBoardId ?? boardId,
          t('film.views.storyboard'),
          'storyboard',
        )
      ).id,
    [projectId, rootBoardId, boardId, t],
  );

  // The palette offers a view only when the header shows its tab.
  useRegisterActions(
    conn?.status !== 'synced'
      ? []
      : [
          ...(tabs.length > 1 ? tabs : []).map((target) => ({
            id: `view-${target}`,
            label: t(viewLabelKey(target, kind)),
            group: 'board' as const,
            icon: viewIcon(target),
            run: () => chooseView(target),
          })),
          ...(versionable
            ? [
                {
                  id: 'versions',
                  label: t('versions.title'),
                  group: 'board' as const,
                  icon: 'clock' as const,
                  run: () => setVersionsOpen(true),
                },
              ]
            : []),
          ...(detail
            ? [
                {
                  id: 'share',
                  label: t('share.open'),
                  group: 'board' as const,
                  icon: 'people' as const,
                  run: () => setSharing(true),
                },
              ]
            : []),
        ],
  );
  useEffect(() => {
    if (!editable) {
      setVersionsOpen(false);
      setPreview(null);
    }
  }, [editable]);
  const headerMenuAnchor = useRef<HTMLDivElement>(null);
  // An outside click leaves focus where the person clicked; Escape and a chosen item return it.
  const closeHeaderMenu = useCallback((reason: 'escape' | 'outside' | 'item') => {
    setHeaderMenu(false);
    if (reason !== 'outside') document.getElementById('board-header-menu')?.focus();
  }, []);
  const showPreview = useCallback((value: VersionPreview | null) => {
    setPreview(value);
    if (!value) requestAnimationFrame(() => document.getElementById('board-header-menu')?.focus());
  }, []);
  const clearUndo = useCallback(() => conn?.store.undo.clear(), [conn]);
  const handleRenameCurrentBoard = useCallback(
    (newTitle: string) => {
      if (boardId === rootBoardId) {
        void renameProject(projectId, newTitle)
          .then((p) => {
            setDetail((prev) =>
              prev && prev.id === rootBoardId ? { ...prev, title: p.name } : prev,
            );
          })
          .catch(() => showErrorToast(t('projectsPage.saveError')));
      } else {
        void renameBoard(projectId, boardId, newTitle)
          .then((b) => {
            setDetail((prev) => (prev && prev.id === b.id ? { ...prev, title: b.title } : prev));
          })
          .catch(() => showErrorToast(t('projectsPage.saveError')));
      }
    },
    [projectId, boardId, rootBoardId, showErrorToast, t],
  );

  // Read again when the server changes our access, so the role shown and checked is current.
  const { key: roleCheck, failed: roleCheckFailed } = useRoleRecheck(
    conn,
    detail ? canEdit(detail.myRole) : null,
  );
  // Opened without a network: Share and the role come back with it. The browser can say online
  // before the server answers, so a failed read (not a refusal) is tried again once synced.
  const [unread, setUnread] = useState(false);
  const online = useRetryOnline(!detail, !detail && unread && conn?.status === 'synced');
  useEffect(() => {
    let alive = true;
    void roleCheck;
    void online;
    fetchBoard(boardId)
      .then((d) => {
        if (!alive) return;
        setDetail(d);
        setUnread(false);
      })
      .catch((err) => {
        if (!alive) return;
        // A refusal means the board is no longer ours to read; anything else (offline, a 503)
        // keeps the role last read, so a mismatch with the connection stays visible and is read
        // again.
        const refused = err instanceof RequestError && err.status >= 400 && err.status < 500;
        setDetail((prev) => (!refused && prev?.id === boardId ? prev : null));
        setUnread(!refused);
        if (!refused) roleCheckFailed();
      });
    return () => {
      alive = false;
    };
  }, [boardId, roleCheck, roleCheckFailed, online]);

  // The card of a sub-board opens the view it shows (decision 0121); the board page falls back
  // to the board's first view when that one is off.
  const openBoard = useCallback(
    (id: string, view?: string, el?: string) => {
      const target = boards?.find((b) => b.id === id);
      const href =
        target && view && isBoardView(view)
          ? viewHref(projectId, target, view, rootBoardId)
          : boardPath(projectId, id, rootBoardId);
      // At a card of it: "Go to the card" reads `el` (decision 0121).
      navigate(el ? `${href}${href.includes('?') ? '&' : '?'}el=${encodeURIComponent(el)}` : href);
    },
    [navigate, projectId, rootBoardId, boards],
  );
  // The card of a Production board made under the root without one (the move of an existing
  // project, the project ⋯ menu): placed once by the first editor who opens the root board
  // (decision 0123, answer 2). Not the person's edit, so no step of their undo (REPAIR): an
  // undo would remove the card while the mark stays, and it would never come back.
  const placeCard =
    conn?.status === 'synced' &&
    editable &&
    !preview &&
    boardId === rootBoardId &&
    production?.parentBoardId === rootBoardId
      ? production.id
      : null;
  useEffect(() => {
    if (!conn || !placeCard) return;
    placeProductionCard(conn.store.doc, placeCard, BOARD_CARD_SIZE, {
      userId: user?.id ?? null,
      origin: REPAIR,
    });
  }, [conn, placeCard, user]);
  useBoardReviews(boardId, conn, detail?.myRole ?? projectRole, {
    preview: !!preview,
    canvas: view === 'canvas',
  });

  const crumbs = useMemo(
    () => breadcrumb(boardId, rootBoardId, projectName, detail, boards),
    [boardId, rootBoardId, projectName, detail, boards],
  );
  const crumbTitles = useMemo(() => crumbs.map((c) => c.title), [crumbs]);
  // The storyboard as it is when the import opens: an update from a revision matches against it.
  const scriptStoryboard = useMemo(
    () => ({
      title: crumbs.at(-1)?.title ?? detail?.title ?? '',
      groups: importingScript && conn ? sceneGroups(listElements(conn.store.doc)) : [],
    }),
    [importingScript, conn, crumbs, detail],
  );

  /** Appends to this storyboard as one undo step, or makes a new one beside it and opens it. */
  const importScript = useCallback(
    async (plan: ImportPlan, target: ImportTarget, revision?: RevisionChoice) => {
      if (!conn || !user) return;
      if (target === 'revise' && revision) {
        // The version comes first: without it the update does not happen (decision 0082).
        if (revision.version)
          await api.post(`/boards/${boardId}/versions`, { name: revision.version });
        const scenes = sceneGroups(listElements(conn.store.doc)).flatMap((g) =>
          g.scene ? [g.scene] : [],
        );
        conn.store.undo.stopCapturing();
        applyRevision(conn.store.doc, revision.rows, plan.scenes, scenes, revision.options, {
          userId: user.id,
          origin: LOCAL,
        });
        conn.store.undo.stopCapturing();
        const n = revisionCounts(revision.rows, plan.scenes, revision.options);
        setScriptToast(
          t('screenplay.revision.done', {
            updated: t('screenplay.revision.updated', { count: n.updated }),
            added: t('screenplay.revision.added', { count: n.added }),
            omitted: t('screenplay.revision.omitted', { count: n.omitted }),
          }),
        );
        return;
      }
      if (target === 'append') {
        conn.store.undo.stopCapturing();
        applyImport(conn.store.doc, plan, { userId: user.id, origin: LOCAL });
        conn.store.undo.stopCapturing();
        setScriptToast(
          t('screenplay.imported', {
            scenes: t('screenplay.scenes', { count: plan.scenes.length }),
            frames: t('screenplay.framesCount', { count: plan.frameCount }),
          }),
        );
        return;
      }
      const board = await createScreenplayStoryboard(
        projectId,
        detail?.parentBoardId ?? rootBoardId ?? boardId,
        plan,
        t('screenplay.untitled'),
        user.id,
      );
      void openBoard(board.id);
    },
    [conn, user, projectId, detail, rootBoardId, boardId, t, openBoard],
  );

  const selfId = user?.id ?? null;
  const canRenameCurrent = editable && (boardId !== rootBoardId || canEdit(projectRole));
  // The root board's icon is the project's, which the sidebar changes.
  const currentBoard = boards?.find((b) => b.id === boardId);
  const iconTarget =
    editable && boardId !== rootBoardId && canRenameBoard(currentBoard) ? currentBoard : undefined;
  const deleteTarget =
    editable && boardId !== rootBoardId && canDeleteBoard(currentBoard) ? currentBoard : undefined;
  const canPresent = tabs.includes('storyboard');
  const importable = kind === 'storyboard' && editable && !preview;

  const missing =
    conn?.status === 'denied' &&
    !conn.gone &&
    missingOwnedBoard(projectRole, boards, boardsError, boardId);
  const gone = conn?.gone ?? null;
  // The board went while open (#951): the sidebar reads the projects and boards again.
  useEffect(() => {
    if (!gone) return;
    void refreshProjects().catch(() => {});
    void refreshBoards(projectId);
    refreshSharedBoards();
  }, [gone, projectId]);
  const productionLink = kind === 'storyboard' && !!production && (pointing ?? 0) > 0;
  const addProduction = useCallback(() => {
    if (!rootBoardId) return;
    void addBoard({ id: projectId, rootBoardId }, 'production', t).then(
      (to) => navigate(to),
      () => setScriptToast(t('board.errors.boardCreate')),
    );
  }, [projectId, rootBoardId, t, navigate]);
  const header = useMemo(() => {
    const ancestors = crumbs.slice(0, -1);
    const current = crumbs.at(-1);
    return {
      start: (
        <>
          <HeaderPath
            ancestors={ancestors.map((c) => ({
              label: c.title,
              icon: c.id === rootBoardId ? 'film' : 'board',
              action: () => openBoard(c.id),
            }))}
            above={
              <>
                {/* The project's glyph before its name; phones show the last crumb only. */}
                {projectIcon && crumbs[0]?.id === rootBoardId && <ProjectGlyph {...projectIcon} />}
                {ancestors.map((c) => (
                  <Fragment key={c.id}>
                    <a
                      className="crumb"
                      href={boardPath(projectId, c.id, rootBoardId)}
                      onClick={(e: MouseEvent) => {
                        e.preventDefault();
                        openBoard(c.id);
                      }}
                    >
                      {c.title}
                    </a>
                    <span className="crumb__sep" aria-hidden="true">
                      /
                    </span>
                  </Fragment>
                ))}
              </>
            }
          >
            {/* A sub-board shows its kind before its name, with the icon of the sidebar. */}
            {current && current.id !== rootBoardId && kind && (
              <Icon name={kindIcon(kind)} contentKind={kind} size={14} />
            )}
            {current && (
              <CurrentCrumb
                title={current.title}
                ariaLabel={current.id === rootBoardId ? t('project.name') : t('board.board.title')}
                // The limits of UpdateProject.name and UpdateBoard.title.
                maxLength={current.id === rootBoardId ? 120 : 200}
                canRename={canRenameCurrent}
                editing={renaming}
                setEditing={setRenaming}
                onRename={handleRenameCurrentBoard}
              />
            )}
          </HeaderPath>
          {!gone && tabs.length > 1 && (
            <ViewTabs id={tabsId} kind={kind} tabs={tabs} view={view} onChoose={chooseView} />
          )}
          {!gone && (mayEdit || outside > 0 || productionLink || productionMissing) && (
            <div
              className="board-header-menu"
              ref={headerMenuAnchor}
              // Readers have no "Report a problem" in the menu: theirs stays in the header.
              data-reports={mayEdit || undefined}
            >
              <IconButton
                id="board-header-menu"
                data-tour="board-menu"
                icon="more"
                label={t('versions.boardMenu')}
                aria-haspopup="menu"
                aria-expanded={headerMenu}
                onClick={() => setHeaderMenu((v) => !v)}
              />
              {headerMenu && (
                <ContextMenu
                  label={t('versions.boardMenu')}
                  onClose={closeHeaderMenu}
                  anchor={headerMenuAnchor}
                  items={[
                    ...(editable && board
                      ? viewItems(board, counts, toggleView, t, modulesOff)
                      : []),
                    // "Shooting days: 3 · Open Production" (decision 0123).
                    ...(productionLink && production
                      ? [
                          {
                            label: t('production.storyboardLink', { count: pointing ?? 0 }),
                            icon: 'film' as const,
                            kind: 'production' as const,
                            action: () =>
                              navigate(viewHref(projectId, production, 'schedule', rootBoardId)),
                          },
                          { divider: true as const },
                        ]
                      : []),
                    // Days or a crew but no live Production board: where they are now.
                    ...(productionMissing
                      ? [
                          addsProduction && mayEdit
                            ? {
                                label: t('production.storyboardMissing'),
                                icon: 'film' as const,
                                kind: 'production' as const,
                                action: () => {
                                  if (!isOn('production')) void setModule('production', true);
                                  addProduction();
                                },
                              }
                            : {
                                label: t('production.storyboardWaiting'),
                                icon: 'film' as const,
                                kind: 'production' as const,
                                disabled: true,
                              },
                          { divider: true as const },
                        ]
                      : []),
                    // Scenes to bring back (decision 0153), after the notice.
                    ...(editable && lostCount > 0
                      ? [
                          {
                            label: t('lostScenes.menu', { count: lostCount }),
                            icon: 'undo' as const,
                            action: () => setRecovering(true),
                          },
                          { divider: true as const },
                        ]
                      : []),
                    // Scenes outside a storyboard (decision 0140), after the notice.
                    ...(editable && looseScenes > 0
                      ? [
                          {
                            label: t('scenesMove.menu', { count: looseScenes }),
                            icon: 'storyboard' as const,
                            kind: 'storyboard' as const,
                            action: moveScenesItem,
                            // One move at a time (decision 0141).
                            disabled: sceneMoveBusy,
                          },
                          { divider: true as const },
                        ]
                      : []),
                    ...(outside > 0
                      ? [
                          {
                            label: t('board.outside.menu', { count: outside }),
                            icon: 'board' as const,
                            checked: view === 'canvas' ? true : undefined,
                            action: openOutside,
                          },
                          ...(mayEdit ? [{ divider: true as const }] : []),
                        ]
                      : []),
                    // Readers get only the way to the cards outside the storyboard.
                    ...(mayEdit
                      ? ([
                          ...(canRenameCurrent
                            ? [
                                {
                                  label: t('board.menu.rename'),
                                  icon: 'pen' as const,
                                  action: () => setRenaming(true),
                                },
                              ]
                            : []),
                          ...(iconTarget
                            ? [
                                {
                                  label: t('board.menu.boardIcon'),
                                  icon: 'iconLibrary' as const,
                                  action: () => setIconBoard(iconTarget),
                                },
                              ]
                            : []),
                          ...(canRenameCurrent || iconTarget ? [{ divider: true as const }] : []),
                          ...(importable
                            ? [
                                {
                                  label: t('screenplay.open'),
                                  icon: 'upload' as const,
                                  action: openScriptImport,
                                },
                              ]
                            : []),
                          {
                            label: t(
                              kind === 'production'
                                ? 'export.whatCallsheets'
                                : 'board.export.action',
                            ),
                            icon: 'download' as const,
                            action: () => openExport(exportSourceOf(view, kind)),
                          },
                          ...(canPresent
                            ? [
                                {
                                  label: t('board.present.action'),
                                  icon: 'play' as const,
                                  action: startPresentation,
                                },
                              ]
                            : []),
                          ...(versionable
                            ? [
                                {
                                  label: t('versions.title'),
                                  icon: 'clock' as const,
                                  action: () => setVersionsOpen(true),
                                },
                              ]
                            : []),
                          // Only while the board takes edits: read-only, offline or refused, not.
                          ...(editable && !preview && conn?.merge && conn.status === 'synced'
                            ? [
                                {
                                  label: t('board.menu.restoreKept'),
                                  icon: 'upload' as const,
                                  action: restoreFromFile,
                                },
                              ]
                            : []),
                          ...(deleteTarget
                            ? [
                                { divider: true as const },
                                {
                                  label: t('boardDelete.action'),
                                  icon: 'trash' as const,
                                  danger: true,
                                  action: () => setDeletingBoard(true),
                                },
                              ]
                            : []),
                          ...(reportingOn
                            ? [
                                { divider: true as const },
                                {
                                  label: t('feedback.title'),
                                  icon: 'report' as const,
                                  ...(isPhone
                                    ? {}
                                    : { shortcut: isMac() ? '⌘⇧B' : 'Ctrl+Shift+B' }),
                                  action: () => openFeedback(),
                                },
                              ]
                            : []),
                        ] as MenuItem[])
                      : []),
                  ]}
                />
              )}
            </div>
          )}
        </>
      ),
      end: (
        <>
          {conn && !missing && <BoardPresence conn={conn} selfId={selfId} />}
          {!gone && mayEdit && (
            <>
              {versionable && (
                <IconButton
                  icon="clock"
                  className="board-header-versions"
                  label={t('versions.title')}
                  onClick={() => setVersionsOpen(true)}
                />
              )}
              <IconButton
                icon="download"
                className="board-header-export"
                label={t(kind === 'production' ? 'export.whatCallsheets' : 'board.export.action')}
                onClick={() => openExport(exportSourceOf(view, kind))}
              />
              {/* The Storyboard view has its own Presenta button, with the same name. */}
              {canPresent && view !== 'storyboard' && (
                <IconButton
                  icon="play"
                  className="board-header-present"
                  label={t('board.present.action')}
                  onClick={startPresentation}
                />
              )}
            </>
          )}
          {!gone && (editable || detail) && (
            <span className="ink-header__divider" aria-hidden="true" />
          )}
          {!gone && <CommentsButton />}
          {!gone && detail && (
            <Button
              variant={
                detail.myRole === 'owner' || detail.myRole === 'editor' ? 'primary' : 'secondary'
              }
              icon="people"
              className="board-share"
              data-tour="share"
              aria-label={t('share.open')}
              onClick={() => setSharing(true)}
            >
              <span className="board-share__label">{t('share.open')}</span>
            </Button>
          )}
        </>
      ),
    };
  }, [
    crumbs,
    missing,
    gone,
    t,
    projectId,
    rootBoardId,
    openBoard,
    conn,
    tabs,
    view,
    chooseView,
    detail,
    editable,
    preview,
    mayEdit,
    headerMenu,
    reportingOn,
    isPhone,
    closeHeaderMenu,
    openExport,
    handleRenameCurrentBoard,
    canRenameCurrent,
    renaming,
    iconTarget,
    deleteTarget,
    importable,
    openScriptImport,
    restoreFromFile,
    canPresent,
    startPresentation,
    selfId,
    projectIcon,
    tabsId,
    board,
    counts,
    kind,
    toggleView,
    modulesOff,
    outside,
    openOutside,
    looseScenes,
    lostCount,
    sceneMoveBusy,
    moveScenesItem,
    versionable,
    productionLink,
    production,
    pointing,
    productionMissing,
    addsProduction,
    isOn,
    addProduction,
    navigate,
  ]);
  useHeaderContent(header);

  const unstoredNotice = useUnstoredNotice(
    conn?.unstored,
    conn?.schemaTooNew ? t('board.contextual.updateApp') : undefined,
    conn?.status === 'signedOut',
  );

  if (!conn || !user) return null;
  // Signed out or refused, the edits still on this tab alone can be downloaded.
  if (conn.status === 'signedOut')
    return (
      <>
        {unstoredNotice}
        <SignedOut />
      </>
    );
  const shareDialog = detail && (
    <ShareDialog
      open={sharing}
      board={{ ...detail, title: crumbs.at(-1)?.title ?? detail.title }}
      subBoards={countBelow(boardId, boards)}
      onClose={() => setSharing(false)}
    />
  );
  if (conn.gone)
    return (
      <>
        {unstoredNotice}
        <GoneState reason={conn.gone} kept={conn.kept} />
      </>
    );
  if (conn.status === 'denied') {
    // Only owners have a complete list, including restricted boards. Outsiders keep the
    // same denial for missing and inaccessible boards; no existence probe is added.
    return (
      <>
        {unstoredNotice}
        {missing ? <NotFound /> : <DeniedState />}
      </>
    );
  }
  // Direct board URLs start connecting before /projects arrives; wait for either the board's
  // own metadata (which carries myRole and kind) or the project list before painting the live
  // view so editors do not briefly land in a read-only canvas (unless offline: unread is true).
  if (!detail && !unread && !projects) return null;
  const versions = versionable && (
    <VersionsDialog
      open={versionsOpen}
      provider={conn.provider}
      store={conn.store}
      editable={editable}
      boardId={boardId}
      onClose={() => setVersionsOpen(false)}
      preview={preview}
      onPreview={showPreview}
      onRestored={clearUndo}
    />
  );
  const content =
    view === 'storyboard' ? (
      <StoryboardView
        key={viewKey}
        store={preview?.store ?? conn.store}
        projectId={projectId}
        boardId={boardId}
        boardTitle={crumbs.at(-1)?.title ?? detail?.title ?? ''}
        userId={user.id}
        readOnly={!!preview || !editable}
        onExport={exportStoryboard}
        onExportFrame={exportFrame}
        onImportScript={openScriptImport}
        ready={conn.status === 'synced'}
      />
    ) : view === 'shotlist' ? (
      <ShotList
        key={viewKey}
        store={preview?.store ?? conn.store}
        boardTitle={crumbs.at(-1)?.title ?? ''}
        projectId={projectId}
        boardId={boardId}
        userId={user.id}
        readOnly={!!preview || !editable}
        onExport={exportShotList}
      />
    ) : view === 'schedule' || view === 'troupe' ? null : view === 'review' ? (
      <ClientReviewView
        key={preview?.version.id ?? 'live'}
        store={preview?.store ?? conn.store}
        projectId={projectId}
        boardId={boardId}
        userId={user.id}
        readOnly={!!preview || !editable}
      />
    ) : view === 'moodboard' ? (
      <MoodboardView
        key={viewKey}
        store={preview?.store ?? conn.store}
        projectId={projectId}
        userId={user.id}
        readOnly={!!preview || !editable || !!moduleOff}
        boardTitle={crumbs.at(-1)?.title ?? detail?.title ?? ''}
        storyboards={storyboards}
        onNewStoryboard={rootBoardId ? newStoryboard : undefined}
      />
    ) : preview ? (
      <Canvas
        key={preview.version.id}
        conn={{ ...conn, store: preview.store, readOnly: true }}
        preview
        breadcrumb={crumbTitles}
        projectId={projectId}
        boardId={boardId}
        userId={user.id}
        boards={boards}
        canEdit={false}
        peers={NO_PEERS}
        onOpenBoard={() => {}}
      />
    ) : (
      <BoardCanvas
        initialSelection={liveSelection.current}
        onSelectionChange={rememberSelection}
        onExportSelection={exportSelection}
        visibleRef={visibleRef}
        conn={conn}
        breadcrumb={crumbTitles}
        projectId={projectId}
        boardId={boardId}
        userId={user.id}
        boards={boards}
        canEdit={canEdit(detail?.myRole ?? projectRole) && !kindOff}
        moduleOff={mayEdit ? kindOff : null}
        onOpenBoard={openBoard}
        onLooseScenes={setLooseScenes}
      />
    );
  return (
    <div
      className={preview ? 'board-preview' : undefined}
      style={preview ? undefined : { display: 'contents' }}
      // A tour waits for the cards before it chooses its steps (tutorial/start.ts).
      aria-busy={(!preview && conn.status === 'connecting') || undefined}
      // The view under the header's tabs is their panel; phones pick views from a menu instead.
      {...(!isPhone && tabs.includes(view)
        ? { role: 'tabpanel', id: `${tabsId}-panel`, 'aria-labelledby': `${tabsId}-${view}` }
        : {})}
    >
      {!conflict && unstoredNotice}
      {conflict && (
        <div role="alert" className="board-update-notice">
          <p>{t('board.contextual.keptConflict')}</p>
          <ul>
            {conflict.found.older && <li>{t('board.contextual.keptConflictOlder')}</li>}
            {conflict.found.deleted.length > 0 && (
              <li>
                {t('board.contextual.keptConflictDeleted', {
                  count: conflict.found.deleted.length,
                })}
              </li>
            )}
            {conflict.found.changed.length > 0 && (
              <li>
                {t('board.contextual.keptConflictChanged', {
                  count: conflict.found.changed.length,
                })}
              </li>
            )}
            {conflict.found.settings.length > 0 && (
              <li>{t('board.contextual.keptConflictSettings')}</li>
            )}
          </ul>
          <p>
            {conflict.found.cards.length > 0
              ? t('board.contextual.keptConflictAsNew', { count: conflict.found.cards.length })
              : t('board.contextual.keptConflictNoCards')}
          </p>
          <div className="board-update-notice__actions">
            {conflict.found.cards.length > 0 &&
              editable &&
              !preview &&
              conn.status === 'synced' && (
                <Button
                  variant="primary"
                  icon="copy"
                  busy={restoring}
                  onClick={() => {
                    if (!editable || preview) return;
                    restoreKept(conflict.asNew, undefined, t('board.contextual.keptRestoredAsNew'));
                  }}
                >
                  {t('board.contextual.keptRestoreAsNew')}
                </Button>
              )}
            {conflict.fromFile ? (
              <Button onClick={() => setConflict(null)}>{t('project.cancel')}</Button>
            ) : (
              <>
                <Button icon="download" onClick={downloadChanges}>
                  {t('board.contextual.keptDownload')}
                </Button>
                {!preview && (
                  <Button
                    onClick={() =>
                      void conn.kept
                        ?.discard()
                        .then(() => setConflict(null))
                        .catch(() => showErrorToast(t('comments.error')))
                    }
                  >
                    {t('board.contextual.keptDiscard')}
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
      )}
      {(conn.sizeLimited || conn.kept) &&
        !unstoredNotice &&
        !conn.schemaTooNew &&
        !(conflict && !conflict.fromFile) && (
          <div role="alert" className="board-update-notice">
            {t(
              !conn.sizeLimited
                ? conn.updateRefused
                  ? 'board.contextual.keptRefused'
                  : 'board.contextual.kept'
                : conn.readOnly
                  ? 'board.contextual.sizeLimitReadOnly'
                  : conn.kept
                    ? 'board.contextual.sizeLimitKept'
                    : 'board.contextual.sizeLimit',
            )}
            {conn.kept && (
              <div className="board-update-notice__actions">
                {/* The board takes edits again: restored from the trash, access back, room made. */}
                {editable && !preview && conn.status === 'synced' && (
                  <Button
                    variant="primary"
                    icon="undo"
                    busy={restoring}
                    data-tour="kept-restore"
                    onClick={() => {
                      const kept = conn.kept;
                      if (kept && editable && !preview)
                        restoreKept(() => kept.restore(), {
                          asNew: (cards) => () => kept.restore(cards),
                          fromFile: false,
                        });
                    }}
                  >
                    {t('board.contextual.keptRestore')}
                  </Button>
                )}
                <Button icon="download" onClick={downloadChanges}>
                  {t('board.contextual.keptDownload')}
                </Button>
                {!preview && (
                  <Button
                    onClick={() =>
                      void conn.kept?.discard().catch(() => showErrorToast(t('comments.error')))
                    }
                  >
                    {t('board.contextual.keptDiscard')}
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      {conn.schemaTooNew && !unstoredNotice && (
        <div role="alert" className="board-update-notice">
          {t('board.contextual.updateApp')}
        </div>
      )}
      {versionable && !preview && conn.status === 'synced' && (
        <LostScenes
          store={conn.store}
          boardId={boardId}
          userId={user.id}
          quiet={
            !!(conn.sizeLimited || conn.kept || conn.schemaTooNew || conflict || unstoredNotice)
          }
          open={recovering}
          onOpen={() => setRecovering(true)}
          onClose={closeRecovering}
          onCount={setLostCount}
          onRecovered={(count) => setScriptToast(t('lostScenes.done', { count }))}
        />
      )}
      {moduleOff && !preview && (
        <p className="board-module-off" role="note">
          <span style={MODULE_GLYPHS[moduleOff].style} aria-hidden="true">
            <Icon name={MODULE_GLYPHS[moduleOff].icon} size={14} />
          </span>
          <ModuleOff module={moduleOff} />
        </p>
      )}
      {versions}
      {/* The tabs name the view for the eyes; a screen reader finds the page by its heading. */}
      {['storyboard', 'shotlist', 'schedule', 'troupe'].includes(view) && (
        <h1 className="ink-sr-only" data-feedback-secret>
          {[t(viewLabelKey(view, kind)), projectName].filter(Boolean).join(' · ')}
        </h1>
      )}
      {/* Keep drafts and their saves alive while another view is selected. */}
      {(openedFilmViews.schedule || view === 'schedule' || kind === 'production') && (
        <div
          style={{ display: view === 'schedule' ? 'contents' : 'none' }}
          inert={view !== 'schedule'}
        >
          <PartBoundary fallback={(retry) => <PartError onRetry={retry} />}>
            <Suspense fallback={null}>
              <ScheduleView
                active={view === 'schedule'}
                key={`${boardId}-${preview?.version.id ?? 'live'}`}
                store={preview?.store ?? conn.store}
                boardTitle={crumbs.at(-1)?.title ?? ''}
                projectName={projectName}
                projectId={projectId}
                timeZone={shootingZone(projectTimeZone)}
                shootingStart={listed?.shootingStart}
                datesStatus={datesStatus}
                canEditCrew={!!projectRole && atLeast(projectRole, 'editor')}
                boardId={boardId}
                userId={user.id}
                readOnly={!!preview || !editable}
                boards={boards}
                across={kind === 'production'}
                onSources={kind === 'production' ? setScheduleSources : undefined}
                onOpenScene={(sceneId, from) =>
                  navigate(
                    `${from === boardId ? '' : boardPath(projectId, from, rootBoardId)}?view=storyboard&scene=${encodeURIComponent(sceneId)}`,
                  )
                }
                onOpenTroupe={() => navigate('?view=troupe')}
              />
            </Suspense>
          </PartBoundary>
        </div>
      )}
      {(openedFilmViews.troupe || view === 'troupe') && (
        <div style={{ display: view === 'troupe' ? 'contents' : 'none' }} inert={view !== 'troupe'}>
          <PartBoundary fallback={(retry) => <PartError onRetry={retry} />}>
            <Suspense fallback={null}>
              <TroupeView
                key={projectId}
                store={conn.store}
                projectId={projectId}
                boardId={boardId}
                readOnly={!!preview || !editable}
              />
            </Suspense>
          </PartBoundary>
        </div>
      )}
      <CrewEditorContext.Provider value={!!projectRole && atLeast(projectRole, 'editor')}>
        <Suspense fallback={null}>
          <PartBoundary key={view} fallback={(retry) => <PartError onRetry={retry} />}>
            {content}
          </PartBoundary>
        </Suspense>
      </CrewEditorContext.Provider>
      {/* A scene's set plan opens on its own wherever there is no canvas around it. */}
      {view !== 'canvas' && !preview && scenePlanOpened && (
        <PartBoundary
          fallback={(retry) => (
            <DialogMissing
              title={t('board.plan.name')}
              onRetry={retry}
              onClose={closeScenePlanMissing}
            />
          )}
        >
          <Suspense fallback={null}>
            <ScenePlan
              store={conn.store}
              projectId={projectId}
              boardId={boardId}
              userId={user.id}
              readOnly={!editable || !isOn('plan')}
              moduleOff={mayEdit ? (kindOff ?? (isOn('plan') ? null : 'plan')) : null}
              ready={conn.status === 'synced'}
            />
          </Suspense>
        </PartBoundary>
      )}
      {shareDialog}
      {iconBoard && (
        <ProjectAppearanceDialog
          project={{
            id: iconBoard.id,
            name: iconBoard.title,
            icon: iconBoard.icon ?? defaultProjectIcon(iconBoard.id),
            myRole: iconBoard.myRole,
          }}
          board={{ save: (icon) => setBoardIcon(projectId, iconBoard.id, icon) }}
          onClose={() => setIconBoard(null)}
        />
      )}
      {deletingBoard && deleteTarget && (
        <DeleteBoardDialog
          projectId={projectId}
          board={deleteTarget}
          subBoards={descendantIds(boards, deleteTarget.id).size}
          onClose={() => setDeletingBoard(false)}
          onDeleted={() => {
            setDeletingBoard(false);
            navigate(
              deleteTarget.parentBoardId
                ? boardPath(projectId, deleteTarget.parentBoardId, rootBoardId)
                : `/p/${projectId}`,
              { replace: true },
            );
          }}
        />
      )}
      {importingScript && editable && !preview && (
        <ScreenplayImportDialog
          targets={[
            'append',
            ...(scriptStoryboard.groups.some((g) => g.scene) ? (['revise'] as const) : []),
            'new',
          ]}
          storyboard={scriptStoryboard}
          onImport={importScript}
          onClose={() => setImportingScript(false)}
        />
      )}
      {restoreToast && (
        <Toast
          key={restoreToast.id}
          text={restoreToast.text}
          ok={restoreToast.ok}
          warning={restoreToast.ok ? undefined : 'warn'}
          error={restoreToast.error}
          onClose={() => setRestoreToast(null)}
        />
      )}
      {scriptToast && (
        <Toast
          text={scriptToast}
          ok
          onUndo={editable ? () => conn.store.undo.undo() : undefined}
          history={conn.store.undo}
          onClose={closeScriptToast}
        />
      )}
      {exporting && (
        <PartBoundary
          fallback={(retry) => (
            <DialogMissing
              title={t('export.title')}
              onRetry={retry}
              onClose={() => setExporting(null)}
            />
          )}
        >
          <Suspense fallback={null}>
            <ExportDialog
              source={exporting.source}
              initialWhat={exporting.what}
              imageEntry={exporting.imageEntry}
              pdfEntry={exporting.pdfEntry}
              store={preview?.store ?? conn.store}
              projectId={projectId}
              boardId={boardId}
              projectName={projectName}
              timeZone={shootingZone(projectTimeZone)}
              boardTitle={crumbs.at(-1)?.title ?? detail?.title ?? ''}
              boards={boards}
              selection={exporting.selection}
              visible={exporting.visible}
              role={detail?.myRole ?? projectRole}
              across={
                kind === 'production' && scheduleSources.current
                  ? {
                      get labels() {
                        return (scheduleSources.current as ScheduleSources).labels;
                      },
                      elementsOf: (day) =>
                        dayElements(day, scheduleSources.current as ScheduleSources),
                    }
                  : undefined
              }
              onClose={() => setExporting(null)}
            />
          </Suspense>
        </PartBoundary>
      )}
      <RestoredToast
        provider={conn.provider}
        boardId={boardId}
        store={conn.store}
        canList={editable}
      />
    </div>
  );
}

/** The canvas with the other people on the board. */
/**
 * The export dialog follows the open view; other views export the board's cards. The
 * Production board exports its call sheets (decision 0123).
 */
function exportSourceOf(view: string, kind?: Board['kind']): ExportSource {
  if (kind === 'production') return 'production';
  return view === 'storyboard' || view === 'shotlist' ? view : 'canvas';
}

function BoardCanvas(props: Omit<Parameters<typeof Canvas>[0], 'peers'>) {
  return <Canvas {...props} peers={usePeerSource(props.conn.provider)} />;
}

const MAX_AVATARS = 5;
/** The avatars left when the header is short of room. */
const FEW_AVATARS = 3;

/**
 * The connection and the people on the board: how many are online and when our last change
 * was saved, who is writing in which card, and an avatar per person ringed in their colour.
 */
export function BoardPresence({ conn, selfId }: { conn: BoardConnection; selfId: string | null }) {
  const { t } = useTranslation();
  const { people, online, writing } = usePeers(
    usePeerSource(conn.provider),
    useCallback((peers) => boardPeople(peers, selfId), [selfId]),
    sameBoardPeople,
  );
  const shown = people.slice(0, MAX_AVATARS);
  const name = (p: Peer) =>
    p.readOnly ? t('board.peers.viewing', { name: p.user.name }) : p.user.name;
  return (
    <>
      {people.length > 0 && (
        <ul
          className={`peers${people.length > MAX_AVATARS ? ' peers--many' : ''}${people.length > FEW_AVATARS ? ' peers--some' : ''}`}
          aria-label={t('board.peers.label', { count: people.length })}
        >
          {shown.map((p) => (
            <li
              key={p.user.id}
              className="peers__one"
              style={{ ['--peer' as string]: p.color }}
              title={name(p)}
            >
              <Avatar name={p.user.name} image={p.user.image} size={24} />
            </li>
          ))}
          {people.length > 1 && (
            <li className="peers__more">
              <MorePeople
                people={people}
                writing={writing}
                store={conn.store}
                shown={MAX_AVATARS}
                few={FEW_AVATARS}
              />
            </li>
          )}
        </ul>
      )}
      <SyncStatus
        status={conn.status}
        readOnly={conn.readOnly}
        unstored={!!conn.unstored}
        saves={conn.saves}
        online={online}
        gone={conn.gone}
        retrying={conn.retrying}
      />
      {writing.length > 0 && <EditingPeople people={writing} store={conn.store} />}
    </>
  );
}

/** Who is writing in which card; the card names come from the live board, so this mounts late. */
function EditingPeople({ people, store }: { people: Peer[]; store: BoardConnection['store'] }) {
  const { label } = useCardLabel(store);
  return <EditingLine editors={editingPeople(people, label)} />;
}

/** How many boards sit somewhere under this one. */
function countBelow(boardId: string, boards: Board[] | null): number {
  const children = new Map<string, string[]>();
  for (const b of boards ?? [])
    if (b.parentBoardId)
      children.set(b.parentBoardId, [...(children.get(b.parentBoardId) ?? []), b.id]);
  let n = 0;
  const stack = [...(children.get(boardId) ?? [])];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    n++;
    stack.push(...(children.get(id) ?? []));
  }
  return n;
}

/** Path from the project root to this board; uses the board list when the detail is missing. */
export function breadcrumb(
  boardId: string,
  rootBoardId: string | undefined,
  projectName: string,
  detail: BoardDetail | null,
  boards: Board[] | null,
): Array<{ id: string; title: string }> {
  const byId = new Map((boards ?? []).map((b) => [b.id, b]));
  const boardTitle = (id: string, fallback: string) => byId.get(id)?.title ?? fallback;
  const rootTitle = (id: string, title: string) =>
    id === rootBoardId ? projectName : boardTitle(id, title);
  if (detail) {
    return [...detail.breadcrumb, { id: detail.id, title: detail.title }].map((c) => ({
      id: c.id,
      title: rootTitle(c.id, c.title),
    }));
  }
  const chain: Array<{ id: string; title: string }> = [];
  let current: string | null = boardId;
  const seen = new Set<string>();
  while (current && !seen.has(current)) {
    seen.add(current);
    const b = byId.get(current);
    if (!b) break;
    chain.unshift({ id: b.id, title: rootTitle(b.id, b.title) });
    current = b.parentBoardId;
  }
  if (rootBoardId && chain[0]?.id !== rootBoardId)
    chain.unshift({ id: rootBoardId, title: projectName });
  return chain;
}

/** The session ended while the board was open: check it, which sends people to sign-in. */
function SignedOut() {
  const { t } = useTranslation();
  const { refresh } = useSession();
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return (
    <div className="board-state">
      <EmptyState icon="lock" title={t('board.signedOut.title')}>
        {t('board.signedOut.body')}
      </EmptyState>
    </div>
  );
}
