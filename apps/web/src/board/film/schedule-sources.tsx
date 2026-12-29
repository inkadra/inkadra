// SPDX-License-Identifier: AGPL-3.0-only
import {
  type FrameElement,
  frameLabels,
  type SceneElement,
  type SceneGroup,
  storyboardOf,
} from '@inkadra/canvas-core';
import {
  AspectRatio,
  addElement,
  createBoardDoc,
  type Element,
  getBoardAspect,
  roots,
  setBoardAspect,
} from '@inkadra/doc-schema';
import {
  type Board,
  blockTarget,
  SCHEDULE_SOURCES_MAX,
  type ScheduleBlock,
  type ScheduleSource as ScheduleSourceBody,
  targetKey,
} from '@inkadra/shared';
import { type GlyphColor, glyphColor } from '@inkadra/ui';
import {
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { api } from '../../lib/api.ts';
import { lazyPart } from '../../lib/lazy-part.tsx';
import { PartBoundary } from '../../lib/Part.tsx';
import { treeOrder } from '../boards.ts';
import type { BoardConnection } from '../connection.ts';
import { BoardStore, type Snapshot } from '../store.ts';

/**
 * The identity palette storyboards take their dot from (decision 0123); the colour is the block
 * type in the calendar, so the two the block types do not use come first.
 */
const DOTS: readonly GlyphColor[] = [
  'red',
  'pink',
  'blue',
  'orange',
  'purple',
  'green',
  'teal',
  'yellow',
];
/** The grey dot of a block whose storyboard cannot be read. */
export const UNAVAILABLE_DOT = glyphColor.neutral;

/** FNV-1a of the board id: the same colour on every client, whatever else is in the trash. */
function hashOf(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/**
 * The dot of each storyboard (decision 0123): its icon's colour when it has one, else a colour
 * of the identity palette taken from its id, so it never shifts when another storyboard goes to
 * the trash or comes back (the web lists live boards only). Two storyboards may share one; the
 * dot always comes with the storyboard's name.
 */
export function storyboardDots(boards: readonly Board[]): Map<string, string> {
  return new Map(
    boards
      .filter((b) => b.kind !== 'production' && b.parentBoardId !== null)
      .map((b) => [
        b.id,
        glyphColor[
          (b.icon?.color as GlyphColor | undefined) ?? DOTS[hashOf(b.id) % DOTS.length] ?? 'blue'
        ] ?? glyphColor.neutral,
      ]),
  );
}

/** A board whose frames and scenes a schedule reads. */
export interface ScheduleSource {
  boardId: string;
  title: string;
  /** Its dot, a CSS colour. */
  dot: string;
  store: BoardStore;
  /** The person may only read it: its needed items are not ticked from the schedule. */
  readOnly: boolean;
}

/** A scene of one source, with its frames. */
export type SourceGroup = SceneGroup & { boardId: string };

/**
 * The frames and scenes a schedule reads (decision 0123): a storyboard's own, or on the
 * Production board those of every storyboard the person can read. Elements are merged into one
 * map by id; blocks are matched by board and id (`look`).
 */
export interface ScheduleSources {
  /** The board that holds the days. */
  dayBoardId: string;
  /** The Production board: several storyboards, each with its dot. */
  across: boolean;
  /** The boards read, in tree order. */
  list: ScheduleSource[];
  byId: ReadonlyMap<string, Element>;
  groups: SourceGroup[];
  frames: FrameElement[];
  /** Frame labels ("12A"), by element id. */
  labels: ReadonlyMap<string, string>;
  /** The board each element is read from. */
  boardOf: ReadonlyMap<string, string>;
  /** A storyboard is still opening: its blocks wait before they say "not available". */
  loading: boolean;
}

/** What a block shows of the frame or scene it plans, read from its own board. */
export interface BlockLook {
  /** The frame's label, or the scene's number. */
  label: string;
  frame?: FrameElement | undefined;
  scene?: SceneElement | undefined;
  /** Its board, or none when it cannot be read: the stored label shows, with a grey dot. */
  source?: ScheduleSource | undefined;
  /** It names a frame or scene of a board that can be read, but that is gone. */
  missing: boolean;
  /** Read from another board's document than the day's: on the Production board. */
  dot?: { color: string; name: string } | undefined;
  aspect: AspectRatio;
}

const DEFAULT_ASPECT: AspectRatio = '16:9';

/** What a block plans, as `sources` read it; null for a block that plans no frame or scene. */
export function lookOf(
  block: Pick<
    ScheduleBlock,
    'type' | 'shotId' | 'shotBoardId' | 'shotLabel' | 'sceneId' | 'sceneBoardId' | 'sceneLabel'
  >,
  sources: ScheduleSources,
  unavailable: string,
): BlockLook | null {
  const target = blockTarget(block, sources.dayBoardId);
  if (!target) return null;
  const source = sources.list.find((s) => s.boardId === target.boardId);
  const el =
    source && sources.boardOf.get(target.id) === target.boardId
      ? sources.byId.get(target.id)
      : undefined;
  const stored = (target.kind === 'shot' ? block.shotLabel : block.sceneLabel) ?? '';
  const frame = el?.type === 'frame' ? el : undefined;
  const parent = frame?.parent ? sources.byId.get(frame.parent) : undefined;
  const scene = el?.type === 'scene' ? el : parent?.type === 'scene' ? parent : undefined;
  const label =
    target.kind === 'shot'
      ? (frame && sources.labels.get(frame.id)) || stored
      : scene?.number || stored;
  return {
    label,
    frame,
    scene,
    source,
    missing: !!source && !el,
    dot: sources.across
      ? source
        ? { color: source.dot, name: source.title }
        : { color: UNAVAILABLE_DOT, name: unavailable }
      : undefined,
    aspect: source ? (getBoardAspect(source.store.doc) ?? DEFAULT_ASPECT) : DEFAULT_ASPECT,
  };
}

/**
 * The labels a block keeps for readers who cannot open its storyboard, as they are now
 * (decision 0123): written whenever a day is saved with that storyboard read.
 */
export function withLabels<B extends ScheduleBlock>(block: B, sources: ScheduleSources): B {
  if (!sources.across) return block;
  const target = blockTarget(block, sources.dayBoardId);
  if (!target) return block;
  const look = lookOf(block, sources, '');
  if (!look?.source || look.missing || !look.label) return block;
  const label = look.label.slice(0, 40);
  return target.kind === 'shot'
    ? block.shotLabel === label
      ? block
      : { ...block, shotLabel: label }
    : block.sceneLabel === label
      ? block
      : { ...block, sceneLabel: label };
}

/**
 * The cards a day's call sheet reads (decision 0123): those of the storyboards its blocks plan,
 * the first in tree order winning on a shared id or name, as `byId` keeps them; a storyboard's
 * own cards on a storyboard.
 */
export function dayElements(
  day: { blocks: ReadonlyArray<Parameters<typeof blockTarget>[0]> },
  sources: Pick<ScheduleSources, 'across' | 'byId' | 'boardOf' | 'dayBoardId'>,
): ReadonlyMap<string, Element> {
  if (!sources.across) return sources.byId;
  const boards = new Set(
    day.blocks.flatMap((b) => blockTarget(b, sources.dayBoardId)?.boardId ?? []),
  );
  return new Map([...sources.byId].filter(([id]) => boards.has(sources.boardOf.get(id) ?? '')));
}

/**
 * Whether the queue offers a scene as a whole (decision 0123, answer 4): until a block plans it,
 * while it has no frames or some of them wait; a scene the script left out is not offered.
 */
export function offersWhole(group: SourceGroup, scheduled: ReadonlySet<string>): boolean {
  const { scene, frames, boardId } = group;
  if (!scene || scene.omitted || scheduled.has(`scene:${boardId}/${scene.id}`)) return false;
  return !frames.length || frames.some((f) => !scheduled.has(`shot:${boardId}/${f.id}`));
}

/** One key per frame or scene that blocks plan, by board: frames scheduled leave the queue. */
export function plannedKeys(
  blocks: Iterable<
    Pick<ScheduleBlock, 'type' | 'shotId' | 'shotBoardId' | 'sceneId' | 'sceneBoardId'>
  >,
  dayBoardId: string,
): Set<string> {
  const keys = new Set<string>();
  for (const block of blocks) {
    const target = blockTarget(block, dayBoardId);
    if (target) keys.add(`${target.kind}:${targetKey(target.boardId, target.id)}`);
  }
  return keys;
}

// The connections load with the Production board only: a storyboard's schedule opens none.
const SourceDoc = lazyPart(() => import('./schedule-doc.tsx'));

/** Follows every store and returns their snapshots: the same list until one of them changes. */
function useSnapshots(stores: readonly BoardStore[]): readonly Snapshot[] {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const stops = stores.map((store) => store.subscribe(bump));
    return () => {
      for (const stop of stops) stop();
    };
  }, [stores]);
  const last = useRef<readonly Snapshot[]>([]);
  const now = stores.map((store) => store.getSnapshot());
  if (now.length !== last.current.length || now.some((snap, i) => snap !== last.current[i]))
    last.current = now;
  return last.current;
}

/** A read-only store of what the server sent of a storyboard (#826). */
export function summaryStore(item: ScheduleSourceBody): BoardStore {
  const doc = createBoardDoc(item.boardId);
  doc.transact(() => {
    for (const el of item.elements) {
      // A card this build cannot read is left out, as the board itself would show it.
      try {
        addElement(doc, el as Element);
      } catch {}
    }
    const aspect = AspectRatio.safeParse(item.aspect);
    if (aspect.success) setBoardAspect(doc, aspect.data);
  });
  return new BoardStore(doc);
}

/**
 * What a storyboard of the Production board is read from (#826): its document once synced, or
 * offline when the document holds the board (kept in this tab, or its copy on the device), so
 * needed items are still ticked on it; otherwise the server's summary, read only. None when the
 * person has no access.
 */
export function sourceOf(
  boardId: string,
  conn: Pick<BoardConnection, 'status' | 'store' | 'readOnly'> | undefined,
  summary: BoardStore | undefined,
): { boardId: string; store: BoardStore; readOnly: boolean } | null {
  if (conn?.status === 'denied' || conn?.status === 'signedOut') return null;
  const held = conn?.status === 'offline' && roots(conn.store.doc).elements.size > 0;
  if (conn && (conn.status === 'synced' || held || (conn.status === 'offline' && !summary)))
    return { boardId, store: conn.store, readOnly: conn.readOnly };
  return summary ? { boardId, store: summary, readOnly: true } : null;
}

/**
 * The sources of a schedule. A storyboard reads its own document. The Production board reads
 * the project's storyboards the person can read, and any board a block points to, from a
 * read-only summary the server makes of them (#826), and opens a storyboard's document only when
 * a day that plans it is selected (`openLive`): its call sheet ticks needed items there, each with
 * the person's own role (decision 0123). Opened documents stay open while the schedule is, and
 * share one WebSocket.
 * `docs` must be rendered: it holds the connections.
 */
export function useScheduleSources({
  store,
  boardId,
  boards,
  across,
  referenced,
  active = true,
}: {
  store: BoardStore;
  boardId: string;
  /** The project's boards the person can read; null while they load. */
  boards: readonly Board[] | null;
  across: boolean;
  /** Boards the days' blocks point to. */
  referenced: readonly string[];
  /** The schedule is shown: the summary is read again each time it is. */
  active?: boolean;
}): { sources: ScheduleSources; docs: ReactNode; openLive: (ids: readonly string[]) => void } {
  const ids = useMemo(() => {
    if (!across || !boards) return [] as string[];
    const live = new Set(boards.map((b) => b.id));
    return treeOrder(boards)
      .filter(
        (b) =>
          b.kind !== 'production' &&
          (b.kind === 'storyboard' || (referenced.includes(b.id) && live.has(b.id))),
      )
      .map((b) => b.id);
  }, [across, boards, referenced]);
  const projectId = boards?.[0]?.projectId;
  const idsKey = ids.join(',');
  const [summaries, setSummaries] = useState<{
    key: string;
    stores: ReadonlyMap<string, BoardStore>;
  } | null>(null);
  useEffect(() => {
    if (!across || !active || !projectId) return;
    const wanted = idsKey.split(',').filter(Boolean);
    if (!wanted.length) {
      setSummaries({ key: idsKey, stores: new Map() });
      return;
    }
    let alive = true;
    const chunks: string[][] = [];
    for (let i = 0; i < wanted.length; i += SCHEDULE_SOURCES_MAX)
      chunks.push(wanted.slice(i, i + SCHEDULE_SOURCES_MAX));
    // An answer is bounded in bytes: it names the boards that did not fit, asked for next.
    const read = async (chunk: readonly string[]): Promise<ScheduleSourceBody[]> => {
      const body = await api.get<{ items: ScheduleSourceBody[]; rest?: string[] }>(
        `/projects/${projectId}/schedule-sources?boards=${chunk.join(',')}`,
      );
      const rest = body.rest ?? [];
      return rest.length && body.items.length ? [...body.items, ...(await read(rest))] : body.items;
    };
    Promise.all(chunks.map(read)).then(
      (bodies) => {
        const stores = new Map(bodies.flat().map((item) => [item.boardId, summaryStore(item)]));
        // A replaced summary is left to the garbage collector: no socket or listener outside it.
        if (alive) setSummaries({ key: idsKey, stores });
      },
      // Unreachable: the last summary stays; without one, blocks show their stored labels.
      () => {
        if (alive) setSummaries((last) => last ?? { key: idsKey, stores: new Map() });
      },
    );
    return () => {
      alive = false;
    };
  }, [across, active, projectId, idsKey]);
  // The storyboards opened live: only ever added to while the schedule is open.
  const [live, setLive] = useState<readonly string[]>([]);
  const openLive = useCallback(
    (next: readonly string[]) =>
      setLive((current) => {
        const added = next.filter((id) => id && !current.includes(id));
        return added.length ? [...current, ...added] : current;
      }),
    [],
  );
  const [conns, setConns] = useState<ReadonlyMap<string, BoardConnection>>(new Map());
  const onConn = useMemo(
    () => (id: string, conn: BoardConnection | null) =>
      setConns((current) => {
        if ((current.get(id) ?? null) === conn) return current;
        const next = new Map(current);
        if (conn) next.set(id, conn);
        else next.delete(id);
        return next;
      }),
    [],
  );
  const open = useMemo(() => {
    if (!across) return [{ boardId, store, readOnly: false }];
    // Refused: its blocks show their stored labels, as for a storyboard in the trash.
    return ids.flatMap((id) => sourceOf(id, conns.get(id), summaries?.stores.get(id)) ?? []);
  }, [across, ids, conns, summaries, boardId, store]);
  const stores = useMemo(() => open.map((o) => o.store), [open]);
  const snapshots = useSnapshots(stores);
  const dots = useMemo(() => storyboardDots(boards ?? []), [boards]);
  const sources = useMemo((): ScheduleSources => {
    const byId = new Map<string, Element>();
    const boardOf = new Map<string, string>();
    const labels = new Map<string, string>();
    const groups: SourceGroup[] = [];
    const list: ScheduleSource[] = [];
    open.forEach((o, i) => {
      const snap = snapshots[i];
      if (!snap) return;
      // shortcut: element ids are fresh UUIDs, so one map holds every storyboard of a project;
      // the first in tree order wins on a shared id (an id copied by hand), as cards do on a name.
      for (const [id, el] of snap.byId)
        if (!byId.has(id)) {
          byId.set(id, el);
          boardOf.set(id, o.boardId);
        }
      const all = storyboardOf([...snap.byId.values()]);
      for (const [id, label] of frameLabels(all)) if (!labels.has(id)) labels.set(id, label);
      for (const g of all) groups.push({ ...g, boardId: o.boardId });
      list.push({
        ...o,
        title: boards?.find((b) => b.id === o.boardId)?.title ?? '',
        dot: dots.get(o.boardId) ?? glyphColor.neutral,
      });
    });
    return {
      dayBoardId: boardId,
      across,
      list,
      byId,
      groups,
      frames: groups.flatMap((g) => g.frames),
      labels,
      boardOf,
      loading: across && (!boards || summaries?.key !== idsKey),
    };
  }, [open, snapshots, boards, dots, boardId, across, summaries, idsKey]);
  const docs = across
    ? live
        .filter((id) => ids.includes(id))
        .map((id) => (
          <PartBoundary key={id} fallback={() => null}>
            <Suspense fallback={null}>
              <SourceDoc boardId={id} onConn={onConn} />
            </Suspense>
          </PartBoundary>
        ))
    : null;
  return { sources, docs, openLive };
}

/**
 * The dot of a storyboard, named by it (decision 0123); `decorative` beside its name, which then
 * says it once.
 */
export function SourceDot({
  color,
  name,
  decorative = false,
}: {
  color: string;
  name: string;
  decorative?: boolean;
}) {
  return (
    <span
      className="schedule__dot"
      {...(decorative
        ? { 'aria-hidden': true }
        : { role: 'img', 'aria-label': name, 'data-ink-tooltip': name })}
      style={{ ['--dot' as string]: color }}
    />
  );
}
