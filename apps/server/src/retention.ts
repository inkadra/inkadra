import { and, inArray, lt, or, sql } from 'drizzle-orm';
import type { Database } from './db/client.ts';
import { invitation, session, verification } from './db/schema.ts';

const DAY_MS = 86_400_000;
const BATCH = 1000;

/** Verification rows (sign-in links, resets, app codes) are removed this long after expiry. */
export const VERIFICATION_RETENTION_DAYS = 1;
/** Expired sessions are removed this long after expiry, keeping each account's newest session. */
export const SESSION_RETENTION_DAYS = 7;
/** Ended invitations are removed this long after they ended; the audit log keeps its events. */
export const INVITATION_RETENTION_DAYS = 90;

export async function purgeExpiredVerifications(db: Database, now = new Date()) {
  const cutoff = new Date(+now - VERIFICATION_RETENTION_DAYS * DAY_MS);
  const expired = lt(verification.expiresAt, cutoff);
  let removed = 0;
  let count: number;
  do {
    const result = await db
      .delete(verification)
      .where(
        and(
          inArray(
            verification.id,
            db.select({ id: verification.id }).from(verification).where(expired).limit(BATCH),
          ),
          expired,
        ),
      );
    count = result.count;
    removed += count;
  } while (count === BATCH);
  return { removed };
}

/**
 * Removes expired sessions after the retention window, keeping each account's newest session
 * (by `updated_at`, then `id`) regardless of age so `lastActiveAt` stays accurate.
 */
export async function purgeExpiredSessions(db: Database, now = new Date()) {
  const cutoff = new Date(+now - SESSION_RETENTION_DAYS * DAY_MS);
  const notNewestForUser = sql`exists (
    select 1 from ${session} s2
    where s2.user_id = ${session.userId}
      and (s2.updated_at > ${session.updatedAt}
        or (s2.updated_at = ${session.updatedAt} and s2.id > ${session.id}))
  )`;
  const eligible = and(lt(session.expiresAt, cutoff), notNewestForUser);
  let removed = 0;
  let count: number;
  do {
    const result = await db
      .delete(session)
      .where(
        and(
          inArray(
            session.id,
            db.select({ id: session.id }).from(session).where(eligible).limit(BATCH),
          ),
          eligible,
        ),
      );
    count = result.count;
    removed += count;
  } while (count === BATCH);
  return { removed };
}

/**
 * Removes invitations at least 90 days after they ended (expired, revoked, or access ended).
 * Used-up invitations have no separate `used_at` timestamp, so they are removed 90 days after
 * `expires_at` (when they are guaranteed to have ended at least 90 days earlier).
 */
export async function purgeExpiredInvitations(db: Database, now = new Date()) {
  const cutoff = new Date(+now - INVITATION_RETENTION_DAYS * DAY_MS);
  const ended = or(
    lt(invitation.expiresAt, cutoff),
    lt(invitation.revokedAt, cutoff),
    lt(invitation.accessExpiresAt, cutoff),
  );
  let removed = 0;
  let count: number;
  do {
    const result = await db
      .delete(invitation)
      .where(
        and(
          inArray(
            invitation.id,
            db.select({ id: invitation.id }).from(invitation).where(ended).limit(BATCH),
          ),
          ended,
        ),
      );
    count = result.count;
    removed += count;
  } while (count === BATCH);
  return { removed };
}

export async function purgeExpiredRows(
  db: Database,
  now = new Date(),
  sweeps = {
    verifications: purgeExpiredVerifications,
    sessions: purgeExpiredSessions,
    invitations: purgeExpiredInvitations,
  },
) {
  const errors: unknown[] = [];
  const step = async (work: () => Promise<{ removed: number }>) => {
    try {
      return (await work()).removed;
    } catch (err) {
      errors.push(err);
      return 0;
    }
  };
  const verifications = await step(() => sweeps.verifications(db, now));
  const sessions = await step(() => sweeps.sessions(db, now));
  const invitations = await step(() => sweeps.invitations(db, now));
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, 'expired row clean-up failed');
  return { verifications, sessions, invitations };
}
