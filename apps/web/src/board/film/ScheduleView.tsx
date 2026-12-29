// SPDX-License-Identifier: AGPL-3.0-only
import { linkedPlan, variantView } from '@inkadra/canvas-core';
import { getBoardAspect } from '@inkadra/doc-schema';
import {
  type Board,
  blockTarget,
  ShootingDayInput as DaySchema,
  type Person,
  type ProjectMember,
  type Schedule,
  type ScheduleBlock,
  type ShootingDay,
  type ShootingDayInput,
  withSceneCast,
} from '@inkadra/shared';
import {
  Button,
  Dialog,
  DialogActions,
  EmptyState,
  Icon,
  IconButton,
  Segmented,
} from '@inkadra/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, RequestError } from '../../lib/api.ts';
import { formatClock } from '../../lib/datetime.ts';
import { useIsPhone } from '../../lib/phone.ts';
import { setUnsaved } from '../../pwa/busy.ts';
import { CHARACTER_COLOURS } from '../plan/PlanDrawing.tsx';
import { plansOfScene } from '../plan/scenes.tsx';
import { dayBySetup, shotSetups } from '../plan/setups.ts';
import { insideDialog, isMac, isTyping } from '../shortcuts.ts';
import { type BoardStore, LOCAL } from '../store.ts';
import { useBoardAspect } from './aspect.ts';
import type { SheetScene } from './CallSheetModal.tsx';
import { CallSheetModal } from './CallSheetModal.tsx';
import {
  addDays,
  clockString,
  DENSITY,
  DENSITY_KEY,
  type Density,
  duplicateBlock,
  insertDrawnBlock,
  localDate,
  minutesLabel,
  moveDay,
  placeBlock,
  readChoice,
  SHOT_DRAG_TYPE,
  SIDE_KEY,
  sameScheduleInput as sameInput,
  saveChoice,
  sideOpen,
  weekDates,
  weekStart,
} from './calendar.ts';
import { locationsOfDay, plannedWrap } from './call-sheet.ts';
import { DayCallsPanel } from './DayCallsPanel.tsx';
import { dayCrew, useCrew } from './day-calls.ts';
import { useShotGroupBy } from './group-by.ts';
import { NeededItems } from './NeededItems.tsx';
import { neededForDay, sceneIdsOf, updateNeededRow } from './needed.ts';
import {
  type CalendarColumn,
  type CalendarDay,
  ConflictTag,
  type DayChange,
  ScheduleCalendar,
} from './ScheduleCalendar.tsx';
import {
  BlockEditor,
  DayPanel,
  type DayTab,
  MiniMonth,
  MoveDayDialog,
  QueueRail,
  ScheduleQueue,
  StaleChoice,
  SunLine,
} from './ScheduleParts.tsx';
import {
  castConflicts,
  clockLabel,
  conflictGroups,
  conflictNotes,
  newScheduleBlock,
  nowOnDay,
  whileVisible,
} from './schedule.ts';
import {
  type BlockLook,
  dayElements,
  lookOf,
  offersWhole,
  plannedKeys,
  type ScheduleSources,
  useScheduleSources,
  withLabels,
} from './schedule-sources.tsx';
import { useSlugline } from './storyboard-data.ts';
import { locationCoords, sunTimes } from './sun.ts';
import './film.css';
import './schedule.css';

export { SHOT_DRAG_TYPE };
export function resolveDroppedShot(
  payload: string,
  boardId: string,
  ids: readonly string[],
  readOnly: boolean,
): string | null {
  if (readOnly) return null;
  try {
    const value: unknown = JSON.parse(payload);
    if (
      typeof value !== 'object' ||
      value === null ||
      !('boardId' in value) ||
      !('shotId' in value)
    )
      return null;
    return value.boardId === boardId &&
      typeof value.shotId === 'string' &&
      ids.includes(value.shotId)
      ? value.shotId
      : null;
  } catch {
    return null;
  }
}

const byDate = (a: ShootingDay, b: ShootingDay) =>
  a.date.localeCompare(b.date) || a.id.localeCompare(b.id);

function inputOf(day: ShootingDay): ShootingDayInput {
  const { date, callTime, wrap, location, notes, blocks, calls } = day;
  // Calls come only to project members: without them the save leaves the stored ones alone.
  return { date, callTime, wrap, location, notes, blocks, ...(calls ? { calls } : {}) };
}

/** The day after the last shooting day; the first one goes on `first`. */
function nextDate(days: readonly ShootingDay[], first: string): string {
  const last = days.at(-1)?.date;
  return last ? addDays(last, 1) : first;
}

type Drafts = Record<string, { revision: number; draft: ShootingDayInput | null }>;

/**
 * Drafts not saved when the live schedule closed (another board, a version preview), with the
 * days they belong to, per person and board: reopening it brings them back and saves them.
 * shortcut: memory only, like offline board edits; a closed tab loses them after the warning.
 */
const keptDrafts = new Map<string, { days: ShootingDay[]; drafts: Drafts }>();
/** One step of undo: the days it changed, before and after. */
interface Step {
  key: string | undefined;
  at: number;
  days: Array<{
    id: string;
    day: ShootingDay;
    before: ShootingDayInput | null;
    after: ShootingDayInput | null;
  }>;
}
/** Typing in one field within this long is one step of undo. */
const COALESCE_MS = 1500;
/** An edit waits this long for the next before it is saved. */
const SAVE_DELAY = 600;
const RETRY_DELAY = 5000;

/** A draft for `day`, or none when it is back to the saved version. */
function withDraft(
  current: Drafts,
  day: ShootingDay,
  next: ShootingDayInput | null,
  pending = false,
): Drafts {
  const revision = current[day.id]?.revision ?? day.revision;
  if (!pending && revision === day.revision && next !== null && sameInput(next, inputOf(day))) {
    if (!current[day.id]) return current;
    const { [day.id]: _, ...rest } = current;
    return rest;
  }
  return { ...current, [day.id]: { revision, draft: next } };
}

export function ScheduleView({
  active = true,
  store,
  projectName,
  projectId,
  timeZone,
  shootingStart,
  datesStatus = 'ready',
  canEditCrew = false,
  boardId = '',
  userId,
  readOnly = false,
  boards = null,
  across = false,
  onSources,
  onOpenScene,
  onOpenTroupe,
}: {
  active?: boolean;
  store: BoardStore;
  boardTitle?: string;
  projectName?: string;
  projectId?: string;
  /** The project's clock for sunrise and sunset (`shootingZone`); the device's when none. */
  timeZone?: string | undefined;
  /** The project's first shooting date: where an empty calendar opens and its first day goes. */
  shootingStart?: string | null | undefined;
  /**
   * Whether the project's dates are in: an empty calendar waits while they load, and opens on
   * today when they failed or cannot be read (a grant on one board: no project in the list).
   */
  datesStatus?: 'loading' | 'ready' | 'error' | 'unavailable';
  /** A project editor: linking a cast name to an account writes the crew (decision 0091). */
  canEditCrew?: boolean;
  boardId?: string;
  userId?: string;
  readOnly?: boolean;
  /** The project's boards the person can read: the storyboards of the Production board. */
  boards?: readonly Board[] | null;
  /** The Production board: one calendar for every storyboard of the project (decision 0123). */
  across?: boolean;
  /** Told the storyboards read, for the Production board's call sheets export. */
  onSources?: ((sources: ScheduleSources) => void) | undefined;
  /** "Open in the storyboard" on a shot's block: its storyboard, scrolled to its scene. */
  onOpenScene?: (sceneId: string, boardId: string) => void;
  /** The empty "Convocazioni" tab links to the Troupe view. */
  onOpenTroupe?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const slugline = useSlugline();
  const [callSheetOpen, setCallSheetOpen] = useState(false);
  // Drafts are kept for a known person only. A saved-version preview is read only: it neither
  // takes nor keeps the live drafts.
  const keepKey = userId ? `${userId}:${boardId}` : '';
  const kept = readOnly || !keepKey ? undefined : keptDrafts.get(keepKey);
  const [days, setDays] = useState<ShootingDay[]>(() => kept?.days ?? []);
  // Unsaved edits per day, with the revision they started from. A draft is never dropped when
  // the server has a newer revision: it is flagged as stale until the user picks a version.
  const [drafts, setDrafts] = useState<Drafts>(() => kept?.drafts ?? {});
  const [selection, setSelection] = useState<{ day: string | null; block: string | null }>({
    day: null,
    block: null,
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState<DayTab>('day');
  const [people, setPeople] = useState<Person[]>([]);
  const [saving, setSaving] = useState<Record<string, boolean>>({});
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [retry, setRetry] = useState(0);
  const [history, setHistory] = useState<{ past: Step[]; future: Step[] }>({
    past: [],
    future: [],
  });
  const phone = useIsPhone();
  const crew = useCrew(projectId, boardId);
  const [chosenView, setView] = useState<'week' | 'day'>('week');
  const view = phone ? 'day' : chosenView;
  // Personal choices kept in this browser: the grid's density and the month and queue column.
  const [density, setDensity] = useState<Density>(() =>
    readChoice(DENSITY_KEY) === 'comfy' ? 'comfy' : 'compact',
  );
  const [sideChoice, setSideChoice] = useState(() => readChoice(SIDE_KEY));
  /** What waited in the queue when the plan opened: the column's default, kept while here. */
  const [waitingAtOpen, setWaitingAtOpen] = useState<number | null>(null);
  const [monthOpen, setMonthOpen] = useState<DOMRect | null>(null);
  // The day whose "N conflicts" note is open.
  const [hotDay, setHotDay] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [popover, setPopover] = useState<{
    day: string;
    block: string;
    rect: DOMRect;
    focusTitle?: boolean;
  } | null>(null);
  const [sheet, setSheet] = useState<'queue' | 'day' | 'block' | null>(null);
  useEffect(() => {
    if (active) return;
    setSheet(null);
    setPopover(null);
    setCallSheetOpen(false);
  }, [active]);
  // A day dragged by its heading: the date it would land on, also marked in the month.
  const [dayTarget, setDayTarget] = useState<string | null>(null);
  const [movingDay, setMovingDay] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<
    { kind: 'day'; id: string } | { kind: 'block'; day: string; id: string } | null
  >(null);
  // What was open to edit closes when the board becomes read-only; the drafts of the days stay.
  useEffect(() => {
    if (!readOnly) return;
    setMovingDay(null);
    setPendingDelete(null);
  }, [readOnly]);
  const path = `/boards/${boardId}/schedule`;
  const daysRef = useRef(days);
  daysRef.current = days;
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  // Closing the live schedule keeps its unsaved drafts for when it opens again.
  useEffect(
    () => () => {
      if (!keepKey) return;
      if (Object.keys(draftsRef.current).length > 0)
        keptDrafts.set(keepKey, { days: daysRef.current, drafts: draftsRef.current });
      else if (!readOnlyRef.current) keptDrafts.delete(keepKey);
    },
    [keepKey],
  );
  // The boards the blocks point to: on the Production board, the storyboards it opens.
  const referencedKey = [
    ...new Set(
      days.flatMap((day) =>
        day.blocks.flatMap((block) => blockTarget(block, day.boardId)?.boardId ?? []),
      ),
    ),
  ]
    .sort()
    .join(' ');
  const referenced = useMemo(() => referencedKey.split(' ').filter(Boolean), [referencedKey]);
  const { sources, docs, openLive } = useScheduleSources({
    store,
    boardId,
    boards,
    across,
    referenced,
    active,
  });
  const sourcesRef = useRef<ScheduleSources>(sources);
  sourcesRef.current = sources;
  useEffect(() => onSources?.(sources), [onSources, sources]);
  const { groups, frames, labels } = sources;
  const unavailable = t('schedule.unavailable');
  const look = (block: ScheduleBlock): BlockLook | null => lookOf(block, sources, unavailable);
  /** The name of a block: its frame ("12A · action"), its scene, else its title or type. */
  const blockTitle = (block: ScheduleBlock): string => {
    const seen = look(block);
    if (!seen) return block.title || t(`schedule.types.${block.type}`);
    if (block.type === 'scene' && !block.shotId) {
      const name = seen.scene ? slugline(seen.scene) || seen.scene.title.trim() : '';
      return (
        [seen.label && t('schedule.sceneShort', { number: seen.label }), name]
          .filter(Boolean)
          .join(' · ') || t('schedule.missingScene')
      );
    }
    if (seen.missing)
      return seen.label
        ? `${seen.label} · ${t('schedule.missingShot')}`
        : t('schedule.missingShot');
    if (!seen.frame) return seen.label || t('schedule.missingShot');
    return seen.frame.action ? `${seen.label} · ${seen.frame.action}` : seen.label;
  };
  /** A frame or scene of a source, by its board, as the queue and the drops name it. */
  const frameKey = (frameId: string) =>
    `shot:${sources.boardOf.get(frameId) ?? boardId}/${frameId}`;

  // Who brings what: the project's members, as on the to-do cards.
  useEffect(() => {
    if (!projectId) return;
    let alive = true;
    api.get<{ items: ProjectMember[] }>(`/projects/${projectId}/members`).then(
      (r) => alive && setPeople(r.items.map((m) => ({ ...m.user, email: null }))),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [projectId]);

  // Shooting days are saved over the API, not in the live board: they are fetched again while
  // the tab is in view and after a conflict, so there is no manual reload.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is the Retry button.
  useEffect(() => {
    let active = true;
    const fetchDays = (initial: boolean) => {
      if (initial) setLoading(true);
      const started = new Map(daysRef.current.map((day) => [day.id, day.revision]));
      api
        .get<Schedule>(path)
        .then((data) => {
          if (!active) return;
          // A GET that started before a save can answer after it: keep the newer revision.
          setDays((current) =>
            [
              ...data.items,
              ...current
                .filter(
                  (day) =>
                    !data.items.some((item) => item.id === day.id) &&
                    (day.revision === 0 ||
                      !started.has(day.id) ||
                      day.revision > (started.get(day.id) ?? 0) ||
                      draftsRef.current[day.id]),
                )
                .map((day) =>
                  draftsRef.current[day.id] &&
                  started.has(day.id) &&
                  day.revision === started.get(day.id)
                    ? { ...day, revision: 0, updatedBy: null }
                    : day,
                ),
            ]
              .map((item) => {
                const mine = current.find((day) => day.id === item.id);
                return mine &&
                  data.items.some((day) => day.id === item.id) &&
                  mine.revision > item.revision
                  ? mine
                  : item;
              })
              .sort(byDate),
          );
          // A stale draft that already matches the server copy has nothing left to keep.
          setDrafts((current) => {
            const next = { ...current };
            let changed = false;
            for (const item of data.items) {
              const saved = next[item.id];
              if (
                saved &&
                saved.revision !== item.revision &&
                saved.draft !== null &&
                sameInput(saved.draft, inputOf(item))
              ) {
                delete next[item.id];
                changed = true;
              }
            }
            return changed ? next : current;
          });
          if (initial) setLoadError(false);
        })
        .catch(() => {
          if (active && initial) setLoadError(true);
        })
        .finally(() => {
          if (active && initial) setLoading(false);
        });
    };
    fetchDays(refresh === 0);
    const stop = whileVisible(() => fetchDays(false));
    return () => {
      active = false;
      stop();
    };
  }, [path, refresh, attempt]);

  const drafted: CalendarDay[] = useMemo(
    () =>
      days
        .filter(
          (day) => drafts[day.id]?.draft !== null || drafts[day.id]?.revision !== day.revision,
        )
        .map((day, index) => {
          const saved = drafts[day.id];
          return {
            day,
            index,
            dirty: !!saved,
            stale: !!saved && saved.revision !== day.revision,
            draft: saved?.draft ?? inputOf(day),
          };
        }),
    [days, drafts],
  );
  // With the cast of each scene block's scene, as the call sheet reads them (decision 0123).
  const withCast = useMemo(
    () => drafted.map((d) => withSceneCast(d.draft, sources.byId)),
    [drafted, sources.byId],
  );
  const conflicts = useMemo(() => castConflicts(withCast), [withCast]);
  // Frames and scenes already planned, by board and id (decision 0123).
  const scheduled = plannedKeys(
    drafted.flatMap((d) => d.draft.blocks),
    boardId,
  );
  const now = useMinute(true);
  const today = localDate(now);
  // The calendar opens on the day being shot, else the next shooting day, else the last one.
  // Picked once, when the days arrive: it must not move under someone reading it.
  // Without days it waits while the project's dates load: an empty calendar must not settle on
  // today before they arrive. Failed or unreadable dates open it on today.
  if (focus === null && !loading && (drafted.length > 0 || datesStatus !== 'loading')) {
    const current = drafted.find((d) => nowOnDay(d.draft, plannedWrap(d.draft), now) !== null);
    const next = drafted.find((d) => d.draft.date >= today) ?? drafted.at(-1);
    setFocus((current ?? next)?.draft.date ?? shootingStart ?? today);
  }
  const focusDate = focus ?? today;
  const shootingDates = new Set(drafted.map((d) => d.draft.date));
  const selectedDate = drafted.find((d) => d.day.id === selection.day)?.draft.date;
  // A Saturday or Sunday picked in the month, or holding the selected day, gets its column.
  const dates =
    view === 'week'
      ? weekDates(focusDate, new Set([...shootingDates, focusDate, selectedDate ?? focusDate]))
      : [focusDate];
  const columns = dates.flatMap((date): CalendarColumn[] => {
    const on = drafted.filter((d) => d.draft.date === date);
    return on.length ? on.map((entry) => ({ date, entry })) : [{ date, entry: null }];
  });
  const selectedEntry =
    drafted.find((d) => d.day.id === selection.day) ??
    drafted.find((d) => d.draft.date === focusDate) ??
    null;
  // The storyboards the selected day plans open live (#826): its call sheet ticks their items.
  const selectedBoardsKey = across
    ? [
        ...new Set(
          selectedEntry?.draft.blocks.flatMap(
            (block) => blockTarget(block, boardId)?.boardId ?? [],
          ) ?? [],
        ),
      ].join(' ')
    : '';
  useEffect(() => openLive(selectedBoardsKey.split(' ')), [selectedBoardsKey, openLive]);
  const disabled = readOnly || busy;
  const dayLong = (date: string, options: Intl.DateTimeFormatOptions) => {
    const time = Date.parse(`${date}T00:00:00Z`);
    return Number.isNaN(time)
      ? date
      : new Intl.DateTimeFormat(i18n.language, { ...options, timeZone: 'UTC' }).format(time);
  };
  const pendingEntry =
    pendingDelete?.kind === 'day' && drafted.find((d) => d.day.id === pendingDelete.id);
  const dayName = (entry: CalendarDay) =>
    `${t('schedule.dayNumber', { n: entry.index + 1 })} · ${dayLong(entry.draft.date, { weekday: 'short', day: 'numeric', month: 'short' })}`;

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // --- Edits, undo and redo -------------------------------------------------------------------

  /** Every edit of a day goes through here: one step of undo, saved on its own after a moment. */
  const commit = (edits: DayChange[], key?: string) => {
    if (readOnly || !edits.length) return;
    // Every save keeps each block's label as last seen, for readers who cannot open its
    // storyboard (decision 0123).
    const changes = edits.map((change) => ({
      ...change,
      next: {
        ...change.next,
        blocks: change.next.blocks.map((block) => withLabels(block, sourcesRef.current)),
      },
    }));
    const current = draftsRef.current;
    const step: Step = {
      key,
      at: Date.now(),
      days: changes.map(({ day, next }) => ({
        id: day.id,
        day,
        before: day.revision === 0 ? null : (current[day.id]?.draft ?? inputOf(day)),
        after: next,
      })),
    };
    let next = current;
    for (const change of changes)
      next = withDraft(next, change.day, change.next, !!saving[change.day.id]);
    draftsRef.current = next;
    setDrafts(next);
    setHistory(({ past }) => {
      const last = past.at(-1);
      // Typing in one field is one step, from its first letter.
      if (
        key &&
        last?.key === key &&
        step.at - last.at < COALESCE_MS &&
        last.days.length === step.days.length
      ) {
        const merged = {
          ...last,
          at: step.at,
          days: last.days.map((d, i) => ({ ...d, after: step.days[i]?.after ?? d.after })),
        };
        return { past: [...past.slice(0, -1), merged], future: [] };
      }
      return { past: [...past, step].slice(-200), future: [] };
    });
  };
  const travel = (direction: 'undo' | 'redo') => {
    if (readOnly) return;
    const from = direction === 'undo' ? history.past : history.future;
    const step = from.at(-1);
    if (!step) return;
    const blocked = step.days.some((change) => {
      const day = daysRef.current.find((item) => item.id === change.id);
      const draft = draftsRef.current[change.id];
      if (day && draft && draft.revision !== day.revision) return true;
      const current = draft ? draft.draft : day ? inputOf(day) : null;
      return !sameInput(current, direction === 'undo' ? change.after : change.before);
    });
    if (blocked) {
      setError(t('schedule.conflict'));
      return;
    }
    let next = draftsRef.current;
    for (const change of step.days) {
      let day = daysRef.current.find((item) => item.id === change.id);
      if (!day) {
        day = { ...change.day, revision: 0 };
        const restored = day;
        setDays((current) => [...current, restored].sort(byDate));
      }
      // Undo must never silently rebase an unresolved conflict.
      if (next[day.id] && next[day.id]?.revision !== day.revision) return;
      next = withDraft(
        next,
        day,
        direction === 'undo' ? change.before : change.after,
        !!saving[day.id],
      );
    }
    draftsRef.current = next;
    setDrafts(next);
    setHistory(({ past, future }) =>
      direction === 'undo'
        ? { past: past.slice(0, -1), future: [...future, step] }
        : { past: [...past, step], future: future.slice(0, -1) },
    );
    setPopover(null);
    setNotice(t(direction === 'undo' ? 'schedule.undone' : 'schedule.redone'));
  };
  const travelRef = useRef(travel);
  travelRef.current = travel;
  // Ctrl+Z and Ctrl+Shift+Z (or Ctrl+Y) outside text fields, which keep their own undo.
  // An untouched (empty) input inside the quick block popover still lets Ctrl+Z undo creation.
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      const mod = isMac() ? event.metaKey : event.ctrlKey;
      if (!mod || event.altKey) return;
      const target = event.target;
      const inPopover = target instanceof Element && !!target.closest('.schedule__popover');
      const emptyInput =
        (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) &&
        target.value === '';
      if (isTyping(target) && !(inPopover && emptyInput)) return;
      // A modal dialog, or a menu the key was pressed in (New block), keeps ⌘Z from the schedule.
      if (document.querySelector('dialog[open]') || (insideDialog(target) && !inPopover)) return;
      const key = event.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      event.preventDefault();
      travelRef.current(key === 'y' || event.shiftKey ? 'redo' : 'undo');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active]);

  // --- Saving on its own ----------------------------------------------------------------------

  const savingRef = useRef(false);
  const saveDays = async (ready: ShootingDay[]) => {
    if (savingRef.current) return;
    const changes = ready.flatMap((day) => {
      const entry = draftsRef.current[day.id];
      return entry ? [{ id: day.id, revision: entry.revision, input: entry.draft }] : [];
    });
    if (!changes.length) return;
    savingRef.current = true;
    setSaving(Object.fromEntries(changes.map((change) => [change.id, true])));
    try {
      const first = changes[0];
      const result =
        changes.length === 1 && first && first.revision > 0 && first.input
          ? {
              items: [
                await api.put<ShootingDay>(`${path}/${first.id}`, {
                  ...first.input,
                  revision: first.revision,
                }),
              ],
              deleted: [] as string[],
            }
          : await api.post<{ items: ShootingDay[]; deleted: string[] }>(`${path}/edit`, {
              changes,
            });
      setDays((current) => {
        const items = new Map(result.items.map((day) => [day.id, day]));
        return current
          .flatMap((day) => {
            if (result.deleted.includes(day.id)) {
              // Undo during an in-flight deletion recreates the day on the next save.
              const pending = draftsRef.current[day.id]?.draft;
              return pending ? [{ ...day, revision: 0 }] : [];
            }
            const saved = items.get(day.id);
            return [saved && saved.revision >= day.revision ? saved : day];
          })
          .sort(byDate);
      });
      setDrafts((current) => {
        const next = { ...current };
        for (const change of changes) {
          const entry = next[change.id];
          if (!entry) continue;
          if (sameInput(entry.draft, change.input)) delete next[change.id];
          else
            next[change.id] = {
              ...entry,
              revision: result.items.find((day) => day.id === change.id)?.revision ?? 0,
            };
        }
        draftsRef.current = next;
        return next;
      });
      setFailed({});
      setSavedAt(new Date());
    } catch (err) {
      if (err instanceof RequestError && err.status === 409) {
        setFailed({});
        setRefresh((n) => n + 1);
      } else setFailed(Object.fromEntries(changes.map((change) => [change.id, true])));
    } finally {
      savingRef.current = false;
      setSaving({});
    }
  };
  const saveRef = useRef(saveDays);
  saveRef.current = saveDays;
  const failedAny = Object.keys(failed).length > 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `retry` asks for an attempt now.
  useEffect(() => {
    if (readOnly || savingRef.current) return;
    const ready = days.filter((day) => drafts[day.id]);
    // One gesture may touch several dates: commit all drafts or none, including conflicts.
    if (
      !ready.length ||
      ready.some((day) => {
        const entry = drafts[day.id];
        return (
          !entry ||
          entry.revision !== day.revision ||
          (entry.draft !== null && !DaySchema.safeParse(entry.draft).success)
        );
      })
    )
      return;
    const delay = ready.some((day) => failed[day.id]) ? RETRY_DELAY : SAVE_DELAY;
    const timer = window.setTimeout(() => void saveRef.current(ready), delay);
    return () => window.clearTimeout(timer);
  }, [days, drafts, saving, failed, readOnly, retry]);
  // Back online: try again at once.
  useEffect(() => {
    const online = () => setFailed({});
    window.addEventListener('online', online);
    return () => window.removeEventListener('online', online);
  }, []);
  const unsaved = Object.keys(drafts).length > 0;
  // Closing the tab with edits not yet on the server asks first, also once this view is closed
  // and its drafts are kept: no cleanup, the next view of this board clears it once saved.
  useEffect(() => {
    if (!readOnly) setUnsaved(`schedule:${keepKey}`, unsaved);
  }, [unsaved, keepKey, readOnly]);
  const staleCount = drafted.filter((d) => d.stale).length;
  const savingAny = Object.keys(saving).length > 0;

  async function write(action: () => Promise<void>) {
    if (busy || readOnly) return;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      const conflict = err instanceof RequestError && err.status === 409;
      setError(t(conflict ? 'schedule.conflict' : 'schedule.saveError'));
      if (conflict) setRefresh((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }
  const dropDraft = (day: ShootingDay) => {
    setDrafts(({ [day.id]: _, ...rest }) => rest);
    if (day.revision === 0) setDays((current) => current.filter((item) => item.id !== day.id));
  };
  // "Keep mine": the draft is rebased on the server revision, so it is saved over it.
  const keepDraft = (day: ShootingDay) =>
    setDrafts((current) => {
      const saved = current[day.id];
      return saved ? { ...current, [day.id]: { ...saved, revision: day.revision } } : current;
    });
  const addDay = () =>
    write(async () => {
      const free = view === 'day' && !shootingDates.has(focusDate);
      const day = await api.post<ShootingDay>(path, {
        // The first day goes on the date picked in the month: the project's start until then.
        date: free ? focusDate : nextDate(days, focusDate),
        callTime: '08:00',
        wrap: null,
        location: '',
        notes: '',
        blocks: [],
      });
      setDays((current) => [...current, day].sort(byDate));
      setSelection({ day: day.id, block: null });
      setFocus(day.date);
      setTab('day');
    });
  const findEntry = (id: string) => drafted.find((d) => d.day.id === id);
  /** A new shot block for a frame of the queue, pointing at its storyboard (decision 0123). */
  const shotBlock = (shotId: string): ScheduleBlock | null => {
    const frame = frames.find((item) => item.id === shotId);
    if (!frame) return null;
    const from = sources.boardOf.get(shotId) ?? boardId;
    return withLabels(
      {
        ...newScheduleBlock('shot', shotId),
        ...(from !== boardId ? { shotBoardId: from } : {}),
        cast: frame.cast ?? [],
      },
      sources,
    );
  };
  /** A shot from the queue, at `minute` or at the end of the day. */
  const addShot = (target: CalendarDay | null, shotId: string, minute?: number) => {
    if (!target || disabled || scheduled.has(frameKey(shotId))) return;
    const { day, draft, stale } = target;
    if (stale) {
      setError(t('schedule.staleBlocked', { day: dayName(target) }));
      return;
    }
    const block = shotBlock(shotId);
    if (!block) return;
    const next =
      minute === undefined || !Number.isFinite(minute)
        ? { ...draft, blocks: [...draft.blocks, block] }
        : placeBlock(draft, block, minute, false);
    commit([{ day, next }]);
    setSelection({ day: day.id, block: block.id });
    // The day may be off-screen: say where the shot went.
    setNotice(t('schedule.addedTo', { shot: labels.get(shotId) ?? '', day: dayName(target) }));
  };
  /**
   * A scene of the queue as a whole, drawn or not (decision 0123, answer 4): one block with the
   * cast of its frames, at the end of the selected day.
   */
  const addScene = (target: CalendarDay | null, from: string, sceneId: string) => {
    if (!target || disabled || scheduled.has(`scene:${from}/${sceneId}`)) return;
    if (target.stale) {
      setError(t('schedule.staleBlocked', { day: dayName(target) }));
      return;
    }
    const group = groups.find((g) => g.boardId === from && g.scene?.id === sceneId);
    if (!group?.scene) return;
    const cast = [
      ...new Map(
        group.frames
          .flatMap((f) => f.cast ?? [])
          .map((n) => [n.trim().toLocaleLowerCase(), n.trim()]),
      ).values(),
    ].slice(0, 100);
    const block = withLabels(
      {
        ...newScheduleBlock('scene'),
        sceneId,
        ...(from !== boardId ? { sceneBoardId: from } : {}),
        duration: Math.min(1440, Math.max(30, group.frames.length * 30)),
        cast,
      },
      sources,
    );
    commit([
      { day: target.day, next: { ...target.draft, blocks: [...target.draft.blocks, block] } },
    ]);
    setSelection({ day: target.day.id, block: block.id });
    setNotice(t('schedule.addedTo', { shot: blockTitle(block), day: dayName(target) }));
  };
  /** A frame dragged from the queue: its storyboard among those read, and its id. */
  const droppedShot = (payload: string): string | null => {
    for (const source of sources.list) {
      const id = resolveDroppedShot(
        payload,
        source.boardId,
        frames.filter((f) => sources.boardOf.get(f.id) === source.boardId).map((f) => f.id),
        disabled,
      );
      if (id) return id;
    }
    return null;
  };
  const dropOnFreeDay = (
    date: string,
    minute: number,
    fixed: boolean,
    fromId: string | null,
    blockId: string | null,
    payload?: string,
  ) => {
    if (disabled || shootingDates.has(date)) return;
    const from = fromId ? findEntry(fromId) : null;
    const shotId = payload ? droppedShot(payload) : null;
    const block = from
      ? from.draft.blocks.find((item) => item.id === blockId)
      : shotId && !scheduled.has(frameKey(shotId))
        ? shotBlock(shotId)
        : null;
    if (!block || from?.stale) return;
    createDay(date, minute, fixed, block, from ?? null);
    setNotice(t('schedule.addedTo', { shot: blockTitle(block), day: date }));
  };
  /**
   * A shooting day created by a drop or a drawn block on a free date, called when the block
   * starts. Creation and the source edit share one undo step (0089).
   */
  const createDay = (
    date: string,
    minute: number,
    fixed: boolean,
    block: ScheduleBlock,
    from: CalendarDay | null,
  ) => {
    const input: ShootingDayInput = {
      date,
      callTime: clockString(Math.max(0, Math.min(1439, minute))),
      wrap: null,
      location: '',
      notes: '',
      blocks: [],
    };
    const day: ShootingDay = {
      ...input,
      id: crypto.randomUUID(),
      projectId: projectId ?? '',
      boardId,
      revision: 0,
    };
    const next = placeBlock(input, block, Math.max(0, minute), fixed);
    setDays((current) => [...current, day].sort(byDate));
    commit([
      ...(from
        ? [
            {
              day: from.day,
              next: {
                ...from.draft,
                blocks: from.draft.blocks.filter((item) => item.id !== block.id),
              },
            },
          ]
        : []),
      { day, next },
    ]);
    setSelection({ day: day.id, block: block.id });
    return day.id;
  };
  /** A block drawn on empty time (phase 2), of the type picked in the menu. */
  const createBlock = (
    entry: CalendarDay | null,
    date: string,
    start: number,
    end: number,
    type: ScheduleBlock['type'],
    anchorRect?: DOMRect,
  ): string | null => {
    if (disabled) return null;
    if (entry?.stale) {
      setError(t('schedule.staleBlocked', { day: dayName(entry) }));
      return null;
    }
    const block = { ...newScheduleBlock(type), duration: end - start };
    let targetDayId: string;
    if (entry) {
      commit([{ day: entry.day, next: insertDrawnBlock(entry.draft, block, start) }]);
      setSelection({ day: entry.day.id, block: block.id });
      targetDayId = entry.day.id;
    } else targetDayId = createDay(date, start, false, block, null);
    if (!phone) {
      if (view === 'day') setTab('block');
      else if (anchorRect)
        setPopover({ day: targetDayId, block: block.id, rect: anchorRect, focusTitle: true });
    }
    setNotice(
      t('schedule.created', {
        type: t(`schedule.types.${type}`),
        start: clockLabel(start),
        end: clockLabel(end),
      }),
    );
    return block.id;
  };
  /** A whole day to another date with its blocks (phase 3); a day already there swaps. */
  const moveDayTo = (id: string, date: string) => {
    if (disabled || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    const changes = moveDay(drafted, id, date);
    const stale = changes.find((change) => change.entry.stale);
    if (stale) {
      setError(t('schedule.staleBlocked', { day: dayName(stale.entry) }));
      return;
    }
    const moved = changes[0];
    if (!moved) return;
    commit(changes.map((change) => ({ day: change.entry.day, next: change.next })));
    setSelection({ day: id, block: null });
    setFocus(date);
    const from = dayLong(moved.entry.draft.date, { weekday: 'short', day: 'numeric' });
    const to = dayLong(date, { weekday: 'short', day: 'numeric' });
    setNotice(t(changes.length > 1 ? 'schedule.daysSwapped' : 'schedule.dayMoved', { from, to }));
  };
  const addBlock = (target: CalendarDay | null) => {
    if (!target || disabled) return;
    const block = newScheduleBlock('setup');
    commit([
      { day: target.day, next: { ...target.draft, blocks: [...target.draft.blocks, block] } },
    ]);
    setSelection({ day: target.day.id, block: block.id });
    setTab('block');
    if (phone) setSheet('block');
  };
  const removeBlock = (dayId: string, blockId: string, ask = true) => {
    const entry = findEntry(dayId);
    const block = entry?.draft.blocks.find((item) => item.id === blockId);
    if (!entry || !block || readOnly) return;
    // An empty block carries nothing to lose: drop it without asking.
    if (ask && (block.title.trim() || blockTarget(block, boardId))) {
      setPendingDelete({ kind: 'block', day: dayId, id: blockId });
      return;
    }
    commit([
      {
        day: entry.day,
        next: { ...entry.draft, blocks: entry.draft.blocks.filter((b) => b.id !== blockId) },
      },
    ]);
    setSelection({ day: dayId, block: null });
    setPopover(null);
    if (sheet === 'block') setSheet(null);
    setNotice(t('schedule.blockRemoved'));
  };
  const duplicate = (dayId: string, blockId: string) => {
    const entry = findEntry(dayId);
    if (!entry || readOnly) return;
    const { day: next, id } = duplicateBlock(entry.draft, blockId);
    if (!id) return;
    commit([{ day: entry.day, next }]);
    setSelection({ day: dayId, block: id });
    setNotice(t('schedule.duplicated'));
  };
  const moveToDay = (fromId: string, blockId: string, toId: string) => {
    const from = findEntry(fromId);
    const to = findEntry(toId);
    const block = from?.draft.blocks.find((item) => item.id === blockId);
    if (!from || !to || !block || from === to || readOnly) return;
    commit([
      {
        day: from.day,
        next: { ...from.draft, blocks: from.draft.blocks.filter((b) => b.id !== blockId) },
      },
      {
        day: to.day,
        next: { ...to.draft, blocks: [...to.draft.blocks, { ...block, start: null }] },
      },
    ]);
    setSelection({ day: toId, block: blockId });
    setFocus(to.draft.date);
    setPopover(null);
    setNotice(t('schedule.movedTo', { day: dayName(to) }));
  };

  const callSheetShots = new Map(
    groups.flatMap(({ scene, frames: items }) =>
      items.map((frame) => [
        frame.id,
        {
          label: labels.get(frame.id) ?? '',
          action: frame.action?.trim(),
          scene: scene?.number,
          slugline: scene ? slugline(scene) : undefined,
        },
      ]),
    ),
  );
  // Character cards of the board and names already in the storyboard or the plan, offered
  // while typing the cast of a block. On the Production board, of every storyboard read.
  const snap = sources;
  // The setups of the set plans each shot belongs to (decision 0104).
  const setups = useMemo(() => shotSetups([...snap.byId.values()], t), [snap, t]);
  // "Group by: Setup", this person's grouping of shots, shared with the shot list (decision
  // 0115). A board with no setups offers nothing and groups nothing.
  const [groupBy, setGroupBy] = useShotGroupBy();
  const bySetup = groupBy === 'setup' && setups.size > 0;
  const chooseBySetup = (on: boolean) => setGroupBy(on ? 'setup' : 'scene');
  /** A day's shots under their setups, in the day's order; omitted scenes left out (0082). */
  const daySetups = (entry: CalendarDay) => {
    const groups = dayBySetup(entry.draft.blocks, snap.byId, setups);
    if (!groups.length) return null;
    return (
      <div className="schedule__day-setups">
        {groups.map(({ setup, shots: list }) => (
          <section
            key={setup?.planId ?? 'none'}
            className="schedule__setup"
            aria-label={setup ? setup.name : t('film.list.noSetup')}
          >
            <h4
              className="schedule__setup-title"
              title={setup ? `${setup.plan} · ${setup.name}` : undefined}
            >
              {setup && <Icon name="map" size={11} />}
              <span>{setup ? setup.name : t('film.list.noSetup')}</span>
            </h4>
            {list.map(({ block }) => (
              <button
                key={block.id}
                type="button"
                className="schedule__day-shot"
                onClick={() => openBlock(entry.day.id, block.id, null)}
              >
                {/* As the calendar names it: its label and action, else "Missing shot". */}
                {blockTitle(block)}
              </button>
            ))}
          </section>
        ))}
      </div>
    );
  };
  const castSuggestions = [
    ...new Map(
      [
        ...[...snap.byId.values()].flatMap((el) => (el.type === 'character' ? [el.name] : [])),
        ...frames.flatMap((frame) => frame.cast ?? []),
        ...drafted.flatMap(({ draft }) => draft.blocks.flatMap((block) => block.cast)),
      ]
        .filter((name) => name.trim())
        .map((name) => [name.trim().toLocaleLowerCase(), name.trim()]),
    ).values(),
  ].sort((a, b) => a.localeCompare(b));
  const neededOf = (day: ShootingDayInput) => neededForDay(day, snap.byId.values());
  const boardAspect = useBoardAspect(store.doc);
  /** The aspect of the storyboard an element is read from. */
  const aspectOf = (id: string) => {
    const from = sources.list.find((s) => s.boardId === sources.boardOf.get(id));
    return from ? (getBoardAspect(from.store.doc) ?? boardAspect) : boardAspect;
  };
  /** The scenes a day shoots, in order, with their frames and set plan (#335 round 6, i). */
  const scenesOf = (day: ShootingDayInput): SheetScene[] => {
    // Its shot blocks' scenes and its scene blocks', each read from its own storyboard.
    const ids = sceneIdsOf(day, snap.byId);
    return ids.flatMap((id) => {
      const scene = snap.byId.get(id);
      if (scene?.type !== 'scene') return [];
      const plan = plansOfScene(snap.byId.values(), id)[0];
      const base = plan?.variantOf ? snap.byId.get(plan.variantOf) : undefined;
      const shot = groups.find((g) => g.scene?.id === id)?.frames ?? [];
      return [
        {
          id,
          title: t('needed.sceneNumber', { number: scene.number }),
          heading: slugline(scene),
          frames: shot.slice(0, 3).map((frame) => ({
            id: frame.id,
            label: labels.get(frame.id) ?? '',
            frame,
          })),
          // Its links read from the board's cards: the call sheet is for the team (decision 0111).
          plan: plan
            ? linkedPlan(base?.type === 'plan' ? variantView(plan, base) : plan, snap.byId, {
                palette: CHARACTER_COLOURS,
              })
            : plan,
          boardAspect: aspectOf(id),
        },
      ];
    });
  };
  const sunOf = (draft: ShootingDayInput) => {
    const coords = locationCoords(draft.location);
    return coords ? sunTimes(draft.date, coords.lat, coords.lng, timeZone) : null;
  };

  // --- Navigation -----------------------------------------------------------------------------

  const step = (direction: -1 | 1) => {
    if (view === 'day') setFocus(addDays(focusDate, direction));
    else setFocus(addDays(weekStart(focusDate), direction * 7));
    setPopover(null);
  };
  // Google Calendar navigation shortcuts: T (today), D (day), W (week), K (prev), J (next).
  const navRef = useRef<(event: KeyboardEvent) => void>(() => {});
  navRef.current = (event) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
      return;
    if (isTyping(event.target) || insideDialog(event.target)) return;
    if (document.querySelector('dialog[open], [role="menu"], .schedule__popover')) return;
    const key = event.key.toLowerCase();
    if (key === 't') {
      event.preventDefault();
      if (!loading) {
        setFocus(today);
        setPopover(null);
      }
    } else if (key === 'd' && !phone) {
      event.preventDefault();
      setView('day');
      setPopover(null);
    } else if (key === 'w' && !phone) {
      event.preventDefault();
      setView('week');
      setPopover(null);
    } else if (key === 'k') {
      event.preventDefault();
      step(-1);
    } else if (key === 'j') {
      event.preventDefault();
      step(1);
    }
  };
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => navRef.current(event);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active]);
  const rangeText = (month: 'long' | 'short', year: { year?: 'numeric' }) => {
    if (view === 'day')
      return dayLong(focusDate, { weekday: month, day: 'numeric', month, ...year });
    const first = dates[0] ?? focusDate;
    const last = dates.at(-1) ?? focusDate;
    const sameMonth = first.slice(0, 7) === last.slice(0, 7);
    return `${dayLong(first, sameMonth ? { day: 'numeric' } : { day: 'numeric', month })} – ${dayLong(last, { day: 'numeric', month, ...year })}`;
  };
  const rangeTitle = rangeText('long', { year: 'numeric' });
  // A narrow bar shows the days as the calendar's labels write them; the full title stays its name.
  const range = (
    <>
      <span className="schedule__range-long">{rangeTitle}</span>
      <span className="schedule__range-short" aria-hidden="true">
        {rangeText('short', {})}
      </span>
    </>
  );
  const openDay = (entry: CalendarDay | null, date: string) => {
    setSelection({ day: entry?.day.id ?? null, block: null });
    setFocus(date);
    setPopover(null);
    if (phone) {
      if (entry) setSheet('day');
    } else setView('day');
    setTab('day');
  };
  const openBlock = (dayId: string, blockId: string, rect: DOMRect | null) => {
    const entry = findEntry(dayId);
    setSelection({ day: dayId, block: blockId });
    if (entry) setFocus(entry.draft.date);
    if (phone) setSheet('block');
    else if (view === 'day') setTab('block');
    else if (rect) setPopover({ day: dayId, block: blockId, rect });
  };

  // What waits in the queue: frames, and on the Production board whole scenes (decision 0123).
  const waitingShots = frames.filter((frame) => !scheduled.has(frameKey(frame.id)));
  const waitingScenes = across ? groups.filter((g) => offersWhole(g, scheduled)) : [];
  const unscheduled = [...waitingShots, ...waitingScenes];
  const statusText = staleCount
    ? t('schedule.statusConflict')
    : failedAny
      ? t('schedule.statusUnsaved')
      : savingAny || unsaved
        ? t('schedule.statusSaving')
        : savedAt
          ? t('schedule.statusSaved', { time: formatClock(localClock(savedAt)) })
          : '';
  // Open when something waits in the queue, folded when nothing does, unless the person chose.
  // Folded while the queue loads: it opens once something turns out to wait, never flashes shut.
  if (waitingAtOpen === null && !loading && !sources.loading) setWaitingAtOpen(unscheduled.length);
  const side = sideOpen(sideChoice, waitingAtOpen ?? 0);
  const chooseSide = (open: boolean) => {
    const value = open ? 'open' : 'closed';
    setSideChoice(value);
    saveChoice(SIDE_KEY, value);
    // The button that folded the column is gone: the focus goes to the one that opens it.
    if (!open)
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>('.schedule__rail button')?.focus(),
      );
  };
  const openSide = (on: 'side' | 'month' | 'queue') => {
    chooseSide(true);
    requestAnimationFrame(() => {
      const queue = document.querySelector<HTMLElement>('.schedule__queue');
      const target =
        on === 'month'
          ? queue?.querySelector<HTMLElement>('.schedule__month-day[aria-pressed="true"]')
          : on === 'queue'
            ? queue?.querySelector<HTMLElement>('.schedule__search input, .schedule__shot')
            : null;
      (target ?? queue?.querySelector<HTMLElement>('.schedule__collapse'))?.focus();
    });
  };
  const chooseDensity = (value: Density) => {
    setDensity(value);
    saveChoice(DENSITY_KEY, value);
  };
  const scale = phone ? DENSITY.compact : DENSITY[density];
  const conflictCount = (entry: CalendarDay) =>
    entry.draft.blocks.filter((b) => conflicts.has(b.id)).length;
  // A note stays open only while its day still has conflicts.
  if (hotDay && !drafted.some((d) => d.day.id === hotDay && conflictCount(d) > 0)) setHotDay(null);
  const notesOf = (entry: CalendarDay) =>
    conflictNotes(
      conflictGroups(withCast, entry.draft.date).filter((group) =>
        group.blocks.some((b) => entry.draft.blocks.some((c) => c.id === b.id)),
      ),
      blockTitle,
      t,
      i18n.language,
    );
  const failedCount = Object.keys(failed).length;
  const popoverEntry = popover ? findEntry(popover.day) : undefined;
  const popoverBlock = popoverEntry?.draft.blocks.find((b) => b.id === popover?.block);
  const sheetBlock = selectedEntry?.draft.blocks.find((b) => b.id === selection.block);
  const movingEntry = movingDay ? findEntry(movingDay) : undefined;

  const editorFor = (
    entry: CalendarDay,
    blockId: string,
    variant: 'popover' | 'sheet' | 'panel',
  ) => (
    <BlockEditor
      setupsOf={(id) => setups.get(id)}
      key={`${entry.day.id}-${blockId}`}
      variant={variant}
      entry={entry}
      blockId={blockId}
      days={drafted}
      conflicts={conflicts}
      readOnly={readOnly}
      castSuggestions={castSuggestions}
      blockTitle={blockTitle}
      look={look}
      slugline={slugline}
      dayName={dayName}
      onChange={(next, key) => commit([{ day: entry.day, next }], key)}
      onMove={(toId) => moveToDay(entry.day.id, blockId, toId)}
      onDuplicate={() => duplicate(entry.day.id, blockId)}
      onRemove={() => removeBlock(entry.day.id, blockId)}
      onOpenScene={onOpenScene}
      onDetails={() => {
        setPopover(null);
        setSelection({ day: entry.day.id, block: blockId });
        setFocus(entry.draft.date);
        setView('day');
        setTab('block');
      }}
      onClose={() => {
        setPopover(null);
        if (variant === 'sheet') setSheet(null);
      }}
    />
  );

  const neededRows = selectedEntry ? neededOf(selectedEntry.draft) : [];
  const panel = selectedEntry && (
    <DayPanel
      key={selectedEntry.day.id}
      entry={selectedEntry}
      total={drafted.length}
      blockId={selection.block}
      tab={tab}
      onTab={setTab}
      readOnly={readOnly}
      busy={busy}
      sun={sunOf(selectedEntry.draft)}
      neededCount={neededRows.length}
      callsCount={
        crew.items
          ? dayCrew(
              selectedEntry.draft,
              crew.items,
              dayElements(selectedEntry.draft, sources),
              crew.characters,
            ).filter((e) => e.called).length
          : undefined
      }
      calls={
        <DayCallsPanel
          entry={selectedEntry}
          crew={crew}
          elements={dayElements(selectedEntry.draft, sources)}
          readOnly={readOnly}
          blockLabel={(blockId) => {
            const block = selectedEntry.draft.blocks.find((b) => b.id === blockId);
            return (block && look(block)?.label) || block?.title || '';
          }}
          onChange={(next, key) => commit([{ day: selectedEntry.day, next }], key)}
          onOpenTroupe={onOpenTroupe}
        />
      }
      needed={
        <NeededItems
          rows={neededRows}
          people={people}
          userId={userId}
          readOnly={readOnly}
          // Its items on a storyboard read only (a summary, or the person's role): not ticked.
          locked={(row) =>
            row.items.some((item) => {
              const from = sources.boardOf.get(item.elementId) ?? boardId;
              return sources.list.find((s) => s.boardId === from)?.readOnly ?? false;
            })
          }
          phone={phone}
          onChange={(row, patch) => {
            // Each item is ticked on its own storyboard, where the person may edit it.
            for (const source of sources.list) {
              const items = row.items.filter(
                (item) => (sources.boardOf.get(item.elementId) ?? boardId) === source.boardId,
              );
              if (items.length && !source.readOnly)
                updateNeededRow(source.store.doc, { ...row, items }, patch, LOCAL);
            }
          }}
        />
      }
      block={(id) => editorFor(selectedEntry, id, 'panel')}
      setups={bySetup ? daySetups(selectedEntry) : null}
      onChange={(next, key) => {
        commit([{ day: selectedEntry.day, next }], key);
        // A new date moves the calendar with the day.
        if (next.date !== selectedEntry.draft.date && /^\d{4}-\d{2}-\d{2}$/.test(next.date))
          setFocus(next.date);
      }}
      onAddBlock={() => addBlock(selectedEntry)}
      onReload={() => dropDraft(selectedEntry.day)}
      onKeep={() => keepDraft(selectedEntry.day)}
      onDelete={() => setPendingDelete({ kind: 'day', id: selectedEntry.day.id })}
      onMoveDate={() => setMovingDay(selectedEntry.day.id)}
    />
  );
  const queue = (
    <ScheduleQueue
      groups={groups}
      labels={labels}
      scheduled={scheduled}
      totalFrames={frames.length}
      boardId={boardId}
      sources={across ? sources.list : undefined}
      aspectOf={aspectOf}
      slugline={slugline}
      plansOf={(id) => plansOfScene(snap.byId.values(), id)}
      setupsOf={(id) => setups.get(id)}
      setups={setups}
      bySetup={bySetup}
      onBySetup={chooseBySetup}
      readOnly={readOnly}
      disabled={disabled || !selectedEntry}
      loading={loading}
      failed={loadError}
      focusDate={focusDate}
      today={today}
      shootingDates={shootingDates}
      visibleDates={new Set(dates)}
      dropDate={dayTarget}
      onPickDate={(date) => {
        setFocus(date);
        setPopover(null);
      }}
      onAdd={(shotId) => {
        addShot(selectedEntry, shotId);
        if (phone) setSheet(null);
      }}
      onCollapse={phone ? undefined : () => chooseSide(false)}
      onAddScene={
        across
          ? (from, sceneId) => {
              addScene(selectedEntry, from, sceneId);
              if (phone) setSheet(null);
            }
          : undefined
      }
    />
  );
  const phoneDates = phone
    ? [...new Set([...shootingDates, focusDate].flatMap((d) => weekDates(d, shootingDates)))].sort()
    : [];
  const nowIn = (entry: CalendarDay) => nowOnDay(entry.draft, plannedWrap(entry.draft), now);

  return (
    <section
      className={`schedule schedule--${view}`}
      aria-label={t('nav.schedule')}
      // Until the days arrive: a tour waits for them before choosing its steps.
      aria-busy={loading || undefined}
      data-tour="schedule"
    >
      {docs}
      <div className="story__bar schedule__bar" data-chrome>
        {phone ? (
          <>
            <Button
              icon="list"
              className="schedule__queue-pill"
              data-tour="schedule-queue"
              onClick={() => setSheet('queue')}
            >
              {t('schedule.queueShort')}
              <span className="schedule__count">{unscheduled.length}</span>
            </Button>
            <span className="ink-header__spacer" />
            {statusText && (
              <span role="status" className="schedule__status">
                {statusText}
              </span>
            )}
            <IconButton
              icon="file"
              label={t('shells.callSheet')}
              data-tour="schedule-callsheet"
              disabled={loading || loadError}
              onClick={() => setCallSheetOpen(true)}
            />
          </>
        ) : (
          <>
            <Button disabled={loading} onClick={() => setFocus(today)}>
              {t('schedule.today')}
            </Button>
            <span className="schedule__arrows">
              <IconButton
                icon="chevronLeft"
                label={t(view === 'day' ? 'schedule.previousDay' : 'schedule.previousWeek')}
                onClick={() => step(-1)}
              />
              <IconButton
                icon="chevronRight"
                label={t(view === 'day' ? 'schedule.nextDay' : 'schedule.nextWeek')}
                onClick={() => step(1)}
              />
            </span>
            <h2 className="schedule__range">
              {side ? (
                range
              ) : (
                // With the column folded the title opens the month (option 2).
                <button
                  type="button"
                  className="schedule__range-button"
                  aria-haspopup="dialog"
                  aria-expanded={!!monthOpen}
                  aria-label={`${rangeTitle} · ${t('schedule.month')}`}
                  data-popover-anchor
                  onClick={(event) =>
                    setMonthOpen(monthOpen ? null : event.currentTarget.getBoundingClientRect())
                  }
                >
                  {range}
                  <Icon name="chevronDown" size={14} />
                </button>
              )}
            </h2>
            <Segmented
              label={t('schedule.viewLabel')}
              value={view}
              onChange={(value) => {
                setView(value);
                setPopover(null);
              }}
              options={[
                { value: 'day', label: t('schedule.viewDay') },
                { value: 'week', label: t('schedule.viewWeek') },
              ]}
            />
            <span className="schedule__density">
              <Segmented
                label={t('schedule.densityLabel')}
                value={density}
                onChange={chooseDensity}
                options={[
                  { value: 'compact', label: t('schedule.densityCompact') },
                  { value: 'comfy', label: t('schedule.densityComfy') },
                ]}
              />
            </span>
            <span className="ink-header__spacer" />
            {statusText && (
              <span
                role="status"
                className={`schedule__status${staleCount ? ' is-warn' : failedAny ? ' is-alert' : ''}`}
                // Without a label to compare: the layer cannot tell that the text wrapped away.
                data-ink-tooltip={staleCount || failedAny ? undefined : statusText}
              >
                {/* Saved or saving, its mark is what stays when the text does not fit (schedule.css). */}
                {staleCount || failedAny || savingAny || unsaved ? (
                  <span aria-hidden="true">●</span>
                ) : (
                  <Icon name="check" size={14} />
                )}
                <span className="schedule__status-text">{statusText}</span>
              </span>
            )}
            {!readOnly && (
              <span className="schedule__history" data-tour="schedule-save">
                <IconButton
                  icon="undo"
                  label={`${t('board.palette.undo')} (${isMac() ? '⌘' : 'Ctrl+'}Z)`}
                  disabled={!history.past.length}
                  onClick={() => travel('undo')}
                />
                <IconButton
                  icon="undo"
                  className="schedule__redo"
                  label={`${t('board.palette.redo')} (${isMac() ? '⌘⇧' : 'Ctrl+Shift+'}Z)`}
                  disabled={!history.future.length}
                  onClick={() => travel('redo')}
                />
              </span>
            )}
            <Button
              icon="file"
              className="schedule__callsheet"
              data-tour="schedule-callsheet"
              data-ink-tooltip={t('shells.callSheet')}
              disabled={loading || loadError}
              onClick={() => setCallSheetOpen(true)}
            >
              {/* Folds to its icon first when the Day view's bar is narrow (it stays its name). */}
              <span className="schedule__fold-label" data-ink-tooltip-label>
                {t('shells.callSheet')}
              </span>
            </Button>
            {!readOnly && view === 'day' && (
              <Button
                icon="plus"
                className="schedule__add-block"
                data-tour="schedule-add-block"
                data-ink-tooltip={t('schedule.addBlockShort')}
                disabled={!selectedEntry || disabled}
                onClick={() => addBlock(selectedEntry)}
              >
                <span className="schedule__fold-label" data-ink-tooltip-label>
                  {t('schedule.addBlockShort')}
                </span>
              </Button>
            )}
            {/* Hidden while the plan loads or could not load: it could not work then. */}
            {!readOnly && !loading && !loadError && (
              <Button variant="primary" icon="plus" disabled={busy} onClick={addDay}>
                {t('schedule.addDayShort')}
              </Button>
            )}
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="schedule__error">
          {error}
        </p>
      )}
      {failedAny && !readOnly && (
        <div role="alert" className="schedule__offline">
          <p>
            {t(navigator.onLine ? 'schedule.saveFailed' : 'schedule.offline', {
              count: failedCount,
            })}
          </p>
          <Button
            onClick={() => {
              for (const id of Object.keys(failed)) {
                const day = days.find((item) => item.id === id);
                if (day) dropDraft(day);
              }
              setFailed({});
            }}
          >
            {t('schedule.discard')}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              setFailed({});
              setRetry((n) => n + 1);
            }}
          >
            {t('schedule.retryNow')}
          </Button>
        </div>
      )}
      <p role="status" aria-live="polite" className="schedule__notice ink-sr-only">
        {notice}
      </p>
      <div className="story__main schedule__main">
        {!phone &&
          (side ? (
            queue
          ) : (
            <QueueRail
              waiting={
                loading ? null : { shots: waitingShots.length, scenes: waitingScenes.length }
              }
              onOpen={openSide}
            />
          ))}
        <div className="schedule__body">
          {phone && !loading && !loadError && (
            <PhoneDays
              dates={phoneDates}
              selected={focusDate}
              today={today}
              shooting={shootingDates}
              onSelect={(date) => {
                setFocus(date);
                setSelection({ day: null, block: null });
              }}
            />
          )}
          {phone && selectedEntry && (
            <div className="schedule__summary-card">
              <button
                type="button"
                className="schedule__summary-main"
                onClick={() => setSheet('day')}
              >
                <span>
                  <b>
                    {[
                      t('schedule.dayShort', { n: selectedEntry.index + 1 }),
                      // The place's name: its map link opens from the call sheet.
                      locationsOfDay({ ...selectedEntry.draft, blocks: [] }, new Map())[0]?.name,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </b>
                  <span>{daySummary(selectedEntry.draft, t)}</span>
                  <SunLine sun={sunOf(selectedEntry.draft)} />
                </span>
                <span className="schedule__summary-link">{t('schedule.details')}</span>
              </button>
              {conflictCount(selectedEntry) > 0 && (
                <ConflictTag
                  dayId={selectedEntry.day.id}
                  day={[
                    dayLong(selectedEntry.draft.date, {
                      weekday: 'long',
                      day: 'numeric',
                      month: 'long',
                    }),
                    t('schedule.dayNumber', { n: selectedEntry.index + 1 }),
                  ].join(' · ')}
                  count={conflictCount(selectedEntry)}
                  open={hotDay === selectedEntry.day.id}
                  onToggle={(open) => setHotDay(open ? selectedEntry.day.id : null)}
                />
              )}
            </div>
          )}
          {loadError ? (
            <div className="board-state">
              <EmptyState
                icon="warning"
                title={t('schedule.loadErrorTitle')}
                actions={
                  <Button
                    onClick={() => {
                      setLoadError(false);
                      setAttempt((n) => n + 1);
                    }}
                  >
                    {t('schedule.retry')}
                  </Button>
                }
              >
                {t('schedule.loadErrorBody')}
              </EmptyState>
            </div>
          ) : loading ? (
            <div className="schedule__loading" role="status" aria-label={t('schedule.loading')}>
              {[0, 1, 2].map((i) => (
                <div key={i} className="schedule__loading-column">
                  <span className="ink-skeleton" />
                  <span className="ink-skeleton" />
                  <span className="ink-skeleton" />
                </div>
              ))}
            </div>
          ) : !days.length ? (
            <div className="board-state">
              <EmptyState
                icon="calendar"
                title={t('schedule.emptyTitle')}
                actions={
                  !readOnly && (
                    <Button variant="primary" icon="plus" disabled={busy} onClick={addDay}>
                      {t('schedule.addDay')}
                    </Button>
                  )
                }
              >
                {t(readOnly ? 'schedule.emptyReadOnly' : 'schedule.emptyBody')}
              </EmptyState>
            </div>
          ) : (
            <ScheduleCalendar
              view={view}
              phone={phone}
              scale={scale}
              hotDay={hotDay}
              notesOf={notesOf}
              onHotDay={setHotDay}
              columns={columns}
              days={drafted}
              today={today}
              now={now}
              nowIn={nowIn}
              conflicts={conflicts}
              selectedDay={selection.day}
              selectedBlock={selection.block}
              readOnly={readOnly}
              blockTitle={blockTitle}
              look={look}
              sunOf={sunOf}
              onOpenDay={openDay}
              onOpenBlock={openBlock}
              onChange={commit}
              onRemove={(dayId, blockId) => removeBlock(dayId, blockId)}
              onDuplicate={duplicate}
              onAnnounce={setNotice}
              onDropFree={dropOnFreeDay}
              onCreate={createBlock}
              onMoveDay={moveDayTo}
              onDayTarget={setDayTarget}
              onDropShot={(entry, payload, minute) => {
                const id = droppedShot(payload);
                if (id) addShot(entry, id, minute);
              }}
            />
          )}
          {!phone && !readOnly && view === 'week' && staleCount > 0 && (
            <div className="schedule__stale-banners">
              {drafted
                .filter((entry) => entry.stale)
                .map((entry) => (
                  <StaleChoice
                    key={entry.day.id}
                    entry={entry}
                    busy={busy}
                    banner
                    onReload={() => dropDraft(entry.day)}
                    onKeep={() => keepDraft(entry.day)}
                  />
                ))}
            </div>
          )}
          {phone && !loading && !loadError && days.length > 0 && !readOnly && (
            <div className="schedule__phone-foot">
              <p>{t('schedule.phoneHint')}</p>
              <Button
                variant="primary"
                icon="plus"
                disabled={!selectedEntry || disabled}
                onClick={() => addBlock(selectedEntry)}
              >
                {t('schedule.addBlockShort')}
              </Button>
            </div>
          )}
        </div>
        {!phone && view === 'day' && panel}
      </div>
      {monthOpen && !side && !phone && (
        <BlockPopover
          rect={monthOpen}
          below
          onClose={() => setMonthOpen(null)}
          label={t('schedule.month')}
        >
          <MiniMonth
            focusDate={focusDate}
            today={today}
            shootingDates={shootingDates}
            visibleDates={new Set(dates)}
            dropDate={dayTarget}
            onPick={(date) => {
              setFocus(date);
              setPopover(null);
              setMonthOpen(null);
            }}
          />
        </BlockPopover>
      )}
      {popover && popoverEntry && popoverBlock && !phone && (
        <BlockPopover
          rect={popover.rect}
          focusTitle={popover.focusTitle}
          onClose={() => setPopover(null)}
          label={t('schedule.block')}
        >
          {editorFor(popoverEntry, popoverBlock.id, 'popover')}
        </BlockPopover>
      )}
      {phone && sheet === 'queue' && (
        <div className="phone-sheet">
          <Dialog open title={t('schedule.queue')} onClose={() => setSheet(null)}>
            {queue}
            <DialogActions>
              <Button onClick={() => setSheet(null)}>{t('shells.close')}</Button>
            </DialogActions>
          </Dialog>
        </div>
      )}
      {phone && sheet === 'day' && selectedEntry && (
        <div className="phone-sheet">
          <Dialog open title={dayName(selectedEntry)} onClose={() => setSheet(null)}>
            {panel}
            <DialogActions>
              <Button onClick={() => setSheet(null)}>{t('shells.close')}</Button>
            </DialogActions>
          </Dialog>
        </div>
      )}
      {phone && sheet === 'block' && selectedEntry && sheetBlock && (
        <div className="phone-sheet">
          <Dialog open title={t('schedule.block')} onClose={() => setSheet(null)}>
            {editorFor(selectedEntry, sheetBlock.id, 'sheet')}
          </Dialog>
        </div>
      )}
      {movingEntry && !readOnly && (
        <MoveDayDialog
          entry={movingEntry}
          days={drafted}
          dayName={dayName}
          onClose={() => setMovingDay(null)}
          onMove={(date) => {
            setMovingDay(null);
            if (phone) setSheet(null);
            moveDayTo(movingEntry.day.id, date);
          }}
        />
      )}
      <Dialog
        open={pendingDelete !== null && !readOnly}
        title={t(
          pendingDelete?.kind === 'block' ? 'schedule.removeBlockTitle' : 'schedule.deleteDayTitle',
        )}
        onClose={() => setPendingDelete(null)}
      >
        <p>
          {pendingDelete?.kind === 'block'
            ? t('schedule.removeBlockBody')
            : t('schedule.deleteDayBody', {
                date: pendingEntry
                  ? `${pendingEntry.index + 1} (${dayLong(pendingEntry.draft.date, { weekday: 'long', day: 'numeric', month: 'long' })})`
                  : '',
              })}
        </p>
        <DialogActions>
          {/* First focusable element: the native dialog focuses it on open, and Escape closes. */}
          <Button disabled={busy} onClick={() => setPendingDelete(null)}>
            {t('schedule.cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={busy}
            onClick={() => {
              const target = pendingDelete;
              setPendingDelete(null);
              if (target?.kind === 'block') removeBlock(target.day, target.id, false);
              else if (target?.kind === 'day')
                void write(async () => {
                  const day = days.find((item) => item.id === target.id);
                  if (!day) return;
                  await api.delete(`${path}/${day.id}`, { revision: day.revision });
                  setDays((current) => current.filter((item) => item.id !== day.id));
                  dropDraft(day);
                  setSelection({ day: null, block: null });
                  setSheet(null);
                });
            }}
          >
            {t(pendingDelete?.kind === 'block' ? 'schedule.removeBlock' : 'schedule.deleteDay')}
          </Button>
        </DialogActions>
      </Dialog>
      {callSheetOpen && (
        <CallSheetModal
          store={store}
          elementsOf={across ? (day) => dayElements(day, sources) : undefined}
          look={look}
          blockTitle={blockTitle}
          days={days}
          shots={callSheetShots}
          needed={neededOf}
          scenes={scenesOf}
          people={people}
          projectName={projectName}
          projectId={projectId}
          boardId={boardId}
          userId={userId}
          canManage={!readOnly}
          canLinkCast={!readOnly && canEditCrew}
          crew={crew.items ?? undefined}
          characters={crew.characters}
          timeZone={timeZone}
          onCastLinked={crew.reload}
          initialDayId={selectedEntry?.day.id}
          unsaved={unsaved}
          onClose={() => setCallSheetOpen(false)}
        />
      )}
    </section>
  );
}

const localClock = (date: Date) =>
  `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

/** "07:00 – 16:10 · 9h 10 · 11 blocchi". */
export function daySummary(
  draft: ShootingDayInput,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  const call = clockOf(draft.callTime);
  const end = plannedWrap(draft);
  return [
    end === null
      ? formatClock(draft.callTime)
      : `${formatClock(draft.callTime)} – ${clockText(end)}`,
    end !== null && end > call ? minutesLabel(end - call) : '',
    t('schedule.blocks', { count: draft.blocks.length }),
  ]
    .filter(Boolean)
    .join(' · ');
}
const clockOf = (time: string) => {
  const [h = 0, m = 0] = time.split(':').map(Number);
  return h * 60 + m;
};
function clockText(minutes: number) {
  const day = Math.floor(minutes / 1440);
  const local = minutes % 1440;
  const clock = `${String(Math.floor(local / 60)).padStart(2, '0')}:${String(local % 60).padStart(2, '0')}`;
  return `${formatClock(clock)}${day ? ` (+${day})` : ''}`;
}

/** The days of the weeks being shot, as a row of chips on a phone that shows one day. */
function PhoneDays({
  dates,
  selected,
  today,
  shooting,
  onSelect,
}: {
  dates: readonly string[];
  selected: string;
  today: string;
  shooting: ReadonlySet<string>;
  onSelect: (date: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const part = (date: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(i18n.language, { ...options, timeZone: 'UTC' }).format(
      Date.parse(`${date}T00:00:00Z`),
    );
  const row = useRef<HTMLFieldSetElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the choice changes.
  useEffect(() => {
    row.current
      ?.querySelector('[aria-pressed="true"]')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
  }, [selected]);
  return (
    <fieldset className="schedule__picker" ref={row}>
      <legend className="ink-sr-only">{t('schedule.pickDay')}</legend>
      {dates.map((date) => (
        <button
          key={date}
          type="button"
          className={`schedule__picker-day${shooting.has(date) ? ' has-shoot' : ''}${date === today ? ' is-today' : ''}`}
          aria-pressed={date === selected}
          aria-label={`${part(date, { weekday: 'long', day: 'numeric', month: 'long' })}${shooting.has(date) ? '' : ` · ${t('schedule.noShoot')}`}`}
          onClick={() => onSelect(date)}
        >
          <span>{part(date, { weekday: 'short' })}</span>
          <b>{part(date, { day: 'numeric' })}</b>
        </button>
      ))}
    </fieldset>
  );
}

/** The quick editor of a block, next to it; Escape or a press outside closes it. */
function BlockPopover({
  rect,
  label,
  below = false,
  focusTitle = false,
  onClose,
  children,
}: {
  rect: DOMRect;
  label: string;
  /** Under its anchor (the period's title) rather than beside it (a block). */
  below?: boolean;
  /** Focus the block's title input right away after creation. */
  focusTitle?: boolean | undefined;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [opener] = useState(() => document.activeElement);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    const gap = 8;
    if (below) {
      setPlace({
        left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
        top: rect.bottom + gap,
      });
      el.querySelector<HTMLElement>('[aria-pressed="true"], button')?.focus();
      return;
    }
    const right = rect.right + gap + width <= window.innerWidth - 8;
    const left = right ? rect.right + gap : Math.max(8, rect.left - gap - width);
    const top = Math.min(Math.max(8, rect.top), window.innerHeight - height - 8);
    setPlace({ left, top: Math.max(8, top) });
    const target = focusTitle
      ? (el.querySelector<HTMLElement>('[data-block-title]') ??
        el.querySelector<HTMLElement>('button, input, [tabindex]'))
      : el.querySelector<HTMLElement>('button, input, [tabindex]');
    target?.focus();
  }, [rect, below, focusTitle]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !document.querySelector('dialog[open]')
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (opener instanceof HTMLElement && opener.isConnected) {
          opener.focus({ preventScroll: true });
        }
        onClose();
      }
    };
    const onDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      // A press on its anchor toggles it there.
      if (
        ref.current?.contains(target) ||
        target?.closest?.('.ink-select__panel, dialog, [data-popover-anchor]')
      )
        return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown, true);
    };
  }, [onClose, opener]);
  return (
    <div
      ref={ref}
      className="schedule__popover ink-motion-pop"
      role="dialog"
      aria-label={label}
      data-scroll
      style={place ?? { left: -9999, top: 0 }}
    >
      {children}
    </div>
  );
}

/** The current minute, kept fresh; the first render reads the clock once. */
function useMinute(enabled: boolean): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, [enabled]);
  return now;
}
