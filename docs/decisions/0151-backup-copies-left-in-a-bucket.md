# 0151 · Backup copies left in a bucket are shown and tried again

Accepted, 2026-12-19. Amends [0037](0037-export-import-and-backups.md).

## Context

Retention removed the archive on the server and its copy in the bucket, then marked the backup
removed whatever the bucket answered. A refused deletion was one line in the log, never tried
again, and after a change of bucket the deletion went to the new one, where it removed nothing and
counted as done. Copies of the whole database could stay in a bucket past the retention, unseen.

## Decision

**The bucket of each copy is recorded.** Host, bucket and prefix (never the keys) go in
`instance_setting` under `backup-copy:<id>`, until the copy is gone. No change to the database
schema, as for the other state the server keeps there.

**A copy is removed only where it is known to be.** In the recorded bucket, when it is the one
configured. Copies of earlier versions have no record: they are removed only if found, by their
unique name, in the configured bucket.

**A copy that stays is said and tried again.** The backup stays `ready` and removed, with
`failure` `copy_not_removed`, which Settings → Backups puts in words. Each retention, after a
backup, tries again those of the configured bucket. Their rows outlive the 180 days of the history.

**An archive that cannot be removed from the server stays listed**, and does not stop the others.

## Consequences

- `failure` is a free text of the API, so the contract does not change; older clients show such a
  backup as removed, as before. A field of its own, and the code in the description of `failure`,
  are left to a contract change.
- Copies left by earlier versions on backups already marked removed are not known: they are not
  looked for, and have to be removed by hand.
- The copy an upgrade replaces (same schema state) has no row: a failure is only logged.
- Records restored with a database match no backup there: they do nothing.
