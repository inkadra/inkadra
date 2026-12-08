# 0150 · A file opens through a board once someone who may download it placed it there

Accepted, 2026-12-08. Amends [0148](0148-file-access-by-board.md), whose known limit it closes.

## Context

Under 0148 a file opens through the boards whose documents show it. The board document is written
by its editors, over the collaboration connection, and the index that records its files did not
know who wrote what: an editor could make a board show a file of the same project they cannot
download themselves, and so open it, for themselves and for that board's people.

## Decision

- **Rule.** The index records a file newly shown by a board document in `board_asset` only when
  someone who may download it (`CAPABILITY_ROLE.download`, by the rule of 0148) placed it on that
  board, when it was uploaded to that board (`asset.board_id`), or when the board already showed
  it. Other files stay in the document as they are: nothing is refused, so an offline client never
  gets stuck on an edit, and the file opens through that board for nobody; it shows as unavailable
  to whoever cannot open it some other way.
- **Who placed it.** The collaboration server watches each open board. After each write it reads
  only the cards the write touched, and only when it changed more than plain values (a drag, a
  resize or typing in a note reads nothing), and finds the files a card shows that it did not show
  before. They go on the account of whoever wrote that write: the connection's person, and the
  writers of any items it released that another connection had sent (noted per Yjs client id, as
  in 0120). If one of them cannot be named (the server's own writes, a guest, an id two people
  wrote under), nothing is approved.
- **Approval.** Files the board does not show yet are checked with `assetRoles` for each of those
  people, and the ones every one of them may download are approved for the board
  (`board_asset_approval`: board, file, who, when). The index uses an approval up when it records
  the file. A store waits for the checks of the writes before it, so an approved file is recorded
  in the same store. An id that is no file yet (an upload still on its way) is tried again at each
  store while the board stays open.
- **Writes through the server** go on the account of the person who asked: a card restore (0142)
  as that connection's write, a clip and a version restore through a direct connection opened for
  them (`openFor`). An imported project is the importer's: its documents are stored as not yet
  indexed, so the index records all their files, as for documents stored before 0148.
- **Documents stored before 0148** are indexed with all their files as stored, and the first time
  such a board opens, its files are recorded before anyone writes to it.
- No change to the API, the web app or the mobile app: they write the board document as before.

## Consequences

- A paste between boards (a moodboard into a client board, a scene into a storyboard) opens on the
  other board when the person pasting may download the file, which an editor of both boards
  normally may.
- A person who may not download a file can still put its id on a board they edit: the card is
  there, and its file opens for nobody through it. Someone who may download it makes it open by
  placing it again (a copy, an undo and redo).
- While a project's documents are still being indexed after the upgrade, its files go by the rule
  before 0148 (0148, Upgrade), for placing them as for reading them.
- A document the backfill could not read is later indexed like a new one: until someone who may
  download its files places them again, they open by the project role.
- A file placed from another board on a board edited offline, before its upload finished, is
  approved only if the board is stored again after the upload while it stays open.
