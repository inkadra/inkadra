# 0145 · A moved character card takes its crew row along

Accepted, 2026-12-02. Extends [0141](0141-scene-data-follows-moved-scenes.md) (what the server
keeps about a card moves with it) and [0091](0091-troupe.md) (a crew row plays one character
card).

## Context

`POST /boards/{boardId}/element-data/move` is not tied to scenes: clients use it for any card
moved to another board of the project, one card included (the mobile app's Move to…). A crew row
names the character card it plays by board and card id (`crew_member.character`). The move left
that link on the old board, where the card no longer is: the row lost its character (the
inspector offered Unlink), the call sheet and personal calls lost the actor's name for it, and
an edit of the row from a view older than the move could link it there again.

## Decision

1. The move also turns, in its transaction, the crew rows of the project that play one of the
   cards on the source board to the other board (same card id). Their revision goes up by one,
   so an edit made on the row as it was is refused as stale and never turns the link back.
   `ElementDataMoved.crew` says how many (optional in the schema: older servers do not send it).
2. A crew row of the other board that already plays one of the cards is data the other board
   keeps about it: the move is refused with 409 and moves nothing, as for comments (0141). That
   409 says so apart, `details.reason` `crew_character_there` (`ELEMENT_DATA_CREW_THERE`) with
   the cards in `details.elementIds`, without naming the row: a board editor may not see the
   crew (0091). Like the clash of comments, it needs both sides: only a card the source board
   keeps something about (a crew row, comments, reactions, reviews or picks) is refused. A card
   with nothing there moves (its shooting-day pointers and notifications follow) and the other
   board's row keeps playing it, untouched, as when a move that already went through is sent
   again (issue #1085).
3. Linking a crew row to a card whose data moved off that board is refused as a card that is not
   there (400 "Character not found"), even while the stored board still holds it; linking a cast
   name on that board (`PUT …/schedule/cast-links`) gives no row that card. Moving the data back
   lifts both, as for comments. An edit of a crew row is checked for a stale revision before its
   links: one made on the row as it was before the move is a 409 with the row as it is now
   (`details.current`), never a refused link.
4. **Lock order.** The move takes the Production lock, then the crew lock every write of a
   character link takes, then the two board rows, the crew rows it changes by id, the shooting
   days, and the rows about the cards. Crew writers take the crew lock and crew rows, a schedule
   save crew rows then days, a crew merge crew rows then days; none takes the Production lock or
   a board row, so they cannot deadlock with it.
5. No extra role: the move already needs editor on both boards, even when a crew row follows
   (the maintainer, 2026-12-02). Re-keying the link reveals nothing about the crew; the answer
   gives only a count.
6. A board of another project stays refused (0141), the maintainer confirmed: comments and crew
   rows belong to one project.
7. Servers advertise `element-data-move-crew` (`ELEMENT_DATA_MOVE_CREW_CAPABILITY`).

## Consequences

- Undo is the same call the other way and takes the row back.
- A client of an older server can say, before a character card moves, that its crew link stays
  behind.
