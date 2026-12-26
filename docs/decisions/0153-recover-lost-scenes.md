# 0153 · Scenes lost to a script without numbers are recovered on request

Proposed, 2026-12-26. Follows #1132, which stopped the loss, and [0082](0082-script-revisions.md).

## Context

Until #1132, updating a storyboard from a script without scene numbers deleted the `number` of
every scene it matched. A scene must have one, so no list read those scenes any more.

What the document looks like afterwards: each scene is still there under its id, with every other
field (those the draft changed hold the draft's text) and only the `number` key missing. Frames
keep it as `parent` and show under "No scene"; set plans, lists, comments and shooting days still
name its id. Scenes the draft left out are marked omitted and keep their number; new ones are
healthy. The old number is not in the document: Yjs drops deleted values. It is in the versions
saved before, one of which the update makes by default.

## Decision

The person recovers them; nothing is repaired on its own.

- **Which scenes.** A `scene` without the `number` key that is valid in everything else, on a
  schema this build knows. No interface could make one on purpose: omitted scenes have a number,
  deleted ones are not in the document.
- **What is written.** `number`, in one transaction that Undo takes back. No other field, no
  other card. A second run, or a second person, finds nothing to do.
- **Which number.** The one in the newest saved version that has it. Without one, the next after
  the board's highest, and the list says that the old one is not in the versions that can be read:
  those a newer Inkadra saved are passed over. Any other failure, a 404 included, recovers nothing
  and offers to try again. A number another scene has by now is kept, and the list says so.
- **Where.** A notice to editors, once per person and device, opens the list; the board's ⋯ menu
  keeps it after "Not now". Restore in the versions' trash, which listed these scenes and did
  nothing, gives the number back too. It does not depend on the Storyboard module: it is existing
  data.

## Alternatives

- **On the server, when it loads the board.** The damage is certain, what the person wants is not:
  someone who imported the script again would find every scene twice, without a word. It would also
  read old versions while a board opens.
- **On each client, by itself.** The same, and two clients could choose different new numbers.

## Consequences

No change to the API, the database or the document schema. `canvas-core` exports `lostScenes`,
`readLostScene`, `savedSceneNumbers`, `recoveryNumbers`, `recoverScenes` and `highestNumber`.
Frames deleted or moved since the loss stay as they are now.
