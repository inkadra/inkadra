import type { Project } from '@inkadra/shared';
import { RequestError } from '../lib/api.ts';
import { canExportProject } from './ProjectTransfer.tsx';

/**
 * Several projects selected on the Projects page (in-app report 34): what a click does to the
 * selection, which projects each action reaches, and running one action over all of them.
 */

/** The ids from `anchor` to `id`, both included, in the order on screen; just `id` without one. */
export function rangeIds(order: readonly string[], anchor: string | null, id: string): string[] {
  const from = anchor ? order.indexOf(anchor) : -1;
  const to = order.indexOf(id);
  if (from < 0 || to < 0) return [id];
  return order.slice(Math.min(from, to), Math.max(from, to) + 1);
}

/** A group's box: all of them selected, none, or some (`mixed`). */
export function groupState(selected: ReadonlySet<string>, ids: readonly string[]) {
  const n = ids.filter((id) => selected.has(id)).length;
  return n === 0 ? false : n === ids.length ? true : ('mixed' as const);
}

/** A group's box pressed: selects all of `ids`, or clears them when they all were. */
export function toggleAll(selected: ReadonlySet<string>, ids: readonly string[]): Set<string> {
  const next = new Set(selected);
  const all = ids.length > 0 && ids.every((id) => next.has(id));
  for (const id of ids) {
    if (all) next.delete(id);
    else next.add(id);
  }
  return next;
}

/**
 * The selection kept to the projects on screen: a folded group, a filter or a project deleted
 * elsewhere drops out of it, so no action reaches a project the person cannot see. The same set
 * when nothing changes.
 */
export function keepShown(
  selected: ReadonlySet<string>,
  order: readonly string[],
): ReadonlySet<string> {
  const shown = new Set(order);
  const kept = [...selected].filter((id) => shown.has(id));
  return kept.length === selected.size ? selected : new Set(kept);
}

export type BulkAction = 'pin' | 'move' | 'export' | 'archive' | 'delete';

/** Whether an action reaches the project: archiving and deleting are for owners. */
export function canBulk(action: BulkAction, project: Pick<Project, 'myRole'>): boolean {
  if (action === 'export') return canExportProject(project);
  if (action === 'archive' || action === 'delete') return project.myRole === 'owner';
  return true; // Pinning and groups are personal (decision 0056).
}

/** The selected projects an action reaches, for "Archive 2 of 3". */
export function bulkTargets<T extends Pick<Project, 'myRole'>>(
  action: BulkAction,
  projects: readonly T[],
): T[] {
  return projects.filter((p) => canBulk(action, p));
}

export interface BulkResult<T> {
  done: T[];
  failed: T[];
}

/**
 * Runs `work` on each project in turn and collects which ones failed, so one error does not
 * stop the others.
 * shortcut: one request per project and not atomic (a failure leaves the others done); upgrade
 * to a batch endpoint behind a capability in /instance/version when people select dozens.
 */
export async function runBulk<T>(
  items: readonly T[],
  work: (item: T) => Promise<unknown>,
): Promise<BulkResult<T>> {
  const result: BulkResult<T> = { done: [], failed: [] };
  for (const item of items) {
    try {
      await work(item);
      result.done.push(item);
    } catch {
      result.failed.push(item);
    }
  }
  return result;
}

/** The names that failed, listed as the language does ("A, B and C"). */
export const failedNames = (names: readonly string[], language: string) =>
  new Intl.ListFormat(language, { type: 'conjunction' }).format(names);

/** A project that is gone already (deleted elsewhere) counts as deleted, not as a failure. */
export const goneAlready = (error: unknown) =>
  error instanceof RequestError && error.status === 404;
