# 0151 · The last backup copy in a bucket stays; those left behind are shown

Accepted, 2026-12-19. Amends [0037](0037-export-import-and-backups.md).

## Context

Retention counted the archives on the server and removed each one's copy in the bucket with it. If
uploads failed for as many days as the retention, the bucket ended up empty: no backup off the
server, exactly when something was wrong. It also marked the backup removed whatever the bucket
answered: a refused deletion was one line in the log, never tried again, and after a change of
bucket it went to the new one, where it removed nothing and counted as done.

## Decision

**The last copy in a destination stays until a newer one is uploaded there**, however old. A
destination is host, bucket and prefix: a copy in another one does not stand in for it. Archives on
the server rotate as before. Once an upload succeeds, the older copies there go as usual.

**The bucket of each copy is recorded.** The destination (never the keys) goes in
`instance_setting` under `backup-copy:<id>`, until the copy is gone. No change to the database
schema, as for the other state the server keeps there.

**A copy is removed only where it is known to be.** In the recorded destination, when it is the one
configured. Copies of earlier versions have no record: one found by its unique name in the
configured bucket is recorded there and follows the same rule; the others stay.

**A copy that should have gone and did not is said and tried again.** The backup stays `ready` and
removed, with `failure` `copy_not_removed`, which Settings → Backups puts in words. Each retention,
after a backup, tries again. The last copy, kept on purpose, is no failure: the history shows it as
removed and copied to the bucket. Rows with a copy in a bucket outlive the 180 days of the history.

**Before an upgrade, the new copy is uploaded first.** It then replaces the copies of the same
schema state in that destination; if the upload fails they stay. Starts whose migrations fail
cannot write the history, so a file `copy-of-<archive>.json` in the backup folder says where each
copy went, until the start that migrates lists them.

**An archive that cannot be removed from the server stays listed**, and does not stop the others.

## Consequences

- A bucket no longer used keeps its last copy until someone removes it there.
- The last copy is a database as it was: files deleted since then may be gone from storage, unless
  the backup includes files.
- Any newer copy counts, also one without files after one with files, or one before an upgrade.
- `failure` is a free text of the API, so the contract does not change; older clients show such a
  backup as removed, as before. A field that tells a copy kept on purpose, and the code in the
  description of `failure`, are left to a contract change.
- Copies left by earlier versions on backups already marked removed are not known: they are not
  looked for, and have to be removed by hand.
- Records restored with a database match no backup there: they do nothing.
