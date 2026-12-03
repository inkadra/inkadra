import { describe, expect, it } from 'vitest';
import { RequestError } from '../lib/api.ts';
import {
  bulkTargets,
  failedNames,
  goneAlready,
  groupState,
  keepShown,
  rangeIds,
  runBulk,
  toggleAll,
} from './project-selection.ts';

const order = ['a', 'b', 'c', 'd', 'e'];

describe('selecting several projects (in-app report 34)', () => {
  it('takes a Shift range in the order on screen, either way', () => {
    expect(rangeIds(order, 'b', 'd')).toEqual(['b', 'c', 'd']);
    expect(rangeIds(order, 'd', 'b')).toEqual(['b', 'c', 'd']);
    expect(rangeIds(order, 'c', 'c')).toEqual(['c']);
    // Without an anchor, or one now hidden by a filter, only the project pressed.
    expect(rangeIds(order, null, 'c')).toEqual(['c']);
    expect(rangeIds(order, 'z', 'c')).toEqual(['c']);
  });

  it('marks a group mixed when some are selected, and its box selects or clears them all', () => {
    expect(groupState(new Set(), ['a', 'b'])).toBe(false);
    expect(groupState(new Set(['a']), ['a', 'b'])).toBe('mixed');
    expect(groupState(new Set(['a', 'b', 'x']), ['a', 'b'])).toBe(true);
    expect([...toggleAll(new Set(['a', 'x']), ['a', 'b'])].sort()).toEqual(['a', 'b', 'x']);
    expect([...toggleAll(new Set(['a', 'b', 'x']), ['a', 'b'])]).toEqual(['x']);
  });

  it('counts the projects each action reaches: owners archive and delete, editors export', () => {
    const projects = [{ myRole: 'owner' }, { myRole: 'editor' }, { myRole: 'viewer' }] as const;
    expect(bulkTargets('pin', projects)).toHaveLength(3);
    expect(bulkTargets('move', projects)).toHaveLength(3);
    expect(bulkTargets('export', projects)).toHaveLength(2);
    expect(bulkTargets('archive', projects)).toHaveLength(1);
    expect(bulkTargets('delete', projects)).toHaveLength(1);
  });

  it('goes on after a failure and says which ones failed', async () => {
    const seen: string[] = [];
    const result = await runBulk(['a', 'b', 'c'], async (id) => {
      seen.push(id);
      if (id === 'b') throw new Error('offline');
    });
    expect(seen).toEqual(['a', 'b', 'c']);
    expect(result).toEqual({ done: ['a', 'c'], failed: ['b'] });
    expect(failedNames(['Neon', 'Lago'], 'en')).toBe('Neon and Lago');
  });

  it('keeps only the projects on screen in the selection, the same set when all are', () => {
    const selected = new Set(['a', 'c']);
    expect(keepShown(selected, order)).toBe(selected);
    expect([...keepShown(selected, ['a', 'b'])]).toEqual(['a']);
    expect(keepShown(selected, []).size).toBe(0);
  });

  it('counts a project already gone (404) as deleted, any other error as a failure', () => {
    expect(goneAlready(new RequestError(404, 'not_found', 'gone'))).toBe(true);
    expect(goneAlready(new RequestError(500, 'internal', 'boom'))).toBe(false);
    expect(goneAlready(new Error('offline'))).toBe(false);
  });
});
