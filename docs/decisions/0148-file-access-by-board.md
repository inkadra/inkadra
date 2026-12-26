# 0148 · Files are opened through the boards that show them

Accepted, 2026-12-07. Supersedes the line of [0011](0011-collaboration-and-access.md) that made
the files of a project readable by anyone with a role on one of its boards, and amends who may
export a project in [0037](0037-export-import-and-backups.md).

Amended by [0150](0150-files-approved-by-who-placed-them.md): a file newly shown on a board
is recorded only once someone who may download it placed it there.

## Context

Files (`asset`) belong to a project, not to a board, and the server let anyone with a role on
the project or a grant on any of its boards read every file of it: the highest of the project
role and the best grant counted. So a project editor lowered to viewer on a board could still
download that board's originals, and someone invited to one board could read files of other
boards whose ids they had. Only the random ids stood in the way. That contradicts 0011: people
with grants see only the granted subtrees, and a lower grant limits what a person does there.

## Decision

- **Rule.** The role on a file is the best effective role (0011) the person has on the boards of
  its project that show it and are not in the trash. A board shows a file when its document
  names it (an image, file, frame, location, link or map card, a character's picture and
  references, a set plan's background, the video a still was taken from, a picture in a note,
  the animatic's sound) or when it is the board's cover. The download limits of 0011 then apply
  to that role.
- **Files no board has shown yet** go by the board they were uploaded to (`asset.board_id`, sent
  as `boardId` with an upload, a clip or a link or map preview), so the people of that board see
  a new card's file before its document is indexed, and someone with a grant only can finish an
  upload. The first time an index records the file on a board, or it becomes a board's cover or
  the export logo, the upload board is dropped: from then on only the boards that show it decide.
- **Files only boards in the trash show** get the lower of the project role and the role those
  boards gave, as if they were not in the trash: a lower grant there still holds until the board
  is purged, and people with grants only do not read them. This comes before the upload board.
- **Other files** (older files and cards deleted, shown by no board) go by the project role:
  members keep them, people with grants only do not.
- **The export logo** is the project's: any role in the project reads it, a board grant too,
  since exports of every board print it.
- **Showing a file to others needs the right to download it.** A board cover must be a picture
  and the export logo an image the person may download; otherwise `PATCH /boards/{id}` answers
  400 (not a picture, not a file of the project) or 403, and so does the export settings change.
- **Lists follow the same rule**: `POST /assets/lookup`, the largest files of Settings → Storage
  (counted, never named, when the viewer may not open them) and the picks of a share link.
- **Project export** (amends 0037): an owner or editor of the project exports it only while
  their role on every board of it, the trash included, allows downloading originals (commenter
  or more); otherwise 403 with the reason. The archive stays complete, so it cannot be given to
  someone a board withholds files from.
- **Where it is read.** `board_asset` keeps the files each board document shows. It is rebuilt
  with the search index (0012) from the document, which stays the source, writing only the rows
  that change. One query reads a file with its boards, upload board and project role, a second
  one the roles on those boards (`assetRoles` in `access.ts`), for one file or a list of many.
- **Upgrade.** Migration 0061 only adds the table and columns. Documents stored before it are
  marked (`board_doc.files_indexed` false); the index backfill of the collaboration server fills
  their rows in batches after the start, outside the migration and without invalidating the
  counts the index keeps. Until every document of a project's boards outside the trash is done,
  that project keeps the rule before this decision (any role in the project reads its files), so
  nobody loses a file while the backfill runs. Documents of boards in the trash do not hold a
  project back: their files go by the project role meanwhile. A document the backfill cannot
  index counts as done, so it never holds its project on the old rule. Its files are recorded as
  stored, without the rest of the index; if the document cannot be read at all, its board shows
  no files until it is (people with grants only on it do not open them). It is tried again every
  hour, and the Server page shows it (`board_index_failed`), as it does for a failed index at a
  store. A document that crashes the process while it is read would also crash it when the board
  is opened; it is not handled further here.
- **Migration lock.** 0061 adds columns without rewriting tables and builds one partial index on
  `board_doc`, over every row at that moment, inside the migration transaction that starts the
  server. Measured: about a quarter of a second per 100,000 boards (157 MB of documents stored
  inline); larger documents live in TOAST and are not read by the build. Migrations here have no
  step outside that transaction for a concurrent build.
- **Guest links** serve a file the link shows (0013) when its creator may download it and a board
  that shows it to guests opens it by this rule (and [0150](0150-files-approved-by-who-placed-them.md)).
  A picture of a named version opens, for a creator who may download it, when that board still
  shows it or it belongs to no board any more.

## Consequences

- A file newly shown by a board document is recorded only once someone who may download it
  placed it there ([0150](0150-files-approved-by-who-placed-them.md)): an editor cannot open a
  file of the project through a board by putting its id in the board document.
- When indexing a stored document fails, its files are recorded at its next store or by the
  hourly backfill, and the Server page says so: until then a file newly placed from another
  board may not open for people who see only this board, and a removed one still opens through
  it.
- Settings → Storage checks every file of the person (in blocks of 2,000), not only the 50
  largest: the files it cannot name are counted and added up.
- Files shown only in older versions of a board are opened by the project role, unless they are
  still waiting for a first board and were uploaded to one the person can open.
