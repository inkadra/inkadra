import { inArray, lt, or } from 'drizzle-orm';
import type { Database } from './db/client.ts';
import { invitation, session, verification } from './db/schema.ts';

const DAY_MS = 86_400_000;
const BATCH = 1000;

/** Verification rows (sign-in links, resets, app codes) are removed this long after expiry. */
export const VERIFICATION_RETENTION_DAYS = 1;
/** Expired sessions are removed this long after expiry. */
export const SESSION_RETENTION_DAYS = 7;
/** Ended invitations are removed this long after they ended; the audit log keeps its events. */
export const INVITATION_RETENTION_DAYS = 90;

export async function purgeExpiredVerifications(db: Database, now = new Date()) {
  const cutoff = new Date(+now - VERIFICATION_RETENTION_DAYS * DAY_MS);
  let removed = 0;
  let count: number;
  do {
    const result = await db
      .delete(verification)
      .where(
        inArray(
          verification.id,
          db
            .select({ id: verification.id })
            .from(verification)
            .where(lt(verification.expiresAt, cutoff))
            .limit(BATCH),
        ),
      );
    count = result.count;
    removed += count;
  } while (count === BATCH);
  return { removed };
}

export async function purgeExpiredSessions(db: Database, now = new Date()) {
  const cutoff = new Date(+now - SESSION_RETENTION_DAYS * DAY_MS);
  let removed = 0;
  let count: number;
  do {
    const result = await db
      .delete(session)
      .where(
        inArray(
          session.id,
          db
            .select({ id: session.id })
            .from(session)
            .where(lt(session.expiresAt, cutoff))
            .limit(BATCH),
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
  let removed = 0;
  let count: number;
  do {
    const result = await db.delete(invitation).where(
      inArray(
        invitation.id,
        db
          .select({ id: invitation.id })
          .from(invitation)
          .where(
            or(
              lt(invitation.expiresAt, cutoff),
              lt(invitation.revokedAt, cutoff),
              lt(invitation.accessExpiresAt, cutoff),
            ),
          )
          .limit(BATCH),
      ),
    );
    count = result.count;
    removed += count;
  } while (count === BATCH);
  return { removed };
}

export async function purgeExpiredRows(db: Database, now = new Date()) {
  const verifications = (await purgeExpiredVerifications(db, now)).removed;
  const sessions = (await purgeExpiredSessions(db, now)).removed;
  const invitations = (await purgeExpiredInvitations(db, now)).removed;
  return { verifications, sessions, invitations };
}
