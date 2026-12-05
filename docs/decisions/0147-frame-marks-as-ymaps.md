# 0147 · Frame marks are Y.Maps: a move and an erase compose

Accepted, 2026-12-05. Schema 29.

## Context

The drawing of a storyboard frame is its marks: pen strokes in `strokes`, shapes and texts in
`shapes`. Each list is a `Y.Array` made with the frame, and until schema 28 each mark in it was a
plain object. Yjs cannot change a plain object in place, so a client that moves a mark (the mobile
app does) deletes the entry and inserts a moved copy with the same id. When one person erases a
mark while another moves it, the erase deletes the old entry and the move's new entry survives:
the erased mark comes back. Two moves of one mark leave two copies with one id (the apps already
read the first of them and heal the rest on their next drawing write).

## Decision

**One Y.Map per mark, in the frame's existing Y.Array.** From schema 29 every mark a client writes
on a frame (`addStroke`, `addShape`, `addElement`, a paste, a late edit carried over) is a `Y.Map`
holding the mark's fields, in the same `strokes` and `shapes` arrays. A move sets fields of that
Y.Map in place (`updateStrokes`, `updateShapes` in canvas-core); an erase still deletes the
entry. So:

- an erase racing a move: the move writes into a deleted Y.Map and is dropped; the mark stays
  erased;
- two moves of one mark: Yjs keeps one value per field, the same on every client; when both set
  the same fields (a stroke's `points`, a shape's four corners) the same move wins every field,
  so the mark lands where one person put it, never half-way;
- a move and a change of another field (a colour) both stay.

**The array stays the container, so nothing replaces it.** A keyed `Y.Map` of marks was the other
shape considered. It would need a new container on every existing frame, and two writers making
it at once each keep their own: the marks one of them draws into the losing container are lost.
Keeping the array means no container is ever replaced, and its order is still the draw order
(strokes under shapes, each in the order drawn), the same on every client: no order key is needed.
Old readers keep working too: a Y.Map entry reads as its JSON (`readElement` already reads Y.Map
items for table rows), so a client of schema 28 still shows the drawing, read-only.

**Conversion by one writer, idempotent.** Marks written before stay plain objects and read as
before. The step 28 → 29 of `migrateBoardDoc` changes only the version: a migration step runs on
the server and on every client that kept a copy (#791), and must never insert into a Y.Array.
The conversion is `prepareFrameMarks` (doc-schema), which the server runs where it prepares set
plan lists (decision of 23 Nov): when it loads a board, before any client syncs (and stores the
result at once), on a restored version, and right after an update brings a plain mark in (an
older client's offline drawing) while the board is open. Each run of plain objects is replaced
at its place by Y.Maps with the same fields; nothing happens on a frame already converted.

If two writers convert at once anyway, each deletes the same plain entries (a delete is
idempotent) and inserts its copy next to the other's. The copies hold the same fields; of two
entries with one id the first stays (the same on every client) and the next conversion removes
the later one. Nothing is lost and the draw order stays; only an edit made to the removed copy
before the two writers met would be. A client converts only a frame nobody else has yet (a
paste); `updateStrokes` and `updateShapes` replace a still-plain mark at its place, as moves did
before, in the moment before the server converts it.

**Schema bump.** `CURRENT_SCHEMA_VERSION` 29, `WRITER_SCHEMAS[29] = { min: 29 }`, so
`MIN_WRITER_SCHEMA` is 29 (decision 0102): a client of schema 28 cannot erase a mark stored as a
Y.Map (it looks for a plain `id`) and would move it as a plain copy, so it stays read-only on a
version 29 board. `hasStoredShape` accepts Y.Map and plain marks on frames. Set plans and image
cards keep plain strokes and shapes: their editing is not part of this change.

**Rollout.** Server first (it loads version 29 boards, converts them and refuses writes of older
clients), then the web app (same release), then the mobile apps, which use the new
`updateStrokes` and `updateShapes` for a move instead of a delete and an insert. Until an app
updates it opens every converted board read-only, as after every bump.

## Consequences

- An erased mark no longer comes back when someone moves it at the same time.
- A Y.Map per mark costs more than a plain object: measured on 20,000 strokes of 60 points
  (Node with a JIT), the encoded state grows about 14% (8.7 to 9.9 MB) and `Y.applyUpdate` about
  85% (144 to 265 ms). Reads are cached per Y.Map (decision 0094). The reference board of
  `bench:reads` still draws plain strokes; `bench:reads` on converted boards is a follow-up.
- `late-edits` carries a stroke or a shape drawn on a frame just removed (decision 0140) as a mark,
  without the fields cleared before it left, and only when it is a valid mark; a late move of a
  mark of a removed frame is reported as lost. An erased mark that the sender's undo history kept
  still arrives whole and is carried, as plain strokes were.
- A move of a still-plain mark that is undone, converted by the server and then redone leaves two
  copies; the server's next pass keeps the first, so the redo can be dropped. This only happens
  in the moment before a conversion.
- The server's live watch reads only the list that changed, in one pass, and ignores its own
  conversions. The strict check caches the walk of each Y.Map mark until a transaction changes it.
