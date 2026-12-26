// SPDX-License-Identifier: AGPL-3.0-only
import type { Person, ProjectMember } from '@inkadra/shared';
import { api } from '../lib/api.ts';

const requests = new Map<string, Promise<Person[]>>();
const FRESH_MS = 60_000;

/**
 * The members of a project, asked once for all the to-do cards; again after a failure, or with
 * `reload`, for whoever needs the list as it is now.
 * shortcut: kept for a minute, so a card drawn meanwhile can miss who just joined; opening the
 * list of people reloads it.
 */
export function loadProjectMembers(projectId: string, reload = false): Promise<Person[]> {
  const kept = requests.get(projectId);
  if (kept && !reload) return kept;
  const forget = () => {
    if (requests.get(projectId) === request) requests.delete(projectId);
  };
  const request = api
    .get<{ items: ProjectMember[] }>(`/projects/${projectId}/members`)
    .then((r) => r.items.map((m) => ({ ...m.user, email: null })));
  request.catch(forget);
  requests.set(projectId, request);
  setTimeout(forget, FRESH_MS);
  return request;
}
