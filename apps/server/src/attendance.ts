import {
  callTimeMinutes,
  castNameKey,
  clockMinutes,
  plannedWrap,
  type ShootingDayInput,
  scheduleTimes,
  withSceneCast,
} from '@inkadra/shared';
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import { activeMember } from './access.ts';
import type { BoardReader } from './board-content.ts';
import { castKeysFor, type characterCards, sceneBoards, sceneCards } from './cast-crew.ts';
import type { Database } from './db/client.ts';
import { crewMember, projectMember, shootingDay, shootingDayAttendance } from './db/schema.ts';

/**
 * What an answer stands for (decision 0075): the time a person was called on a day. When that
 * time moves, or the person leaves the day, the question is open again; any other edit of the day
 * or of the crew (a phone number, a typo) keeps the answer.
 */

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type PlannedDay = Pick<ShootingDayInput, 'callTime' | 'wrap' | 'blocks' | 'calls'> & {
  boardId: string;
};

/**
 * Whether a day is over everywhere: its answers are then the record of who came. A day has no time
 * zone, so it ends at noon UTC of the next date (UTC-12), and a night shoot up to 24 hours later.
 */
const isOver = (date: string) =>
  date <= new Date(Date.now() - 60 * 3_600_000).toISOString().slice(0, 10);

/** When each linked person is first called on a day, in minutes from the shooting date. */
export function firstCalls(
  day: Pick<ShootingDayInput, 'callTime' | 'blocks'>,
  links: ReadonlyArray<{ castKey: string; userId: string }>,
) {
  // One name can belong to several people (two rows called "Bruno"): each gets its own time.
  const owners = new Map<string, string[]>();
  for (const link of links)
    owners.set(link.castKey, [...(owners.get(link.castKey) ?? []), link.userId]);
  const first = new Map<string, number>();
  for (const { block, start } of scheduleTimes(day)) {
    for (const name of block.cast) {
      for (const userId of owners.get(castNameKey(name)) ?? [])
        if (start < (first.get(userId) ?? Number.POSITIVE_INFINITY)) first.set(userId, start);
    }
  }
  return first;
}

/**
 * Reads the crew as it is now and tells, for a day, when each account is called: its own call and
 * its first scene, as one text to compare. People outside the project are called by what they may
 * know of, as when they answer (`castKeysFor`, `sceneCards` with a viewer). `plan` holds the scenes
 * of the days asked for and `cards` their boards' cards (`sceneCards`); `boards` keeps the
 * character cards read, for a second reading in the same request.
 */
export async function crewCalls(
  tx: Transaction,
  reader: BoardReader | undefined,
  plan: Parameters<typeof sceneCards>[2],
  cards: Awaited<ReturnType<typeof sceneCards>>,
  boards: Parameters<typeof characterCards>[3] = new Map(),
): Promise<(day: PlannedDay) => Map<string, string>> {
  const { projectId } = plan;
  const roster = await tx.select().from(crewMember).where(eq(crewMember.projectId, projectId));
  const linked = [...new Set(roster.flatMap((row) => row.userId ?? []))];
  const members = new Set(
    linked.length
      ? (
          await tx
            .select({ id: projectMember.userId })
            .from(projectMember)
            .where(
              and(
                eq(projectMember.projectId, projectId),
                inArray(projectMember.userId, linked),
                activeMember(),
              ),
            )
        ).map((row) => row.id)
      : [],
  );
  const also = sceneBoards(plan);
  const views = [
    { ...(await castKeysFor(tx, reader, projectId, roster, undefined, { boards })), all: true },
  ];
  for (const id of linked)
    if (!members.has(id))
      views.push({
        ...(await castKeysFor(tx, reader, projectId, roster, { id }, { also, boards })),
        all: false,
      });
  return (planned) => {
    const out = new Map<string, string>();
    for (const { rows, keys, seen, all } of views) {
      const known = all
        ? planned
        : {
            ...planned,
            blocks: planned.blocks.map((block) =>
              seen.has(block.sceneBoardId ?? planned.boardId)
                ? block
                : { ...block, sceneId: undefined },
            ),
          };
      const day = withSceneCast(known, cards);
      const called = (userId: string | null): userId is string =>
        !!userId && (!all || members.has(userId));
      const scenes = firstCalls(
        day,
        rows.flatMap(({ userId }, i) =>
          called(userId) ? [...(keys[i] ?? [])].map((castKey) => ({ castKey, userId })) : [],
        ),
      );
      const wrap = plannedWrap(day);
      // Match the crew's "Your call": the earliest called row for an account wins.
      const calls = new Map<string, number>();
      rows.forEach((row, i) => {
        if (!called(row.userId)) return;
        const own = day.calls?.find((call) => call.crewMemberId === row.id);
        const cast =
          castNameKey(row.department) === 'cast' ||
          castNameKey(row.role) === 'cast' ||
          !!row.character;
        const usual =
          !cast ||
          day.blocks.some((block) => block.cast.some((name) => keys[i]?.has(castNameKey(name))));
        if (!(own?.absent === undefined ? usual : !own.absent)) return;
        const time = own?.call
          ? callTimeMinutes(own.call, day.callTime, wrap)
          : clockMinutes(day.callTime);
        calls.set(row.userId, Math.min(time, calls.get(row.userId) ?? Infinity));
      });
      for (const userId of new Set([...calls.keys(), ...scenes.keys()]))
        out.set(userId, `${calls.get(userId)} ${scenes.get(userId)}`);
    }
    return out;
  };
}

/** Clears the answers, on each day, of the people whose call is not what it was. */
export async function clearMoved(
  tx: Transaction,
  days: ReadonlyArray<{
    id: string;
    was: ReadonlyMap<string, string>;
    now: ReadonlyMap<string, string>;
  }>,
) {
  const moved = days.flatMap(({ id, was, now }) => {
    const people = [...new Set([...was.keys(), ...now.keys()])].filter(
      (userId) => was.get(userId) !== now.get(userId),
    );
    return people.length
      ? [and(eq(shootingDayAttendance.dayId, id), inArray(shootingDayAttendance.userId, people))]
      : [];
  });
  if (moved.length) await tx.delete(shootingDayAttendance).where(or(...moved));
}

/**
 * Runs a write of the project's crew and clears the answers it makes stale, on every day not over
 * yet. `movesCalls`: the write also rewrites the day calls of its rows (a merge, a delete). Locks
 * first, in the order of the other writers: the crew, its rows, then the days, by id; an answer
 * being given holds its day, so it is stored before and checked here, or after and refused.
 */
export async function clearingAnswers<T>(
  tx: Transaction,
  reader: BoardReader | undefined,
  projectId: string,
  write: () => Promise<T>,
  { movesCalls = false } = {},
): Promise<T> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${projectId}, 0))`);
  await tx
    .select({ id: crewMember.id })
    .from(crewMember)
    .where(eq(crewMember.projectId, projectId))
    .orderBy(asc(crewMember.id))
    .for('update');
  const planned = await tx
    .select()
    .from(shootingDay)
    .where(eq(shootingDay.projectId, projectId))
    .orderBy(asc(shootingDay.id))
    .for('update');
  const open = planned.filter((day) => !isOver(day.date));
  const answered = open.length
    ? await tx
        .selectDistinct({ id: shootingDayAttendance.dayId })
        .from(shootingDayAttendance)
        .where(
          inArray(
            shootingDayAttendance.dayId,
            open.map((day) => day.id),
          ),
        )
    : [];
  if (!answered.length) return write();
  const ids = new Set(answered.map((day) => day.id));
  const days = open.filter((day) => ids.has(day.id));
  const plan = {
    projectId,
    boardId: '',
    blocks: days.flatMap((day) =>
      day.blocks.map((block) => ({ ...block, sceneBoardId: block.sceneBoardId ?? day.boardId })),
    ),
  };
  const cards = await sceneCards(tx, reader, plan);
  const boards: Parameters<typeof characterCards>[3] = new Map();
  const before = await crewCalls(tx, reader, plan, cards, boards);
  const was = days.map((day) => before(day));
  const result = await write();
  const after = await crewCalls(tx, reader, plan, cards, boards);
  const moved = movesCalls
    ? await tx
        .select({ id: shootingDay.id, calls: shootingDay.calls })
        .from(shootingDay)
        .where(inArray(shootingDay.id, [...ids]))
    : [];
  const calls = new Map(moved.map((day) => [day.id, day.calls]));
  await clearMoved(
    tx,
    days.map((day, i) => ({
      id: day.id,
      was: was[i] ?? new Map(),
      now: after({ ...day, calls: calls.get(day.id) ?? day.calls }),
    })),
  );
  return result;
}
