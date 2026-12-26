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
  are one row and come back together. One deleted earlier on its own keeps its row. No schema change.
- **Where it goes.** Back under its parent, at its position; if a new board took that position,
  right after it. If the parent is in the trash, last under the root board. Then it takes along the
  grants it inherited from the boards it leaves, the nearest first, so that nobody gains or loses
  access, and a share link whose creator could not edit there does not start working.
- **Share links** of a board in the trash do not work. They work again after the restore, with
  the same address, password, options and end date; a revoked or expired one stays so.
- **Production.** There is still one per project: the row is the same, whether it is restored or
  added again. After any restore, with a live Production board, the shooting days left on boards
  that were in the trash move to it (`adoptDays`): storyboards have no schedule to show them.
- **Cards.** A restore changes no document. A card deleted with its board comes back from
  the Trash of the board that held it (0026).
- **Modules** (0121). The list shows every kind of board: a module that is off hides ways to
  create, not data.
- **Two at once.** Deletes and restores of a project wait for each other on the lock of 0123,
  so a board never comes back under one that is being deleted. Restoring a board that is
  already back answers it as it is.
- **No expiry, and no name.** The server does not record who deleted a board.

`GET /projects/{projectId}/trashed-boards` and `POST /boards/{boardId}/restore` are additions to v1,
behind the capability `trashed-boards`.

## Consequences

- Open sidebars learn of a restored board as of a new one: within a minute, or when the tab comes
  back (#824).
- A container restored after its sub-board does not take the sub-board back: it stays under the root.
