# 0148 · Files are opened through the boards that show them

Accepted, 2026-12-07. Supersedes the line of [0011](0011-collaboration-and-access.md) that made
the files of a project readable by anyone with a role on one of its boards.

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
  names it (a card, a character's references, the video a still was taken from, a picture in a
  note, the animatic's sound) or when it is the board's cover. The download limits of 0011 then
  apply to that role.
- **Files no board shows** go by the board they were uploaded to (`asset.board_id`, sent as
  `boardId` with an upload, a clip or a link or map preview), so the people of that board see a
  new card's file before its document is indexed, and someone with a grant only can finish an
  upload. Without that board (older files, files of the project, cards deleted), the project role
  counts: members keep them, people with grants only do not.
- **The export logo** is the project's: any role in the project reads it, a board grant too,
  since exports of every board print it.
- **Where it is read.** `board_asset` keeps the files each board document shows. It is rebuilt
  with the search index (0012) from the document, which stays the source, writing only the rows
  that change; migration 0061 fills it from the index at once and has every board indexed again
  for the rest. One query reads a file with its boards, upload board and project role, a second
  one the roles on those boards (`assetRoles` in `access.ts`), for one file or a lookup of many.
- **Guest links** are unchanged: they already serve only the files the link shows (0013).

## Consequences

- A person who can edit a board can show any file of the same project on it, and so open it, if
  they know its id: placing a file is what sharing it means. Viewers and commenters cannot.
- Until the backfill after the upgrade has indexed every board, a person with grants only may
  miss pictures in notes and character references of boards not yet indexed; members are not
  affected.
- Files shown only in older versions of a board, or on a board in the trash, are no longer read
  by people with grants only, unless they were uploaded to a board those people can open.
