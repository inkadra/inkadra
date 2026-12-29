// SPDX-License-Identifier: AGPL-3.0-only

import {
  addFrame,
  addScene,
  duplicateElements,
  type FrameElement,
  moveFrames,
  updateElement,
} from '@inkadra/canvas-core';
import {
  Button,
  Checkbox,
  EmptyState,
  Icon,
  IconButton,
  Input,
  Select,
  Tabs,
  useTabPanelFade,
} from '@inkadra/ui';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useClassifications, usePresetText } from '../../lib/classifications.ts';
import {
  FilterButton,
  FilterChips,
  FilterField,
  MenuAction,
  MenuButton,
  MenuChoices,
} from '../../lib/filter-bar.tsx';
import { useListMotion } from '../../lib/list-motion.ts';
import { useIsPhone } from '../../lib/phone.ts';
import { CardReview } from '../CardReview.tsx';
import { GuestVisibility } from '../guest-visibility.tsx';
import { SetupChips } from '../plan/SetupChips.tsx';
import { groupBySetup, shotSetups } from '../plan/setups.ts';
import { useReviews } from '../review-store.ts';
import { insideDialog, isTyping } from '../shortcuts.ts';
import { type BoardStore, LOCAL } from '../store.ts';
import { useBoardAspect } from './aspect.ts';
import { DrawingEditor } from './DrawingEditor.tsx';
import { FramePanel } from './FramePanel.tsx';
import { FramePicture } from './FramePicture.tsx';
import { FrameVisibilityButton } from './FrameVisibilityButton.tsx';
import { blurOnEnter, ShotField, StatusChip, StatusSelect } from './fields.tsx';
import {
  countStatuses,
  getFrameKanbanColumn,
  getFrameStatus,
  isApproved,
  type KanbanColumnKey,
  SHOT_DISPLAY_STATUSES,
  type ShotDisplayStatus,
} from './film-status.ts';
import { type ShotGroupBy, useShotGroupBy } from './group-by.ts';
import { ShotlistKanban } from './ShotlistKanban.tsx';
import { useSidePanel } from './side-panel.ts';
import { useSlugline, useStoryboard } from './storyboard-data.ts';
import { useUndoableDelete } from './undoable-delete.tsx';
import { ViewOptions } from './ViewOptions.tsx';

type Patch = Partial<Omit<FrameElement, 'id' | 'type'>>;

interface ShotGroup {
  id: string;
  title: string;
  scene?: ReturnType<typeof useStoryboard>['groups'][number]['scene'];
  frames: FrameElement[];
}

/** A filter that is on, with a button that names what it removes. */
function FilterChip({
  name,
  value,
  showName = false,
  onRemove,
}: {
  name: string;
  value: string;
  /** Shows the filter's name too, when the value alone does not say what it filters. */
  showName?: boolean;
  /** With the button pressed, which is about to go away. */
  onRemove: (button: HTMLElement) => void;
}) {
  const { t } = useTranslation();
  return (
    <span className="shots__chip">
      {showName ? `${name}: ${value}` : value || name}
      <button
        type="button"
        className="shots__chip-remove"
        aria-label={t('film.list.removeFilter', { filter: value ? `${name}: ${value}` : name })}
        onClick={(e) => onRemove(e.currentTarget)}
      >
        <Icon name="close" size={12} />
      </button>
    </span>
  );
}

/** Focuses a shot's button and shows its whole row, below the sticky header. */
function focusShot(button: HTMLElement) {
  button.focus({ preventScroll: true });
  button.closest('tr')?.scrollIntoView({ block: 'nearest' });
}

/** The shot list: the same frames as the storyboard, as a table or kanban. */
export function ShotList({
  store,
  boardTitle,
  projectId = '',
  boardId = '',
  userId = 'local',
  readOnly,
  onExport,
}: {
  store: BoardStore;
  boardTitle: string;
  projectId?: string;
  boardId?: string;
  userId?: string;
  readOnly: boolean;
  /** Opens the export dialog on the shot list. */
  onExport?: (() => void) | undefined;
}) {
  const { tagLabel } = useClassifications();
  const { t } = useTranslation();
  const boardAspect = useBoardAspect(store.doc);
  const { groups, frames, labels } = useStoryboard(store, { omitted: false });
  const slugline = useSlugline();
  const presetText = usePresetText();
  const phone = useIsPhone();
  const [mode, setMode] = useState<'table' | 'kanban'>('table');
  const tabsId = useId();
  const layoutPanel = useRef<HTMLDivElement>(null);
  useTabPanelFade(layoutPanel, mode);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<ShotDisplayStatus | ''>('');
  const [selectedScene, setSelectedScene] = useState<string>('');
  const [selectedLocation, setSelectedLocation] = useState<string>('');
  const [selectedCast, setSelectedCast] = useState<string>('');
  // This person's grouping, shared with the schedule and kept on the server (decision 0115).
  const [groupBy, setGroupBy] = useShotGroupBy();
  // The setups of the set plans each shot belongs to (decision 0104), computed, never stored.
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const setups = useMemo(() => shotSetups([...snapshot.byId.values()], t), [snapshot, t]);
  const [sortBy, setSortBy] = useState<'manual' | 'label'>('manual');
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const sidePanel = useSidePanel();
  const openFrame = (id: string | null) => {
    sidePanel.show();
    setSelected(id);
  };
  const [drawing, setDrawing] = useState<string | null>(null);
  const { remove, toast } = useUndoableDelete(store, readOnly);
  const containerRef = useRef<HTMLDivElement>(null);
  useListMotion(containerRef, 'tbody > tr');

  const opts = useMemo(() => ({ userId, origin: LOCAL }), [userId]);
  const currentFrame = frames.find((f) => f.id === selected) ?? null;
  // The shot card that opened the frame panel on a phone, to give focus back when it closes.
  const cardOrigin = useRef<string | null>(null);
  useEffect(() => {
    const origin = cardOrigin.current;
    if (selected === origin) return;
    cardOrigin.current = null;
    if (selected !== null || !origin) return;
    containerRef.current
      ?.querySelector<HTMLElement>(`[data-shot-card="${CSS.escape(origin)}"]`)
      ?.focus();
  }, [selected]);
  const drawn = frames.find((f) => f.id === drawing) ?? null;

  const scenes = useMemo(
    () => groups.map((g) => g.scene).filter((s): s is NonNullable<typeof s> => Boolean(s)),
    [groups],
  );

  const allLocations = useMemo(
    () =>
      [
        ...new Set(frames.map((f) => f.location?.trim()).filter((l): l is string => Boolean(l))),
      ].sort(),
    [frames],
  );

  const allCast = useMemo(
    () =>
      [
        ...new Set(
          frames
            .flatMap((f) => f.cast ?? [])
            .map((c) => c.trim())
            .filter(Boolean),
        ),
      ].sort(),
    [frames],
  );

  const reviews = useReviews((s) => s.reviews);
  // The Kanban puts a shot approved in review in "Approved" (getFrameKanbanColumn): its status
  // filter and footer follow the columns; the table keeps the production status.
  const statusOf = useCallback(
    (f: FrameElement) =>
      mode === 'kanban' && isApproved(f, reviews) ? 'approved' : getFrameStatus(f),
    [mode, reviews],
  );

  const q = query.trim().toLowerCase();
  const matches = useCallback(
    (f: FrameElement, sceneId?: string | null) => {
      // "To shoot" in the Kanban finds the drafts too: they are in that column.
      const own = statusOf(f);
      const inColumn = mode === 'kanban' && status === 'todo' && own === 'draft';
      if (status && own !== status && !inColumn) return false;
      if (selectedScene) {
        const frameScene = sceneId ?? f.parent ?? null;
        if (frameScene !== selectedScene) return false;
      }
      if (selectedLocation) {
        if ((f.location ?? '').trim().toLowerCase() !== selectedLocation.toLowerCase()) {
          return false;
        }
      }
      if (selectedCast) {
        if (!(f.cast ?? []).some((c) => c.trim().toLowerCase() === selectedCast.toLowerCase())) {
          return false;
        }
      }
      if (q) {
        const haystacks = [
          labels.get(f.id),
          f.action,
          f.dialogue,
          f.notes,
          f.location,
          f.lens,
          presetText('shotSizes', f.shot),
          presetText('shotAngles', f.angle),
          presetText('shotMovements', f.movement),
          ...(f.cast ?? []),
          ...(f.tags ?? []).map(tagLabel),
        ];
        if (!haystacks.some((v) => v?.toLowerCase().includes(q))) return false;
      }
      return true;
    },
    [
      mode,
      status,
      statusOf,
      selectedScene,
      selectedLocation,
      selectedCast,
      q,
      labels,
      presetText,
      tagLabel,
    ],
  );

  const sortFrames = useCallback(
    (items: FrameElement[]) => {
      if (sortBy === 'manual') return items;
      return [...items].sort((a, b) => {
        const la = labels.get(a.id) ?? a.label ?? '';
        const lb = labels.get(b.id) ?? b.label ?? '';
        return la.localeCompare(lb, undefined, { numeric: true });
      });
    },
    [sortBy, labels],
  );

  const shownGroups = useMemo<ShotGroup[]>(() => {
    if (groupBy === 'scene') {
      return groups
        .map((g) => ({
          id: g.scene?.id ?? 'loose',
          title: g.scene
            ? `${g.scene.number} ${slugline(g.scene)} ${g.scene.title ?? ''}`.trim()
            : t('film.loose'),
          scene: g.scene,
          frames: sortFrames(g.frames.filter((f) => matches(f, g.scene?.id))),
        }))
        .filter((g) => g.frames.length > 0);
    }
    const filtered = frames.filter((f) => matches(f));
    if (groupBy === 'location') {
      const map = new Map<string, FrameElement[]>();
      for (const f of filtered) {
        const loc = f.location?.trim() || t('film.list.noLocation');
        if (!map.has(loc)) map.set(loc, []);
        map.get(loc)?.push(f);
      }
      return Array.from(map.entries()).map(([loc, grpFrames]) => ({
        id: `loc-${loc}`,
        title: loc,
        frames: sortFrames(grpFrames),
      }));
    }
    if (groupBy === 'setup')
      return groupBySetup(filtered, setups).map(({ setup, shots }) => ({
        id: `setup-${setup?.planId ?? 'none'}`,
        title: setup ? `${setup.plan} · ${setup.name}` : t('film.list.noSetup'),
        frames: sortFrames(shots),
      }));
    if (groupBy === 'status') {
      const map = new Map<string, FrameElement[]>();
      for (const f of filtered) {
        const s = getFrameStatus(f);
        if (!map.has(s)) map.set(s, []);
        map.get(s)?.push(f);
      }
      return Array.from(map.entries()).map(([st, grpFrames]) => ({
        id: `status-${st}`,
        title: t(`film.status.${st}`),
        frames: sortFrames(grpFrames),
      }));
    }
    return [
      {
        id: 'all',
        title: t('film.list.allScenes'),
        frames: sortFrames(filtered),
      },
    ];
  }, [groupBy, groups, frames, matches, sortFrames, slugline, t, setups]);

  // Each shot once: grouped by setup, a shot of two setups is listed under both (decision 0111),
  // but counted, selected and shown in the Kanban once.
  const allFilteredFrames = useMemo(
    () => [...new Map(shownGroups.flatMap((g) => g.frames).map((f) => [f.id, f])).values()],
    [shownGroups],
  );

  const allVisibleFrameIds = useMemo(() => allFilteredFrames.map((f) => f.id), [allFilteredFrames]);

  // Prune selection when visible frames change (due to filters, grouping, search, etc.)
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const visibleSet = new Set(allVisibleFrameIds);
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (visibleSet.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [allVisibleFrameIds]);

  const visibleSelectedIds = useMemo(() => {
    const visibleSet = new Set(allVisibleFrameIds);
    return Array.from(selectedIds).filter((id) => visibleSet.has(id));
  }, [selectedIds, allVisibleFrameIds]);

  const allSelected =
    allVisibleFrameIds.length > 0 && allVisibleFrameIds.every((id) => selectedIds.has(id));
  const someSelected = allVisibleFrameIds.some((id) => selectedIds.has(id));

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of allVisibleFrameIds) next.delete(id);
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of allVisibleFrameIds) next.add(id);
        return next;
      });
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const set = (id: string, patch: Patch) => !readOnly && updateElement(store.doc, id, patch, LOCAL);

  const addFrameToScene = (sceneId?: string | null) => {
    if (readOnly) return;
    store.undo.stopCapturing();
    let targetSceneId = sceneId;
    if (!targetSceneId) {
      targetSceneId = groups[0]?.scene?.id ?? null;
      if (!targetSceneId) {
        const s = addScene(store.doc, {}, opts);
        targetSceneId = s.id;
      }
    }
    const f = addFrame(store.doc, targetSceneId, null, {}, opts);
    openFrame(f.id);
  };

  const addFrameInStatus = (targetCol: KanbanColumnKey) => {
    if (readOnly) return;
    store.undo.stopCapturing();
    let sceneId = groups[0]?.scene?.id ?? null;
    if (!sceneId) {
      const s = addScene(store.doc, {}, opts);
      sceneId = s.id;
    }
    const fields =
      targetCol === 'approved'
        ? { approved: true }
        : { status: targetCol === 'todo' ? undefined : targetCol };
    const f = addFrame(store.doc, sceneId, null, fields, opts);
    openFrame(f.id);
  };

  const bulkChangeStatus = (targetStatus: ShotDisplayStatus) => {
    if (readOnly || visibleSelectedIds.length === 0) return;
    store.undo.stopCapturing();
    store.doc.transact(() => {
      for (const id of visibleSelectedIds) {
        if (targetStatus === 'approved') {
          updateElement(store.doc, id, { approved: true }, LOCAL);
        } else {
          updateElement(store.doc, id, { status: targetStatus, approved: false }, LOCAL);
        }
      }
    }, LOCAL);
  };

  const bulkMoveToScene = (targetSceneId: string) => {
    if (readOnly || visibleSelectedIds.length === 0 || !targetSceneId) return;
    store.undo.stopCapturing();
    moveFrames(store.doc, visibleSelectedIds, targetSceneId, 0, LOCAL);
  };

  const bulkDelete = () => {
    if (readOnly || visibleSelectedIds.length === 0) return;
    remove(visibleSelectedIds);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of visibleSelectedIds) next.delete(id);
      return next;
    });
    if (selected && visibleSelectedIds.includes(selected)) setSelected(null);
  };

  const bulkDuplicate = useCallback(() => {
    if (readOnly || visibleSelectedIds.length === 0) return;
    store.undo.stopCapturing();
    const newIds = duplicateElements(store.doc, visibleSelectedIds, { x: 0, y: 0 }, opts);
    setSelectedIds(new Set(newIds));
  }, [readOnly, visibleSelectedIds, store, opts]);

  const openId = sidePanel.hidden ? undefined : currentFrame?.id;
  useEffect(() => {
    if (mode !== 'table') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      // Row checkboxes keep the shortcut; real text fields don't.
      const checkbox = e.target instanceof HTMLInputElement && e.target.type === 'checkbox';
      if (isTyping(e.target) && !checkbox) return;
      if (insideDialog(e.target)) return;

      const hasSelection = visibleSelectedIds.length > 0;
      const root = containerRef.current;
      const hasFocus = Boolean(
        root && (root.contains(document.activeElement) || root.contains(e.target as Node)),
      );

      if (e.key === 'Escape') {
        if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
        // A click on a blank part of a popover leaves the focus on the page: the key is still its.
        if (document.querySelector('dialog[open], [popover]:popover-open')) return;
        const active = document.activeElement;
        // A field left with Escape or Enter gives the focus to the page.
        const nowhere = !active || active === document.body;
        if (!nowhere && !hasFocus) return;
        // With rows selected, the first Escape clears the selection and the next closes the panel.
        if (hasSelection) {
          e.preventDefault();
          setSelectedIds(new Set());
        } else if (openId) {
          e.preventDefault();
          if (nowhere || active.closest('#shot-frame-panel')) {
            const button = root?.querySelector<HTMLElement>(
              `[data-shot-row="${CSS.escape(openId)}"]`,
            );
            if (button) focusShot(button);
          }
          setSelected(null);
        }
        return;
      }

      if (!hasSelection || !hasFocus) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') {
        if (!readOnly) {
          e.preventDefault();
          bulkDuplicate();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, visibleSelectedIds, readOnly, bulkDuplicate, openId]);

  /** Up and Down walk the shots, and the open panel follows; Space opens and closes it. */
  const onShotKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>, toggle: () => void) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing || insideDialog(e.target)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === ' ') {
      e.preventDefault();
      if (!e.repeat) toggle();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      // In page order: a shot of two setups has two rows, and collapsed groups have none.
      const rows = [
        ...(containerRef.current?.querySelectorAll<HTMLElement>('.shots__label-btn') ?? []),
      ];
      const next = rows[rows.indexOf(e.currentTarget) + (e.key === 'ArrowDown' ? 1 : -1)];
      if (!next) return;
      e.preventDefault();
      focusShot(next);
      if (openId && next.dataset.shotRow) openFrame(next.dataset.shotRow);
    }
  };

  const toggleCollapse = (groupId: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  };

  const statusCounts = useMemo(
    () =>
      countStatuses(
        allFilteredFrames.map((f) =>
          mode === 'kanban' ? getFrameKanbanColumn(f, reviews) : getFrameStatus(f),
        ),
      ),
    [allFilteredFrames, mode, reviews],
  );
  // Which status the filter and the totals follow: it changes with the layout (statusOf).
  const statusName = t(
    mode === 'kanban' ? 'film.list.statusApprovals' : 'film.list.statusProduction',
  );

  const hasActiveFilters = Boolean(status || selectedScene || selectedLocation || selectedCast);

  function exportCsv() {
    const hasSetups = setups.size > 0;
    const sceneById = new Map(scenes.map((s) => [s.id, s]));
    const head = [
      t('film.list.scene'),
      t('film.frame.label'),
      ...(hasSetups ? [t('film.list.groupSetup')] : []),
      t('film.frame.shot'),
      t('film.frame.angle'),
      t('film.frame.movement'),
      t('film.frame.lens'),
      t('film.frame.action'),
      t('film.frame.dialogue'),
      t('film.frame.audio'),
      t('film.frame.location'),
      t('film.frame.cast'),
      t('film.frame.notes'),
      t('film.frame.status'),
      t('tags.title'),
    ];
    const rows = allFilteredFrames.map((f) => {
      const scene = f.parent ? sceneById.get(f.parent) : undefined;
      return [
        scene ? `${scene.number} ${slugline(scene)} ${scene.title}`.trim() : '',
        labels.get(f.id) ?? '',
        ...(hasSetups ? [(setups.get(f.id) ?? []).map((s) => s.name).join(', ')] : []),
        presetText('shotSizes', f.shot),
        presetText('shotAngles', f.angle),
        presetText('shotMovements', f.movement),
        f.lens ?? '',
        f.action ?? '',
        f.dialogue ?? '',
        f.audio ?? '',
        f.location ?? '',
        (f.cast ?? []).join(', '),
        f.notes ?? '',
        t(`film.status.${getFrameStatus(f)}`),
        (f.tags ?? []).map(tagLabel).join(', '),
      ];
    });
    downloadCsv(`${boardTitle || 'shotlist'}.csv`, [head, ...rows]);
  }

  const selectedSceneObj = scenes.find((s) => s.id === selectedScene);

  const filterCount = [status, selectedScene, selectedLocation, selectedCast].filter(
    Boolean,
  ).length;
  const clearFilters = () => {
    setStatus('');
    setSelectedScene('');
    setSelectedLocation('');
    setSelectedCast('');
  };
  // The chip goes away with the focus in it: the next one takes it, else the Filters button.
  const removeFilter = (chip: HTMLElement, clear: () => void) => {
    const root = containerRef.current;
    const chips = [...(root?.querySelectorAll<HTMLElement>('.shots__chip-remove') ?? [])];
    const at = chips.indexOf(chip);
    const next = chips[at + 1] ?? chips[at - 1];
    (next ?? root?.querySelector<HTMLElement>('.filter-bar__button'))?.focus();
    clear();
  };
  const sceneOption = (s: (typeof scenes)[number]) =>
    `${s.number ? `${s.number}. ` : ''}${s.title || slugline(s)}`;
  const shownSummary = t('film.list.shownShots', {
    shown: allFilteredFrames.length,
    count: frames.length,
  });

  // The filters sit behind Filters; grouping and sorting behind View, a sheet's Selects on a phone.
  const filterFields = (
    <>
      <FilterField label={t('film.list.groupScene')} set={!!selectedScene}>
        <Select
          value={selectedScene}
          aria-label={t('film.list.groupScene')}
          onChange={(e) => setSelectedScene(e)}
        >
          <option value="">{t('film.list.allScenes')}</option>
          {scenes.map((s) => (
            <option key={s.id} value={s.id}>
              {sceneOption(s)}
            </option>
          ))}
        </Select>
      </FilterField>

      {allLocations.length > 0 && (
        <FilterField label={t('film.list.groupLocation')} set={!!selectedLocation}>
          <Select
            value={selectedLocation}
            aria-label={t('film.list.groupLocation')}
            onChange={(e) => setSelectedLocation(e)}
          >
            <option value="">{t('film.list.allLocations')}</option>
            {allLocations.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </Select>
        </FilterField>
      )}

      {allCast.length > 0 && (
        <FilterField label={t('film.frame.cast')} set={!!selectedCast}>
          <Select
            value={selectedCast}
            aria-label={t('film.frame.cast')}
            onChange={(e) => setSelectedCast(e)}
          >
            <option value="">{t('film.list.allCast')}</option>
            {allCast.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        </FilterField>
      )}

      <FilterField label={statusName} set={!!status}>
        <Select
          value={status}
          aria-label={statusName}
          onChange={(e) => setStatus(e as ShotDisplayStatus | '')}
        >
          <option value="">{t('film.list.allStatuses')}</option>
          {SHOT_DISPLAY_STATUSES.map((s) => (
            <option key={s} value={s}>
              {t(`film.status.${s}`)}
            </option>
          ))}
        </Select>
      </FilterField>
    </>
  );
  const groupOptions = [
    { value: 'scene', label: t('film.list.groupScene') },
    { value: 'location', label: t('film.list.groupLocation') },
    { value: 'status', label: t('film.list.groupStatus') },
    { value: 'setup', label: t('film.list.groupSetup') },
    { value: 'none', label: t('film.list.groupNone') },
  ] as const satisfies readonly { value: ShotGroupBy; label: string }[];
  const sortOptions = [
    { value: 'manual', label: t('film.list.sortManual') },
    { value: 'label', label: t('film.list.sortLabel') },
  ] as const;
  const groupLabel = groupOptions.find((o) => o.value === groupBy)?.label ?? '';
  const sortLabel = sortOptions.find((o) => o.value === sortBy)?.label ?? '';
  const viewMenu = (
    <MenuButton
      icon="sort"
      menuLabel={t('filterBar.view')}
      name={t('filterBar.viewName', { group: groupLabel, sort: sortLabel })}
      label={
        <>
          <span>{t('filterBar.view')}:</span> {groupLabel} · {sortLabel}
        </>
      }
    >
      <MenuChoices
        title={t('film.list.groupBy')}
        value={groupBy}
        options={groupOptions}
        onChange={setGroupBy}
      />
      <MenuChoices
        title={t('film.list.sortBy')}
        value={sortBy}
        options={sortOptions}
        onChange={setSortBy}
      />
    </MenuButton>
  );
  const exportMenu = (
    <MenuButton
      icon="download"
      variant="ghost"
      data-tour="shotlist-bar"
      menuLabel={t('filterBar.export')}
      label={t('filterBar.export')}
    >
      <MenuAction
        icon="table"
        label="CSV"
        hint={t('filterBar.csvHint')}
        disabled={allFilteredFrames.length === 0}
        onSelect={exportCsv}
      />
      {onExport && (
        <MenuAction icon="file" label="PDF" hint={t('filterBar.pdfHint')} onSelect={onExport} />
      )}
    </MenuButton>
  );
  // On a phone, View options holds the grouping, the sorting and the exports.
  const phoneViewControls = (
    <>
      <Select
        className="ink-input"
        value={groupBy}
        aria-label={t('film.list.groupBy')}
        onChange={(e) => setGroupBy(e as ShotGroupBy)}
        options={groupOptions.map((o) => ({
          value: o.value,
          label: `${t('film.list.groupBy')}: ${o.label}`,
        }))}
      />
      <Select
        className="ink-input"
        value={sortBy}
        aria-label={t('film.list.sortBy')}
        onChange={(e) => setSortBy(e as 'manual' | 'label')}
        options={sortOptions.map((o) => ({
          value: o.value,
          label: `${t('film.list.sortBy')}: ${o.label}`,
        }))}
      />
      <Button icon="download" disabled={allFilteredFrames.length === 0} onClick={exportCsv}>
        {t('film.list.export')}
      </Button>
      {onExport && (
        <Button icon="download" onClick={onExport}>
          {t('export.openPdf')}
        </Button>
      )}
    </>
  );

  const groupHeading = (g: ShotGroup, isCollapsed: boolean) => {
    return (
      <>
        <button
          type="button"
          className="shots__group-toggle"
          aria-expanded={!isCollapsed}
          aria-label={isCollapsed ? t('film.list.expandGroup') : t('film.list.collapseGroup')}
          onClick={() => toggleCollapse(g.id)}
        >
          <Icon name={isCollapsed ? 'chevronRight' : 'chevronDown'} size={14} />
        </button>
        {g.scene ? (
          <>
            <span className="shots__scene-number">{g.scene.number}</span>
            <GuestVisibility store={store} element={g.scene} />
            {slugline(g.scene)}
            {g.scene.title && <span className="shots__scene-title">{g.scene.title}</span>}
          </>
        ) : (
          <span>{g.title}</span>
        )}
        <span className="shots__scene-meta">{t('film.total', { count: g.frames.length })}</span>
        <span className="shots__group-pills">
          {countStatuses(g.frames.map(getFrameStatus)).map(({ key, count }) => (
            <span key={key} className={`shots__group-pill shots__group-pill--${key}`}>
              {t(`film.statusCount.${key}`, { count })}
            </span>
          ))}
        </span>
      </>
    );
  };

  const canAddInGroup = (g: ShotGroup) => !readOnly && (groupBy === 'scene' || !g.scene);
  const addShotButton = (g: ShotGroup) => (
    <button
      type="button"
      className="shots__add-row-btn"
      onClick={() => addFrameToScene(g.scene?.id)}
    >
      +{' '}
      {g.scene
        ? t('film.list.addShotInScene', { scene: g.scene.number ?? g.title })
        : t('film.list.addShot')}
    </button>
  );

  // On a phone each shot is a card; its other fields are edited in the frame panel.
  const shotCards = (
    <div className="shot-cards">
      {!readOnly && allVisibleFrameIds.length > 0 && (
        <label className="shot-cards__select-all">
          <span className="shot-cards__select-all-box">
            <Checkbox
              className="shots__checkbox"
              checked={allSelected}
              ref={(el) => {
                if (el) el.indeterminate = someSelected && !allSelected;
              }}
              onChange={toggleSelectAll}
            />
          </span>
          {t('film.list.selectAll')}
        </label>
      )}
      {shownGroups.map((g) => {
        const isCollapsed = collapsedGroups.has(g.id);
        return (
          <section key={g.id} className="shot-cards__group">
            <h3 className="shot-cards__scene">{groupHeading(g, isCollapsed)}</h3>
            {!isCollapsed && (
              <ul className="shot-cards__list">
                {g.frames.map((f) => {
                  const label = labels.get(f.id) ?? '';
                  const isOpen = selected === f.id;
                  const isChecked = selectedIds.has(f.id);
                  const meta = [presetText('shotSizes', f.shot), f.lens].filter(Boolean);
                  return (
                    <li
                      key={f.id}
                      className={`shot-card${isOpen || isChecked ? ' is-selected' : ''}`}
                    >
                      {!readOnly && (
                        <label className="shot-card__check">
                          <Checkbox
                            className="shots__checkbox"
                            checked={isChecked}
                            onChange={() => toggleSelect(f.id)}
                            aria-label={t('film.list.selectRow', { label })}
                          />
                        </label>
                      )}
                      <button
                        type="button"
                        className="shot-card__body"
                        data-shot-card={f.id}
                        aria-expanded={isOpen}
                        aria-controls={isOpen ? 'shot-frame-panel' : undefined}
                        onClick={() => {
                          cardOrigin.current = isOpen ? null : f.id;
                          setSelected(isOpen ? null : f.id);
                        }}
                      >
                        <span className="shot-card__pic">
                          <FramePicture
                            assetId={f.assetId}
                            aspect={f.aspect}
                            boardAspect={boardAspect}
                            strokes={f.strokes}
                            shapes={f.shapes}
                            referenceOpacity={f.referenceOpacity}
                            pixels={240}
                          />
                        </span>
                        <span className="shot-card__text">
                          <span className="shot-card__head">
                            <b className="shot-card__label">{label}</b>
                            <span className="shot-card__status">
                              <StatusChip status={getFrameStatus(f)} />
                              {f.approved && <StatusChip status={f.status} />}
                            </span>
                          </span>
                          {meta.length > 0 && (
                            <span className="shot-card__meta">{meta.join(' · ')}</span>
                          )}
                          <SetupChips setups={setups.get(f.id)} />
                          {f.action && <span className="shot-card__action">{f.action}</span>}
                        </span>
                      </button>
                      <span className="shot-card__marks">
                        <GuestVisibility store={store} element={f} />
                        <CardReview elementId={f.id} withPins={false} />
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            {!isCollapsed && canAddInGroup(g) && (
              <div className="shot-cards__add">{addShotButton(g)}</div>
            )}
          </section>
        );
      })}
    </div>
  );

  return (
    <div className="shots" ref={containerRef} data-tour="shotlist">
      <div className="story__bar" data-chrome>
        <Tabs
          id={tabsId}
          variant="segmented"
          className="view-tabs"
          data-tour="shotlist-layouts"
          // Not the header's "View": two tab bars with one name would be told apart by nothing.
          label={t('film.list.layouts')}
          value={mode}
          onChange={setMode}
          items={[
            {
              id: 'table',
              label: <span className="shots__mode-label">{t('film.list.table')}</span>,
              icon: <Icon name="shotlist" size={14} />,
            },
            {
              id: 'kanban',
              label: <span className="shots__mode-label">{t('film.list.kanban')}</span>,
              icon: <Icon name="board" size={14} />,
            },
          ]}
        />

        <Input
          className="shots__filter"
          type="search"
          value={query}
          placeholder={t('film.list.filter')}
          aria-label={t('film.list.filter')}
          onChange={(e) => setQuery(e.target.value)}
        />

        <FilterButton
          count={filterCount}
          summary={shownSummary}
          showLabel={t('filterBar.showShots', { count: allFilteredFrames.length })}
          onClear={clearFilters}
        >
          {filterFields}
        </FilterButton>

        <div className="view-options__inline">{viewMenu}</div>

        <span className="ink-header__spacer" />

        <div className="view-options__inline">{exportMenu}</div>

        <ViewOptions>{phoneViewControls}</ViewOptions>

        {!readOnly && (
          <Button
            icon="plus"
            variant="primary"
            className="film-compact-btn"
            aria-label={t('film.list.addShot')}
            onClick={() => addFrameToScene(null)}
          >
            <span className="film-compact-btn__label">{t('film.list.addShot')}</span>
          </Button>
        )}
      </div>

      {hasActiveFilters && (
        <FilterChips
          className="shots__chips"
          summary={shownSummary}
          onClear={() => {
            containerRef.current?.querySelector<HTMLElement>('.filter-bar__button')?.focus();
            clearFilters();
          }}
        >
          {selectedScene && (
            <FilterChip
              name={t('film.list.groupScene')}
              value={selectedSceneObj ? sceneOption(selectedSceneObj) : ''}
              onRemove={(chip) => removeFilter(chip, () => setSelectedScene(''))}
            />
          )}
          {selectedLocation && (
            <FilterChip
              name={t('film.list.groupLocation')}
              value={selectedLocation}
              onRemove={(chip) => removeFilter(chip, () => setSelectedLocation(''))}
            />
          )}
          {selectedCast && (
            <FilterChip
              name={t('film.frame.cast')}
              value={selectedCast}
              onRemove={(chip) => removeFilter(chip, () => setSelectedCast(''))}
            />
          )}
          {status && (
            <FilterChip
              name={statusName}
              value={t(`film.status.${status}`)}
              showName
              onRemove={(chip) => removeFilter(chip, () => setStatus(''))}
            />
          )}
        </FilterChips>
      )}

      <div className="story__main">
        <div
          ref={layoutPanel}
          className="shots__scroll"
          data-scroll
          role="tabpanel"
          id={`${tabsId}-panel`}
          aria-labelledby={`${tabsId}-${mode}`}
        >
          {frames.length === 0 ? (
            <div className="board-state">
              <EmptyState icon="shotlist" title={t('film.list.empty')}>
                {t('film.empty.body')}
              </EmptyState>
            </div>
          ) : shownGroups.length === 0 ? (
            <p className="ink-muted shots__none">{t('film.list.noMatch')}</p>
          ) : mode === 'kanban' ? (
            <ShotlistKanban
              store={store}
              frames={allFilteredFrames}
              labels={labels}
              boardAspect={boardAspect}
              selected={selected}
              onSelect={openFrame}
              readOnly={readOnly}
              onAddFrame={addFrameInStatus}
            />
          ) : phone ? (
            shotCards
          ) : (
            <table className="shots__table">
              <thead>
                <tr>
                  {!readOnly && (
                    <th className="shots__select-col">
                      <Checkbox
                        className="shots__checkbox"
                        onClick={(e) => e.stopPropagation()}
                        checked={allSelected}
                        ref={(el) => {
                          if (el) el.indeterminate = someSelected && !allSelected;
                        }}
                        onChange={toggleSelectAll}
                        aria-label={t('film.list.selectAll')}
                      />
                    </th>
                  )}
                  <th className="shots__pic-col">{t('film.list.picture')}</th>
                  <th>{t('film.frame.label')}</th>
                  <th>{t('film.frame.shot')}</th>
                  <th>{t('film.frame.angle')}</th>
                  <th>{t('film.frame.movement')}</th>
                  <th>{t('film.frame.lens')}</th>
                  <th className="shots__wide">{t('film.frame.action')}</th>
                  <th className="shots__wide">{t('film.frame.dialogue')}</th>
                  <th>{t('film.frame.location')}</th>
                  <th>{t('film.frame.cast')}</th>
                  <th>{t('film.frame.status')}</th>
                </tr>
              </thead>
              {shownGroups.map((g) => {
                const isCollapsed = collapsedGroups.has(g.id);

                return (
                  <tbody key={g.id}>
                    <tr className="shots__scene">
                      <th colSpan={readOnly ? 11 : 12} scope="rowgroup">
                        {groupHeading(g, isCollapsed)}
                      </th>
                    </tr>
                    {!isCollapsed &&
                      g.frames.map((f) => {
                        const isSelectedRow = selectedIds.has(f.id);
                        const label = labels.get(f.id) ?? '';
                        const isOpen = selected === f.id && !sidePanel.hidden;
                        return (
                          <tr
                            key={f.id}
                            className={
                              selected === f.id || isSelectedRow ? 'is-selected' : undefined
                            }
                            onClick={(e) => {
                              openFrame(isOpen ? null : f.id);
                              // The arrows go on from the clicked row, unless the click was on
                              // a control (Safari doesn't focus them) or selected some text.
                              const control =
                                e.target instanceof Element &&
                                e.target.closest('button, input, textarea, select, a, label');
                              if (!control && !window.getSelection()?.toString())
                                e.currentTarget
                                  .querySelector<HTMLElement>('.shots__label-btn')
                                  ?.focus({ preventScroll: true });
                            }}
                          >
                            {!readOnly && (
                              <td className="shots__select-col">
                                <Checkbox
                                  className="shots__checkbox"
                                  checked={isSelectedRow}
                                  onChange={() => toggleSelect(f.id)}
                                  aria-label={t('film.list.selectRow', { label })}
                                />
                              </td>
                            )}
                            <td className="shots__pic-col">
                              <FramePicture
                                assetId={f.assetId}
                                aspect={f.aspect}
                                boardAspect={boardAspect}
                                strokes={f.strokes}
                                shapes={f.shapes}
                                referenceOpacity={f.referenceOpacity}
                                pixels={240}
                              />
                              <CardReview elementId={f.id} withPins={false} />
                            </td>
                            <td className="shots__label">
                              <button
                                type="button"
                                className="shots__label-btn"
                                data-shot-row={f.id}
                                title={t('film.list.cardAria', { label })}
                                aria-expanded={isOpen}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openFrame(isOpen ? null : f.id);
                                }}
                                onKeyDown={(e) =>
                                  onShotKeyDown(e, () => openFrame(isOpen ? null : f.id))
                                }
                                // A button is clicked when Space is released: the panel must
                                // not toggle again, even where preventing keydown isn't enough.
                                onKeyUp={(e) => e.key === ' ' && e.preventDefault()}
                              >
                                {label}
                              </button>{' '}
                              <SetupChips setups={setups.get(f.id)} />
                              {(readOnly || !f.guestHidden) && (
                                <GuestVisibility store={store} element={f} />
                              )}
                              <FrameVisibilityButton store={store} frame={f} readOnly={readOnly} />
                            </td>
                            <td>
                              <ShotField
                                compact
                                label={t('film.frame.shot')}
                                value={f.shot}
                                catalog="shotSizes"
                                readOnly={readOnly}
                                onCommit={(shot) => set(f.id, { shot })}
                              />
                            </td>
                            <td>
                              <ShotField
                                compact
                                label={t('film.frame.angle')}
                                value={f.angle}
                                catalog="shotAngles"
                                readOnly={readOnly}
                                onCommit={(angle) => set(f.id, { angle })}
                              />
                            </td>
                            <td>
                              <ShotField
                                compact
                                label={t('film.frame.movement')}
                                value={f.movement}
                                catalog="shotMovements"
                                readOnly={readOnly}
                                onCommit={(movement) => set(f.id, { movement })}
                              />
                            </td>
                            <td>
                              <Cell
                                label={t('film.frame.lens')}
                                value={f.lens ?? ''}
                                readOnly={readOnly}
                                onCommit={(v) =>
                                  set(f.id, { lens: v.trim().slice(0, 60) || undefined })
                                }
                              />
                            </td>
                            <td className="shots__wide">
                              <Cell
                                label={t('film.frame.action')}
                                value={f.action ?? ''}
                                readOnly={readOnly}
                                multiline
                                onCommit={(v) => set(f.id, { action: v.trim() || undefined })}
                              />
                            </td>
                            <td className="shots__wide">
                              <Cell
                                label={t('film.frame.dialogue')}
                                value={f.dialogue ?? ''}
                                readOnly={readOnly}
                                multiline
                                onCommit={(v) => set(f.id, { dialogue: v.trim() || undefined })}
                              />
                            </td>
                            <td>
                              <Cell
                                label={t('film.frame.location')}
                                value={f.location ?? ''}
                                readOnly={readOnly}
                                onCommit={(v) =>
                                  set(f.id, {
                                    location: v.trim().slice(0, 200) || undefined,
                                  })
                                }
                              />
                            </td>
                            <td>
                              <Cell
                                label={t('film.frame.cast')}
                                value={(f.cast ?? []).join(', ')}
                                readOnly={readOnly}
                                onCommit={(v) => {
                                  const cast = [
                                    ...new Set(
                                      v
                                        .split(',')
                                        .map((c) => c.trim().slice(0, 80))
                                        .filter(Boolean),
                                    ),
                                  ].slice(0, 30);
                                  set(f.id, { cast: cast.length > 0 ? cast : undefined });
                                }}
                              />
                            </td>
                            <td>
                              <StatusSelect
                                value={f.status}
                                readOnly={readOnly}
                                label={t('film.frame.status')}
                                onCommit={(s) => set(f.id, { status: s })}
                              />
                              {f.approved && <StatusChip status="approved" />}
                            </td>
                          </tr>
                        );
                      })}
                    {!isCollapsed && canAddInGroup(g) && (
                      <tr className="shots__add-row">
                        <td colSpan={readOnly ? 11 : 12}>{addShotButton(g)}</td>
                      </tr>
                    )}
                  </tbody>
                );
              })}
            </table>
          )}
        </div>

        {/* On a phone the open frame panel covers the list, and the toolbar would cover it. */}
        {visibleSelectedIds.length > 0 && !readOnly && !(phone && currentFrame) && (
          <div
            role="toolbar"
            aria-label={t('film.list.bulkActions')}
            className="shots__bulk-toolbar"
          >
            <b>{t('film.list.selectedCount', { count: visibleSelectedIds.length })}</b>
            <Select
              aria-label={t('film.list.changeStatus')}
              value=""
              onChange={(e) => {
                const nextStatus = e as ShotDisplayStatus;
                if (nextStatus) bulkChangeStatus(nextStatus);
              }}
            >
              <option value="" disabled>
                {t('film.list.changeStatus')}
              </option>
              {SHOT_DISPLAY_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`film.status.${s}`)}
                </option>
              ))}
            </Select>

            {scenes.length > 0 && (
              <Select
                aria-label={t('film.list.moveToScene')}
                value=""
                onChange={(e) => {
                  const sceneId = e;
                  if (sceneId) bulkMoveToScene(sceneId);
                }}
              >
                <option value="" disabled>
                  {t('film.list.moveToScene')}
                </option>
                {scenes.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.number ? `${s.number}. ` : ''}
                    {s.title || slugline(s)}
                  </option>
                ))}
              </Select>
            )}

            <button
              type="button"
              className="shots__bulk-btn shots__bulk-btn--danger"
              onClick={bulkDelete}
            >
              {t('film.list.deleteSelected')}
            </button>
            <IconButton
              icon="close"
              className="shots__bulk-close"
              label={t('film.list.deselectAll')}
              onClick={() => setSelectedIds(new Set())}
            />
          </div>
        )}

        {currentFrame && !sidePanel.hidden && (
          <FramePanel
            key={currentFrame.id}
            store={store}
            userId={userId}
            frame={currentFrame}
            label={labels.get(currentFrame.id) ?? ''}
            boardAspect={boardAspect}
            projectId={projectId}
            boardId={boardId}
            readOnly={readOnly}
            id="shot-frame-panel"
            takeFocus={sidePanel.takeFocus || (phone && cardOrigin.current === currentFrame.id)}
            onClose={() => setSelected(null)}
            onDraw={() => setDrawing(currentFrame.id)}
            onDelete={() => remove([currentFrame.id])}
          />
        )}
      </div>

      <footer className="shots__footer">
        <span>
          <b>
            {hasActiveFilters || q
              ? t('film.list.shownShots', { shown: allFilteredFrames.length, count: frames.length })
              : t('film.list.totalShots', { count: allFilteredFrames.length })}
          </b>
        </span>
        <span className="shots__footer-dots">
          {statusCounts.length > 0 && <span>{statusName}</span>}
          {statusCounts.map(({ key, count }) => (
            <span key={key} className="shots__footer-dot-item">
              <span className={`shots__footer-dot shots__footer-dot--${key}`} />
              {t(`film.statusCount.${key}`, { count })}
            </span>
          ))}
        </span>
      </footer>
      {toast}

      {drawn && (
        <DrawingEditor
          store={store}
          frame={drawn}
          label={labels.get(drawn.id) ?? ''}
          boardAspect={boardAspect}
          readOnly={readOnly}
          userId={userId}
          projectId={projectId}
          boardId={boardId}
          frames={frames}
          labels={labels}
          onPick={setDrawing}
          onClose={() => setDrawing(null)}
        />
      )}
    </div>
  );
}

function Cell({
  label,
  value,
  onCommit,
  readOnly,
  multiline,
}: {
  label: string;
  value: string;
  onCommit: (value: string) => void;
  readOnly: boolean;
  multiline?: boolean;
}) {
  if (multiline) {
    return (
      <textarea
        key={value}
        className="shots__cell"
        defaultValue={value}
        aria-label={label}
        readOnly={readOnly}
        rows={2}
        onBlur={(e) => e.target.value !== value && onCommit(e.target.value)}
      />
    );
  }
  return (
    <input
      key={value}
      className="shots__cell"
      defaultValue={value}
      aria-label={label}
      readOnly={readOnly}
      onBlur={(e) => e.target.value !== value && onCommit(e.target.value)}
      onKeyDown={blurOnEnter}
    />
  );
}

/**
 * Quotes every field (RFC 4180). Text that a spreadsheet would run as a formula gets a
 * leading apostrophe, so a shared board cannot put one in someone else's sheet.
 */
export function toCsv(rows: string[][]): string {
  const field = (v: string) => {
    const safe = /^\s*[=+\-@|]|^[\t\r]/.test(v) ? `'${v}` : v;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  return rows.map((r) => r.map(field).join(',')).join('\r\n');
}

function downloadCsv(name: string, rows: string[][]) {
  // The byte order mark makes spreadsheet apps read the file as UTF-8.
  const blob = new Blob([`\uFEFF${toCsv(rows)}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name.replace(/[\\/:*?"<>|]/g, '_');
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
