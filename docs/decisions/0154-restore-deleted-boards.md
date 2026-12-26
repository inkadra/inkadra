# 0154 · Deleted boards are listed and restored from the project

Accepted, 2026-12-26. Completes 0026, which left deleted boards without a way back, and the
"not built" of 0123.

## Context

Deleting a board sets `deleted_at` on it and on the live boards below it, in one statement and with
one time. Boards already in the trash keep their own. Nothing removes the rows later, and
nothing but "Add → Production" cleared the date, while the notice to who had the board open said
that it could be restored.

## Decision

- **Where.** "Boards in the trash…" in the project's ⋯ menu, for owners and editors of the
  project: the role that deletes. The server refuses the others. A board where a grant gives an
  editor less than editor is neither listed nor restored for them. A person with a grant on a
  board and no role on the project may delete it, as before, but not restore it.
- **Together.** Boards with the same `deleted_at`, each below the other, went in one delete: they
  are one row and come back together. One deleted earlier on its own keeps its row. The database
  compares the times, to the microsecond, and gives each delete one later than any other in the
  project. No schema change.
- **Where it goes.** Back under its parent, at its position; if a new board took that position,
  right after it. If the parent or any board above it is in the trash, last under the root board.
- **Access.** Going under the root, it takes along the grants it inherited from the boards it
  leaves, the nearest first, so that a share link whose creator could not edit there does not start
  working. An expired grant on the board itself counts for nothing and is replaced. A person has one
  grant on a board, so a temporary one there and a longer one further up (0041) cannot both be kept:
  they become one with the lowest of those roles, until the last of them ends. That can give less
  than before, never more; whoever manages the board can raise it again.
- **Share links** of a board in the trash do not work. They work again after the restore, with
  the same address, password, options and end date; a revoked or expired one stays so.
- **Production.** There is still one per project: the row is the same, whether it is restored or
  added again; added again under another board, it requires the same editor role on the trashed
  board as a restore and takes its grants along as above. After any restore, with a live Production
  board, the shooting days left on boards that were in the trash move to it (`adoptDays`):
  storyboards have no schedule to show them.
- **Cards.** A restore changes no document. A card deleted with its board comes back from
  the Trash of the board that held it (0026).
- **Modules** (0121). The list shows every kind of board: a module that is off hides ways to
  create, not data.
- **Two at once.** Creating a board, moving it to another parent, deleting and restoring wait for
  each other on the project's lock of 0123, and check the parent again under it: a board never ends
  up under one in the trash, or under itself. Restoring a board (or adding a trashed Production
  board back) also takes the `project` row lock (`FOR UPDATE`, level 8 of 0134) after that lock
  and before reading roles or copying inherited grants, so member removals and grant changes
  serialize with it. Restoring a board that is not in the trash answers it as it is.
- **No expiry, and no name.** The server does not record who deleted a board.

`GET /projects/{projectId}/trashed-boards` and `POST /boards/{boardId}/restore` are additions to v1,
behind the capability `trashed-boards`.

## Consequences

- Open sidebars learn of a restored board as of a new one: within a minute, or when the tab comes
  back (#824).
- A container restored after its sub-board does not take the sub-board back: it stays under the root.
