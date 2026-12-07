# 0149 · Backup copies in a bucket are encrypted with age

Accepted, 2026-12-07.

## Context

Each backup is a zip with the whole database (password hashes, sessions, sealed tokens) and, when
asked, the files. Once verified it is copied to the bucket for backups (`BACKUP_S3_*`) or to
`backups/` of the files bucket (#899), as it is: anyone who can read the bucket, or a provider, a
leaked key or a public prefix, reads the instance.

## Decision

**age, to a public key the administrator gives.** `BACKUP_AGE_RECIPIENT` holds an age recipient
(`age1…`, also the post-quantum `age1pq1…`); the server encrypts the copy while it uploads it and
names it `….zip.age`. Only the public key is on the server, so a server that is taken cannot read
older copies either. age is a small, audited format with a standard command-line tool, so a copy
can be decrypted without Inkadra (`age -d -i key.txt`).

**A pure-JavaScript library, streamed.** `age-encryption` (typage, BSD-3-Clause, by the author of
age; its dependencies are the MIT `@noble` and `@scure` libraries, two of which better-auth
already brings) encrypts web streams in 64 KiB chunks, so an archive of any size is never held in memory (about 70 MiB/s on one
core). No binary is added to the image.

**The archive on disk stays plain.** The backup folder is on the server, next to the database it
copies; encrypting it would only make a restore depend on a key kept elsewhere.

**Without a key, copies stay plain, with a warning.** Refusing to upload would stop the copies of
every existing instance at the upgrade, leaving them with none off the server: worse than a plain
copy. The roles that write backups log a warning at start instead.

**Restore decrypts.** `backup restore` and `backup restore-files`, given a name only the bucket has,
download `….zip.age` when there is no plain copy and decrypt it on the way with the identities of
`BACKUP_AGE_IDENTITY_FILE`, a file given to that command only. Retention and the adoption of
archives written before an upgrade look for both names, so changing the key loses no copy.

## Consequences

- The backup page does not show whether copies are encrypted: that needs a field in the API
  contract, left to a change of its own.
- Losing the private key loses the copies in the bucket; the documentation says to keep it away
  from the server.
