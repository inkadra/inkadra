# 0144 · A character card changes crew row in one step

Accepted, 2026-12-02. Extends [0091](0091-troupe.md) (one crew row per character
card).

## Context

Since 0091 an edit that links a character card another crew row plays is refused with 409
`character_taken`, naming that row. To give the card to the edited row a client had to unlink it
from the other row (one revision-checked edit), then send its own edit again. Between the two the
card is played by nobody, a colleague can link it to a third row, and a failure of the second
leaves the first done: the card unplayed, the edit lost.

## Decision

1. `POST /api/v1/projects/{projectId}/crew/{memberId}/replace-character` takes the edit of the
   row (the body of `PUT …/crew/{memberId}`, character required) plus `from` and
   `fromRevision`, the row that plays the card. In one transaction, under the crew lock taken by
   every write of a character link and with both rows locked by id, it saves the edit and sets
   `from`'s character to none; both rows' revisions go up by one. It answers both rows
   (`CrewCharacterReplaced`).
2. Editor of the project, and the same link checks as an edit (the card exists on a board of the
   project the person can open).
3. Each row's revision is checked: a stale one is 409 with `details.current` (this row) or
   `details.from` (the other), as a stale edit. `from` must play the card (400 otherwise). A third
   row that still plays it (rows that shared a card before 0091) is 409 `character_taken` naming
   it: nothing is written.
4. **Sent again**: when this row already holds the edit and `from` no longer plays the card, the
   answer is the rows as they are, with no write and no revision check. A retry after a lost
   answer finds its own result. The maintainer chose this over the merge's rule (a retry is a
   409 and the client reads the crew again) on 2026-12-02, so the call is safe to resend from a
   client's queue.
5. Servers advertise `crew-replace-character` (`CREW_REPLACE_CHARACTER_CAPABILITY`, 0120, 0122).

## Consequences

- `packages/shared` gains `ReplaceCrewCharacter`, `CrewCharacterReplaced` and the capability.
- Clients keep the two edits as the fallback for older servers.
