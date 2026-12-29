// SPDX-License-Identifier: MPL-2.0
import type { CrewCharacter, CrewMember } from './crew.ts';
import {
  castNameKey,
  clockMinutes,
  type ScheduleBlock,
  type ShootingDayInput,
  scheduleTimes,
} from './schedule.ts';

/**
 * Who is called on a shooting day and when (decisions 0091, 0092): the rules every client shows
 * on the schedule and the call sheet. Times are minutes from the shooting date's midnight; a
 * block past midnight goes on from 1440. Days have no time zone (decision 0022).
 */

/**
 * The part of a board card the call sheet reads: a `character` card of the board document
 * (`@inkadra/doc-schema`), with its name, actor and contact, or a `frame` with its scene and cast.
 * Any element of the board fits.
 */
export interface CallSheetCard {
  type: string;
  name?: string;
  actor?: string | undefined;
  contact?: string | undefined;
  parent?: string | null;
  cast?: readonly string[] | undefined;
}

/**
 * The cast of a block: its own list, and for a scene block also the cast of the scene's frames,
 * if it has any (decision 0123). Each name once.
 */
export function blockCast(
  block: Pick<ScheduleBlock, 'type' | 'cast'> & { sceneId?: string | undefined },
  elements: ReadonlyMap<string, CallSheetCard>,
): string[] {
  const names = new Map<string, string>();
  // The first spelling of a name wins: the block's own.
  const add = (cast: readonly string[]) => {
    for (const name of cast)
      if (name.trim() && !names.has(castNameKey(name))) names.set(castNameKey(name), name.trim());
  };
  add(block.cast);
  if (block.type === 'scene' && block.sceneId)
    for (const el of elements.values())
      if (el.type === 'frame' && el.parent === block.sceneId) add(el.cast ?? []);
  return [...names.values()];
}

/**
 * A day whose scene blocks hold the cast of their scene's frames (`blockCast`): what every rule on
 * who is called reads. Only to read: a day is saved with each block's own list.
 */
export function withSceneCast<D extends Pick<ShootingDayInput, 'blocks'>>(
  day: D,
  elements: ReadonlyMap<string, CallSheetCard>,
): D {
  if (!day.blocks.some((block) => block.type === 'scene' && block.sceneId)) return day;
  return {
    ...day,
    blocks: day.blocks.map((block) =>
      block.type === 'scene' ? { ...block, cast: blockCast(block, elements) } : block,
    ),
  };
}

/**
 * First scheduled appearance of each cast name, earliest first, then by name. Of a day with scene
 * blocks, pass `withSceneCast`; so for `castConflicts`.
 */
export function castCalls(day: ShootingDayInput): Array<{ name: string; start: number }> {
  const calls = new Map<string, { name: string; start: number }>();
  for (const { block, start } of scheduleTimes(day)) {
    for (const value of block.cast) {
      const name = value.trim();
      if (!name) continue;
      const key = castNameKey(name);
      const previous = calls.get(key);
      if (!previous || start < previous.start) calls.set(key, { name, start });
    }
  }
  return [...calls.values()].sort((a, b) => a.start - b.start || a.name.localeCompare(b.name));
}

/**
 * Planned wrap in minutes from the shooting date: the saved wrap time when there is one (the
 * next morning when it is before the call), otherwise the end of the last block.
 */
export function plannedWrap(
  day: Pick<ShootingDayInput, 'callTime' | 'wrap' | 'blocks'>,
): number | null {
  const call = clockMinutes(day.callTime);
  if (day.wrap) {
    const wrap = clockMinutes(day.wrap);
    return wrap < call ? wrap + 1440 : wrap;
  }
  const slots = scheduleTimes(day);
  return slots.length ? Math.max(...slots.map((slot) => slot.end)) : null;
}

/** 05:00: a call from here on is an early one of the same day, not the tail of a night shoot. */
const NIGHT_ENDS = 300;

/**
 * An individual call time in minutes from the shooting date's midnight. Times earlier than the
 * general call stay on the same day as pre-calls, except on an overnight shoot when the time falls
 * after midnight (+1440): up to the planned wrap, or before 05:00 when the call is more than 12 h
 * later. A 06:00 rigging call for a 19:00 shoot is that same morning.
 */
export function callTimeMinutes(clock: string, dayCallTime: string, wrap: number | null): number {
  const dayCall = clockMinutes(dayCallTime);
  const minutes = clockMinutes(clock);
  if (minutes >= dayCall) return minutes;
  if (wrap !== null && wrap > 1440 && minutes + 1440 <= wrap) return minutes + 1440;
  if ((wrap === null || wrap > 1440) && minutes < NIGHT_ENDS && dayCall - minutes > 720)
    return minutes + 1440;
  return minutes;
}

/**
 * Ids of the blocks whose cast overlaps in time with another block sharing a name (compared
 * without case), across the given days, including blocks that run into the next date.
 */
export function castConflicts(days: ShootingDayInput[]): Set<string> {
  const blocks = days.flatMap((day) => {
    const date = Date.parse(`${day.date}T00:00:00Z`) / 60000;
    return scheduleTimes(day).map((slot) => ({
      ...slot,
      start: date + slot.start,
      end: date + slot.end,
    }));
  });
  const conflicts = new Set<string>();
  for (let i = 0; i < blocks.length; i++) {
    const a = blocks[i];
    if (!a) continue;
    const cast = new Set(a.block.cast.map((name) => name.trim().toLocaleLowerCase()));
    for (const b of blocks.slice(i + 1)) {
      if (
        a.start < b.end &&
        b.start < a.end &&
        b.block.cast.some((name) => cast.has(name.trim().toLocaleLowerCase()))
      ) {
        conflicts.add(a.block.id);
        conflicts.add(b.block.id);
      }
    }
  }
  return conflicts;
}

/** A cast row: department or role "Cast". */
export const isCast = (member: CrewMember) =>
  castNameKey(member.department) === 'cast' || castNameKey(member.role) === 'cast';

/**
 * The character card a row is linked to: on this board, read live from its elements; on another
 * board of the project, from the project's characters (crew rows are project data).
 */
export function linkedCharacter(
  member: CrewMember,
  elements: ReadonlyMap<string, CallSheetCard>,
  characters: readonly CrewCharacter[] = [],
): { name: string; actor: string; contact: string } | undefined {
  const ref = member.character;
  if (!ref) return undefined;
  const here = elements.get(ref.elementId);
  if (here?.type === 'character')
    return { name: here.name ?? '', actor: here.actor ?? '', contact: here.contact ?? '' };
  return characters.find((c) => c.boardId === ref.boardId && c.elementId === ref.elementId);
}

export function characterName(
  member: CrewMember,
  elements: ReadonlyMap<string, CallSheetCard>,
  characters: readonly CrewCharacter[] = [],
) {
  return linkedCharacter(member, elements, characters)?.name.trim() ?? '';
}

/**
 * The character card and the performer of a cast name, one rule for every place that shows who
 * plays it: the shot panel, the call sheet and its PDF (decision 0091). `member` is the crew row
 * that plays the name (`castKeysOf`). The card is the one that row is linked to, when it has that
 * name, else the first card of this board with that name. The performer is the actor written on
 * that card (the board is where actor and contact live, decision 0091), else the row's name.
 */
export function castPerformer(
  name: string,
  member: CrewMember | undefined,
  elements: ReadonlyMap<string, CallSheetCard> = new Map(),
  characters: readonly CrewCharacter[] = [],
): { card: { name: string; actor: string; contact: string } | undefined; performer: string } {
  const key = castNameKey(name);
  const linked = member ? linkedCharacter(member, elements, characters) : undefined;
  const here = [...elements.values()].find(
    (el) => el.type === 'character' && castNameKey(el.name ?? '') === key,
  );
  const card =
    linked && castNameKey(linked.name) === key
      ? linked
      : here
        ? { name: here.name ?? '', actor: here.actor ?? '', contact: here.contact ?? '' }
        : undefined;
  return { card, performer: card?.actor.trim() || member?.name.trim() || '' };
}

/**
 * The cast names of each crew row (decisions 0092, 0095): its own name and its linked card's
 * always; the role of a row in Cast only when no row has that name or card, and then for the
 * first such row by roster position. The server reads the same rule (`crewCastKeys`).
 */
export function castKeysOf(
  crew: readonly CrewMember[],
  elements: ReadonlyMap<string, CallSheetCard> = new Map(),
  characters: readonly CrewCharacter[] = [],
): Map<string, Set<string>> {
  const own = new Map(
    crew.map((member) => [
      member.id,
      new Set(
        [member.name, characterName(member, elements, characters)]
          .filter((name) => name.trim())
          .map(castNameKey),
      ),
    ]),
  );
  const named = new Set([...own.values()].flatMap((keys) => [...keys]));
  const roles = new Map<string, string>();
  // Roster order: position, then id, as the server's `crewCastKeys`.
  const order = (a: CrewMember, b: CrewMember) =>
    a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  for (const member of [...crew].sort(order)) {
    const role = castNameKey(member.department) === 'cast' ? castNameKey(member.role) : '';
    if (role && !named.has(role) && !roles.has(role)) roles.set(role, member.id);
  }
  for (const [role, id] of roles) own.get(id)?.add(role);
  return own;
}

/** One crew member on one shooting day (decision 0092). */
export interface DayCrewEntry {
  member: CrewMember;
  /** A cast row: department or role "Cast", or linked to a character card. */
  cast: boolean;
  /** What the default rule says: crew are called, cast only when named in the blocks. */
  usual: boolean;
  called: boolean;
  /** Call in minutes from the shooting date: the person's own, else the day's. */
  call: number;
  ownCall: string | null;
  /** Pick-up of the day, else the usual one; may be empty. */
  pickup: string;
  ownPickup: string | null;
  /** First block with them in its cast. */
  scene: { start: number; blockId: string } | null;
  /** The cast names of the blocks that are theirs: their name, their character's or their role. */
  names: string[];
}

/** Every crew row on the day, in roster order: called or not, with their call and pick-up. */
export function dayCrew(
  planned: ShootingDayInput,
  crew: readonly CrewMember[],
  elements: ReadonlyMap<string, CallSheetCard> = new Map(),
  characters: readonly CrewCharacter[] = [],
): DayCrewEntry[] {
  const day = withSceneCast(planned, elements);
  const dayCall = clockMinutes(day.callTime);
  const wrap = plannedWrap(day);
  const slots = scheduleTimes(day);
  const castKeys = castKeysOf(crew, elements, characters);
  return crew.map((member) => {
    const keys = castKeys.get(member.id) ?? new Set<string>();
    const names = [
      ...new Set(day.blocks.flatMap((b) => b.cast.filter((name) => keys.has(castNameKey(name))))),
    ];
    const first = slots
      .filter(({ block }) => block.cast.some((name) => keys.has(castNameKey(name))))
      .sort((a, b) => a.start - b.start)[0];
    const cast = isCast(member) || !!member.character;
    const usual = !cast || !!first;
    const own = day.calls?.find((c) => c.crewMemberId === member.id);
    return {
      member,
      cast,
      usual,
      called: own?.absent === undefined ? usual : !own.absent,
      call: own?.call ? callTimeMinutes(own.call, day.callTime, wrap) : dayCall,
      ownCall: own?.call ?? null,
      pickup: own?.pickup ?? member.pickup,
      ownPickup: own?.pickup ?? null,
      scene: first ? { start: first.start, blockId: first.block.id } : null,
      names,
    };
  });
}

/** Departments in roster order; a department keeps the people in their roster order. */
export function byDepartment(entries: readonly DayCrewEntry[]) {
  const groups = new Map<string, DayCrewEntry[]>();
  for (const entry of entries) {
    const key = entry.member.department.trim();
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return [...groups].map(([department, people]) => ({ department, people }));
}

/**
 * The number to dial in a free-text phone field ("Agenzia Nord · +39 02 000 0001"), or null.
 * Only digits and a leading + go into the tel: link.
 */
export function dialNumber(text: string): string | null {
  const found = text.match(/\+?\d[\d\s().\-/]{4,}\d/);
  if (!found) return null;
  return found[0].replace(/[^\d+]/g, '');
}
