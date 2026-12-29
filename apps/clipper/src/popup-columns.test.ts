// SPDX-License-Identifier: MPL-2.0
// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ErrorKind } from './errors.ts';

const popupHtml = readFileSync(resolve(import.meta.dirname, '../popup.html'), 'utf8')
  .replace(/<link[^>]+>/g, '')
  .replace(/<script[^>]*><\/script>/g, '');

const board = { id: 'b1', projectId: 'p', title: 'Moodboard', projectName: 'Film' };
const second = { ...board, id: 'b2', title: 'Cast' };
const option = (b: typeof board) => ({ ...b, section: 'recent', depth: 0, expandable: false });
const light = { id: 'light', title: 'Light' };
const palette = { id: 'palette', title: 'Palette' };
const failure = (kind: ErrorKind, status?: number) => ({
  ok: false,
  error: { kind, message: '', status },
});
const saved = { ok: true, data: { board, boardUrl: 'https://ink.example/saved', elementId: 'e' } };

type Request = { type: string; [key: string]: unknown };
let stored: Record<string, unknown>;
/** What the service worker answers, changed by each test. */
let server: {
  boards: unknown;
  columns: (boardId: string) => unknown;
  save: (request: Request) => unknown;
  lastBoard: typeof board | null;
};
let requests: Request[];
let openTab: ReturnType<typeof vi.fn>;

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const column = () => el<HTMLSelectElement>('column');
const save = () => el<HTMLButtonElement>('save');
const action = () => el('result').querySelector<HTMLButtonElement>('button');
const banner = () => el('load-error');
const retry = () => banner().querySelector<HTMLButtonElement>('button');
const flush = () => vi.advanceTimersByTimeAsync(10);
const saves = () => requests.filter((r) => r.type.startsWith('save-'));

function choose(id: string) {
  column().value = id;
  column().dispatchEvent(new Event('change'));
}
async function pick(id: string) {
  document.querySelector<HTMLButtonElement>(`.board__pick[data-board-id="${id}"]`)?.click();
  await flush();
}
async function pressSave() {
  save().click();
  await flush();
}
async function open(lastColumn?: { id: string; title: string }) {
  if (lastColumn) stored.lastColumns = { b1: { ...lastColumn, savedAt: 1 } };
  await import('./popup.ts');
  await flush();
}
async function chooseImages() {
  const images = document.querySelector<HTMLInputElement>('input[name="mode"][value="images"]')!;
  images.checked = true;
  images.dispatchEvent(new Event('change'));
  el('images-all').click();
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  document.documentElement.innerHTML = popupHtml;
  vi.stubGlobal('Option', function Option(text = '', value = '') {
    const item = document.createElement('option');
    item.textContent = text;
    item.value = value;
    return item;
  });
  stored = {};
  requests = [];
  openTab = vi.fn(async () => {});
  vi.spyOn(window, 'close').mockImplementation(() => {});
  server = {
    boards: { ok: true, data: { items: [option(board), option(second)], cached: false } },
    columns: () => ({ ok: true, data: [light, palette] }),
    save: () => saved,
    lastBoard: board,
  };
  vi.stubGlobal('chrome', {
    i18n: {
      getMessage: (key: string, values?: string | string[]) =>
        [key, ...[values ?? []].flat()].join(':'),
      getUILanguage: () => 'en',
    },
    storage: {
      local: {
        get: async (key: string) => ({ [key]: stored[key] }),
        set: async (items: object) => void Object.assign(stored, items),
      },
    },
    tabs: {
      query: async () => [{ id: 1, url: 'https://example.com/', title: 'Example' }],
      create: openTab,
    },
    scripting: {
      // Both the selection and the pictures of the page are read with it.
      executeScript: async ({ args }: { args?: unknown[] }) => [
        {
          result: args
            ? ''
            : {
                baseUrl: 'https://example.com/',
                images: ['1', '2'].map((name) => ({
                  currentSrc: '',
                  src: `https://example.com/${name}.jpg`,
                  srcset: '',
                  sources: [],
                  alt: '',
                  naturalWidth: 600,
                  naturalHeight: 600,
                })),
              },
        },
      ],
    },
    runtime: {
      openOptionsPage: vi.fn(),
      sendMessage: async (request: Request) => {
        requests.push(request);
        if (request.type === 'status')
          return {
            ok: true,
            data: {
              connected: true,
              revoked: false,
              serverUrl: 'https://ink.example',
              lastBoard: server.lastBoard,
            },
          };
        if (request.type === 'boards') return server.boards;
        if (request.type === 'columns') return server.columns(String(request.boardId));
        return server.save(request);
      },
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('preselects the last column of each board, with a hint until another is chosen', async () => {
  await open(palette);
  expect(column().value).toBe('palette');
  expect(el('column-last').hidden).toBe(false);
  expect(column().getAttribute('aria-describedby')).toBe('column-last');

  choose('light');
  expect(el('column-last').hidden).toBe(true);
  expect(column().hasAttribute('aria-describedby')).toBe(false);

  await pick('b2');
  expect(column().value).toBe('');
  expect(el('column-last').hidden).toBe(true);

  // Choosing without saving changed nothing.
  await pick('b1');
  expect(column().value).toBe('palette');
  expect(el('column-last').hidden).toBe(false);
});

it('sends the column with its title, and marks it as the last used once saved', async () => {
  await open();
  choose('light');
  expect(el('column-last').hidden).toBe(true);
  await pressSave();
  expect(saves()[0]).toMatchObject({ columnId: 'light', columnTitle: 'Light' });
  expect(column().value).toBe('light');
  expect(el('column-last').hidden).toBe(false);

  choose('');
  await pressSave();
  expect(saves()[1]?.columnId).toBeUndefined();
  expect(el('column-last').hidden).toBe(true);
});

it('falls back to Unsorted with a notice when the last column was deleted', async () => {
  await open({ id: 'gone', title: 'Rejected' });
  expect(column().value).toBe('');
  expect(el('column-gone').hidden).toBe(false);
  expect(el('column-gone').textContent).toBe('column_gone:Rejected');
  expect(column().getAttribute('aria-describedby')).toBe('column-gone');
  expect(el('column-last').hidden).toBe(true);
  expect(save().disabled).toBe(false);
  expect(stored.lastColumns).toEqual({});

  choose('light');
  expect(el('column-gone').hidden).toBe(true);
});

it('explains a column deleted while the popup is open, instead of blaming the content', async () => {
  await open(palette);
  el<HTMLTextAreaElement>('note').value = 'A note';
  server.save = () => failure('bad_request', 400);
  server.columns = () => ({ ok: true, data: [light] });
  await pressSave();
  expect(el('column-gone').textContent).toBe('column_gone:Palette');
  expect(column().value).toBe('');
  expect(el('result').hidden).toBe(true);
  expect(stored.lastColumns).toEqual({});
  expect(el<HTMLTextAreaElement>('note').value).toBe('A note');

  server.save = () => saved;
  await pressSave();
  expect(saves()[1]?.columnId).toBeUndefined();
  expect(el('column-gone').hidden).toBe(true);
});

it('keeps the usual message, and the column, when the refusal is about the content', async () => {
  await open(light);
  choose('palette');
  server.save = () => failure('bad_request', 400);
  await pressSave();
  expect(el('result').textContent).toBe('error_bad_request');
  expect(column().value).toBe('palette');
  expect(el('column-gone').hidden).toBe(true);
  expect(el('column-last').hidden).toBe(true);
  expect(stored.lastColumns).toMatchObject({ b1: light });
});

it('blocks saving and offers Retry when the server is unreachable, with recent boards', async () => {
  server.boards = { ok: true, data: { items: [option(board), option(second)], cached: true } };
  server.columns = () => failure('offline');
  await open(palette);
  expect(banner().dataset.tone).toBe('error');
  expect(banner().textContent).toBe('error_offlineaction_retry');
  expect(save().disabled).toBe(true);
  expect(el('board-list').textContent).toContain('Moodboard');
  // The last column stays visible, but nothing can be chosen.
  expect(column().disabled).toBe(true);
  expect(column().value).toBe('palette');
  expect([...column().options].map((o) => o.text)).toEqual(['Palette']);
  expect(el('column-last').hidden).toBe(false);

  // The other tab and another board keep the way out in view.
  await chooseImages();
  expect(retry()?.textContent).toBe('action_retry');
  await pick('b2');
  expect(retry()?.textContent).toBe('action_retry');
  expect(save().disabled).toBe(true);

  // Still down: the focus stays on Retry.
  retry()?.focus();
  retry()?.click();
  await flush();
  expect(document.activeElement).toBe(retry());

  server.boards = { ok: true, data: { items: [option(board), option(second)], cached: false } };
  server.columns = () => ({ ok: true, data: [light, palette] });
  retry()?.click();
  await flush();
  expect(banner().hidden).toBe(true);
  expect(save().disabled).toBe(false);
  expect(el('selected-board').textContent).toBe('Cast'); // The board chosen meanwhile.
  expect(column().disabled).toBe(false);
  expect(document.activeElement).toBe(column());
});

it('does not claim there are no boards when the server is unreachable', async () => {
  server.lastBoard = null;
  server.boards = { ok: true, data: { items: [], cached: true } };
  await open();
  expect(el('board-list').hidden).toBe(true);
  expect(banner().textContent).toBe('error_offlineaction_retry');
  expect(save().disabled).toBe(true);

  // The server is back, and really has no boards.
  server.boards = { ok: true, data: { items: [], cached: false } };
  retry()?.click();
  await flush();
  expect(banner().hidden).toBe(true);
  expect(el('board-list').hidden).toBe(false);
  expect(el('board-list').textContent).toBe('boards_none');
});

it('blocks saving when only the columns cannot be read', async () => {
  server.columns = () => failure('server', 502);
  await open();
  expect(save().disabled).toBe(true);
  el<HTMLFormElement>('clip-form').requestSubmit();
  await flush();
  expect(saves()).toEqual([]);
  expect(retry()?.textContent).toBe('action_retry');

  server.columns = () => ({ ok: true, data: [] });
  retry()?.click();
  await flush();
  expect(save().disabled).toBe(false);
});

it('retries a save that never left the browser, with the same note, tags and column', async () => {
  await open();
  choose('light');
  el<HTMLTextAreaElement>('note').value = 'A note';
  el<HTMLInputElement>('tags').value = 'night, light';
  server.save = () => failure('offline');
  await pressSave();
  expect(el('result').textContent).toBe('error_offlineaction_retry');
  expect(save().disabled).toBe(false);

  server.save = () => saved;
  action()?.click();
  await flush();
  expect(saves()).toHaveLength(2);
  expect(saves()[1]).toEqual(saves()[0]);
  expect(saves()[1]).toMatchObject({
    columnId: 'light',
    note: 'A note',
    tags: ['night', 'light'],
  });
  expect(el('result').dataset.tone).toBe('ok');
});

it('offers the board, never a retry, when the card may already be there', async () => {
  await open();
  server.save = () => failure('clip_unconfirmed');
  await pressSave();
  expect(el('result').textContent).toBe('error_clip_unconfirmedtoast_open_board');
  expect(el('result').querySelectorAll('button')).toHaveLength(1);
  action()?.click();
  expect(openTab).toHaveBeenCalledWith({ url: 'https://ink.example/p/p/b/b1' });
  expect(saves()).toHaveLength(1);
});

it('treats the Images tab the same way', async () => {
  const outcome = (savedUrls: string[], failed: [string, ErrorKind, number?][]) => ({
    ok: true,
    data: {
      board,
      boardUrl: savedUrls.length > 0 ? 'https://ink.example/saved' : '',
      saved: savedUrls,
      failed: failed.map(([srcUrl, kind, status]) => ({ srcUrl, ...failure(kind, status) })),
    },
  });
  const [one, two] = ['https://example.com/1.jpg', 'https://example.com/2.jpg'] as const;
  await open(palette);
  await chooseImages();

  server.save = () =>
    outcome(
      [],
      [
        [one, 'offline'],
        [two, 'offline'],
      ],
    );
  await pressSave();
  expect(saves()[0]).toMatchObject({ columnId: 'palette', srcUrls: [one, two] });
  expect(action()?.textContent).toBe('action_retry');

  // The column is deleted after the first picture: the notice explains the second.
  server.save = () => outcome([one], [[two, 'bad_request', 400]]);
  server.columns = () => ({ ok: true, data: [light] });
  action()?.click();
  await flush();
  expect(saves()).toHaveLength(2);
  expect(el('result').textContent).toBe(
    'images_saved_partial_one:1:2:Moodboard · Filmtoast_open_board',
  );
  expect(el('column-gone').textContent).toBe('column_gone:Palette');

  server.save = () => outcome([], [[two, 'clip_unconfirmed']]);
  await pressSave();
  expect(saves()[2]).toMatchObject({ srcUrls: [two] });
  expect(action()?.textContent).toBe('toast_open_board');
  action()?.click();
  expect(openTab).toHaveBeenCalledWith({ url: 'https://ink.example/p/p/b/b1' });
});

const later = () => {
  let finish!: (value: unknown) => void;
  const answer = new Promise((done) => {
    finish = done;
  });
  return { answer, finish };
};

it('keeps Retry in view when a partial save cannot read the columns again', async () => {
  const [one, two] = ['https://example.com/1.jpg', 'https://example.com/2.jpg'];
  await open(palette);
  await chooseImages();
  server.save = () => ({
    ok: true,
    data: {
      board,
      boardUrl: 'https://ink.example/saved',
      saved: [one],
      failed: [{ srcUrl: two, ...failure('bad_request', 400) }],
    },
  });
  server.columns = () => failure('offline');
  await pressSave();
  expect(el('result').textContent).toContain('images_saved_partial_one:1:2');
  expect(el('result').textContent).toContain('images_failed_one:1');
  expect(retry()?.textContent).toBe('action_retry');
  expect(save().disabled).toBe(true);

  server.columns = () => ({ ok: true, data: [light, palette] });
  retry()?.click();
  await flush();
  expect(banner().hidden).toBe(true);
  expect(save().disabled).toBe(false);
});

it('shows only the banner when nothing was saved and the columns cannot be read', async () => {
  await open(palette);
  server.save = () => failure('bad_request', 400);
  server.columns = () => failure('offline');
  await pressSave();
  expect(el('result').hidden).toBe(true);
  expect(retry()?.textContent).toBe('action_retry');
});

it('does not mix up two boards when another is chosen while columns load', async () => {
  const first = later();
  stored.lastColumns = {
    b1: { ...palette, savedAt: 1 },
    // The same id on both boards: only the board that lost it may forget it.
    b2: { ...palette, savedAt: 2 },
  };
  server.columns = (id) => (id === 'b1' ? first.answer : { ok: true, data: [light] });
  await open();
  await pick('b2');
  expect(el('column-gone').hidden).toBe(false);
  first.finish({ ok: true, data: [palette] });
  await flush();
  expect(Object.keys(stored.lastColumns as object)).toEqual(['b1']);
  expect([...column().options].map((o) => o.value)).toEqual(['', 'light']);
});

it.each([
  ['whose columns load', () => ({ ok: true, data: [light] }), true],
  ['whose columns fail', () => failure('offline'), false],
])('reports a refused save after a change to a board %s', async (_name, other, reachable) => {
  await open(palette);
  const again = later();
  server.save = () => failure('bad_request', 400);
  server.columns = (id) => (id === 'b1' ? again.answer : other());
  await pressSave();
  await pick('b2');
  again.finish({ ok: true, data: [] });
  await flush();
  expect(el('result').textContent).toBe('error_bad_request');
  expect(el('column-gone').hidden).toBe(true);
  expect(banner().hidden).toBe(reachable);
  expect(save().disabled).toBe(!reachable);
  expect(stored.lastColumns).toMatchObject({ b1: palette });
});

it('ignores a board list that answers after a newer Retry', async () => {
  const slow = later();
  server.boards = slow.answer;
  server.columns = () => failure('offline');
  await open();
  server.boards = { ok: true, data: { items: [option(board)], cached: false } };
  server.columns = () => ({ ok: true, data: [light] });
  retry()?.click();
  await flush();
  slow.finish({ ok: true, data: { items: [], cached: true } });
  await flush();
  expect(banner().hidden).toBe(true);
  expect(save().disabled).toBe(false);
  expect(el('board-list').textContent).toContain('Moodboard');
});
