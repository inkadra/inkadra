import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDatabase, runMigrations } from './db/client.ts';
import {
  auditEvent,
  invitation,
  project,
  revokedToken,
  session,
  user,
  verification,
} from './db/schema.ts';
import {
  INVITATION_RETENTION_DAYS,
  purgeExpiredInvitations,
  purgeExpiredRows,
  purgeExpiredSessions,
  purgeExpiredVerifications,
  SESSION_RETENTION_DAYS,
  VERIFICATION_RETENTION_DAYS,
} from './retention.ts';
import { purgeRevokedTokens, TOKEN_REASON_RETENTION_MS } from './tokens.ts';

const url = process.env.DATABASE_URL;
const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));
const DAY_MS = 86_400_000;

describe.skipIf(!url)('daily expired-row cleanup and index migration (needs DATABASE_URL)', () => {
  const { db, sql: client } = createDatabase(url ?? 'postgres://unused', 4);
  const now = new Date('2026-12-26T12:00:00.000Z');
  let userId: string;
  let projectId: string;

  beforeAll(async () => {
    await runMigrations(url as string, migrationsFolder);
    await db.execute(
      sql`truncate table "user", project, verification, session, invitation, revoked_token, audit_event cascade`,
    );
    const [u] = await db
      .insert(user)
      .values({
        name: 'Cleanup Owner',
        email: 'cleanup@example.test',
        emailVerified: true,
        role: 'admin',
      })
      .returning();
    userId = u!.id;
    const [p] = await db
      .insert(project)
      .values({ name: 'Cleanup Project', position: 'a0', createdBy: userId })
      .returning();
    projectId = p!.id;
  });

  afterAll(async () => {
    await client.end();
  });

  it('purges verification rows 1 day after expiry in bounded batches', async () => {
    const oldAt = new Date(+now - VERIFICATION_RETENTION_DAYS * DAY_MS - 60_000);
    const recentExpired = new Date(+now - 12 * 3_600_000);
    const live = new Date(+now + 3_600_000);

    // Insert > 1000 expired rows to exercise multi-batch deletion.
    await db.insert(verification).values(
      Array.from({ length: 1005 }, (_, i) => ({
        identifier: i === 0 ? 'app-code:expired' : `magic:old:${i}`,
        value: `v-${i}`,
        expiresAt: oldAt,
      })),
    );
    await db.insert(verification).values([
      { identifier: 'magic:recent-expired', value: 'keep-1', expiresAt: recentExpired },
      { identifier: 'app-code:live', value: 'keep-2', expiresAt: live },
    ]);

    expect(await purgeExpiredVerifications(db, now)).toEqual({ removed: 1005 });
    const left = await db.select({ identifier: verification.identifier }).from(verification);
    expect(left.map((r) => r.identifier).sort()).toEqual(['app-code:live', 'magic:recent-expired']);
  });

  it('purges sessions 7 days after expiry in bounded batches while keeping each account newest session', async () => {
    const oldAt = new Date(+now - SESSION_RETENTION_DAYS * DAY_MS - 60_000);
    const recentExpired = new Date(+now - 3 * DAY_MS);
    const live = new Date(+now + DAY_MS);

    await db.insert(session).values(
      Array.from({ length: 1003 }, (_, i) => ({
        token: `old-sess-${i}`,
        userId,
        expiresAt: oldAt,
        updatedAt: new Date(+oldAt - (i + 1) * 1000),
      })),
    );
    await db.insert(session).values([
      { token: 'recent-expired-sess', userId, expiresAt: recentExpired, updatedAt: recentExpired },
      { token: 'live-sess', userId, expiresAt: live, updatedAt: now },
    ]);

    // An inactive user whose only sessions expired months ago: keep their newest session so
    // "Last active" (max(updated_at)) stays intact, while removing older expired rows.
    const [inactive] = await db
      .insert(user)
      .values({
        name: 'Inactive User',
        email: 'inactive-cleanup@example.test',
        emailVerified: true,
      })
      .returning();
    const veryOld = new Date(+now - 180 * DAY_MS);
    const newestInactiveAt = new Date(+now - 60 * DAY_MS);
    await db.insert(session).values([
      {
        token: 'inactive-oldest',
        userId: inactive!.id,
        expiresAt: veryOld,
        updatedAt: veryOld,
      },
      {
        token: 'inactive-newest-expired',
        userId: inactive!.id,
        expiresAt: new Date(+now - 50 * DAY_MS),
        updatedAt: newestInactiveAt,
      },
    ]);

    const lastActiveOf = async (id: string) =>
      (
        await db.execute<{ last_active: string | null }>(
          sql`select max(updated_at)::text as last_active from session where user_id = ${id}`,
        )
      )[0]?.last_active ?? null;
    const beforeInactive = await lastActiveOf(inactive!.id);
    const beforeOwner = await lastActiveOf(userId);

    // 1003 old sessions of userId + 1 older expired session of inactive = 1004 removed.
    expect(await purgeExpiredSessions(db, now)).toEqual({ removed: 1004 });
    const left = await db.select({ token: session.token }).from(session);
    expect(left.map((r) => r.token).sort()).toEqual([
      'inactive-newest-expired',
      'live-sess',
      'recent-expired-sess',
    ]);
    expect(await lastActiveOf(inactive!.id)).toBe(beforeInactive);
    expect(await lastActiveOf(userId)).toBe(beforeOwner);
  });

  it('purges invitations 90 days after ending while keeping active, recent and audit events', async () => {
    const oldAt = new Date(+now - INVITATION_RETENTION_DAYS * DAY_MS - 60_000);
    const recentEnded = new Date(+now - 30 * DAY_MS);
    const future = new Date(+now + 7 * DAY_MS);

    const expiredOldId = randomUUID();
    const revokedOldId = randomUUID();
    const accessEndedOldId = randomUUID();
    const usedOldId = randomUUID();
    const usedRecentExpiryId = randomUUID();
    const revokedRecentId = randomUUID();
    const activeId = randomUUID();

    await db.insert(invitation).values([
      {
        id: expiredOldId,
        kind: 'link',
        tokenHash: 'h-exp-old',
        projectId,
        role: 'editor',
        invitedBy: userId,
        expiresAt: oldAt,
      },
      {
        id: revokedOldId,
        kind: 'link',
        tokenHash: 'h-rev-old',
        projectId,
        role: 'editor',
        invitedBy: userId,
        expiresAt: future,
        revokedAt: oldAt,
      },
      {
        id: accessEndedOldId,
        kind: 'link',
        tokenHash: 'h-acc-old',
        projectId,
        role: 'editor',
        invitedBy: userId,
        expiresAt: future,
        accessExpiresAt: oldAt,
      },
      {
        id: usedOldId,
        kind: 'email',
        email: 'used-old@example.test',
        tokenHash: 'h-used-old',
        projectId,
        role: 'editor',
        invitedBy: userId,
        uses: 1,
        maxUses: 1,
        expiresAt: oldAt,
      },
      {
        id: usedRecentExpiryId,
        kind: 'email',
        email: 'used-recent@example.test',
        tokenHash: 'h-used-recent',
        projectId,
        role: 'editor',
        invitedBy: userId,
        uses: 1,
        maxUses: 1,
        expiresAt: recentEnded,
      },
      {
        id: revokedRecentId,
        kind: 'link',
        tokenHash: 'h-rev-recent',
        projectId,
        role: 'editor',
        invitedBy: userId,
        expiresAt: future,
        revokedAt: recentEnded,
      },
      {
        id: activeId,
        kind: 'link',
        tokenHash: 'h-active',
        projectId,
        role: 'editor',
        invitedBy: userId,
        expiresAt: future,
      },
    ]);

    // Audit log event referencing a soon-to-be-purged invitation stays intact.
    const [event] = await db
      .insert(auditEvent)
      .values({
        action: 'invitation.created',
        actorId: userId,
        targetType: 'invitation',
        targetId: expiredOldId,
        projectId,
      })
      .returning();

    expect(await purgeExpiredInvitations(db, now)).toEqual({ removed: 4 });
    const left = await db.select({ id: invitation.id }).from(invitation);
    expect(left.map((r) => r.id).sort()).toEqual(
      [activeId, revokedRecentId, usedRecentExpiryId].sort(),
    );
    const keptEvent = await db.select().from(auditEvent).where(eq(auditEvent.id, event!.id));
    expect(keptEvent).toHaveLength(1);
  });

  it('purgeExpiredRows runs all three sweeps and purgeRevokedTokens batches at 30 days', async () => {
    const oldRevoked = new Date(+now - TOKEN_REASON_RETENTION_MS - 60_000);
    const recentRevoked = new Date(+now - 5 * DAY_MS);
    await db.insert(revokedToken).values([
      { tokenHash: 'rt-old', userId, reason: 'token_revoked', revokedAt: oldRevoked },
      { tokenHash: 'rt-recent', userId, reason: 'token_revoked', revokedAt: recentRevoked },
    ]);
    expect(await purgeRevokedTokens(db, now)).toEqual({ removed: 1 });
    const left = await db.select({ hash: revokedToken.tokenHash }).from(revokedToken);
    expect(left.map((r) => r.hash)).toEqual(['rt-recent']);

    expect(await purgeExpiredRows(db, now)).toEqual({
      verifications: 0,
      sessions: 0,
      invitations: 0,
    });
  });

  it('purgeExpiredRows isolates a failing sweep so the remaining sweeps still run', async () => {
    const sessions = vi.fn().mockResolvedValue({ removed: 2 });
    const invitations = vi.fn().mockResolvedValue({ removed: 3 });
    await expect(
      purgeExpiredRows(db, now, {
        verifications: vi.fn().mockRejectedValue(new Error('verification step failed')),
        sessions,
        invitations,
      }),
    ).rejects.toThrow('verification step failed');
    expect(sessions).toHaveBeenCalledTimes(1);
    expect(invitations).toHaveBeenCalledTimes(1);
  });
});
