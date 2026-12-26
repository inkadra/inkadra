# 0026 · Recover deleted elements from saved board versions

Issue #90 adds a desktop Trash tab to board history without new storage, document roots,
endpoints or migrations. The client scans existing versions newest first, across pages,
within the last 30 days. For each element id it retains the most recent saved state and
shows it only while the id is absent from the live document; ids alive at scan time are
skipped. Items keep only element metadata and the version id, never the snapshot bytes:
restore fetches and decodes that version again (a few recent ones are kept). A completed
scan is reused while the dialog stays open; Reload rescans history. Switching away or
closing the dialog aborts in-flight requests. Requests are sequential.

This is snapshot recovery, not an audit log. An automatic version holds the board as it was
before the change that made it due (decision 0013), so what the last session left can be
recovered even when the next one starts by deleting it; elements created and deleted between
saves cannot, and snapshot dates are explicitly labelled “last saved”, never as precise
deletion times. Retention and manually removed versions limit recovery. A failed read leaves
a visibly partial list with retry; it never invents elements or dates.

Restore clones only the selected element's Y.Map (including nested rich text, to-do items,
and frame strokes) into the live document. It preserves the id, coordinates, ordering and
privacy fields, never overwrites a card that can be read or that a newer build wrote, and
preserves the parent when that parent is a live container or the Unsorted column. Otherwise it
places the element on the canvas. A card still stored but damaged past reading is replaced, and
stays hidden from guests if it was, by itself or by its container. A scene that only lost its
number is not replaced: it takes the number back and keeps the rest (decision 0153).
A card that showed in Unsorted because its container was gone (decision 0004) is written there.
Containers and children restore individually; restore the container first to preserve
child placement. Stop UndoManager capture before and after the LOCAL transaction so each
restore is one independent undo step, synchronized through the existing collaboration path.

History and Trash stay editor-only, like the rest of saved versions (decision 0013); the
UI also disables restoration when the connection is read-only. Letting viewers and
commenters read history is possible future work and would need its own decision.

Deleted sub-boards are not restored: the current board API has deletion but no trash list
or restore endpoint. Restoring a board card restores its link only, not a deleted target
board. The UI explains this. Diff highlighting and creating copies remain separate work.

Update: [0154](0154-restore-deleted-boards.md) adds that list and endpoint, in the project's ⋯
menu. Restoring a board card still restores its link only.
