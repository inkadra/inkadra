import {
  API_PREFIX,
  type BoardAccess,
  type BoardAccessEntry,
  CreateInvitation,
  Id,
  type Invitation,
  type InvitationPreview,
  InvitationQuery,
  type InvitationResult,
  type Person,
  type ProjectRole,
  SetBoardGrant,
  UserSearchQuery,
  z,
} from '@inkadra/shared';
import { and, asc, count, eq, gt, ilike, inArray, isNull, min, ne, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  type BoardAccess as Access,
  type Actor,
  activeGrant,
  activeMember,
  anyUuid,
  atLeast,
  boardAccess,
  boardChains,
  boardRoles,
  boardRolesForPeople,
  effectiveRole,
  higher,
  live,
  liveGrant,
  projectRole,
  requireBoardRole,
  requireProjectRole,
} from '../access.ts';
import {
  hasDatedMember,
  hasExpiredMember,
  mergeInvitedRole,
  readExpiry,
  sweepEndedMembership,
  widensEnd,
} from '../access-expiry.ts';
import { recordAudit } from '../audit.ts';
import type { Auth } from '../auth.ts';
import { type BoardNotifier, noNotices } from '../board-notices.ts';
import type { Config } from '../config.ts';
import type { Database } from '../db/client.ts';
import { board, boardGrant, invitation, project, projectMember, user } from '../db/schema.ts';
import {
  acceptInvitation,
  currentStatus,
  findInvitation,
  INVITATION_COOKIE_MAX_AGE,
  type InvitationRow,
  invitationCookieName,
  invitationStatus,
  invitationTarget,
  invitedRole,
  inviterCanGrant,
  inviterHoldsRole,
  removeBoardGrants,
  revokeOutgrownInvitations,
} from '../invitations.ts';
import { notTestAccount } from '../loadtest/accounts.ts';
import { lockAccount, lockActiveAccount } from '../locks.ts';
import { type Mailer, maskAddress } from '../mailer.ts';
import { inviteMail } from '../mails.ts';
import { nextOwnPosition } from '../project-order.ts';
import { addressBucket, hourlyRetryAfter, RateLimiter } from '../rate-limits.ts';
import { requestOrigin } from '../request-origin.ts';
import { newSecret, sealer, sha256 } from '../secrets.ts';
import { tokenScope } from '../token-scope.ts';
import { iso } from './api-routes.ts';
import { requireActor } from './auth-routes.ts';
import { toBoard } from './boards-routes.ts';
import { HttpError } from './errors.ts';

interface Deps {
  config: Config;
  db: Database;
  auth: Auth;
  mailer: Mailer;
  notices?: BoardNotifier;
}

const BoardParams = z.object({ boardId: Id });
const GrantParams = z.object({ boardId: Id, userId: Id });
const InvitationParams = z.object({ invitationId: Id });
const TokenParams = z.object({ token: z.string().min(16).max(128) });

/**
 * Invitations a person may create in an hour, and invitation emails (resends included) they may
 * send in an hour, so an account cannot be used to send spam.
 */
const INVITATIONS_PER_HOUR = 50;
/** Invitation emails one address may get in an hour from everyone, like sign-in emails. */
const INVITATION_MAILS_PER_ADDRESS = 10;
/** How long an invitation request waits for SMTP before answering without the email. */
const MAIL_TIMEOUT_MS = 15_000;
/**
 * An instance invitation link creates an account for whoever opens it, so unless the request
 * asks otherwise it works once and for two days. CreateInvitation's own default (7 days) is
 * the contract; the request body tells whether the client chose it.
 */
const INSTANCE_LINK_DAYS = 2;

const toPerson = (row: typeof user.$inferSelect): Person => ({
  id: row.id,
  name: row.name,
  image: row.image,
  email: row.email,
});

/** Everyone with a role on a board, from its project members and the grants on its chain. */
async function accessList(db: Database, access: Access): Promise<BoardAccessEntry[]> {
  const chainIds = access.chain.map((c) => c.id);
  const titles = new Map(access.chain.map((c) => [c.id, c.title]));
  const [members, grants] = await Promise.all([
    db
      .select({ role: projectMember.role, expiresAt: projectMember.expiresAt, user })
      .from(projectMember)
      .innerJoin(user, eq(user.id, projectMember.userId))
      .where(and(eq(projectMember.projectId, access.board.projectId), activeMember()))
      .orderBy(asc(projectMember.addedAt)),
    db
      .select({
        boardId: boardGrant.boardId,
        role: boardGrant.role,
        expiresAt: boardGrant.expiresAt,
        user,
      })
      .from(boardGrant)
      .innerJoin(user, eq(user.id, boardGrant.userId))
      .where(and(inArray(boardGrant.boardId, chainIds), activeGrant()))
      .orderBy(asc(boardGrant.createdAt)),
  ]);
  const people = new Map<
    string,
    {
      row: typeof user.$inferSelect;
      projectRole: ProjectRole | null;
      projectEnd: Date | null;
      grants: Map<string, ProjectRole>;
      grantEnds: Map<string, Date | null>;
    }
  >();
  for (const m of members)
    people.set(m.user.id, {
      row: m.user,
      projectRole: m.role,
      projectEnd: m.expiresAt,
      grants: new Map(),
      grantEnds: new Map(),
    });
  for (const g of grants) {
    const p = people.get(g.user.id) ?? {
      row: g.user,
      projectRole: null,
      projectEnd: null,
      grants: new Map(),
      grantEnds: new Map(),
    };
    p.grants.set(g.boardId, g.role);
    p.grantEnds.set(g.boardId, g.expiresAt);
    people.set(g.user.id, p);
  }
  const out: BoardAccessEntry[] = [];
  for (const p of people.values()) {
    const eff = effectiveRole(chainIds, p.grants, p.projectRole);
    if (!eff.role) continue;
    out.push({
      user: toPerson(p.row),
      role: eff.role,
      source: eff.grantBoardId
        ? {
            kind: 'board',
            boardId: eff.grantBoardId,
            boardTitle: titles.get(eff.grantBoardId) ?? '',
          }
        : { kind: 'project' },
      projectRole: p.projectRole,
      expiresAt: endOf(
        eff.grantBoardId ? (p.grantEnds.get(eff.grantBoardId) ?? null) : p.projectEnd,
      ),
    });
  }
  const order: Record<ProjectRole, number> = { owner: 0, editor: 1, commenter: 2, viewer: 3 };
  return out.sort(
    (a, b) => order[a.role] - order[b.role] || a.user.name.localeCompare(b.user.name),
  );
}

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

const endOf = (at: Date | null) => (at ? iso(at) : null);

async function entryFor(db: Database, boardId: string, userId: string) {
  const access = await boardAccess(db, { id: userId }, boardId);
  if (!access) throw new HttpError('not_found', 'Board not found.');
  const entry = (await accessList(db, access)).find((e) => e.user.id === userId);
  if (!entry) throw new HttpError('not_found', 'No access.');
  return entry;
}

async function rootBoardId(db: Database, projectId: string): Promise<string> {
  const [root] = await db
    .select({ id: board.id })
    .from(board)
    .where(and(eq(board.projectId, projectId), isNull(board.parentBoardId)));
  if (!root) throw new HttpError('not_found', 'Project not found.');
  return root.id;
}

export function registerSharingRoutes(app: FastifyInstance, deps: Deps) {
  const { config, db, auth, mailer } = deps;
  const notices = deps.notices ?? noNotices;
  const v1 = (path: string) => `${API_PREFIX}${path}`;
  const seal = sealer(config.AUTH_SECRET, 'invitation', config.AUTH_SECRET_PREVIOUS);
  const previewLimiter = new RateLimiter(30, 60_000, 'sharing-routes:previewLimiter');
  const searchLimiter = new RateLimiter(30, 60_000, 'sharing-routes:searchLimiter');
  const mailsByInviter = new RateLimiter(
    INVITATIONS_PER_HOUR,
    3_600_000,
    'sharing-routes:invitationMailsByInviter',
  );
  const mailsToAddress = new RateLimiter(
    INVITATION_MAILS_PER_ADDRESS,
    3_600_000,
    'sharing-routes:invitationMailsToAddress',
  );

  /**
   * Takes one invitation email from the hourly budgets of whoever sends it and of the address it
   * goes to, or answers 429. Called before an email invitation is created and before each resend.
   * shortcut: a slot taken by the inviter stays taken when the address then refuses; upgrade to
   * refunds if that ever bothers real use.
   * Without Valkey, or while it does not answer, these count per process like the other product
   * limits, unlike the sign-in email budget of auth.ts, which then sends nothing (decision 0011).
   */
  async function requireMailBudget(inviterId: string, address: string) {
    await mailsByInviter.require(inviterId, 'Too many invitations in the last hour.');
    await mailsToAddress.require(
      address.trim().toLowerCase(),
      'Too many invitation emails to this address in the last hour.',
    );
  }
  const joinUrl = (token: string) => `${config.PUBLIC_URL}/join/${token}`;

  function formatInvitation(
    row: InvitationRow,
    inviter: { id: string; name: string; image: string | null } | null,
    valid: boolean,
    fresh?: string,
  ): Invitation {
    const token = !valid ? null : (fresh ?? (row.tokenSealed ? seal.open(row.tokenSealed) : null));
    return {
      id: row.id,
      kind: row.kind,
      email: row.email,
      projectId: row.projectId,
      boardId: row.boardId,
      role: invitedRole(row),
      invitedBy: inviter ? { id: inviter.id, name: inviter.name, image: inviter.image } : null,
      uses: row.uses,
      maxUses: row.maxUses,
      url: token ? joinUrl(token) : null,
      emailSent: row.lastSentAt !== null,
      createdAt: iso(row.createdAt),
      expiresAt: iso(row.expiresAt),
      lastSentAt: row.lastSentAt ? iso(row.lastSentAt) : null,
      accessExpiresAt: endOf(row.accessExpiresAt),
    };
  }

  /** `fresh`: the token just made, for the answer that creates or resends an invitation. */
  async function toInvitation(row: InvitationRow, fresh?: string): Promise<Invitation> {
    const [inviter] = row.invitedBy
      ? await db
          .select({ id: user.id, name: user.name, image: user.image })
          .from(user)
          .where(eq(user.id, row.invitedBy))
      : [];
    // No link for one its inviter can no longer give: copying it would hand out a dead link.
    const valid = (await currentStatus(db, row)) === 'valid';
    return formatInvitation(row, inviter ?? null, valid, fresh);
  }

  /** Batched list formatting: resolves inviters and their roles across all rows at once. */
  async function toInvitations(rows: InvitationRow[], now: Date): Promise<Invitation[]> {
    if (rows.length === 0) return [];
    const inviterIds = [...new Set(rows.flatMap((r) => (r.invitedBy ? [r.invitedBy] : [])))];
    const inviters =
      inviterIds.length > 0
        ? await db
            .select({
              id: user.id,
              name: user.name,
              image: user.image,
              role: user.role,
              deactivatedAt: user.deactivatedAt,
            })
            .from(user)
            .where(anyUuid(user.id, inviterIds))
        : [];
    const inviterById = new Map(inviters.map((u) => [u.id, u]));
    const activeInviter = (id: string | null) => {
      if (!id) return null;
      const u = inviterById.get(id);
      return u && u.deactivatedAt === null ? u : null;
    };
    const needProject = rows.filter(
      (r) =>
        invitationStatus(r, now) === 'valid' &&
        activeInviter(r.invitedBy) !== null &&
        r.projectId !== null &&
        r.boardId === null,
    );
    const needBoard = rows.filter(
      (r) =>
        invitationStatus(r, now) === 'valid' &&
        activeInviter(r.invitedBy) !== null &&
        r.boardId !== null,
    );
    const projectUserIds = [...new Set(needProject.map((r) => r.invitedBy as string))];
    const projectIds = [...new Set(needProject.map((r) => r.projectId as string))];
    const members =
      projectUserIds.length > 0
        ? await db
            .select({
              projectId: projectMember.projectId,
              userId: projectMember.userId,
              role: projectMember.role,
            })
            .from(projectMember)
            .where(
              and(
                anyUuid(projectMember.userId, projectUserIds),
                anyUuid(projectMember.projectId, projectIds),
                activeMember(),
              ),
            )
        : [];
    const projectRoles = new Map(members.map((m) => [`${m.userId}:${m.projectId}`, m.role]));
    const boardRoleMap = new Map<string, ProjectRole>();
    if (needBoard.length > 0) {
      const byInviter = new Map<string, Set<string>>();
      const byBoard = new Map<string, Set<string>>();
      for (const r of needBoard) {
        const uid = r.invitedBy as string;
        const bid = r.boardId as string;
        const uSet = byInviter.get(uid) ?? new Set<string>();
        uSet.add(bid);
        byInviter.set(uid, uSet);
        const bSet = byBoard.get(bid) ?? new Set<string>();
        bSet.add(uid);
        byBoard.set(bid, bSet);
      }
      if (byBoard.size < byInviter.size) {
        await Promise.all(
          [...byBoard].map(async ([bid, uids]) => {
            const roles = await boardRolesForPeople(db, bid, [...uids]);
            for (const [uid, role] of roles) boardRoleMap.set(`${uid}:${bid}`, role);
          }),
        );
      } else {
        await Promise.all(
          [...byInviter].map(async ([uid, bids]) => {
            const roles = await boardRoles(db, { id: uid }, [...bids]);
            for (const [bid, role] of roles) boardRoleMap.set(`${uid}:${bid}`, role);
          }),
        );
      }
    }
    return rows.map((row) => {
      const inviter = row.invitedBy ? (inviterById.get(row.invitedBy) ?? null) : null;
      let valid = invitationStatus(row, now) === 'valid';
      if (valid) {
        if (!inviter || inviter.deactivatedAt !== null) valid = false;
        else if (row.boardId) {
          const needed = invitedRole(row) ?? 'viewer';
          valid = atLeast(boardRoleMap.get(`${inviter.id}:${row.boardId}`) ?? null, needed);
        } else if (row.projectId) {
          const needed = invitedRole(row) ?? 'viewer';
          valid = atLeast(projectRoles.get(`${inviter.id}:${row.projectId}`) ?? null, needed);
        } else {
          valid = inviter.role === 'admin';
        }
      }
      return formatInvitation(row, inviter, valid);
    });
  }

  /** The role an actor has over what an invitation targets, or throws. */
  async function managerRole(
    actor: Actor,
    target: { projectId: string | null; boardId: string | null },
    q: Pick<Database, 'select' | 'execute'> = db,
  ): Promise<ProjectRole | null> {
    if (target.boardId) return (await requireBoardRole(q, actor, target.boardId, 'editor')).role;
    if (target.projectId) return requireProjectRole(q, actor, target.projectId, 'editor');
    if (actor.role !== 'admin')
      throw new HttpError('forbidden', 'Only administrators invite people to the instance.');
    return null;
  }

  /**
   * Sends the invitation email, giving up after `MAIL_TIMEOUT_MS` so a slow SMTP never holds the
   * request for minutes. `rotate` stores the new token only once the email went out.
   * shortcut: a send that times out may still be delivered later; on a resend its link is then
   * dead. Upgrade to a queued job if that shows up in practice.
   */
  async function sendInvitation(
    row: InvitationRow,
    token: string,
    inviter: Actor,
    rotate?: { tokenHash: string; expiresAt: Date },
  ) {
    if (!mailer.enabled || row.kind !== 'email' || !row.email) return row;
    const [from] = await db.select().from(user).where(eq(user.id, inviter.id));
    const { projectName, boardTitle } = await invitationTarget(db, row);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('SMTP timed out')), MAIL_TIMEOUT_MS);
    });
    const send = mailer.send(
      inviteMail({
        to: row.email,
        from: from ?? {},
        who: from?.name ?? config.INSTANCE_NAME,
        projectName,
        boardTitle,
        role: row.projectId || row.boardId ? invitedRole(row) : null,
        expiresAt: row.expiresAt,
        url: joinUrl(token),
        instanceName: config.INSTANCE_NAME,
      }),
    );
    // A send that loses the race fails later on its own: never as an unhandled rejection.
    send.catch(() => undefined);
    try {
      await Promise.race([send, timeout]);
    } finally {
      clearTimeout(timer);
    }
    if (!rotate) {
      const [sent] = await db
        .update(invitation)
        .set({ lastSentAt: new Date() })
        .where(eq(invitation.id, row.id))
        .returning();
      return sent ?? row;
    }
    // The new token replaces the old one only if, meanwhile, the invitation was not used,
    // revoked or sent again, and its inviter can still give the access (under their account
    // lock, decision 0134); otherwise the earlier link stays.
    const rotated = await db.transaction(async (tx) => {
      if (!row.invitedBy) return null;
      await lockAccount(tx, row.invitedBy);
      if (!(await inviterCanGrant(tx, row))) return null;
      const [sent] = await tx
        .update(invitation)
        .set({ ...rotate, lastSentAt: new Date() })
        .where(
          and(
            eq(invitation.id, row.id),
            eq(invitation.tokenHash, row.tokenHash),
            eq(invitation.uses, 0),
            isNull(invitation.revokedAt),
            // The clock of this statement, not of the transaction: the access may have ended
            // while the mail was on its way or this waited for the lock.
            or(
              isNull(invitation.accessExpiresAt),
              gt(invitation.accessExpiresAt, sql`clock_timestamp()`),
            ),
            // Refuse to activate a new token for a pre-end invitation whose addressee's project
            // membership ended before or during the send (decision 0156).
            row.projectId && row.email
              ? sql`not exists (
                  select 1 from ${projectMember} _m
                  join ${user} _u on _u.id = _m.user_id
                  where _m.project_id = ${invitation.projectId}
                    and _u.email = lower(${invitation.email})
                    and _m.expires_at is not null
                    and _m.expires_at <= clock_timestamp()
                    and ${invitation.createdAt} <= _m.expires_at
                )`
              : undefined,
          ),
        )
        .returning();
      return sent ?? null;
    });
    if (!rotated)
      throw new HttpError(
        'conflict',
        'This invitation changed while it was being sent: the earlier link stays as it was.',
      );
    return rotated;
  }

  function setInvitationCookie(reply: FastifyReply, token: string | null) {
    const origin = requestOrigin(reply.request);
    const secureCookie = origin.startsWith('https:');
    const parts = [
      `${invitationCookieName(origin)}=${token ? encodeURIComponent(token) : ''}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${token ? INVITATION_COOKIE_MAX_AGE : 0}`,
      ...(secureCookie ? ['Secure'] : []),
    ];
    reply.header('set-cookie', parts.join('; '));
  }

  // Access to a board ------------------------------------------------------------

  app.get(v1('/boards/:boardId/access'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const { boardId } = BoardParams.parse(req.params);
    const access = await requireBoardRole(db, actor, boardId, 'viewer');
    const canManage = atLeast(access.role, 'editor');
    const items = await accessList(db, access);
    const body: BoardAccess = {
      // Addresses are for the people who share; the others see names only.
      items: canManage ? items : items.map((e) => ({ ...e, user: { ...e.user, email: null } })),
      canManage,
    };
    return body;
  });

  /**
   * Before any row of a grant change: both people (a deletion of either comes first or waits,
   * and a gone or deactivated actor gets 401), then the project row `FOR SHARE`, which excludes
   * both project deletion/member changes (`FOR UPDATE`) and board restores (`FOR NO KEY UPDATE`)
   * without blocking concurrent grant/invitation writes or FK checks (decision 0134). When
   * `sweepExpired` is set and the target still has an expired, unswept project membership, takes
   * `FOR NO KEY UPDATE` instead and sweeps that membership first so the new grant is kept
   * (decision 0156).
   */
  async function lockGrant(
    tx: Tx,
    actorId: string,
    userId: string,
    projectId: string,
    { sweepExpired = false }: { sweepExpired?: boolean } = {},
  ) {
    await lockActiveAccount(tx, actorId, userId);
    const dated = sweepExpired && (await hasDatedMember(tx, userId, projectId));
    const [live] = await tx
      .select({ id: project.id })
      .from(project)
      .where(eq(project.id, projectId))
      .for(dated ? 'no key update' : 'share');
    if (!live) throw new HttpError('not_found', 'Project not found.');
    if (dated) await sweepEndedMembership(tx, userId, projectId);
  }

  /**
   * Checks the actor may change the access of `userId` on the board and give `role`. Run before
   * the transaction (fail fast, find the project) and again inside it once `lockGrant` holds both
   * accounts: a role change of either person committed meanwhile is then seen.
   */
  async function checkGrant(
    q: Pick<Database, 'select' | 'execute'>,
    actor: Actor,
    boardId: string,
    userId: string,
    role?: ProjectRole,
  ) {
    const mine = await requireBoardRole(q, actor, boardId, 'editor');
    if (mine.board.parentBoardId === null)
      throw new HttpError('bad_request', 'For the root board, change the project members.');
    if (role && higher(role, mine.role))
      throw new HttpError('forbidden', 'You cannot give a role higher than yours.');
    const theirs = await boardAccess(q, { id: userId }, boardId);
    if (theirs?.role && higher(theirs.role, mine.role))
      throw new HttpError('forbidden', 'This person has more access than you here.');
    return mine;
  }

  app.put(v1('/boards/:boardId/grants/:userId'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const { boardId, userId } = GrantParams.parse(req.params);
    const { role, expiresAt: requested } = SetBoardGrant.parse(req.body);
    const expiresAt = readExpiry(requested, role);
    const [target] = await db.select({ id: user.id }).from(user).where(eq(user.id, userId));
    if (!target) throw new HttpError('not_found', 'User not found.');
    const { board: found } = await checkGrant(db, actor, boardId, userId, role);
    const active = async (q: Pick<Database, 'select'>) => {
      const [row] = await q
        .select({ expiresAt: boardGrant.expiresAt })
        .from(boardGrant)
        .where(and(eq(boardGrant.boardId, boardId), eq(boardGrant.userId, userId), activeGrant()));
      return row;
    };
    // The periodic sweep may remove the grant while the transaction waits for its locks.
    const asked = await active(db);
    const saved = await db.transaction(async (tx) => {
      await lockGrant(tx, actor.id, userId, found.projectId, { sweepExpired: true });
      const [still] = await tx.select({ id: user.id }).from(user).where(eq(user.id, userId));
      if (!still) throw new HttpError('not_found', 'User not found.');
      const mine = await checkGrant(tx, actor, boardId, userId, role);
      const current = await active(tx);
      // Left out, the end date stays (older clients do not show it); owners never end.
      const end =
        role === 'owner'
          ? null
          : expiresAt === undefined
            ? (current?.expiresAt ?? null)
            : expiresAt;
      // Removing or extending an end date widens access: project owners only (decision 0041).
      if (
        widensEnd((current ?? asked)?.expiresAt, end) &&
        (await projectRole(tx, actor, mine.board.projectId)) !== 'owner'
      )
        throw new HttpError('forbidden', 'Only project owners can remove or extend an end date.');
      // Ended meanwhile: without `expiresAt`, temporary access would come back permanent.
      if (!current && asked?.expiresAt && expiresAt === undefined && role !== 'owner')
        throw new HttpError(
          'not_found',
          'This access ended while the change was being saved: share the board again.',
        );
      const reset = !current || end?.getTime() !== current.expiresAt?.getTime();
      await tx
        .insert(boardGrant)
        .values({ boardId, userId, role, grantedBy: actor.id, expiresAt: end })
        .onConflictDoUpdate({
          target: [boardGrant.boardId, boardGrant.userId],
          set: {
            role,
            grantedBy: actor.id,
            expiresAt: end,
            ...(reset ? { expiryWarnedAt: null } : {}),
          },
        });
      await recordAudit(tx, {
        action: 'board.grant_set',
        actorId: actor.id,
        targetType: 'board',
        targetId: boardId,
        projectId: mine.board.projectId,
        ip: req.ip,
        details: { userId, role, expiresAt: end?.toISOString() ?? null },
      });
      await revokeOutgrownInvitations(tx, userId, mine.board.projectId);
      // The answer is read before the commit: their deletion may come right after it.
      return entryFor(tx as unknown as Database, boardId, userId);
    });
    // Their open board follows the new role now, not at the next periodic check.
    notices.recheckAccess();
    return saved;
  });

  app.delete(v1('/boards/:boardId/grants/:userId'), async (req, reply) => {
    const actor = await requireActor(auth, req, db);
    const { boardId, userId } = GrantParams.parse(req.params);
    const { board: found } = await checkGrant(db, actor, boardId, userId);
    await db.transaction(async (tx) => {
      await lockGrant(tx, actor.id, userId, found.projectId);
      const mine = await checkGrant(tx, actor, boardId, userId);
      const removed = await removeBoardGrants(tx, userId, mine.board.projectId, boardId);
      if (removed.length === 0) throw new HttpError('not_found', 'No grant on this board.');
      await recordAudit(tx, {
        action: 'board.grant_removed',
        actorId: actor.id,
        targetType: 'board',
        targetId: boardId,
        projectId: mine.board.projectId,
        ip: req.ip,
        details: { userId, role: removed[0]?.role ?? null },
      });
    });
    notices.recheckAccess();
    return reply.status(204).send();
  });

  app.get(v1('/shared-boards'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const clip = tokenScope(req) === 'clip';
    // A Clipper token does not list projects it cannot clip to (decision 0137): a board it can
    // edit there through a grant is offered here instead, as a shared board.
    const listedProjects = clip ? sql`and pm.role in ('owner', 'editor')` : sql``;
    const rows = await db
      .select({ board })
      .from(boardGrant)
      .innerJoin(board, eq(board.id, boardGrant.boardId))
      .innerJoin(project, eq(project.id, board.projectId))
      .where(
        and(
          eq(boardGrant.userId, actor.id),
          isNull(board.deletedAt),
          clip ? isNull(project.archivedAt) : undefined,
          activeGrant(),
          sql`not exists (select 1 from ${projectMember} pm where pm.project_id = ${board.projectId} and pm.user_id = ${actor.id} and (pm.expires_at is null or pm.expires_at > now()) ${listedProjects})`,
        ),
      )
      .orderBy(asc(board.title));
    const granted = new Set(rows.map((r) => r.board.id));
    // One query for every board, not one access check each (#760).
    const chains = await boardChains(
      db,
      actor,
      rows.map((r) => r.board.id),
    );
    const items = [];
    for (const { board: row } of rows) {
      const access = chains.get(row.id);
      const role = access && effectiveRole(access.chain, access.grants, access.projectRole).role;
      // Only the top of each shared subtree, and nothing whose ancestor is in the trash.
      if (!access || !role || access.chain.slice(1).some((id) => granted.has(id))) continue;
      items.push(toBoard(row, role));
    }
    // shortcut: the tops of shared subtrees need every grant, so the list is never split (#804).
    return { items, nextCursor: null };
  });

  app.get(v1('/users/search'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const { q, projectId } = UserSearchQuery.parse(req.query ?? {});
    await searchLimiter.require(actor.id, 'Too many searches: wait a minute.');
    if (projectId) await requireProjectRole(db, actor, projectId, 'editor');
    const [sharer] = await db.execute<{ ok: number }>(sql`
      select 1 as ok from ${projectMember} m
      where m.user_id = ${actor.id} and m.role in ('owner', 'editor') and ${live('m')}
      union all
      select 1 from ${boardGrant} g
      where g.user_id = ${actor.id} and g.role in ('owner', 'editor') and ${liveGrant('g')}
      limit 1`);
    if (!sharer) throw new HttpError('forbidden', 'Only people who can share can search.');
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const matches = or(ilike(user.name, like), ilike(user.email, like));
    const rows = await db
      .select()
      .from(user)
      .where(
        and(
          ne(user.id, actor.id),
          notTestAccount,
          projectId
            ? // The people `touchesProject` lets a crew row link to.
              and(
                matches,
                sql`(exists (
                  select 1 from ${projectMember} m
                  where m.project_id = ${projectId} and m.user_id = ${user.id} and ${live('m')})
                or exists (
                  select 1 from ${boardGrant} g join ${board} b on b.id = g.board_id
                  where b.project_id = ${projectId} and b.deleted_at is null
                    and g.user_id = ${user.id} and ${liveGrant('g')}))`,
              )
            : or(
                // Only a verified address is found by exact match: rights given through it reach
                // the person who owns the mailbox (decision 0011).
                and(eq(user.email, q.toLowerCase()), eq(user.emailVerified, true)),
                and(
                  matches,
                  sql`exists (
                select 1 from ${projectMember} a join ${projectMember} b on a.project_id = b.project_id
                where a.user_id = ${actor.id} and b.user_id = ${user.id}
                  and ${live('a')} and ${live('b')})`,
                ),
              ),
        ),
      )
      .orderBy(asc(user.name))
      .limit(10);
    return { items: rows.map(toPerson) };
  });

  // Invitations ------------------------------------------------------------------

  app.get(v1('/invitations'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const query = InvitationQuery.parse(req.query ?? {});
    const now = new Date();
    const usable = and(
      isNull(invitation.revokedAt),
      gt(invitation.expiresAt, now),
      or(isNull(invitation.maxUses), sql`${invitation.uses} < ${invitation.maxUses}`),
    );
    let where: ReturnType<typeof and>;
    if (query.boardId) {
      const access = await requireBoardRole(db, actor, query.boardId, 'editor');
      where =
        access.board.parentBoardId === null
          ? and(eq(invitation.projectId, access.board.projectId), isNull(invitation.boardId))
          : eq(invitation.boardId, query.boardId);
    } else if (query.projectId) {
      await requireProjectRole(db, actor, query.projectId, 'editor');
      where = eq(invitation.projectId, query.projectId);
    } else {
      if (actor.role !== 'admin') throw new HttpError('forbidden', 'Administrators only.');
      where = undefined;
    }
    const rows = await db
      .select()
      .from(invitation)
      .where(and(usable, where))
      .orderBy(asc(invitation.createdAt));
    return { items: await toInvitations(rows, now) };
  });

  app.post(v1('/invitations'), async (req, reply) => {
    const actor = await requireActor(auth, req, db);
    const input = CreateInvitation.parse(req.body ?? {});
    let projectId = input.projectId ?? null;
    let boardId = input.boardId ?? null;
    if (boardId) {
      const [b] = await db
        .select({ projectId: board.projectId, parent: board.parentBoardId })
        .from(board)
        .where(and(eq(board.id, boardId), isNull(board.deletedAt)));
      if (!b) throw new HttpError('not_found', 'Board not found.');
      if (projectId && projectId !== b.projectId)
        throw new HttpError('bad_request', 'The board is not in this project.');
      projectId = b.projectId;
      // The root board stands for the whole project.
      if (b.parent === null) {
        await requireBoardRole(db, actor, boardId, 'editor');
        boardId = null;
      }
    }
    const role = projectId ? (input.role ?? null) : null;
    /**
     * The actor's role over the target, within the cap on the role given. Run before the
     * transactions (fail fast) and again inside them, after the actor's account lock: a
     * demotion committed meanwhile is then seen, and one that comes later revokes the row
     * (decision 0134).
     */
    const checkManager = async (q: Pick<Database, 'select' | 'execute'>, as: Actor) => {
      const held = await managerRole(as, { projectId, boardId }, q);
      if (role && held && higher(role, held))
        throw new HttpError('forbidden', 'You cannot give a role higher than yours.');
      return held;
    };
    await checkManager(db, actor);
    const accessExpiresAt = (role && readExpiry(input.accessExpiresAt, role)) || null;

    const [recent] = await db
      .select({ n: count(), oldest: min(invitation.createdAt) })
      .from(invitation)
      .where(
        and(
          eq(invitation.invitedBy, actor.id),
          gt(invitation.createdAt, sql`now() - interval '1 hour'`),
        ),
      );
    if ((recent?.n ?? 0) >= INVITATIONS_PER_HOUR)
      throw new HttpError(
        'rate_limited',
        'Too many invitations in the last hour.',
        undefined,
        hourlyRetryAfter(recent?.oldest),
      );

    const email = input.kind === 'email' ? (input.email?.toLowerCase() ?? null) : null;
    const [existing] = email ? await db.select().from(user).where(eq(user.email, email)) : [];
    if (email) {
      if (existing && !projectId)
        throw new HttpError('conflict', 'This person already has an account.');
      // Only an account whose address is verified gets the role at once. Any other gets an
      // email invitation like a new person: accepting it proves the address (decision 0011).
      if (existing?.emailVerified && projectId && role) {
        const target = boardId ?? (await rootBoardId(db, projectId));
        // One transaction, both people first, then the project row, before any other row: a
        // deletion of either, or of the project, comes first or waits (decision 0134).
        const entry = await db.transaction(async (tx) => {
          const self = await lockActiveAccount(tx, actor.id, existing.id);
          const [still] = await tx
            .select({ id: user.id })
            .from(user)
            .where(eq(user.id, existing.id));
          if (!still) throw new HttpError('not_found', 'User not found.');
          const dated = await hasDatedMember(tx, existing.id, projectId);
          const [live] = await tx
            .select({ id: project.id })
            .from(project)
            .where(eq(project.id, projectId))
            .for(dated ? 'no key update' : 'share');
          if (!live) throw new HttpError('not_found', 'Project not found.');
          if (dated) await sweepEndedMembership(tx, existing.id, projectId);
          const mine = await checkManager(tx, { ...actor, role: self.role });
          // The answer is read before the commit: their deletion may come right after it.
          const entry = () => entryFor(tx as unknown as Database, target, existing.id);
          const current = await boardAccess(tx, existing, target);
          if (atLeast(current?.role ?? null, role)) return entry();
          if (boardId) {
            if (current?.role && mine && higher(current.role, mine))
              throw new HttpError('forbidden', 'This person has more access than you here.');
            const [held] = await tx
              .select({ role: boardGrant.role, expiresAt: boardGrant.expiresAt })
              .from(boardGrant)
              .where(
                and(
                  eq(boardGrant.boardId, boardId),
                  eq(boardGrant.userId, existing.id),
                  activeGrant(),
                ),
              );
            // Only raises, never makes a permanent role temporary or extends an end date.
            const next = mergeInvitedRole(held ?? null, { role, expiresAt: accessExpiresAt });
            if (!next)
              throw new HttpError(
                'conflict',
                'This person already has a role here without an end date: change it in the list instead.',
              );
            await tx
              .insert(boardGrant)
              .values({ boardId, userId: existing.id, grantedBy: actor.id, ...next })
              .onConflictDoUpdate({
                target: [boardGrant.boardId, boardGrant.userId],
                set: { ...next, grantedBy: actor.id, expiryWarnedAt: null },
              });
          } else {
            const pRole = await projectRole(tx, existing, projectId);
            // Changing an existing member's role is for owners (PUT /members does that).
            if (pRole)
              throw new HttpError('conflict', 'Already a member: change the role instead.');
            // An ended membership not swept yet is replaced, and goes last in their list.
            const position = await nextOwnPosition(tx, existing.id);
            await tx
              .insert(projectMember)
              .values({
                projectId,
                userId: existing.id,
                role,
                expiresAt: accessExpiresAt,
                position,
              })
              .onConflictDoUpdate({
                target: [projectMember.projectId, projectMember.userId],
                set: {
                  role,
                  expiresAt: accessExpiresAt,
                  expiryWarnedAt: null,
                  addedAt: sql`now()`,
                  position,
                },
              });
          }
          await recordAudit(tx, {
            action: boardId ? 'board.grant_set' : 'project.member_set',
            actorId: actor.id,
            targetType: boardId ? 'board' : 'user',
            targetId: boardId ?? existing.id,
            projectId,
            ip: req.ip,
            details: { userId: existing.id, role, invited: true },
          });
          return entry();
        });
        notices.recheckAccess();
        const body: InvitationResult = { status: 'added', entry };
        return reply.status(200).send(body);
      }
    }

    const instanceLink = input.kind === 'link' && !projectId;
    const expiresInDays =
      instanceLink && (req.body as { expiresInDays?: unknown } | null)?.expiresInDays === undefined
        ? INSTANCE_LINK_DAYS
        : input.expiresInDays;
    const token = newSecret('', 24);
    let sweptExpired = false;
    const [created] = await db.transaction(async (tx) => {
      // The actor's account first, so a removal or demotion of theirs either comes first and is
      // seen below, or comes after and revokes this row with their others (decision 0134).
      // Also lock an existing unverified addressee when inviting to a project so any expired,
      // unswept membership (and its pre-end pending invitations) is cleaned up first (0156).
      const self = await lockActiveAccount(
        tx,
        actor.id,
        ...(existing && projectId ? [existing.id] : []),
      );
      if (email) {
        // Serialize the check and insert across requests and server processes without a schema change.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify([email, projectId, boardId])}, 0))`,
        );
      }
      if (projectId) {
        const dated = existing ? await hasDatedMember(tx, existing.id, projectId) : false;
        const [live] = await tx
          .select({ id: project.id })
          .from(project)
          .where(eq(project.id, projectId))
          .for(dated ? 'no key update' : 'share');
        if (!live) throw new HttpError('not_found', 'Project not found.');
        if (dated && existing)
          sweptExpired = await sweepEndedMembership(tx, existing.id, projectId);
      }
      await checkManager(tx, { ...actor, role: self.role });
      if (email) {
        const pending = await tx
          .select()
          .from(invitation)
          .where(
            and(
              eq(invitation.kind, 'email'),
              eq(invitation.email, email),
              projectId ? eq(invitation.projectId, projectId) : isNull(invitation.projectId),
              boardId ? eq(invitation.boardId, boardId) : isNull(invitation.boardId),
              isNull(invitation.revokedAt),
              gt(invitation.expiresAt, new Date()),
              eq(invitation.uses, 0),
            ),
          );
        // One nobody can give any more (its inviter's account deleted, or their role lost) is
        // replaced. A deactivated inviter only suspends it (decision 0025): it still blocks.
        for (const row of pending) {
          if (await inviterHoldsRole(tx, row))
            throw new HttpError('conflict', 'An invitation for this email is already pending.');
          // Only if it is still as read: unused, not revoked, the same inviter.
          const [replaced] = await tx
            .update(invitation)
            .set({ revokedAt: new Date() })
            .where(
              and(
                eq(invitation.id, row.id),
                eq(invitation.uses, 0),
                isNull(invitation.revokedAt),
                row.invitedBy
                  ? eq(invitation.invitedBy, row.invitedBy)
                  : isNull(invitation.invitedBy),
              ),
            )
            .returning({ id: invitation.id });
          if (!replaced)
            throw new HttpError('conflict', 'An invitation for this email is already pending.');
        }
      }
      // Last, once nothing else refuses the request: only an email that will go out counts.
      if (email && mailer.enabled) await requireMailBudget(actor.id, email);
      const rows = await tx
        .insert(invitation)
        .values({
          kind: input.kind,
          tokenHash: sha256(token),
          // Email invitations get a new token when sent again, so they need no copy.
          tokenSealed: input.kind === 'link' ? seal.seal(token) : null,
          email,
          projectId,
          boardId,
          role,
          invitedBy: actor.id,
          maxUses: input.kind === 'email' || instanceLink ? 1 : null,
          expiresAt: new Date(Date.now() + expiresInDays * 86_400_000),
          accessExpiresAt,
        })
        .returning();
      const [made] = rows;
      if (made)
        await recordAudit(tx, {
          action: 'invitation.created',
          actorId: actor.id,
          targetType: 'invitation',
          targetId: made.id,
          projectId,
          ip: req.ip,
          details: { kind: input.kind, email: email ? maskAddress(email) : null, boardId, role },
        });
      return rows;
    });
    if (sweptExpired) notices.recheckAccess();
    if (!created) throw new Error('Invitation insert returned nothing');
    let row = created;
    try {
      row = await sendInvitation(created, token, actor);
    } catch (err) {
      req.log.warn({ err }, 'invitation email not sent');
    }
    const body: InvitationResult = {
      status: 'invited',
      invitation: await toInvitation(row, token),
    };
    return reply.status(201).send(body);
  });

  async function managedInvitation(actor: Actor, invitationId: string) {
    const [row] = await db.select().from(invitation).where(eq(invitation.id, invitationId));
    if (!row) throw new HttpError('not_found', 'Invitation not found.');
    const held = await managerRole(actor, row);
    const target = invitedRole(row);
    if (held && target && !atLeast(held, target))
      throw new HttpError('forbidden', 'You cannot manage an invitation for a higher role.');
    return row;
  }

  app.post(v1('/invitations/:invitationId/resend'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const { invitationId } = InvitationParams.parse(req.params);
    let row = await managedInvitation(actor, invitationId);
    if (
      row.kind !== 'email' ||
      invitationStatus(row) === 'revoked' ||
      invitationStatus(row) === 'used'
    )
      throw new HttpError('conflict', 'Only unused email invitations can be sent again.');
    if (row.accessExpiresAt && row.accessExpiresAt <= new Date())
      throw new HttpError('conflict', 'The access this invitation offers has already ended.');
    // An expired token is renewed, but only while its inviter can still give the access.
    if (!(await inviterCanGrant(db, row)))
      throw new HttpError(
        'conflict',
        'Whoever sent this invitation can no longer give this access: send a new one instead.',
      );
    // If the addressee's project membership has already ended before the sweep ran, sweep it now
    // so an invitation created at or before the end date is revoked and refused (409) instead of
    // mailing a dead link, while one sent after the end stays usable (decision 0156).
    if (row.projectId && row.email) {
      const projectId = row.projectId;
      const [addressee] = await db
        .select({ id: user.id })
        .from(user)
        .where(eq(user.email, row.email.toLowerCase()));
      if (addressee && (await hasExpiredMember(db, addressee.id, projectId))) {
        const { fresh, swept } = await db.transaction(async (tx) => {
          await lockActiveAccount(tx, actor.id, addressee.id);
          const dated = await hasDatedMember(tx, addressee.id, projectId);
          let swept = false;
          if (dated) {
            const [live] = await tx
              .select({ id: project.id })
              .from(project)
              .where(eq(project.id, projectId))
              .for('no key update');
            if (!live) throw new HttpError('not_found', 'Invitation not found.');
            swept = await sweepEndedMembership(tx, addressee.id, projectId);
          }
          const [fresh] = await tx.select().from(invitation).where(eq(invitation.id, row.id));
          if (!fresh) throw new HttpError('not_found', 'Invitation not found.');
          return { fresh, swept };
        });
        if (swept) notices.recheckAccess();
        row = fresh;
        if (invitationStatus(row) === 'revoked' || invitationStatus(row) === 'used')
          throw new HttpError('conflict', 'Only unused email invitations can be sent again.');
      }
    }
    if (!mailer.enabled) throw new HttpError('conflict', 'This instance cannot send email.');
    if (row.lastSentAt && Date.now() - row.lastSentAt.getTime() < 60_000)
      throw new HttpError(
        'rate_limited',
        'Wait a minute before sending it again.',
        undefined,
        Math.max(1, Math.ceil((row.lastSentAt.getTime() + 60_000 - Date.now()) / 1000)),
      );
    if (row.email) await requireMailBudget(actor.id, row.email);
    // A new token: the link of the previous email stops working, but only once the new one went
    // out, so a failed send leaves the earlier link usable.
    const token = newSecret('', 24);
    const expiresAt = new Date(Date.now() + 7 * 86_400_000);
    let sent: InvitationRow;
    try {
      sent = await sendInvitation({ ...row, expiresAt }, token, actor, {
        tokenHash: sha256(token),
        expiresAt,
      });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      req.log.warn({ err }, 'invitation email not sent');
      throw new HttpError(
        'unavailable',
        'The email could not be sent. The earlier link still works; try again later.',
        undefined,
        60,
      );
    }
    return toInvitation(sent, token);
  });

  app.delete(v1('/invitations/:invitationId'), async (req, reply) => {
    const actor = await requireActor(auth, req, db);
    const { invitationId } = InvitationParams.parse(req.params);
    const row = await managedInvitation(actor, invitationId);
    await db.transaction(async (tx) => {
      await tx.update(invitation).set({ revokedAt: new Date() }).where(eq(invitation.id, row.id));
      await recordAudit(tx, {
        action: 'invitation.revoked',
        actorId: actor.id,
        targetType: 'invitation',
        targetId: row.id,
        projectId: row.projectId,
        ip: req.ip,
        details: { kind: row.kind, email: row.email ? maskAddress(row.email) : null },
      });
    });
    return reply.status(204).send();
  });

  app.get(v1('/invitations/by-token/:token'), async (req) => {
    await previewLimiter.require(addressBucket(req.ip), 'Too many requests: wait a minute.');
    const { token } = TokenParams.parse(req.params);
    const row = await findInvitation(db, token);
    if (!row) throw new HttpError('not_found', 'Invitation not found.');
    const [inviter] = row.invitedBy
      ? await db.select({ name: user.name }).from(user).where(eq(user.id, row.invitedBy))
      : [];
    const body: InvitationPreview = {
      instanceName: config.INSTANCE_NAME,
      invitedBy: inviter?.name ?? null,
      ...(await invitationTarget(db, row)),
      role: invitedRole(row),
      email: row.email,
      status: await currentStatus(db, row),
      expiresAt: iso(row.expiresAt),
      accessExpiresAt: endOf(row.accessExpiresAt),
    };
    return body;
  });

  app.post(v1('/invitations/by-token/:token/claim'), async (req, reply) => {
    await previewLimiter.require(addressBucket(req.ip), 'Too many requests: wait a minute.');
    const { token } = TokenParams.parse(req.params);
    const row = await findInvitation(db, token);
    if (!row || (await currentStatus(db, row)) !== 'valid')
      throw new HttpError('not_found', 'This invitation can no longer be used.');
    setInvitationCookie(reply, token);
    return reply.status(204).send();
  });

  app.post(v1('/invitations/by-token/:token/accept'), async (req, reply) => {
    const actor = await requireActor(auth, req, db);
    const { token } = TokenParams.parse(req.params);
    const row = await findInvitation(db, token);
    if (!row) throw new HttpError('not_found', 'Invitation not found.');
    const accepted = await acceptInvitation(db, row.id, actor.id);
    notices.recheckAccess();
    setInvitationCookie(reply, null);
    return accepted;
  });
}
