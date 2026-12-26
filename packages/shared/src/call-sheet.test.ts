// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import {
  byDepartment,
  type CallSheetCard,
  callTimeMinutes,
  castCalls,
  castConflicts,
  castKeysOf,
  castPerformer,
  dayCrew,
  dialNumber,
  isCast,
  plannedWrap,
  withSceneCast,
} from './call-sheet.ts';
import type { CrewMember } from './crew.ts';
import type { ScheduleBlock, ShootingDayInput } from './schedule.ts';

let ids = 0;
const block = (patch: Partial<ScheduleBlock> = {}): ScheduleBlock => ({
  id: `block-${++ids}`,
  type: 'shot',
  title: '',
  start: null,
  duration: 30,
  shotId: null,
  cast: [],
  departments: [],
  ...patch,
});
const day = (patch: Partial<ShootingDayInput> = {}): ShootingDayInput => ({
  date: '2026-11-19',
  callTime: '07:00',
  wrap: null,
  location: '',
  notes: '',
  blocks: [],
  ...patch,
});
const member = (patch: Partial<CrewMember> = {}): CrewMember => ({
  id: `member-${++ids}`,
  projectId: 'project',
  name: '',
  role: '',
  department: '',
  phone: '',
  email: '',
  pickup: '',
  notes: '',
  userId: null,
  character: null,
  onSetContact: false,
  position: 0,
  revision: 1,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  ...patch,
});

describe('castCalls', () => {
  it('is empty without blocks or names', () => {
    expect(castCalls(day())).toEqual([]);
    expect(castCalls(day({ blocks: [block({ cast: ['  '] })] }))).toEqual([]);
  });

  it('keeps the earliest appearance of each name, whatever its case', () => {
    const value = day({
      blocks: [
        block({ duration: 60, cast: ['Mara '] }),
        block({ cast: ['mara', 'Luca'] }),
        block({ start: '06:30', cast: ['LUCA'] }),
      ],
    });
    // 06:30 is before the 07:00 call: it is the next morning.
    expect(castCalls(value)).toEqual([
      { name: 'Mara', start: 7 * 60 },
      { name: 'Luca', start: 8 * 60 },
    ]);
  });

  it('orders names that start together by name', () => {
    const value = day({ blocks: [block({ cast: ['Zoe', 'Anna'] })] });
    expect(castCalls(value).map((call) => call.name)).toEqual(['Anna', 'Zoe']);
  });
});

describe('plannedWrap', () => {
  it('is null without a wrap or blocks', () => {
    expect(plannedWrap(day())).toBeNull();
  });

  it('takes the saved wrap, the next morning when it is before the call', () => {
    expect(plannedWrap(day({ wrap: '19:00' }))).toBe(19 * 60);
    expect(plannedWrap(day({ callTime: '18:00', wrap: '02:00' }))).toBe(26 * 60);
    expect(plannedWrap(day({ wrap: '07:00' }))).toBe(7 * 60);
  });

  it('else ends with the last block, past midnight too', () => {
    const value = day({ callTime: '22:00', blocks: [block({ duration: 90 }), block()] });
    expect(plannedWrap(value)).toBe(24 * 60);
  });
});

describe('a scene planned as a whole (decision 0123)', () => {
  const frame = (parent: string, cast: string[]): CallSheetCard => ({
    type: 'frame',
    parent,
    cast,
  });
  const cards = new Map<string, CallSheetCard>([
    ['f1', frame('s1', ['Mara'])],
    ['f2', frame('s1', [' mara ', 'Luca'])],
    ['f3', frame('s2', ['Elena'])],
  ]);
  const whole = block({ type: 'scene', sceneId: 's1', cast: ['Bruno'] });
  const clash = block({ start: '07:00', cast: ['Mara'] });
  const value = day({ blocks: [whole, clash] });

  it('calls the cast of its frames, once each, without changing the day', () => {
    expect(castCalls(withSceneCast(value, cards)).map((c) => c.name)).toEqual([
      'Bruno',
      'Luca',
      'Mara',
    ]);
    expect(whole.cast).toEqual(['Bruno']);
    const shots = day({ blocks: [clash] });
    expect(withSceneCast(shots, cards)).toBe(shots);
  });

  it('counts them in the day crew and in the double bookings', () => {
    const [luca, elena] = dayCrew(
      value,
      [member({ name: 'Luca', department: 'Cast' }), member({ name: 'Elena', department: 'Cast' })],
      cards,
    );
    expect(luca).toMatchObject({ called: true, names: ['Luca'], scene: { blockId: whole.id } });
    expect(elena).toMatchObject({ called: false, names: [] });
    expect(castConflicts([withSceneCast(value, cards)])).toEqual(new Set([whole.id, clash.id]));
  });
});

describe('castConflicts', () => {
  it('finds nothing without days or shared names', () => {
    expect(castConflicts([])).toEqual(new Set());
    const value = day({ blocks: [block({ cast: ['Mara'] }), block({ cast: ['Luca'] })] });
    expect(castConflicts([value])).toEqual(new Set());
  });

  it('marks overlapping blocks that share a name, without case', () => {
    const a = block({ duration: 60, cast: ['Mara'] });
    const b = block({ start: '07:30', cast: [' mara '] });
    const c = block({ start: '08:00', cast: ['Mara'] });
    expect(castConflicts([day({ blocks: [a, b, c] })])).toEqual(new Set([a.id, b.id]));
  });

  it('compares a night block with the next date, on the wall clock across a DST change', () => {
    // Europe moves its clocks on 2026-03-29; days have no time zone, so nothing shifts.
    const night = block({ duration: 120, cast: ['Mara'] });
    const morning = block({ cast: ['Mara'] });
    const first = day({ date: '2026-03-28', callTime: '23:30', blocks: [night] });
    const second = day({ date: '2026-03-29', callTime: '01:00', blocks: [morning] });
    expect(castConflicts([first, second])).toEqual(new Set([night.id, morning.id]));
    const later = day({
      date: '2026-03-29',
      callTime: '01:30',
      blocks: [block({ cast: ['Mara'] })],
    });
    expect(castConflicts([first, later])).toEqual(new Set());
  });
});

describe('who is called on a day', () => {
  it('tells cast rows by department or role', () => {
    expect(isCast(member({ department: ' Cast ' }))).toBe(true);
    expect(isCast(member({ department: 'Actors', role: 'CAST' }))).toBe(true);
    expect(isCast(member({ department: 'Camera' }))).toBe(false);
  });

  it('gives a Cast role to the first row by position, only when no row has that name', () => {
    const second = member({ department: 'Cast', role: 'Guard', position: 2 });
    const first = member({ department: 'Cast', role: 'guard', position: 1 });
    const named = member({ name: 'Mara', department: 'Cast', role: 'Mara' });
    const other = member({ department: 'Cast', role: 'Mara', position: 0 });
    const keys = castKeysOf([second, first, named, other]);
    expect([...(keys.get(first.id) ?? [])]).toEqual(['guard']);
    expect([...(keys.get(second.id) ?? [])]).toEqual([]);
    expect([...(keys.get(other.id) ?? [])]).toEqual([]);
    expect([...(keys.get(named.id) ?? [])]).toEqual(['mara']);
  });

  it('calls crew always, cast when named, and keeps the exceptions of the day', () => {
    const camera = member({ name: 'Piero', department: 'Camera', pickup: 'Station' });
    const actor = member({ name: 'Mara', department: 'Cast' });
    const idle = member({ name: 'Luca', department: 'Cast' });
    const linked = member({
      name: 'Giulia',
      character: { boardId: 'board', elementId: 'card' },
    });
    const first = block({ start: '08:00', cast: ['anna'] });
    const value = day({
      blocks: [block({ cast: ['Mara'] }), first],
      calls: [{ crewMemberId: camera.id, call: '06:00', pickup: 'Hotel' }],
    });
    const elements = new Map<string, CallSheetCard>([
      ['card', { type: 'character', name: 'Anna' }],
    ]);
    const [c, a, i, l] = dayCrew(value, [camera, actor, idle, linked], elements);
    expect(c).toMatchObject({
      cast: false,
      called: true,
      call: 6 * 60,
      ownCall: '06:00',
      pickup: 'Hotel',
      ownPickup: 'Hotel',
      scene: null,
    });
    expect(a).toMatchObject({
      cast: true,
      usual: true,
      called: true,
      call: 7 * 60,
      names: ['Mara'],
    });
    expect(i).toMatchObject({ cast: true, usual: false, called: false, names: [] });
    expect(l).toMatchObject({
      cast: true,
      called: true,
      names: ['anna'],
      scene: { start: 8 * 60, blockId: first.id },
    });
  });

  it('follows a saved absence or call against the default', () => {
    const camera = member({ department: 'Camera' });
    const actor = member({ department: 'Cast' });
    const value = day({
      calls: [
        { crewMemberId: camera.id, call: null, pickup: null, absent: true },
        { crewMemberId: actor.id, call: null, pickup: null, absent: false },
      ],
    });
    const [c, a] = dayCrew(value, [camera, actor]);
    expect(c).toMatchObject({ usual: true, called: false });
    expect(a).toMatchObject({ usual: false, called: true });
  });

  it('groups by trimmed department in roster order', () => {
    const entries = dayCrew(day(), [
      member({ name: 'A', department: 'Camera' }),
      member({ name: 'B', department: 'Sound' }),
      member({ name: 'C', department: 'Camera ' }),
    ]);
    expect(
      byDepartment(entries).map((g) => [g.department, g.people.map((p) => p.member.name)]),
    ).toEqual([
      ['Camera', ['A', 'C']],
      ['Sound', ['B']],
    ]);
    expect(byDepartment([])).toEqual([]);
  });
});

describe('dialNumber', () => {
  it('takes the digits and a leading + of the first number', () => {
    expect(dialNumber('Agenzia Nord · +39 02 000 0001')).toBe('+39020000001');
    expect(dialNumber('(02) 123-4567 or 333 1234567')).toBe('021234567');
  });

  it('is null without a number long enough to dial', () => {
    expect(dialNumber('')).toBeNull();
    expect(dialNumber('ext. 1234')).toBeNull();
  });
});

describe('castPerformer: who plays a cast name (decision 0091)', () => {
  const card = (id: string, name: string, actor = ''): [string, CallSheetCard] => [
    id,
    { type: 'character', name, actor, contact: `${id} contact` },
  ];
  it('reads the actor on the card the row is linked to, else the row', () => {
    const ada = member({ name: 'Ada', character: { boardId: 'b1', elementId: 'c1' } });
    expect(castPerformer('marta', ada, new Map([card('c1', 'Marta', 'Ada P.')]))).toEqual({
      card: { name: 'Marta', actor: 'Ada P.', contact: 'c1 contact' },
      performer: 'Ada P.',
    });
    expect(castPerformer('Marta', ada, new Map([card('c1', 'Marta')])).performer).toBe('Ada');
  });
  it('reads the card the row is linked to, not the first card with that name', () => {
    const ada = member({ name: 'Ada', character: { boardId: 'b1', elementId: 'c2' } });
    const elements = new Map([card('c1', 'Marta', 'Bea'), card('c2', 'Marta')]);
    expect(castPerformer('Marta', ada, elements)).toEqual({
      card: { name: 'Marta', actor: '', contact: 'c2 contact' },
      performer: 'Ada',
    });
  });
  it('falls back to the card’s actor, then to the row playing the name', () => {
    const leo = member({ name: 'Leo', department: 'Cast', role: 'Bruno' });
    expect(castPerformer('Bruno', leo, new Map([card('c3', 'Bruno', ' Leo V. ')]))).toMatchObject({
      performer: 'Leo V.',
    });
    expect(castPerformer('Bruno', leo)).toEqual({ card: undefined, performer: 'Leo' });
    expect(castPerformer('Carla', undefined)).toEqual({ card: undefined, performer: '' });
  });
});

describe('overnight individual calls', () => {
  it('marks post-midnight calls on overnight shoots as next day while keeping pre-calls same day', () => {
    const late = member({ name: 'Marco', department: 'Lighting' });
    const pre = member({ name: 'Sara', department: 'Hair' });
    const strike = member({ name: 'Leo', department: 'Grip' });
    const overnight = day({
      callTime: '20:00',
      wrap: null,
      blocks: [block({ duration: 390 })], // 20:00 -> 02:30 (+1)
      calls: [
        { crewMemberId: late.id, call: '01:00', pickup: null },
        { crewMemberId: pre.id, call: '19:00', pickup: null },
        { crewMemberId: strike.id, call: '03:00', pickup: null },
      ],
    });
    const [mLate, mPre, mStrike] = dayCrew(overnight, [late, pre, strike]);
    expect(mLate?.call).toBe(25 * 60);
    expect(mPre?.call).toBe(19 * 60);
    expect(mStrike?.call).toBe(27 * 60);

    // Daytime shoot: an earlier call is always a same-day pre-call.
    expect(callTimeMinutes('06:00', '07:00', 19 * 60)).toBe(6 * 60);
    // Long day crossing midnight (09:00 -> 01:00 (+1)): 07:00 is pre-call, 00:30 is next day.
    expect(callTimeMinutes('07:00', '09:00', 25 * 60)).toBe(7 * 60);
    expect(callTimeMinutes('00:30', '09:00', 25 * 60)).toBe(24 * 60 + 30);
    // An early rigging call for an evening shoot is the same morning, whatever the wrap.
    expect(callTimeMinutes('06:00', '19:00', 24 * 60 + 30)).toBe(6 * 60);
    expect(callTimeMinutes('06:30', '19:00', null)).toBe(6 * 60 + 30);
    expect(callTimeMinutes('04:30', '19:00', null)).toBe(28 * 60 + 30);
  });
});
