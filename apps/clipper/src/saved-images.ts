// SPDX-License-Identifier: MPL-2.0
import { ClipperError } from './errors.ts';
import { errorText, plural } from './i18n.ts';
import type { SavedImages } from './messages.ts';
import { boardLabel } from './storage.ts';

export interface ImagesSummary {
  /** No longer selected: on the board, or perhaps there, so a retry cannot save them twice. */
  deselect: string[];
  /** What to say of the saved ones; missing when none was. */
  saved?: string;
  /** What to say of the others; missing when all were saved. */
  problem?: string;
}

/** What the popup shows and deselects after saving `total` pictures. */
export function imagesSummary(outcome: SavedImages, total: number): ImagesSummary {
  const { saved, failed } = outcome;
  const doubtful = failed.filter((f) => f.error.kind === 'clip_unconfirmed');
  const unread = failed.filter((f) => f.error.kind === 'bad_request');
  const first = failed[0]?.error;
  let problem: string | undefined;
  if (doubtful.length > 0)
    problem = [
      plural('images_unconfirmed', doubtful.length),
      ...(unread.length > 0 ? [plural('images_failed', unread.length)] : []),
    ].join(' ');
  else if (first)
    problem =
      saved.length > 0 && unread.length === failed.length
        ? plural('images_failed', failed.length)
        : errorText(new ClipperError(first.kind, first.message, first));
  const board = boardLabel(outcome.board);
  return {
    deselect: [...saved, ...doubtful.map((f) => f.srcUrl)],
    saved:
      saved.length === 0
        ? undefined
        : first
          ? plural('images_saved_partial', saved.length, [String(total), board])
          : plural('images_saved', saved.length, [board]),
    problem,
  };
}
