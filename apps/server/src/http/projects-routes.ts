import { randomUUID } from 'node:crypto';
import {
  API_PREFIX,
  CreateProject,
  CreateProjectGroup,
  defaultProjectIcon,
  Id,
  ListPage,
  MAX_PROJECT_GROUPS,
  PageQuery,
  type Project,
  type ProjectGroup,
  type ProjectMember,
  type ProjectRole,
  SetProjectGroup,
  SetProjectMember,
  SetProjectPin,
  UpdateProject,
  UpdateProjectGroup,
  z,
} from '@inkadra/shared';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
  sum,
} from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { generateKeyBetween } from 'fractional-indexing';
import {
  type Actor,
  activeMember,
  atLeast,
  higher,
  live,
  liveGrant,
  requireProjectRole,
} from '../access.ts';
import { readExpiry, requireProjectCreation, sweepEndedMembership } from '../access-expiry.ts';
import { recordAudit } from '../audit.ts';
import type { Auth } from '../auth.ts';
import { type BoardNotifier, noNotices } from '../board-notices.ts';
import { lockUses, readClassifications, validateProjectType } from '../classifications.ts';
import type { Config } from '../config.ts';
import type { Database } from '../db/client.ts';
import {
  asset,
  assetRendition,
  assetVariant,
  board,
  project,
  projectGroup,
  projectGroupItem,
  projectMember,
  projectPin,
  user,
} from '../db/schema.ts';
import { recordDeletions } from '../file-deletions.ts';
import {
  removeBoardGrants,
  revokeAddressedInvitations,
  revokeOutgrownInvitations,
} from '../invitations.ts';
import type { Jobs } from '../jobs.ts';
import { lockAccount, lockActiveAccount } from '../locks.ts';
import { officeFiles } from '../media/office.ts';
import { isOrderKey, nextOwnPosition, ownPosition } from '../project-order.ts';
import { removeFilesLater } from '../queues.ts';
import { animatedVariantKey, type Storage } from '../storage.ts';
import { storageUsage } from '../storage-usage.ts';
import { tokenScope } from '../token-scope.ts';
import { iso } from './api-routes.ts';
import { requireActor, requireSession } from './auth-routes.ts';
import { HttpError } from './errors.ts';
import { renditionFiles } from './hls.ts';
import { idempotentCreation } from './idempotency.ts';
import {
  afterCursor,
  atText,
  decodeCursor,
  decodeTextCursor,
  encodeTextCursor,
  pageOf,
} from './keyset.ts';

interface Deps {
  config: Config;
  db: Database;
  auth: Auth;
  jobs: Jobs;
  storage: Storage;
  notices?: BoardNotifier;
}

const ProjectParams = z.object({ projectId: Id });
const MemberParams = z.object({ projectId: Id, userId: Id });
const GroupParams = z.object({ groupId: Id });
const ListQuery = PageQuery.extend({ archived: z.enum(['true', 'false']).optional() });

export function toProject(
  row: typeof project.$inferSelect,
  rootBoardId: string,
  myRole: ProjectRole,
  pinned = false,
  group: { groupId: string; position: string } | null = null,
): Project {
  return {
    id: row.id,
    name: row.name,
    icon: { shape: row.iconShape, color: row.iconColor, emoji: row.iconEmoji },
    rootBoardId,
    position: row.position,
    archivedAt: row.archivedAt ? iso(row.archivedAt) : null,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    myRole,
    type: row.type,
    // Never set: left out, as older servers had it optional (decision 0092).
    ...(row.timeZone ? { timeZone: row.timeZone } : {}),
    shootingStart: row.shootingStart,
    shootingEnd: row.shootingEnd,
    pinned,
    group: group ? { id: group.groupId, position: group.position } : null,
  };
}

const toGroup = (row: typeof projectGroup.$inferSelect): ProjectGroup => ({
  id: row.id,
  name: row.name,
  color: row.color,
  position: row.position,
  collapsed: row.collapsed,
});

/** One of the actor's own groups; someone else's is as missing as one that never existed. */
async function ownGroup(db: Pick<Database, 'select'>, actor: Actor, groupId: string) {
  const [row] = await db
    .select()
    .from(projectGroup)
    .where(and(eq(projectGroup.id, groupId), eq(projectGroup.userId, actor.id)));
  if (!row) throw new HttpError('not_found', 'Group not found.');
  return row;
}

async function loadProject(db: Database, actor: Actor, projectId: string) {
  const [row] = await db
    .select({ project, position: ownPosition, role: projectMember.role, rootBoardId: board.id })
    .from(projectMember)
    .innerJoin(project, eq(project.id, projectMember.projectId))
    .innerJoin(board, and(eq(board.projectId, project.id), isNull(board.parentBoardId)))
    .where(
      and(
        eq(projectMember.projectId, projectId),
        eq(projectMember.userId, actor.id),
        activeMember(),
      ),
    );
  if (!row) throw new HttpError('not_found', 'Project not found.');
  const [pin] = await db
    .select()
    .from(projectPin)
    .where(and(eq(projectPin.projectId, projectId), eq(projectPin.userId, actor.id)));
  const [group] = await db
    .select()
    .from(projectGroupItem)
    .where(and(eq(projectGroupItem.projectId, projectId), eq(projectGroupItem.userId, actor.id)));
  return toProject(
    { ...row.project, position: row.position },
    row.rootBoardId,
    row.role,
    !!pin,
    group ?? null,
  );
}

/** The members of a project in the order they joined; a page of them with `limit` (#804). */
async function listMembers(
  db: Pick<Database, 'select'>,
  projectId: string,
  page: { limit?: number; cursor?: string } = {},
): Promise<{ items: ProjectMember[]; nextCursor: string | null }> {
  const after = page.cursor ? decodeCursor(page.cursor) : null;
  const rows = await db
    .select({ member: projectMember, user, at: atText(projectMember.addedAt) })
    .from(projectMember)
    .innerJoin(user, eq(user.id, projectMember.userId))
    .where(
      and(
        eq(projectMember.projectId, projectId),
        activeMember(),
        after ? afterCursor(projectMember.addedAt, projectMember.userId, after, 'asc') : undefined,
      ),
    )
    .orderBy(asc(projectMember.addedAt), asc(projectMember.userId))
    .limit(page.limit === undefined ? Number.MAX_SAFE_INTEGER : page.limit + 1);
  const { rows: items, nextCursor } = pageOf(
    rows.map((r) => ({ ...r, id: r.user.id })),
    page.limit ?? rows.length,
  );
  return {
    items: items.map((r) => ({
      user: { id: r.user.id, name: r.user.name, image: r.user.image },
      role: r.member.role,
      addedAt: iso(r.member.addedAt),
      expiresAt: r.member.expiresAt ? iso(r.member.expiresAt) : null,
    })),
    nextCursor,
  };
}

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * Serialises membership changes of a project: two owners demoting each other at once must not
 * leave it without an owner. Also re-reads the actor's role under the lock, so a change that
 * was allowed when the request arrived is refused if the actor lost the role meanwhile.
 */
async function lockMembers(
  tx: Tx,
  projectId: string,
  actorId: string,
  needed: ProjectRole,
  { allowEnded = false }: { allowEnded?: boolean } = {},
) {
  await tx.select({ id: project.id }).from(project).where(eq(project.id, projectId)).for('update');
  const [me] = await tx
    .select({ role: projectMember.role })
    .from(projectMember)
    .where(
      and(
        eq(projectMember.projectId, projectId),
        eq(projectMember.userId, actorId),
        allowEnded
          ? activeMember()
          : or(
              isNull(projectMember.expiresAt),
              gt(projectMember.expiresAt, sql`clock_timestamp()`),
            ),
      ),
    );
  if (!me) throw new HttpError('not_found', 'Project not found.');
  if (!atLeast(me.role, needed)) throw new HttpError('forbidden', `Needs the ${needed} role.`);
  return me.role;
}

async function ownerCount(db: Pick<Database, 'select'>, projectId: string) {
  const [row] = await db
    .select({ n: count() })
    .from(projectMember)
    .where(and(eq(projectMember.projectId, projectId), eq(projectMember.role, 'owner')));
  return row?.n ?? 0;
}

export function registerProjectRoutes(app: FastifyInstance, deps: Deps) {
  const { config, db, auth, jobs, storage } = deps;
  const notices = deps.notices ?? noNotices;
  const v1 = (path: string) => `${API_PREFIX}${path}`;

  app.get(v1('/instance/storage'), async (req, reply) => {
    const { user: actor } = await requireSession(auth, req, db);
    if (actor.role !== 'admin')
      throw new HttpError('forbidden', 'Only administrators can see instance storage.');
    reply.header('cache-control', 'private, no-store');
    // A member/grantee can see the owning project's label. Admin status alone grants no project access.
    const variantBytes = db
      .select({
        assetId: assetVariant.assetId,
        bytes: sql<number>`coalesce(sum(${assetVariant.bytes}), 0)`.as('v_bytes'),
      })
      .from(assetVariant)
      .groupBy(assetVariant.assetId)
      .as('v');
    const renditionBytes = db
      .select({
        assetId: assetRendition.assetId,
        bytes: sql<number>`coalesce(sum(${assetRendition.bytes}), 0)`.as('r_bytes'),
      })
      .from(assetRendition)
      .groupBy(assetRendition.assetId)
      .as('r');
    const [rows, visibleProjects, people] = await Promise.all([
      db
        .select({
          mime: asset.mime,
          bytes: sum(asset.size),
          projectId: project.id,
          projectName: project.name,
          projectColor: project.iconColor,
          userId: user.id,
          userName: user.name,
          userImage: user.image,
          // shortcut: thumbnails written before `bytes` existed and animated copies count as 0;
          // add them if the figure proves too low, by measuring the files once.
          // The video rungs too (decision 0128): in the instance total and its breakdown, never
          // in the per-person limits (storage-limits.ts).
          derivedBytes: sql<string>`sum(coalesce(${variantBytes.bytes}, 0) + coalesce(${renditionBytes.bytes}, 0))`,
        })
        .from(asset)
        .leftJoin(project, eq(project.id, asset.projectId))
        .leftJoin(user, eq(user.id, asset.createdBy))
        .leftJoin(variantBytes, eq(variantBytes.assetId, asset.id))
        .leftJoin(renditionBytes, eq(renditionBytes.assetId, asset.id))
        .where(inArray(asset.status, ['processing', 'ready', 'failed']))
        .groupBy(
          asset.mime,
          asset.projectId,
          project.id,
          project.name,
          project.iconColor,
          user.id,
          user.name,
          user.image,
        ),
      db.execute<{ project_id: string }>(sql`
        select m.project_id from project_member m
        where m.user_id = ${actor.id} and ${live('m')}
        union
        select b.project_id from board_grant g join board b on b.id = g.board_id
        where b.deleted_at is null and g.user_id = ${actor.id} and ${liveGrant('g')}`),
      db
        .select({ id: user.id, name: user.name, image: user.image })
        .from(user)
        .where(isNull(user.deactivatedAt)),
    ]);
    const visibleSet = new Set(visibleProjects.map((p) => p.project_id));
    return storageUsage(
      rows.map((row) => ({
        ...row,
        visible: row.projectId !== null && visibleSet.has(row.projectId),
        bytes: Number(row.bytes ?? 0),
        derivedBytes: Number(row.derivedBytes ?? 0),
      })),
      people,
    );
  });

  app.get(v1('/projects'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const query = ListQuery.parse(req.query ?? {});
    const pins = await db.select().from(projectPin).where(eq(projectPin.userId, actor.id));
    const grouped = await db
      .select()
      .from(projectGroupItem)
      .where(eq(projectGroupItem.userId, actor.id));
    const after = query.cursor ? decodeTextCursor(query.cursor) : null;
    // A Clipper token pages its destinations only (decision 0137): active projects it can edit,
    // filtered here so pages are full and a cursor never names another project.
    const clip = tokenScope(req) === 'clip';
    // The caller's own order (decision 0134).
    const rows = await db
      .select({ project, position: ownPosition, role: projectMember.role, rootBoardId: board.id })
      .from(projectMember)
      .innerJoin(project, eq(project.id, projectMember.projectId))
      .innerJoin(board, and(eq(board.projectId, project.id), isNull(board.parentBoardId)))
      .where(
        and(
          eq(projectMember.userId, actor.id),
          activeMember(),
          query.archived === 'true' ? isNotNull(project.archivedAt) : isNull(project.archivedAt),
          clip
            ? and(isNull(project.archivedAt), inArray(projectMember.role, ['owner', 'editor']))
            : undefined,
          after
            ? or(
                gt(ownPosition, after[0]),
                and(eq(ownPosition, after[0]), gt(project.id, after[1])),
              )
            : undefined,
        ),
      )
      .orderBy(asc(ownPosition), asc(project.id))
      .limit(query.limit + 1);
    const items = rows.slice(0, query.limit);
    const last = items.at(-1);
    return {
      items: items.map((r) =>
        toProject(
          { ...r.project, position: r.position },
          r.rootBoardId,
          r.role,
          pins.some((pin) => pin.projectId === r.project.id),
          grouped.find((item) => item.projectId === r.project.id) ?? null,
        ),
      ),
      nextCursor:
        rows.length > query.limit && last ? encodeTextCursor(last.position, last.project.id) : null,
    };
  });

  app.post(v1('/projects'), async (req, reply) => {
    const actor = await requireActor(auth, req, db);
    const input = CreateProject.parse(req.body);
    await requireProjectCreation(db, config, actor);
    validateDates(input.shootingStart ?? null, input.shootingEnd ?? null);
    const id = randomUUID();
    const icon = input.icon ?? defaultProjectIcon(id);
    const result = await idempotentCreation(
      db,
      req,
      actor.id,
      'projects',
      input,
      async (tx) => {
        validateProjectType((await readClassifications(tx)).projectTypes, input.type);
        // The project's own position too: older servers and archives read that one.
        const position = await nextOwnPosition(tx, actor.id);
        const [p] = await tx
          .insert(project)
          .values({
            id,
            name: input.name,
            type: input.type,
            timeZone: input.timeZone,
            shootingStart: input.shootingStart,
            shootingEnd: input.shootingEnd,
            iconShape: icon.shape,
            iconColor: icon.color,
            iconEmoji: icon.emoji ?? null,
            position,
            createdBy: actor.id,
          })
          .returning();
        if (!p) throw new Error('Project insert returned nothing');
        const [root] = await tx
          .insert(board)
          .values({
            projectId: p.id,
            title: input.name,
            position: 'a0',
            // A new board shows only its own view (decision 0121).
            views: [],
            createdBy: actor.id,
          })
          .returning({ id: board.id });
        if (!root) throw new Error('Board insert returned nothing');
        await tx
          .insert(projectMember)
          .values({ projectId: p.id, userId: actor.id, role: 'owner', position });
        return toProject(p, root.id, 'owner');
      },
      // Before the creator's account, the key and its rows: a removal of the type sees this
      // project, or this creation sees the removal (0126). Nobody else waits (decision 0134).
      (tx) => lockUses(tx, 'shared'),
    );
    // A retry is answered with the project as it is now, like a read: 404 once it is gone.
    if ('replayed' in result)
      return reply.status(201).send(await loadProject(db, actor, result.replayed));
    return reply.status(201).send(result.created);
  });

  app.get(v1('/projects/:projectId'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const { projectId } = ProjectParams.parse(req.params);
    return loadProject(db, actor, projectId);
  });

  app.patch(v1('/projects/:projectId'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const { projectId } = ProjectParams.parse(req.params);
    const patch = UpdateProject.parse(req.body ?? {});
    // Archiving hides the project from everyone, so it is the owner's call. The position is the
    // caller's own order (decision 0134): any member moves it in their list.
    const { position, ...shared } = patch;
    // FractionalIndex checks only the length: a key that is not one would break every later
    // addition after it.
    if (position !== undefined && !isOrderKey(position))
      throw new HttpError('bad_request', 'position is not a valid order key.');
    const needed: ProjectRole =
      patch.archived !== undefined ? 'owner' : Object.keys(shared).length > 0 ? 'editor' : 'viewer';
    await requireProjectRole(db, actor, projectId, needed);
    const set: Partial<typeof project.$inferInsert> = {};
    if (patch.type !== undefined) set.type = patch.type;
    if (patch.timeZone !== undefined) set.timeZone = patch.timeZone;
    if (patch.shootingStart !== undefined) set.shootingStart = patch.shootingStart;
    if (patch.shootingEnd !== undefined) set.shootingEnd = patch.shootingEnd;
    if (patch.name !== undefined) set.name = patch.name;
    if (patch.icon) {
      set.iconShape = patch.icon.shape;
      set.iconColor = patch.icon.color;
      set.iconEmoji = patch.icon.emoji ?? null;
    }
    if (patch.archived !== undefined) set.archivedAt = patch.archived ? new Date() : null;
    if (position === undefined && Object.keys(set).length === 0)
      return loadProject(db, actor, projectId);
    await db.transaction(async (tx) => {
      // A new type is a use a removal counts (decision 0126); the project row comes next,
      // before the member rows an account deletion removes (0134).
      if (patch.type !== undefined) await lockUses(tx, 'shared');
      // Their own order: a creation or a join computing their next position waits (0134).
      if (position !== undefined) await lockAccount(tx, actor.id);
      await lockMembers(tx, projectId, actor.id, needed);
      if (position !== undefined)
        await tx
          .update(projectMember)
          .set({ position })
          .where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, actor.id)));
      if (Object.keys(set).length > 0) {
        const [current] = await tx.select().from(project).where(eq(project.id, projectId));
        if (!current) throw new HttpError('not_found', 'Project not found.');
        validateProjectType((await readClassifications(tx)).projectTypes, patch.type, current.type);
        validateDates(
          patch.shootingStart === undefined ? current.shootingStart : patch.shootingStart,
          patch.shootingEnd === undefined ? current.shootingEnd : patch.shootingEnd,
        );
        await tx.update(project).set(set).where(eq(project.id, projectId));
        // The root board carries the project name in breadcrumbs.
        if (set.name)
          await tx
            .update(board)
            .set({ title: set.name })
            .where(and(eq(board.projectId, projectId), isNull(board.parentBoardId)));
      }
    });
    return loadProject(db, actor, projectId);
  });

  app.put(v1('/projects/:projectId/pin'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const { projectId } = ProjectParams.parse(req.params);
    const { pinned } = SetProjectPin.parse(req.body);
    await requireProjectRole(db, actor, projectId, 'viewer');
    if (pinned)
      await db.insert(projectPin).values({ projectId, userId: actor.id }).onConflictDoNothing();
    else
      await db
        .delete(projectPin)
        .where(and(eq(projectPin.projectId, projectId), eq(projectPin.userId, actor.id)));
    return loadProject(db, actor, projectId);
  });

  // Personal groups (decision 0056) ----------------------------------------------
  // A group is the caller's own organisation: any signed-in person keeps their own, holding
  // only projects they are a member of. Nobody else reads or changes it, admins included.

  app.put(v1('/projects/:projectId/group'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const { projectId } = ProjectParams.parse(req.params);
    const { groupId, before } = SetProjectGroup.parse(req.body);
    await requireProjectRole(db, actor, projectId, 'viewer');
    if (groupId === null)
      await db
        .delete(projectGroupItem)
        .where(
          and(eq(projectGroupItem.projectId, projectId), eq(projectGroupItem.userId, actor.id)),
        );
    else {
      await ownGroup(db, actor, groupId);
      const items = projectGroupItem;
      let next: string | null = null;
      if (before) {
        const [target] = await db
          .select({ position: items.position })
          .from(items)
          .where(
            and(
              eq(items.userId, actor.id),
              eq(items.projectId, before),
              eq(items.groupId, groupId),
            ),
          );
        if (!target) throw new HttpError('bad_request', 'before is not in that group.');
        next = target.position;
      }
      const [previous] = await db
        .select({ position: items.position })
        .from(items)
        .where(
          and(
            eq(items.groupId, groupId),
            next === null ? undefined : lt(items.position, next),
            sql`${items.projectId} <> ${projectId}`,
          ),
        )
        .orderBy(desc(items.position))
        .limit(1);
      const at = generateKeyBetween(previous?.position ?? null, next);
      await db
        .insert(projectGroupItem)
        .values({ userId: actor.id, projectId, groupId, position: at })
        .onConflictDoUpdate({
          target: [projectGroupItem.userId, projectGroupItem.projectId],
          set: { groupId, position: at },
        });
    }
    return loadProject(db, actor, projectId);
  });

  app.get(v1('/project-groups'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const rows = await db
      .select()
      .from(projectGroup)
      .where(eq(projectGroup.userId, actor.id))
      .orderBy(asc(projectGroup.position), asc(projectGroup.id));
    return { items: rows.map(toGroup) };
  });

  app.post(v1('/project-groups'), async (req, reply) => {
    const actor = await requireActor(auth, req, db);
    const input = CreateProjectGroup.parse(req.body);
    const created = await db.transaction(async (tx) => {
      // One person's creations in turn, so the cap and the last position hold.
      await tx.select({ id: user.id }).from(user).where(eq(user.id, actor.id)).for('update');
      const [total] = await tx
        .select({ n: count() })
        .from(projectGroup)
        .where(eq(projectGroup.userId, actor.id));
      if ((total?.n ?? 0) >= MAX_PROJECT_GROUPS)
        throw new HttpError('conflict', `At most ${MAX_PROJECT_GROUPS} groups.`);
      const [last] = await tx
        .select({ position: projectGroup.position })
        .from(projectGroup)
        .where(eq(projectGroup.userId, actor.id))
        .orderBy(desc(projectGroup.position))
        .limit(1);
      const [row] = await tx
        .insert(projectGroup)
        .values({
          userId: actor.id,
          name: input.name,
          color: input.color,
          position: generateKeyBetween(last?.position ?? null, null),
        })
        .returning();
      if (!row) throw new Error('Group insert returned nothing');
      return row;
    });
    return reply.status(201).send(toGroup(created));
  });

  app.patch(v1('/project-groups/:groupId'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const { groupId } = GroupParams.parse(req.params);
    const { before, ...patch } = UpdateProjectGroup.parse(req.body ?? {});
    const current = await ownGroup(db, actor, groupId);
    const set: Partial<typeof projectGroup.$inferInsert> = { ...patch };
    if (before !== undefined) {
      const mine = await db
        .select({ id: projectGroup.id, position: projectGroup.position })
        .from(projectGroup)
        .where(and(eq(projectGroup.userId, actor.id), sql`${projectGroup.id} <> ${groupId}`))
        .orderBy(asc(projectGroup.position), asc(projectGroup.id));
      const at = before === null ? mine.length : mine.findIndex((g) => g.id === before);
      if (at < 0) throw new HttpError('bad_request', 'before is not one of your groups.');
      set.position = generateKeyBetween(mine[at - 1]?.position ?? null, mine[at]?.position ?? null);
    }
    if (Object.keys(set).length === 0) return toGroup(current);
    const [row] = await db
      .update(projectGroup)
      .set(set)
      .where(and(eq(projectGroup.id, groupId), eq(projectGroup.userId, actor.id)))
      .returning();
    if (!row) throw new HttpError('not_found', 'Group not found.');
    return toGroup(row);
  });

  app.delete(v1('/project-groups/:groupId'), async (req, reply) => {
    const actor = await requireActor(auth, req, db);
    const { groupId } = GroupParams.parse(req.params);
    await ownGroup(db, actor, groupId);
    // The items go with it (foreign key): the projects stay, outside any group.
    await db
      .delete(projectGroup)
      .where(and(eq(projectGroup.id, groupId), eq(projectGroup.userId, actor.id)));
    return reply.status(204).send();
  });

  app.delete(v1('/projects/:projectId'), async (req, reply) => {
    const actor = await requireActor(auth, req, db);
    const { projectId } = ProjectParams.parse(req.params);
    await requireProjectRole(db, actor, projectId, 'owner');
    const keys = await db.transaction(async (tx) => {
      await lockMembers(tx, projectId, actor.id, 'owner');
      const files = await projectFiles(tx, [projectId]);
      const [gone] = await tx
        .delete(project)
        .where(eq(project.id, projectId))
        .returning({ name: project.name });
      if (!gone) throw new HttpError('not_found', 'Project not found.');
      await recordAudit(tx, {
        action: 'project.deleted',
        actorId: actor.id,
        targetType: 'project',
        targetId: projectId,
        projectId,
        ip: req.ip,
        details: { name: gone.name, files: files.length },
      });
      await recordDeletions(tx, files);
      return files;
    });
    // Its open boards are told and closed now, not at the next periodic check (#951).
    notices.recheckAccess();
    // Files go after the rows: a failure leaves orphan files, never rows without files.
    await removeFilesLater({ db, jobs, storage }, keys, req.log);
    return reply.status(204).send();
  });

  // Members --------------------------------------------------------------------

  app.get(v1('/projects/:projectId/members'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const { projectId } = ProjectParams.parse(req.params);
    await requireProjectRole(db, actor, projectId, 'viewer');
    return listMembers(db, projectId, ListPage.parse(req.query ?? {}));
  });

  app.put(v1('/projects/:projectId/members/:userId'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const { projectId, userId } = MemberParams.parse(req.params);
    const { role, expiresAt: requested } = SetProjectMember.parse(req.body);
    const expiresAt = readExpiry(requested, role);
    // Editors add people (up to editor); everything else about members is for owners.
    await requireProjectRole(db, actor, projectId, 'editor');
    const [target] = await db.select({ id: user.id }).from(user).where(eq(user.id, userId));
    if (!target) throw new HttpError('not_found', 'User not found.');
    const saved = await db.transaction(async (tx) => {
      // Both people first, before any row: either one's deletion comes first or waits (0134).
      await lockActiveAccount(tx, actor.id, userId);
      const [still] = await tx.select({ id: user.id }).from(user).where(eq(user.id, userId));
      if (!still) throw new HttpError('not_found', 'User not found.');
      const mine = await lockMembers(tx, projectId, actor.id, 'editor');
      const [beforeSweep] = await tx
        .select({ role: projectMember.role, expiresAt: projectMember.expiresAt })
        .from(projectMember)
        .where(
          and(
            eq(projectMember.projectId, projectId),
            eq(projectMember.userId, userId),
            activeMember(),
          ),
        );
      // Once the end date has passed (even while waiting for the locks above), sweep the ended
      // membership so old hidden board grants and pre-end email invitations do not return (0156).
      const swept = await sweepEndedMembership(tx, userId, projectId);
      if (swept && userId === actor.id) throw new HttpError('not_found', 'Project not found.');
      // Keep the end date when a role change without `expiresAt` waits across it: refuse instead
      // of letting a non-owner change a member or turning temporary access into permanent access.
      if (swept && beforeSweep) {
        if (mine !== 'owner') throw new HttpError('forbidden', 'Needs the owner role.');
        if (expiresAt === undefined && role !== 'owner')
          throw new HttpError(
            'conflict',
            'This membership ended while the change was being saved: add the person again.',
          );
      }
      const current = swept ? undefined : beforeSweep;
      // An end date is a change to the member, which is for owners (decision 0041).
      if (mine !== 'owner' && (current || higher(role, mine) || expiresAt))
        throw new HttpError('forbidden', 'Needs the owner role.');
      if (current?.role === 'owner' && role !== 'owner' && (await ownerCount(tx, projectId)) < 2)
        throw new HttpError('conflict', 'A project needs at least one owner.');
      // Owners never end; left out, the end date stays (older clients do not show it).
      const end =
        role === 'owner'
          ? null
          : expiresAt === undefined
            ? (current?.expiresAt ?? null)
            : expiresAt;
      const changed = end?.getTime() !== current?.expiresAt?.getTime();
      // A new member, or one whose access had ended, goes last in their list; a change keeps
      // the place (decision 0134).
      const position = current ? undefined : await nextOwnPosition(tx, userId);
      await tx
        .insert(projectMember)
        .values({ projectId, userId, role, expiresAt: end, position })
        .onConflictDoUpdate({
          target: [projectMember.projectId, projectMember.userId],
          // A row that had ended but was not swept yet starts again.
          set: {
            role,
            expiresAt: end,
            ...(changed || !current ? { expiryWarnedAt: null } : {}),
            ...(current ? {} : { addedAt: sql`now()`, position }),
          },
        });
      await recordAudit(tx, {
        action: 'project.member_set',
        actorId: actor.id,
        targetType: 'user',
        targetId: userId,
        projectId,
        ip: req.ip,
        details: { role, before: current?.role ?? null, expiresAt: end?.toISOString() ?? null },
      });
      await revokeOutgrownInvitations(tx, userId, projectId);
      // Read before the commit: their deletion may come right after it.
      const member = (await listMembers(tx, projectId)).items.find((m) => m.user.id === userId);
      if (!member) throw new Error('Member vanished after upsert');
      return member;
    });
    // Their open boards follow the new role now, not at the next periodic check.
    notices.recheckAccess();
    return saved;
  });

  app.delete(v1('/projects/:projectId/members/:userId'), async (req, reply) => {
    const actor = await requireActor(auth, req, db);
    const { projectId, userId } = MemberParams.parse(req.params);
    // Anyone can leave a project; removing someone else is for owners.
    await requireProjectRole(db, actor, projectId, userId === actor.id ? 'viewer' : 'owner');
    await db.transaction(async (tx) => {
      // Both people first, before any row: either one's deletion comes first or waits (0134).
      await lockActiveAccount(tx, actor.id, userId);
      await lockMembers(tx, projectId, actor.id, userId === actor.id ? 'viewer' : 'owner', {
        allowEnded: userId === actor.id,
      });
      const [current] = await tx
        .select({ role: projectMember.role })
        .from(projectMember)
        .where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId)));
      if (!current) throw new HttpError('not_found', 'Not a member.');
      if (current.role === 'owner' && (await ownerCount(tx, projectId)) < 2)
        throw new HttpError('conflict', 'A project needs at least one owner.');
      await tx
        .delete(projectMember)
        .where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId)));
      await revokeAddressedInvitations(tx, userId, projectId);
      const removedGrants = await removeBoardGrants(tx, userId, projectId);
      await recordAudit(tx, {
        action: 'project.member_removed',
        actorId: actor.id,
        targetType: 'user',
        targetId: userId,
        projectId,
        ip: req.ip,
        details: {
          role: current.role,
          left: userId === actor.id,
          boardGrants: removedGrants.length,
        },
      });
    });
    notices.recheckAccess();
    return reply.status(204).send();
  });
}

function validateDates(start: string | null, end: string | null) {
  if (start && end && start > end)
    throw new HttpError('bad_request', 'Shooting end must follow start.');
}

/**
 * The stored files of these projects (originals, copies, Office pages), to delete once their
 * rows are gone. Call it inside the deleting transaction. It locks the projects, as deleting them
 * does first anyway, so a file uploaded meanwhile (its row holds the project's key) is read here
 * or waits; then their files in share mode, by id, so a pass of the media job saving its copies
 * right now either commits first, and its copies are read below, or waits for the deletion and
 * then removes what it wrote (media/process.ts). Share mode leaves alone whoever only refers to
 * a file (a board cover, a guest pick, a comment), as the deletion's cascade did before.
 */
export async function projectFiles(
  tx: Pick<Database, 'select'>,
  projectIds: string[],
): Promise<string[]> {
  if (projectIds.length === 0) return [];
  await tx
    .select({ id: project.id })
    .from(project)
    .where(inArray(project.id, projectIds))
    .orderBy(project.id)
    .for('update');
  const originals = await tx
    .select({ key: asset.storageKey, id: asset.id, filename: asset.filename })
    .from(asset)
    .where(inArray(asset.projectId, projectIds))
    .orderBy(asset.id)
    .for('share');
  const variants = await tx
    .select({
      key: assetVariant.storageKey,
      assetId: assetVariant.assetId,
      size: assetVariant.size,
    })
    .from(assetVariant)
    .innerJoin(asset, eq(asset.id, assetVariant.assetId))
    .where(inArray(asset.projectId, projectIds));
  return [
    ...originals.map((r) => r.key),
    ...officeFiles(originals),
    ...(await renditionFiles(
      tx,
      originals.map((r) => r.id),
    )),
    ...variants.flatMap((r) => [r.key, animatedVariantKey(r.assetId, r.size)]),
  ];
}
