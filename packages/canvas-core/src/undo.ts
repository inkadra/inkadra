// SPDX-License-Identifier: MPL-2.0
import * as Y from 'yjs';

type Step = Y.UndoManager['undoStack'][number];
type UndoOptions = ConstructorParameters<typeof Y.UndoManager>[1] & {
  /** Maximum steps kept per stack; oldest are dropped first without touching the document (default 500). */
  maxSteps?: number;
};

const DEFAULT_MAX_STEPS = 500;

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
  /** `stack-item-popped`, held back until the step is whole and both stacks are right. */
  private popped: Parameters<Y.UndoManager['emit']> | null = null;
  private readonly maxSteps: number;

  constructor(typeScope: ConstructorParameters<typeof Y.UndoManager>[0], options?: UndoOptions) {
    super(typeScope, options);
    this.maxSteps =
      options?.maxSteps !== undefined && Number.isFinite(options.maxSteps)
        ? Math.max(0, Math.floor(options.maxSteps))
        : DEFAULT_MAX_STEPS;
  }

  override undo(): Step | null {
    return this.step('undoing', this.undoStack, () => super.undo());
  }

  override redo(): Step | null {
    return this.step('redoing', this.redoStack, () => super.redo());
  }

  override emit(...event: Parameters<Y.UndoManager['emit']>): void {
    if (event[0] === 'stack-item-added') {
      const detail = event[1][0];
      if ('type' in detail) {
        const stack = detail.type === 'undo' ? this.undoStack : this.redoStack;
        // Drop oldest stack references only — never clear `keep` on items, because keepItem(..., false)
        // walks parent maps and could allow GC of containers still needed by newer undo steps.
        if (stack.length > this.maxSteps) stack.splice(0, stack.length - this.maxSteps);
      }
    }
    if (event[0] === 'stack-item-popped') this.popped = event;
    else super.emit(...event);
  }

  private step(flag: 'undoing' | 'redoing', stack: Step[], pop: () => Step | null): Step | null {
    let done: Step | null = null;
    let event: Parameters<Y.UndoManager['emit']> | null = null;
    try {
      this.doc.transact((tr) => {
        const before = [...stack];
        try {
          try {
            done = pop();
          } catch {
            // Yjs stopped halfway. What it already brought back is not brought back twice.
            forgetCollected(this.doc);
            stack.push(...before.slice(stack.length));
            done = pop();
          }
        } finally {
          // Yjs reads it when the transaction ends, to tell which stack the step goes to.
          this[flag] = true;
          // The step taken last, also when Yjs stopped halfway through it again.
          const step = before[stack.length];
          if (step) refill(tr, step);
        }
      }, this);
      event = this.popped;
    } finally {
      this[flag] = false;
      this.popped = null;
    }
    if (event) super.emit(...event);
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
 * Gives the fields a step left empty the value they had before it, and leaves out the ones someone
 * else removed after it.
 * shortcut: plain values only; a list or a text set again as a whole by two people at once stays
 * as Yjs left it, until some action replaces one.
 */
function refill(tr: Y.Transaction, step: Step) {
  const { doc } = tr;
  const fields = new Map<Y.Map<unknown>, Set<string>>();
  Y.iterateDeletedStructs(tr, step.deletions, (item) => {
    if (!(item instanceof Y.Item) || item.parentSub === null) return;
    const map = item.parent as Y.Map<unknown>;
    fields.set(map, (fields.get(map) ?? new Set()).add(item.parentSub));
  });
  // Sorted, which the one of an open transaction is not.
  const deletedNow = Y.mergeDeleteSets([tr.deleteSet]);
  const isNew = ({ id }: Y.Item) => id.clock >= (tr.beforeState.get(id.client) ?? 0);
  for (const [map, keys] of fields) {
    const now = current(doc, map);
    if (!now) continue;
    const mapIsNew = now._item !== null && isNew(now._item);
    for (const key of keys) {
      const last = map._map.get(key) ?? null;
      const was = lastWhere(now._map.get(key) ?? null, (item) => !isNew(item));
      if (!mapIsNew && (!was || (was.deleted && !Y.isDeleted(deletedNow, was.id)))) {
        // Empty before this undo. Unless the step itself had emptied it, someone else did, which
        // Yjs does not see when nothing replaced the value.
        const gone = was ?? lastWhere(last, ({ id }) => Y.isDeleted(step.insertions, id));
        if (gone && !Y.isDeleted(step.deletions, gone.id)) now.delete(key);
        continue;
      }
      if (now.has(key)) continue;
      // The last value before the step: the ones set and replaced within it do not count.
      const item = lastWhere(
        last,
        ({ id }) => Y.isDeleted(step.deletions, id) && !Y.isDeleted(step.insertions, id),
      );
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

/** The last value of a field, from `item` back, that passes. */
function lastWhere(item: Y.Item | null, passes: (item: Y.Item) => boolean): Y.Item | null {
  while (item && !passes(item)) item = item.left;
  return item;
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
