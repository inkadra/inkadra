// SPDX-License-Identifier: MPL-2.0
import type { BoardColumn } from '@inkadra/shared';
import type { ColumnRef } from './storage.ts';

/** Reset on every selection; late answers must never supply another board's columns. */
export class ColumnPicker {
  items: BoardColumn[] = [];
  loading = false;
  /** Why the columns could not be read. */
  error: unknown;
  /** The column of the last save on this board. */
  last: ColumnRef | null = null;
  /** The column to preselect; empty for Unsorted. */
  picked = '';
  /** The column that would have been preselected, but is no longer on the board. */
  gone: ColumnRef | null = null;
  private run = 0;

  constructor(
    private readonly changed: (state: ColumnPicker) => void,
    private readonly load: (boardId: string) => Promise<BoardColumn[]>,
    private readonly recall: (boardId: string) => Promise<ColumnRef | null> = async () => null,
  ) {}

  reset(loading = false): void {
    this.run++;
    this.items = [];
    this.loading = loading;
    this.error = undefined;
    this.last = null;
    this.picked = '';
    this.gone = null;
    this.changed(this);
  }

  /**
   * Preselects `keep`, or the column of the last save. A failure is kept in `error`. False when
   * another selection took over: the state then belongs to that one.
   */
  async select(boardId: string, keep?: ColumnRef): Promise<boolean> {
    this.reset(true);
    const run = this.run;
    const [items, last] = await Promise.allSettled([this.load(boardId), this.recall(boardId)]);
    if (run !== this.run) return false;
    this.loading = false;
    this.last = last.status === 'fulfilled' ? last.value : null;
    if (items.status === 'rejected') this.error = items.reason;
    else {
      this.items = items.value;
      const wanted = keep ?? this.last;
      if (wanted && this.items.some((item) => item.id === wanted.id)) this.picked = wanted.id;
      else this.gone = wanted;
    }
    this.changed(this);
    return true;
  }
}
