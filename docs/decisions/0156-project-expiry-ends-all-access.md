# 0156 · Ending project membership ends all project access

Accepted, 2026-12-26. Amends [0041](0041-expiring-access-and-project-creation.md) and aligns
automatic project expiry with the manual removal rule in
[0011](0011-collaboration-and-access.md).

## Context

Under decision 0041, `sweepAccessExpiry` deleted only the expired `project_member` row. Any
`board_grant` rows the person held on boards of that project (including undated ones and grants
on trashed boards) and any pending email invitations of that project addressed to them stayed
behind — even though manual removal and leaving a project remove them all (0011).

## Decision

- **Same cleanup as manual removal.** When a person's `project_member` row ends at its end date,
  they lose all access to that project: the expired `project_member` row is deleted, every
  `board_grant` row of theirs on boards of that project (trashed boards included, with or without
  their own end date) is removed via `removeBoardGrants` (which also revokes invitations they
  sent in that project that they can no longer give), and pending email invitations of that
  project addressed to them created at or before the end date are revoked via
  `revokeAddressedInvitations`. To keep or regain one board, they must be invited again.
- **No access gap before the sweep.** `activeGrant` and `liveGrant` ignore any `board_grant` on a
  project where the person holds an expired (unswept) `project_member` row. Access checks and
  periodic collab re-checks therefore drop their board grants immediately at the end date without
  waiting for the minute sweep. Once the end date has passed, anything that gives the person
  access to that project again (`PUT /projects/{id}/members/{userId}`,
  `PUT /boards/{id}/grants/{userId}`, direct `POST /invitations` for a project or board, or
  `acceptInvitation` for a project or board) sweeps the ended membership first under the same lock
  order so old hidden grants and pre-end email invitations do not return and newly given access is
  kept. An extension committed before the end date keeps everything, as before.
- **Lock order and isolation.** `sweepAccessExpiry` sweeps ended project memberships first, then
  warnings and dated board grants — each in its own transaction per `(project_id, user_id)` in the
  order of [0134](0134-scoped-locks-and-per-member-project-order.md): non-blocking `tryLockAccount`
  (level 4), then `project FOR NO KEY UPDATE SKIP LOCKED` (level 8, which excludes `lockGrant`
  `FOR SHARE`, member changes `FOR UPDATE` and restores `FOR NO KEY UPDATE` while letting plain
  foreign-key checks proceed), then re-checks the expiry condition. Phase 1 and manual member
  removal revoke addressed invitations before deleting board grants, and account deletion clears
  `invitation.invited_by` before `board_grant.granted_by` explicitly (`clearUserGrantReferences`)
  so the lock order never depends on PostgreSQL's foreign-key trigger creation order (which
  reverses after a `pg_dump` restore). Phase 2 claims `project_member` and `board_grant` rows with
  `FOR UPDATE ... SKIP LOCKED` so concurrent `granted_by` updates from account deletion never
  deadlock with the sweep. A locked or failing row is skipped without blocking the rest of the
  sweep, and a concurrent date extension, removal of the end date, or re-addition committed before
  the lock leaves nothing removed.
- **Notifications and live sessions.** Each expired project membership sends one `access_expired`
  notification for the project (`boardId: null`) to the person and to each project owner — never
  additional board-level notifications for grants removed with it. When the BullMQ worker's
  `access-expiry` job removes at least one row (even if the dated-grants phase fails afterwards),
  it calls `recheckAccess()` so open collaboration sessions close immediately.
- **Unchanged cases.** Board grants expiring on their own date while the project membership
  continues, and grants held by people who were never project members, keep their existing
  behaviour. Grants left behind by expirations that ran before this version are not cleaned up
  automatically.

## Consequences

No database migration and no API change. Every raw-SQL query reading `board_grant` uses
`liveGrant` (the Drizzle queries share `activeGrant`).
