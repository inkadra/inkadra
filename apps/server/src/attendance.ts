import {
  callTimeMinutes,
  castNameKey,
  clockMinutes,
  plannedWrap,
  type ShootingDayInput,
  scheduleTimes,
  withSceneCast,
} from '@inkadra/shared';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { BoardReader } from './board-content.ts';
import { cardBoards, characterCards, crewCastKeys, sceneCards } from './cast-crew.ts';
import type { Database } from './db/client.ts';
import { crewMember, shootingDay, shootingDayAttendance } from './db/schema.ts';

/**
 * What an answer stands for (decision 0075): the time a person was called on a day. When that
 * time moves, or the person leaves the day, the question is open again; any other edit of the day
 * or of the crew (a phone number, a typo) keeps the answer.
 */

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type PlannedDay = Pick<ShootingDayInput, 'callTime' | 'wrap' | 'blocks' | 'calls'>;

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
 * Reads the crew as it is now and tells, for a day (`withSceneCast`), when each account is called:
 * its own call and its first scene, as one text to compare.
 */
export async function crewCalls(
  tx: Transaction,
  reader: BoardReader | undefined,
  projectId: string,
): Promise<(day: PlannedDay) => Map<string, string>> {
  const roster = await tx.select().from(crewMember).where(eq(crewMember.projectId, projectId));
  const allowed = await cardBoards(
    tx,
    projectId,
    roster.flatMap((row) => (row.character ? [row.character.boardId] : [])),
  );
  const keys = await crewCastKeys(roster, characterCards(tx, reader, allowed));
  const links = roster.flatMap(({ userId }, i) =>
    userId ? [...(keys[i] ?? [])].map((castKey) => ({ castKey, userId })) : [],
  );
  return (day) => {
    const scenes = firstCalls(day, links);
    const wrap = plannedWrap(day);
    // Match the crew's "Your call": the earliest called row for an account wins.
    const calls = new Map<string, number>();
    roster.forEach((row, i) => {
      if (!row.userId) return;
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
    return new Map(
      [...new Set([...calls.keys(), ...scenes.keys()])].map((userId) => [
        userId,
        `${calls.get(userId)} ${scenes.get(userId)}`,
      ]),
    );
  };
}

/** Clears the answers on a day of the people whose call is not what it was. */
export async function clearMoved(
  tx: Transaction,
  dayId: string,
  was: ReadonlyMap<string, string>,
  now: ReadonlyMap<string, string>,
) {
  const moved = [...new Set([...was.keys(), ...now.keys()])].filter(
    (userId) => was.get(userId) !== now.get(userId),
  );
  if (moved.length)
    await tx
      .delete(shootingDayAttendance)
      .where(
        and(eq(shootingDayAttendance.dayId, dayId), inArray(shootingDayAttendance.userId, moved)),
      );
}

/**
 * Runs a write of the project's crew and clears the answers it makes stale, on every day. Locks
 * first, in the order of the other writers: the crew, its rows, then the days, by id; an answer
 * being given holds its day, so it is stored before and checked here, or after and refused.
 */
export async function clearingAnswers<T>(
  tx: Transaction,
  reader: BoardReader | undefined,
  projectId: string,
  write: () => Promise<T>,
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
  const answered = planned.length
    ? await tx
        .selectDistinct({ id: shootingDayAttendance.dayId })
        .from(shootingDayAttendance)
        .where(
          inArray(
            shootingDayAttendance.dayId,
            planned.map((day) => day.id),
          ),
        )
    : [];
  if (!answered.length) return write();
  const ids = new Set(answered.map((day) => day.id));
  const days = planned.filter((day) => ids.has(day.id));
  const cards = await sceneCards(tx, reader, {
    projectId,
    boardId: '',
    blocks: days.flatMap((day) =>
      day.blocks.map((block) => ({ ...block, sceneBoardId: block.sceneBoardId ?? day.boardId })),
    ),
  });
  const before = await crewCalls(tx, reader, projectId);
  const read = days.map((day) => withSceneCast(day, cards));
  const was = read.map((day) => before(day));
  const result = await write();
  const after = await crewCalls(tx, reader, projectId);
  // A merge or a delete rewrites the day calls of its rows.
  const calls = new Map(
    (
      await tx
        .select({ id: shootingDay.id, calls: shootingDay.calls })
        .from(shootingDay)
        .where(inArray(shootingDay.id, [...ids]))
    ).map((day) => [day.id, day.calls]),
  );
  for (const [i, day] of read.entries())
    await clearMoved(
      tx,
      day.id,
      was[i] ?? new Map(),
      after({ ...day, calls: calls.get(day.id) ?? day.calls }),
    );
  return result;
}
