// SPDX-License-Identifier: MPL-2.0
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ErrorKind } from './errors.ts';
import { imagesSummary } from './saved-images.ts';

const board = { id: 'b', projectId: 'p', title: 'Board', projectName: null };
const outcome = (saved: string[], failed: [string, ErrorKind][]) => ({
  board,
  boardUrl: '',
  saved,
  failed: failed.map(([srcUrl, kind]) => ({ srcUrl, error: { kind, message: '' } })),
});

beforeEach(() =>
  vi.stubGlobal('chrome', {
    i18n: {
      getUILanguage: () => 'en',
      getMessage: (key: string, values?: string[]) => [key, ...(values ?? [])].join(':'),
    },
  }),
);
afterEach(() => vi.unstubAllGlobals());

it('deselects the pictures that may be on the board, and keeps the rest for a retry', () => {
  expect(
    imagesSummary(
      outcome(
        ['1'],
        [
          ['2', 'bad_request'],
          ['3', 'clip_unconfirmed'],
          ['4', 'server'],
        ],
      ),
      4,
    ),
  ).toEqual({
    deselect: ['1', '3'],
    saved: 'images_saved_partial_one:1:4:Board',
    problem: 'images_unconfirmed_one:1 images_failed_one:1',
  });
  expect(imagesSummary(outcome([], [['1', 'clip_unconfirmed']]), 1)).toEqual({
    deselect: ['1'],
    problem: 'images_unconfirmed_one:1',
  });
});

it('words certain outcomes as before', () => {
  expect(imagesSummary(outcome(['1', '2'], []), 2)).toEqual({
    deselect: ['1', '2'],
    saved: 'images_saved_other:2:Board',
  });
  expect(imagesSummary(outcome(['1'], [['2', 'bad_request']]), 2).problem).toBe(
    'images_failed_one:1',
  );
  expect(imagesSummary(outcome(['1'], [['2', 'offline']]), 2).problem).toBe('error_offline');
  expect(imagesSummary(outcome([], [['2', 'bad_request']]), 1)).toEqual({
    deselect: [],
    problem: 'error_bad_request',
  });
});
