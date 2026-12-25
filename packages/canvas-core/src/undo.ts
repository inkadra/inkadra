// SPDX-License-Identifier: MPL-2.0
import * as Y from 'yjs';

type Step = Y.UndoManager['undoStack'][number];

/**
 * The undo history of a board: a Yjs UndoManager whose steps never empty a field. Every client
 * undoes with this one, with the options of Yjs.
 *
 * Yjs does not bring back the value a step replaced when someone else set the same field at the
 * same moment, yet it still removes the step's own value. The field is then gone for everyone, and
 * a card without its position or its size is on nobody's board. Here such a field gets back the
 * value it had before the step, in the same transaction: nobody receives the board in between, and
 * two people undoing at once still leave one of their two values.
 */
export class BoardUndo extends Y.UndoManager {
  override undo(): Step | null {
    return this.step('undoing', this.undoStack, () => super.undo());
  }

  override redo(): Step | null {
    return this.step('redoing', this.redoStack, () => super.redo());
  }

  private step(flag: 'undoing' | 'redoing', stack: Step[], pop: () => Step | null): Step | null {
    let done: Step | null = null;
    try {
      this.doc.transact(() => {
        const before = [...stack];
        try {
          done = pop();
        } catch {
          // Yjs stopped halfway. What it already brought back is not brought back twice.
          forgetCollected(this.doc);
          stack.push(...before.slice(stack.length));
          done = pop();
        }
        // Yjs reads it when the transaction ends, to tell which stack the step goes to.
        this[flag] = true;
        if (done) refill(this.doc, done);
      }, this);
    } finally {
      this[flag] = false;
    }
    return done;
  }
}

/**
 * An item remembers the one that brought it back, also once that one was removed for good (a
 * colleague deleted the card): Yjs then follows it to nothing and throws, on every undo that
 * passes there. It counts as never brought back.
 */
function forgetCollected(doc: Y.Doc) {
  for (const structs of doc.store.clients.values())
    for (const item of structs) {
      if (!(item instanceof Y.Item) || !item.redone) continue;
      const back: Y.Item | Y.GC = Y.getItem(doc.store, item.redone);
      if (!(back instanceof Y.Item) || back.content instanceof Y.ContentDeleted) item.redone = null;
    }
}

/**
 * Gives the fields a step left empty the value they had before it.
 * shortcut: plain values only; a list or a text set again as a whole by two people at once stays
 * as Yjs left it, until some action replaces one.
 */
function refill(doc: Y.Doc, step: Step) {
  const fields = new Map<Y.Map<unknown>, Set<string>>();
  doc.transact((tr) =>
    Y.iterateDeletedStructs(tr, step.deletions, (item) => {
      if (!(item instanceof Y.Item) || item.parentSub === null) return;
      const map = item.parent as Y.Map<unknown>;
      fields.set(map, (fields.get(map) ?? new Set()).add(item.parentSub));
    }),
  );
  for (const [map, keys] of fields) {
    const now = current(doc, map);
    if (!now) continue;
    for (const key of keys) {
      if (now.has(key)) continue;
      // The last value before the step: the ones set and replaced within it do not count.
      let item = map._map.get(key) ?? null;
      while (
        item &&
        !(Y.isDeleted(step.deletions, item.id) && !Y.isDeleted(step.insertions, item.id))
      )
        item = item.left;
      if (
        !item ||
        item.content instanceof Y.ContentType ||
        item.content instanceof Y.ContentDeleted
      )
        continue;
      now.set(key, item.content.getContent().at(-1));
    }
  }
}

/** The map on the board now: itself, or the one that brought it back; null when it is removed. */
function current(doc: Y.Doc, map: Y.Map<unknown>): Y.Map<unknown> | null {
  let item: Y.Item | Y.GC | null = map._item;
  if (!item) return map;
  while (item instanceof Y.Item && item.redone) item = Y.getItem(doc.store, item.redone);
  if (!(item instanceof Y.Item) || item.deleted) return null;
  return item.content instanceof Y.ContentType && item.content.type instanceof Y.Map
    ? item.content.type
    : null;
}
