import {
  atLeast,
  CAPABILITY_ROLE,
  Id,
  type ProjectRole,
  PROJECT_ROLE_RANK as rank,
} from '@inkadra/shared';
import { and, eq, gt, inArray, isNotNull, isNull, or, type SQLWrapper, sql } from 'drizzle-orm';
import { visibleBoardCard } from './board-content.ts';
import type { Database } from './db/client.ts';
import {
  asset,
  board,
  boardAsset,
  boardAssetApproval,
  boardDoc,
  boardGrant,
  notification,
  projectExportSettings,
  projectMember,
  user,
} from './db/schema.ts';
import { HttpError } from './http/errors.ts';

export interface Actor {
  id: string;
  role: 'admin' | 'member';
  /** Set when the request came with a bearer token instead of a session cookie. */
  tokenId?: string;
}

export { atLeast, type GuestAction, guestCan } from '@inkadra/shared';

/**
 * Memberships and grants whose end date has passed count as absent from that moment
 * (decision 0041), before the sweep removes them: open connections lose access at their next
 * re-check whatever the job schedule.
 */
export const activeMember = () =>
  or(isNull(projectMember.expiresAt), gt(projectMember.expiresAt, sql`now()`));
/**
 * Active board grants: the grant itself has not ended, and the person does not hold an expired
 * (unswept) project membership on that board's project (decision 0156).
 */
export const activeGrant = () =>
  and(
    or(isNull(boardGrant.expiresAt), gt(boardGrant.expiresAt, sql`now()`)),
    sql`not exists (
      select 1 from ${board} _b
      join ${projectMember} _m on _m.project_id = _b.project_id
      where _b.id = ${boardGrant.boardId}
        and _m.user_id = ${boardGrant.userId}
        and _m.expires_at is not null
        and _m.expires_at <= now()
    )`,
  );
/** The same condition for raw SQL on a `project_member` alias (`m`, `a`, `b`, …). */
export const live = (alias: string) =>
  sql.raw(`(${alias}.expires_at is null or ${alias}.expires_at > now())`);
/** Raw SQL equivalent of `activeGrant()` for a `board_grant` alias (`g`, …) (decision 0156). */
export const liveGrant = (alias: string) =>
  sql.raw(
    `((${alias}.expires_at is null or ${alias}.expires_at > now()) and not exists (select 1 from board _b join project_member _m on _m.project_id = _b.project_id where _b.id = ${alias}.board_id and _m.user_id = ${alias}.user_id and _m.expires_at is not null and _m.expires_at <= now()))`,
  );

export function higher(a: ProjectRole, b: ProjectRole): boolean {
  return rank[a] > rank[b];
}

export interface Effective {
  role: ProjectRole | null;
  /** Board whose grant gives the role, or null when it comes from the project (or is none). */
  grantBoardId: string | null;
}

/**
 * The single rule for roles (decision 0011): walking from a board up to the project root, the
 * first grant for the person wins; without one, the project role applies.
 *
 * @param chain the board first, then its parent, up to the root board
 */
export function effectiveRole(
  chain: readonly string[],
  grants: ReadonlyMap<string, ProjectRole>,
  projectRole: ProjectRole | null,
): Effective {
  for (const id of chain) {
    const role = grants.get(id);
    if (role) return { role, grantBoardId: id };
  }
  return { role: projectRole, grantBoardId: null };
}

/** effectiveRole for every board of a tree at once. */
export function effectiveRoles(
  boards: ReadonlyArray<{ id: string; parentBoardId: string | null }>,
  grants: ReadonlyMap<string, ProjectRole>,
  projectRole: ProjectRole | null,
): Map<string, Effective> {
  const parent = new Map(boards.map((b) => [b.id, b.parentBoardId]));
  const out = new Map<string, Effective>();
  // Boards that hold each other in the data have no root above them: theirs is the project's.
  const root = boards.find((b) => b.parentBoardId === null)?.id;
  const top = effectiveRole(root ? [root] : [], grants, projectRole);
  const resolve = (id: string): Effective => {
    const known = out.get(id);
    if (known) return known;
    out.set(id, top);
    const own = grants.get(id);
    const up = parent.get(id);
    const result: Effective = own
      ? { role: own, grantBoardId: id }
      : up
        ? resolve(up)
        : { role: projectRole, grantBoardId: null };
    out.set(id, result);
    return result;
  };
  for (const b of boards) resolve(b.id);
  return out;
}

export async function projectRole(
  db: Pick<Database, 'select'>,
  actor: Pick<Actor, 'id'>,
  projectId: string,
): Promise<ProjectRole | null> {
  const [row] = await db
    .select({ role: projectMember.role })
    .from(projectMember)
    .where(
      and(
        eq(projectMember.projectId, projectId),
        eq(projectMember.userId, actor.id),
        activeMember(),
      ),
    );
  return row?.role ?? null;
}

/** Ids and titles from a board up to its project's root (the board itself first). */
export async function ancestry(
  db: Pick<Database, 'execute'>,
  boardId: string,
): Promise<Array<{ id: string; title: string }>> {
  const rows = await db.execute<{ id: string; title: string; depth: number }>(sql`
    with recursive up as (
      select id, title, parent_board_id, 0 as depth from board where id = ${boardId}
      union all
      select b.id, b.title, b.parent_board_id, up.depth + 1
      from board b join up on b.id = up.parent_board_id
    )
    select id, title, depth from up order by depth`);
  return rows.map((r) => ({ id: r.id, title: r.title }));
}

/** The person's grants on the given boards. */
async function grantsOn(
  db: Pick<Database, 'select'>,
  userId: string,
  boardIds: string[],
): Promise<Map<string, ProjectRole>> {
  if (boardIds.length === 0) return new Map();
  const rows = await db
    .select({ boardId: boardGrant.boardId, role: boardGrant.role })
    .from(boardGrant)
    .where(
      and(eq(boardGrant.userId, userId), inArray(boardGrant.boardId, boardIds), activeGrant()),
    );
  return new Map(rows.map((r) => [r.boardId, r.role]));
}

export interface BoardAccess {
  board: typeof board.$inferSelect;
  role: ProjectRole | null;
  grantBoardId: string | null;
  projectRole: ProjectRole | null;
  /** From the board up to the root. */
  chain: Array<{ id: string; title: string }>;
  /** The person's grants on the chain. */
  grants: Map<string, ProjectRole>;
}

/** Effective access of a person to a board that is not in the trash; null if no such board. */
export async function boardAccess(
  db: Pick<Database, 'select' | 'execute'>,
  actor: Pick<Actor, 'id'>,
  boardId: string,
): Promise<BoardAccess | null> {
  const [row] = await db
    .select()
    .from(board)
    .where(and(eq(board.id, boardId), isNull(board.deletedAt)));
  if (!row) return null;
  const chain = await ancestry(db, boardId);
  const [grants, pRole] = await Promise.all([
    grantsOn(
      db,
      actor.id,
      chain.map((c) => c.id),
    ),
    projectRole(db, actor, row.projectId),
  ]);
  const { role, grantBoardId } = effectiveRole(
    chain.map((c) => c.id),
    grants,
    pRole,
  );
  return { board: row, role, grantBoardId, projectRole: pRole, chain, grants };
}

/** Kept for the collab server: the role on a board and its project id. */
export async function boardRole(
  db: Pick<Database, 'select' | 'execute'>,
  actor: Pick<Actor, 'id'>,
  boardId: string,
): Promise<{ role: ProjectRole | null; projectId: string } | null> {
  const access = await boardAccess(db, actor, boardId);
  return access && { role: access.role, projectId: access.board.projectId };
}

/** The person's grants on boards of a project that are not in the trash. */
export async function projectGrants(
  db: Pick<Database, 'select'>,
  actor: Pick<Actor, 'id'>,
  projectId: string,
): Promise<Map<string, ProjectRole>> {
  const rows = await db
    .select({ boardId: boardGrant.boardId, role: boardGrant.role })
    .from(boardGrant)
    .innerJoin(board, eq(board.id, boardGrant.boardId))
    .where(
      and(
        eq(boardGrant.userId, actor.id),
        eq(board.projectId, projectId),
        isNull(board.deletedAt),
        activeGrant(),
      ),
    );
  return new Map(rows.map((r) => [r.boardId, r.role]));
}

/** True when the person has a role on the project or a grant on one of its boards. */
export async function touchesProject(
  db: Pick<Database, 'select'>,
  actor: Pick<Actor, 'id'>,
  projectId: string,
): Promise<boolean> {
  return (await touchedProjects(db, actor, [projectId])).has(projectId);
}

/** Subset of `projectIds` the person has a role on or an active grant on a live board of. */
export async function touchedProjects(
  db: Pick<Database, 'select'>,
  actor: Pick<Actor, 'id'>,
  projectIds: readonly string[],
): Promise<Set<string>> {
  const ids = [...new Set(projectIds)];
  if (ids.length === 0) return new Set();
  const members = await db
    .select({ projectId: projectMember.projectId })
    .from(projectMember)
    .where(
      and(
        eq(projectMember.userId, actor.id),
        anyUuid(projectMember.projectId, ids),
        activeMember(),
      ),
    );
  const touched = new Set(members.map((m) => m.projectId));
  const remaining = ids.filter((id) => !touched.has(id));
  if (remaining.length > 0) {
    const granted = await db
      .select({ projectId: board.projectId })
      .from(boardGrant)
      .innerJoin(board, eq(board.id, boardGrant.boardId))
      .where(
        and(
          eq(boardGrant.userId, actor.id),
          anyUuid(board.projectId, remaining),
          isNull(board.deletedAt),
          activeGrant(),
        ),
      )
      .groupBy(board.projectId);
    for (const g of granted) touched.add(g.projectId);
  }
  return touched;
}

/**
 * Throws unless the actor has at least `needed` on the project. People without any role get
 * 404, so ids of other people's projects cannot be probed.
 */
export async function requireProjectRole(
  db: Pick<Database, 'select' | 'execute'>,
  actor: Actor,
  projectId: string,
  needed: ProjectRole,
): Promise<ProjectRole> {
  const role = await projectRole(db, actor, projectId);
  if (role === null) throw new HttpError('not_found', 'Project not found.');
  if (!atLeast(role, needed)) throw new HttpError('forbidden', `Needs the ${needed} role.`);
  return role;
}

/** Like requireProjectRole, for a board that is not in the trash, with grants applied. */
export async function requireBoardRole(
  db: Pick<Database, 'select' | 'execute'>,
  actor: Actor,
  boardId: string,
  needed: ProjectRole,
): Promise<BoardAccess & { role: ProjectRole }> {
  const access = await boardAccess(db, actor, boardId);
  if (!access || access.role === null) throw new HttpError('not_found', 'Board not found.');
  if (!atLeast(access.role, needed)) throw new HttpError('forbidden', `Needs the ${needed} role.`);
  return { ...access, role: access.role };
}

/**
 * Role needed to write into a project through a board: the board role when a board is given
 * (it must belong to the project), the project role otherwise.
 */
export async function requireWriteAccess(
  db: Pick<Database, 'select' | 'execute'>,
  actor: Actor,
  projectId: string,
  boardId: string | undefined,
): Promise<ProjectRole> {
  if (!boardId) return requireProjectRole(db, actor, projectId, 'editor');
  const access = await requireBoardRole(db, actor, boardId, 'editor');
  if (access.board.projectId !== projectId)
    throw new HttpError('bad_request', 'The board is not in this project.');
  return access.role;
}

/** Minimal columns of `asset` needed to compute effective roles without loading JSONB payloads. */
export type LightAssetRow = Pick<
  typeof asset.$inferSelect,
  'id' | 'projectId' | 'boardId' | 'createdBy' | 'status'
>;

/** What decides who opens a file: its role for the person and the boards it was read from. */
interface AssetAccessRow<A extends LightAssetRow = typeof asset.$inferSelect> {
  asset: A;
  role: ProjectRole | null;
  shownOn: string[];
  uploadedTo: string | null;
  trashedOn: string[];
  projectWide: boolean;
}

/** Single-parameter `col = any($1::uuid[])` avoids large `IN ($1, $2, …)` parameter lists. */
export const anyUuid = (col: SQLWrapper, ids: readonly string[]) =>
  sql`${col} = any(${`{${ids.join(',')}}`}::uuid[])`;

/** Single-parameter `$1::text[]` literal for variable-length text lists. */
export const textArr = (values: readonly string[]) =>
  sql`${`{${values.map((v) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',')}}`}::text[]`;

/** Single-parameter `col = any($1::text[])` avoids large `IN ($1, $2, …)` parameter lists. */
export const anyText = (col: SQLWrapper, values: readonly string[]) =>
  sql`${col} = any(${textArr(values)})`;

async function loadAssetRoles(
  db: Pick<Database, 'select' | 'execute'>,
  actor: Pick<Actor, 'id'>,
  ids: readonly string[],
): Promise<Map<string, AssetAccessRow>> {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) return new Map();
  const assets = await db.select().from(asset).where(anyUuid(asset.id, uniqueIds));
  return resolveAssetRoles(db, actor, assets);
}

async function loadAssetRolesLight(
  db: Pick<Database, 'select' | 'execute'>,
  actor: Pick<Actor, 'id'>,
  ids: readonly string[],
): Promise<Map<string, AssetAccessRow<LightAssetRow>>> {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) return new Map();
  const assets = await db
    .select({
      id: asset.id,
      projectId: asset.projectId,
      boardId: asset.boardId,
      createdBy: asset.createdBy,
      status: asset.status,
    })
    .from(asset)
    .where(anyUuid(asset.id, uniqueIds));
  return resolveAssetRoles(db, actor, assets);
}

async function resolveAssetRoles<A extends LightAssetRow>(
  db: Pick<Database, 'select' | 'execute'>,
  actor: Pick<Actor, 'id'>,
  assets: A[],
): Promise<Map<string, AssetAccessRow<A>>> {
  const out = new Map<string, AssetAccessRow<A>>();
  if (assets.length === 0) return out;
  const assetIds = assets.map((a) => a.id);
  const projectIds = [...new Set(assets.map((a) => a.projectId))];
  const uploadBoardIds = [...new Set(assets.flatMap((a) => (a.boardId ? [a.boardId] : [])))];

  const [placements, boardRefs, logos, unindexedProjects, members] = await Promise.all([
    db
      .select({
        assetId: boardAsset.assetId,
        boardId: boardAsset.boardId,
        projectId: board.projectId,
        deletedAt: board.deletedAt,
      })
      .from(boardAsset)
      .innerJoin(board, eq(board.id, boardAsset.boardId))
      .where(and(anyUuid(boardAsset.assetId, assetIds), anyUuid(board.projectId, projectIds))),
    db
      .select({
        id: board.id,
        projectId: board.projectId,
        coverAssetId: board.coverAssetId,
        deletedAt: board.deletedAt,
      })
      .from(board)
      .where(
        and(
          anyUuid(board.projectId, projectIds),
          uploadBoardIds.length > 0
            ? or(anyUuid(board.coverAssetId, assetIds), anyUuid(board.id, uploadBoardIds))
            : anyUuid(board.coverAssetId, assetIds),
        ),
      ),
    db
      .select({
        projectId: projectExportSettings.projectId,
        logoAssetId: projectExportSettings.logoAssetId,
      })
      .from(projectExportSettings)
      .where(
        and(
          anyUuid(projectExportSettings.projectId, projectIds),
          anyUuid(projectExportSettings.logoAssetId, assetIds),
        ),
      ),
    db
      .select({ projectId: board.projectId })
      .from(boardDoc)
      .innerJoin(board, eq(board.id, boardDoc.boardId))
      .where(
        and(
          eq(boardDoc.filesIndexed, false),
          anyUuid(board.projectId, projectIds),
          isNull(board.deletedAt),
        ),
      )
      .groupBy(board.projectId),
    db
      .select({ projectId: projectMember.projectId, role: projectMember.role })
      .from(projectMember)
      .where(
        and(
          eq(projectMember.userId, actor.id),
          anyUuid(projectMember.projectId, projectIds),
          activeMember(),
        ),
      ),
  ]);

  const shownMap = new Map<string, Set<string>>();
  const trashedMap = new Map<string, Set<string>>();
  const addTo = (map: Map<string, Set<string>>, key: string, val: string) => {
    const set = map.get(key);
    if (set) set.add(val);
    else map.set(key, new Set([val]));
  };
  for (const p of placements) {
    const key = `${p.projectId}:${p.assetId}`;
    addTo(p.deletedAt === null ? shownMap : trashedMap, key, p.boardId);
  }
  const boardById = new Map<string, (typeof boardRefs)[number]>();
  for (const b of boardRefs) {
    boardById.set(b.id, b);
    if (b.coverAssetId) {
      const key = `${b.projectId}:${b.coverAssetId}`;
      addTo(b.deletedAt === null ? shownMap : trashedMap, key, b.id);
    }
  }
  const logoKeys = new Set(logos.map((l) => `${l.projectId}:${l.logoAssetId}`));
  const unindexed = new Set(unindexedProjects.map((p) => p.projectId));
  const memberRole = new Map(members.map((m) => [m.projectId, m.role]));

  const rows = assets.map((a) => {
    const key = `${a.projectId}:${a.id}`;
    const shownOn = [...(shownMap.get(key) ?? [])];
    const up = a.boardId ? boardById.get(a.boardId) : undefined;
    const uploadedTo = up && up.projectId === a.projectId && up.deletedAt === null ? up.id : null;
    const trashedSet = new Set(trashedMap.get(key));
    if (up && up.projectId === a.projectId && up.deletedAt !== null) trashedSet.add(up.id);
    const trashedOn = [...trashedSet];
    const projectWide = logoKeys.has(key) || unindexed.has(a.projectId);
    return {
      asset: a,
      shownOn,
      uploadedTo,
      trashedOn,
      member: memberRole.get(a.projectId) ?? null,
      projectWide,
    };
  });

  const wideProjectIds = [
    ...new Set(rows.filter((r) => r.projectWide).map((r) => r.asset.projectId)),
  ];
  const onLive = (r: (typeof rows)[number]) =>
    r.projectWide
      ? []
      : r.shownOn.length > 0
        ? r.shownOn
        : // A board in the trash that shows it restricts it before the upload board does.
          r.uploadedTo && r.trashedOn.length === 0
          ? [r.uploadedTo]
          : [];
  const trashed = (r: (typeof rows)[number]) =>
    r.projectWide || onLive(r).length > 0 ? [] : r.trashedOn;
  const [roles, trashedRoles, wideGrants] = await Promise.all([
    boardRoles(db, actor, rows.flatMap(onLive)),
    boardRoles(db, actor, rows.flatMap(trashed), { trashed: true }),
    wideProjectIds.length > 0
      ? db
          .select({ projectId: board.projectId, role: boardGrant.role })
          .from(boardGrant)
          .innerJoin(board, eq(board.id, boardGrant.boardId))
          .where(
            and(
              anyUuid(board.projectId, wideProjectIds),
              isNull(board.deletedAt),
              eq(boardGrant.userId, actor.id),
              activeGrant(),
            ),
          )
      : [],
  ]);
  const grantsByProject = new Map<string, ProjectRole[]>();
  for (const g of wideGrants) {
    const list = grantsByProject.get(g.projectId);
    if (list) list.push(g.role);
    else grantsByProject.set(g.projectId, [g.role]);
  }
  for (const r of rows) {
    const on = onLive(r);
    const inTrash = trashed(r);
    let role: ProjectRole | null;
    if (r.projectWide)
      role = best([
        ...(r.member ? [r.member] : []),
        ...(grantsByProject.get(r.asset.projectId) ?? []),
      ]);
    else if (on.length > 0) role = best(on.flatMap((id) => roles.get(id) ?? []));
    else if (inTrash.length > 0) {
      const there = best(inTrash.flatMap((id) => trashedRoles.get(id) ?? []));
      role = r.member && there ? lowest([r.member, there]) : null;
    } else role = r.member;
    out.set(r.asset.id, {
      asset: r.asset,
      role,
      shownOn: r.shownOn,
      uploadedTo: r.uploadedTo,
      trashedOn: r.trashedOn,
      projectWide: r.projectWide,
    });
  }
  return out;
}

/**
 * The role of a person on each of the given files that exists (decision 0148), null for none.
 * A file is opened through the boards of its project that show it (`board_asset`, a board
 * cover), not in the trash: the best effective role on them counts. A file no board has shown
 * yet goes by the board it was uploaded to. A file only boards in the trash show gets the
 * lower of the project role and the role those boards gave, so a lower grant still holds
 * there. Other files go by the project role. The export logo is the project's: any role in
 * the project reads it, a board grant too; so are all the files of a project whose documents
 * (of boards not in the trash) are not all in board_asset yet, after the upgrade (the rule
 * before 0148). Two queries, a third for files only the trash shows.
 */
export async function assetRoles(
  db: Pick<Database, 'select' | 'execute'>,
  actor: Pick<Actor, 'id'>,
  ids: readonly string[],
): Promise<Map<string, { asset: typeof asset.$inferSelect; role: ProjectRole | null }>> {
  const loaded = await loadAssetRoles(db, actor, ids);
  const out = new Map<string, { asset: typeof asset.$inferSelect; role: ProjectRole | null }>();
  for (const [id, r] of loaded) out.set(id, { asset: r.asset, role: r.role });
  return out;
}

/**
 * Like `assetRoles`, but selects only the five columns needed to compute access (`id`,
 * `projectId`, `boardId`, `createdBy`, `status`), avoiding loading large JSONB columns (`exif`,
 * `track`, `mediaInfo`, `palette`) for bulk checks such as `largestFiles`.
 */
export async function assetRolesLight(
  db: Pick<Database, 'select' | 'execute'>,
  actor: Pick<Actor, 'id'>,
  ids: readonly string[],
): Promise<Map<string, { asset: LightAssetRow; role: ProjectRole | null }>> {
  const loaded = await loadAssetRolesLight(db, actor, ids);
  const out = new Map<string, { asset: LightAssetRow; role: ProjectRole | null }>();
  for (const [id, r] of loaded) out.set(id, { asset: r.asset, role: r.role });
  return out;
}

/**
 * For each file guests of a link see (`placed`: the link's boards that show it to them), the
 * boards among those that open it (decisions 0013, 0148, 0150). The link's creator must be able
 * to download it under `assetRoles`; then a board opens it when `board_asset` or its cover holds
 * it, when it is approved there, or when it was uploaded there and no board shows it yet. Every
 * board opens it while the project keeps the rule before 0148. `missing`: ids that are no file
 * yet (an upload on its way).
 */
export async function linkFileBoards(
  db: Pick<Database, 'select' | 'execute'>,
  creatorId: string,
  projectId: string,
  placed: ReadonlyMap<string, ReadonlySet<string>>,
): Promise<{ opened: Map<string, Set<string>>; missing: string[] }> {
  const ids = [...placed.keys()].filter((id) => Id.safeParse(id).success);
  const loaded = await loadAssetRolesLight(db, { id: creatorId }, ids);
  const opened = new Map<string, Set<string>>();
  const waiting: string[] = [];
  for (const [id, r] of loaded) {
    if (r.asset.projectId !== projectId || !atLeast(r.role, CAPABILITY_ROLE.download)) continue;
    const on = [...(placed.get(id) ?? [])];
    const unclaimed = r.shownOn.length === 0 && r.trashedOn.length === 0;
    const opens = on.filter(
      (b) => r.projectWide || r.shownOn.includes(b) || (unclaimed && r.uploadedTo === b),
    );
    opened.set(id, new Set(opens));
    if (opens.length < on.length) waiting.push(id);
  }
  if (waiting.length > 0) {
    const approvals = await db
      .select({ boardId: boardAssetApproval.boardId, assetId: boardAssetApproval.assetId })
      .from(boardAssetApproval)
      .where(
        and(
          inArray(boardAssetApproval.boardId, [
            ...new Set(waiting.flatMap((id) => [...(placed.get(id) ?? [])])),
          ]),
          inArray(boardAssetApproval.assetId, waiting),
        ),
      );
    for (const a of approvals)
      if (placed.get(a.assetId)?.has(a.boardId)) opened.get(a.assetId)?.add(a.boardId);
  }
  return { opened, missing: ids.filter((id) => !loaded.has(id)) };
}

/**
 * The files of named versions of `boardId` that a link serves for its creator, in lower case:
 * those the creator may download that this board still shows, or that belong to no board any
 * more (a picture replaced since). A file of other boards only opens through those (0148).
 */
export async function versionAssetIds(
  db: Pick<Database, 'select' | 'execute'>,
  creatorId: string,
  projectId: string,
  boardId: string,
  ids: readonly string[],
): Promise<Set<string>> {
  const loaded = await loadAssetRolesLight(
    db,
    { id: creatorId },
    ids.filter((id) => Id.safeParse(id).success),
  );
  const out = new Set<string>();
  for (const [id, r] of loaded) {
    if (r.asset.projectId !== projectId || !atLeast(r.role, CAPABILITY_ROLE.download)) continue;
    const boards = [...r.shownOn, ...r.trashedOn, ...(r.uploadedTo ? [r.uploadedTo] : [])];
    if (r.projectWide || boards.length === 0 || boards.includes(boardId)) out.add(id);
  }
  return out;
}

/** The highest of some roles; a role the app does not know wins, so atLeast refuses it. */
function best(roles: readonly ProjectRole[]): ProjectRole | null {
  let top: ProjectRole | null = null;
  for (const role of roles) {
    if (!(role in rank)) return role;
    if (!top || higher(role, top)) top = role;
  }
  return top;
}

/** The lowest of some roles; a role the app does not know wins, as in best. */
function lowest(roles: readonly ProjectRole[]): ProjectRole | null {
  let low: ProjectRole | null = null;
  for (const role of roles) {
    if (!(role in rank)) return role;
    if (!low || higher(low, role)) low = role;
  }
  return low;
}

/**
 * A file of the project is shown somewhere now (a cover, the logo, a board's document): its
 * upload board no longer decides who opens it (decision 0148).
 */
export async function leaveUploadBoard(
  db: Pick<Database, 'update'>,
  projectId: string,
  assetIds: readonly string[],
) {
  if (assetIds.length === 0) return;
  await db
    .update(asset)
    .set({ boardId: null })
    .where(
      and(
        inArray(asset.id, [...assetIds]),
        eq(asset.projectId, projectId),
        isNotNull(asset.boardId),
      ),
    );
}

/**
 * A file of `projectId` the person may download, to show it to others as a cover or the export
 * logo: that shows it to everyone who sees the board or the project (decision 0148).
 */
export async function requireFileToShow(
  db: Pick<Database, 'select' | 'execute'>,
  actor: Pick<Actor, 'id'>,
  projectId: string,
  assetId: string,
): Promise<typeof asset.$inferSelect> {
  const found = (await assetRoles(db, actor, [assetId])).get(assetId.toLowerCase());
  if (!found || found.asset.projectId !== projectId || found.role === null)
    throw new HttpError('bad_request', 'The file is not an asset of this project.');
  if (!atLeast(found.role, CAPABILITY_ROLE.download))
    throw new HttpError('forbidden', 'Needs the right to download this file.');
  return found.asset;
}

/**
 * Like requireProjectRole, for an asset, with the rule of assetRoles. `role` is what limits
 * downloads.
 */
export async function requireAssetRole(
  db: Pick<Database, 'select' | 'execute'>,
  actor: Actor,
  assetId: string,
  needed: ProjectRole,
): Promise<{ asset: typeof asset.$inferSelect; role: ProjectRole }> {
  const found = (await assetRoles(db, actor, [assetId])).get(assetId.toLowerCase());
  if (!found || found.role === null) throw new HttpError('not_found', 'Asset not found.');
  if (!atLeast(found.role, needed)) throw new HttpError('forbidden', `Needs the ${needed} role.`);
  return { asset: found.asset, role: found.role };
}

/**
 * The person's effective role on each of the given boards that is not in the trash, with the
 * same rule as boardAccess, in one query. Boards without a role are left out. For lists that
 * must leave out what the person can no longer open (notifications).
 */
export async function boardRoles(
  db: Pick<Database, 'execute'>,
  actor: Pick<Actor, 'id'>,
  boardIds: readonly string[],
  opts: { trashed?: boolean } = {},
): Promise<Map<string, ProjectRole>> {
  const out = new Map<string, ProjectRole>();
  for (const [boardId, c] of await boardChains(db, actor, boardIds, opts)) {
    const { role } = effectiveRole(c.chain, c.grants, c.projectRole);
    if (role) out.set(boardId, role);
  }
  return out;
}

/** What boardAccess reads, for many boards in one query: each board's chain up to the root. */
export interface BoardChain {
  /** The board first, then its ancestors. */
  chain: string[];
  grants: Map<string, ProjectRole>;
  projectRole: ProjectRole | null;
}

/**
 * The chain of each of the given boards that is not in the trash, with the person's grants;
 * `trashed`: of boards in the trash instead, as their role was there (file rule, 0148).
 */
export async function boardChains(
  db: Pick<Database, 'execute'>,
  actor: Pick<Actor, 'id'>,
  boardIds: readonly string[],
  { trashed = false }: { trashed?: boolean } = {},
): Promise<Map<string, BoardChain>> {
  const ids = [...new Set(boardIds)];
  if (ids.length === 0) return new Map();
  const rows = await db.execute<{
    start: string;
    id: string;
    grant_role: ProjectRole | null;
    project_role: ProjectRole | null;
  }>(sql`
    with recursive up as (
      select b.id as start, b.id, b.parent_board_id, b.project_id, 0 as depth
      from board b
      where b.id = any(${`{${ids.join(',')}}`}::uuid[]) and ${sql.raw(trashed ? 'b.deleted_at is not null' : 'b.deleted_at is null')}
      union all
      select up.start, p.id, p.parent_board_id, up.project_id, up.depth + 1
      from board p join up on p.id = up.parent_board_id
    )
    select up.start, up.id, g.role as grant_role, m.role as project_role
    from up
    left join board_grant g on g.board_id = up.id and g.user_id = ${actor.id} and ${liveGrant('g')}
    left join project_member m on m.project_id = up.project_id and m.user_id = ${actor.id}
      and ${live('m')}
    order by up.start, up.depth`);
  const chains = new Map<string, BoardChain>();
  for (const r of rows) {
    const entry: BoardChain = chains.get(r.start) ?? {
      chain: [],
      grants: new Map(),
      projectRole: r.project_role,
    };
    entry.chain.push(r.id);
    if (r.grant_role) entry.grants.set(r.id, r.grant_role);
    chains.set(r.start, entry);
  }
  return chains;
}

/**
 * SQL equivalent of visibility/boardRoles for one board, `boardId` (a column or a value): it is not
 * in the trash and `userId` has a role on it; every granted role permits reading.
 */
export function boardReadable(boardId: SQLWrapper, userId: string) {
  return sql`exists (
      with recursive up as (
        select b.id, b.parent_board_id, b.project_id from board b
        where b.id = ${boardId} and b.deleted_at is null
        union all
        select b.id, b.parent_board_id, up.project_id from board b
        join up on b.id = up.parent_board_id
      )
      select 1 from up where
        exists (select 1 from board_grant g where g.board_id = up.id and g.user_id = ${userId}
          and ${liveGrant('g')})
        or exists (select 1 from project_member m
          where m.project_id = up.project_id and m.user_id = ${userId} and ${live('m')})
    )`;
}

/** SQL equivalent of visibility/boardRoles: every granted role permits reading. */
export function notificationAccess(userId: string) {
  return sql`(
    ${notification.subjectUserId} = ${userId}
    or (${notification.boardId} is not null and ${boardReadable(notification.boardId, userId)})
    or (${notification.boardId} is null and (
      ${notification.projectId} is null
      or exists (select 1 from project_member m
        where m.project_id = ${notification.projectId} and m.user_id = ${userId} and ${live('m')})
      or exists (select 1 from board_grant g join board b on b.id = g.board_id
        where b.project_id = ${notification.projectId} and b.deleted_at is null
          and g.user_id = ${userId} and ${liveGrant('g')})
    ))
  )`;
}

/** Effective roles of many people on one board, without a query per mention/recipient. */
export async function boardRolesForPeople(
  db: Pick<Database, 'execute'>,
  boardId: string,
  userIds: readonly string[],
): Promise<Map<string, ProjectRole>> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return new Map();
  const rows = await db.execute<{ user_id: string; role: ProjectRole | null }>(sql`
    with recursive up as (
      select b.id, b.parent_board_id, b.project_id, 0 as depth
      from board b where b.id = ${boardId} and b.deleted_at is null
      union all
      select p.id, p.parent_board_id, up.project_id, up.depth + 1
      from board p join up on p.id = up.parent_board_id
    ), people as (
      select unnest(${`{${ids.join(',')}}`}::uuid[]) as id
    )
    select people.id as user_id,
      coalesce(
        (select g.role from up join board_grant g on g.board_id = up.id
         where g.user_id = people.id and ${liveGrant('g')} order by up.depth limit 1),
        (select m.role from project_member m where m.user_id = people.id and ${live('m')}
         and m.project_id = (select project_id from up limit 1))
      ) as role
    from people`);
  return new Map(rows.flatMap((r) => (r.role ? [[r.user_id, r.role]] : [])));
}

/**
 * Whether an account exists and is not deactivated. Deactivation keeps memberships (decision
 * 0025), so what acts for a person while they are away (a share link) checks this as well.
 */
export async function activeAccount(
  db: Pick<Database, 'select'>,
  userId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: user.id })
    .from(user)
    .where(and(eq(user.id, userId), isNull(user.deactivatedAt)));
  return row !== undefined;
}

/** Whether an active link can reach a board through visible cards and its creator's access. */
export async function linkIncludesBoard(
  db: Pick<Database, 'select' | 'execute'>,
  link: { boardId: string; includeSubBoards: boolean; createdBy: string | null },
  access: BoardAccess,
  /** A board card about to be there (a move puts it in place, decision 0141): counted visible. */
  assume?: { parent: string; child: string },
): Promise<boolean> {
  // Guests never reach the Production board (decision 0123).
  if (!link.createdBy || access.board.kind === 'production') return false;
  if (!(await activeAccount(db, link.createdBy))) return false;
  const stop = access.chain.findIndex((b) => b.id === link.boardId);
  if (stop < 0 || (stop > 0 && !link.includeSubBoards)) return false;
  const chainIds = access.chain.slice(0, stop + 1).map((b) => b.id);
  const roles = await boardRoles(db, { id: link.createdBy }, chainIds);
  for (const id of chainIds) {
    if (!atLeast(roles.get(id) ?? null, 'editor')) return false;
  }
  for (let i = 1; i <= stop; i++) {
    const id = chainIds[i];
    const child = chainIds[i - 1];
    if (!id || !child) return false;
    const assumed = assume?.parent === id && assume.child === child;
    if (!assumed && !(await visibleBoardCard(db, id, child))) return false;
  }
  return true;
}

/**
 * Every board of a project that is not in the trash, with a person's effective role on it (none
 * while their account is deactivated).
 * A share link acts for its creator: this is what decides, at each guest request, whether the
 * link works and which of its boards guests can open.
 */
export async function rolesOnProjectBoards(
  db: Pick<Database, 'select' | 'execute'>,
  userId: string,
  projectId: string,
): Promise<{
  boards: Array<typeof board.$inferSelect>;
  roles: Map<string, Effective>;
  projectRole: ProjectRole | null;
}> {
  // A deactivated person has no role here, like one who is gone: both role queries leave out
  // their rows.
  const [boards, grants, [member]] = await Promise.all([
    db.select().from(board).where(eq(board.projectId, projectId)),
    db
      .select({ boardId: boardGrant.boardId, role: boardGrant.role })
      .from(boardGrant)
      .innerJoin(board, eq(board.id, boardGrant.boardId))
      .innerJoin(user, eq(user.id, boardGrant.userId))
      .where(
        and(
          eq(boardGrant.userId, userId),
          eq(board.projectId, projectId),
          activeGrant(),
          isNull(user.deactivatedAt),
        ),
      ),
    db
      .select({ role: projectMember.role })
      .from(projectMember)
      .innerJoin(user, eq(user.id, projectMember.userId))
      .where(
        and(
          eq(projectMember.projectId, projectId),
          eq(projectMember.userId, userId),
          activeMember(),
          isNull(user.deactivatedAt),
        ),
      ),
  ]);
  const roles = effectiveRoles(
    boards,
    new Map(grants.map((g) => [g.boardId, g.role])),
    member?.role ?? null,
  );
  // Keep ancestors in the role calculation even when trashed: boardAccess uses their grants
  // too. Only the returned boards can be opened by guests.
  return {
    boards: boards.filter((b) => b.deletedAt === null),
    roles,
    projectRole: member?.role ?? null,
  };
}
