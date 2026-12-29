// SPDX-License-Identifier: MPL-2.0
import { boardUrl, parseTags, readTabImages, readTabSelection, webUrl } from './clip.ts';
import { ColumnPicker } from './columns.ts';
import { ClipperError, type ErrorKind, type SerializedError, serializeError } from './errors.ts';
import { errorText, localize, plural, t } from './i18n.ts';
import { type BoardOption, type SavedImages, send } from './messages.ts';
import { imageLabel, type PageImageOption } from './page-images.ts';
import { imagesSummary } from './saved-images.ts';
import {
  type BoardRef,
  boardLabel,
  type ColumnRef,
  forgetColumn,
  getLastColumn,
} from './storage.ts';
import { applyTokens } from './theme.ts';

applyTokens();
localize();

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = $<HTMLFormElement>('clip-form');
const search = $<HTMLInputElement>('board-search');
const list = $<HTMLUListElement>('board-list');
const note = $<HTMLTextAreaElement>('note');
const tags = $<HTMLInputElement>('tags');
const save = $<HTMLButtonElement>('save');
const column = $<HTMLSelectElement>('column');
const columns = new ColumnPicker(
  (state) => {
    const option = (item: ColumnRef) => new Option(columnTitle(item), item.id);
    column.replaceChildren(
      // Without the server the last column is shown, not Unsorted: nothing can be saved anyway.
      ...(state.error && state.last
        ? [option(state.last)]
        : [new Option(t('column_unsorted'), ''), ...state.items.map(option)]),
    );
    if (state.picked) column.value = state.picked;
    column.disabled = state.loading || state.items.length === 0;
    updateColumnNotes();
    syncLoadError();
  },
  (boardId) => send('columns', { boardId }),
  getLastColumn,
);
const result = $<HTMLElement>('result');
/** Apart from `result`: the outcome of a save never hides the way to unblock the next one. */
const loadBanner = $<HTMLElement>('load-error');
const grid = $<HTMLElement>('images-grid');

const SECTION_LABELS: Record<BoardOption['section'], string> = {
  recent: 'section_recent',
  project: 'section_projects',
  shared: 'section_shared',
  search: 'section_search',
};

let pageUrl: string | undefined;
let pageTitle: string | undefined;
let saving = false;
let noteEdited = false;
let selected: BoardRef | null = null;
let serverUrl = '';
/** The person chose the board: a refreshed server default must not replace it. */
let boardPicked = false;
/** Why the board list could not be read from the server. */
let boardsError: unknown;
let boardsRun = 0;
let boardsLoading = false;
let starting: BoardOption[] = [];
let found: BoardOption[] = [];
const expanded = new Map<string, BoardOption[]>();
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let searchRun = 0;
let mode: 'page' | 'images' = 'page';
let tabId: number | undefined;
let images: PageImageOption[] | null = null;
const picked = new Set<string>();

function columnTitle(item: ColumnRef): string {
  return item.title || t('column_untitled');
}

/** "Last used" beside the label, or the notice that the column is gone under the list. */
function updateColumnNotes() {
  const last = !!column.value && column.value === columns.last?.id;
  $('column-last').hidden = !last;
  const gone = $('column-gone');
  gone.hidden = !columns.gone;
  gone.textContent = columns.gone ? t('column_gone', columnTitle(columns.gone)) : '';
  if (columns.gone) column.setAttribute('aria-describedby', 'column-gone');
  else if (last) column.setAttribute('aria-describedby', 'column-last');
  else column.removeAttribute('aria-describedby');
}

/** False when another board was chosen meanwhile: `columns` then describes that one. */
async function loadColumns(boardId: string, keep?: ColumnRef): Promise<boolean> {
  if (!(await columns.select(boardId, keep))) return false;
  if (columns.gone) void forgetColumn(boardId, columns.gone.id).catch(console.warn);
  return true;
}

/** Boards or columns that could not be read: a save now could land in the wrong column. */
function loadError(): unknown {
  return boardsError ?? columns.error;
}

function updateSelection() {
  const count = picked.size;
  const ready = mode === 'page' ? !!pageUrl : count > 0;
  save.disabled = saving || columns.loading || !!loadError() || !selected || !ready;
  if (mode === 'page' && !pageUrl) {
    save.title = t('page_not_web');
    save.setAttribute('aria-describedby', 'page-url');
  } else {
    save.removeAttribute('title');
    save.removeAttribute('aria-describedby');
  }
  save.textContent = mode === 'page' ? t('action_save_page') : plural('action_save_images', count);
  $('selected-board').textContent = selected ? selected.title : t('board_none_selected');
}

function openOptions() {
  void chrome.runtime.openOptionsPage();
  window.close();
}

interface Action {
  label: string;
  run: () => void;
}

function fillMessage(box: HTMLElement, text: string, action?: Action) {
  const message = document.createElement('span');
  message.textContent = text;
  box.replaceChildren(message);
  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'link';
    button.textContent = action.label;
    button.addEventListener('click', action.run);
    box.append(button);
  }
}

function showResult(tone: 'ok' | 'error', text: string, action?: Action, warning?: string) {
  result.dataset.tone = tone;
  fillMessage(result, text, action);
  if (warning) {
    const line = document.createElement('p');
    line.className = 'result__warning';
    line.textContent = warning;
    result.append(line);
  }
  result.hidden = false;
}

function reconnectAction(kind: ErrorKind | undefined) {
  return kind === 'unauthorized' || kind === 'not_connected'
    ? { label: t('action_reconnect'), run: openOptions }
    : undefined;
}

function openBoardAction(url: string) {
  return {
    label: t('toast_open_board'),
    run: () => {
      void chrome.tabs.create({ url });
      window.close();
    },
  };
}

/** What helps after a failed save. Never a retry when the card may already be on the board. */
function saveAction(kind: ErrorKind | undefined, board: BoardRef) {
  if (kind === 'clip_unconfirmed') {
    const url = webUrl(boardUrl(serverUrl, board));
    return url ? openBoardAction(url) : undefined;
  }
  // On another board chosen meanwhile, a retry would save there.
  if (kind === 'offline' && selected?.id === board.id)
    return {
      label: t('action_retry'),
      run: () => (loadError() ? void reload() : form.requestSubmit()),
    };
  return reconnectAction(kind);
}

/** Shows or clears the banner of loadError(). */
function syncLoadError() {
  const err = loadError();
  if (err)
    fillMessage(
      loadBanner,
      errorText(err),
      reconnectAction(serializeError(err).kind) ?? {
        label: t('action_retry'),
        run: () => void reload(),
      },
    );
  loadBanner.hidden = !err;
  updateSelection();
}

function showError(err: unknown) {
  // The banner already says that the server does not answer.
  if (!loadError()) showResult('error', errorText(err), reconnectAction(serializeError(err).kind));
}

function matches(board: BoardOption, query: string): boolean {
  if (!query) return true;
  const q = query.toLocaleLowerCase();
  return (
    board.title.toLocaleLowerCase().includes(q) ||
    (board.projectName?.toLocaleLowerCase().includes(q) ?? false)
  );
}

/** Starting boards with the expanded sub-boards under their parent, then search results. */
function visibleBoards(): BoardOption[] {
  const query = search.value.trim();
  const seen = new Set<string>();
  const out: BoardOption[] = [];
  const add = (b: BoardOption) => {
    // Recent boards may come back as projects: keep both rows, but only one per section.
    const key = `${b.section}:${b.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(b);
  };
  for (const b of starting) {
    if (matches(b, query)) add(b);
    for (const child of expanded.get(b.id) ?? []) if (matches(child, query)) add(child);
  }
  const listed = new Set(out.map((b) => b.id));
  for (const b of found) if (!listed.has(b.id)) add(b);
  return out;
}

function renderBoards() {
  const active = document.activeElement;
  const focused =
    active instanceof HTMLElement && list.contains(active)
      ? {
          key: active.dataset.boardKey,
          id: active.dataset.boardId,
          role: active.classList.contains('board__toggle') ? 'toggle' : 'pick',
        }
      : null;

  if (boardsLoading) list.setAttribute('aria-busy', 'true');
  else list.removeAttribute('aria-busy');

  const boards = visibleBoards();
  list.replaceChildren();
  let section: BoardOption['section'] | null = null;
  for (const board of boards) {
    if (board.depth === 0 && board.section !== section) {
      section = board.section;
      const header = document.createElement('li');
      header.className = 'ink-label board-section';
      header.setAttribute('role', 'presentation');
      header.textContent = t(SECTION_LABELS[section]);
      list.append(header);
    }
    const item = document.createElement('li');
    item.className = selected?.id === board.id ? 'board is-selected' : 'board';
    item.style.setProperty('--depth', String(board.depth));

    const key = `${board.section}:${board.id}`;
    const pick = document.createElement('button');
    pick.type = 'button';
    pick.className = 'board__pick';
    pick.dataset.boardKey = key;
    pick.dataset.boardId = board.id;
    pick.setAttribute('aria-pressed', String(selected?.id === board.id));
    const title = document.createElement('span');
    title.className = 'board__title';
    title.textContent = board.title;
    pick.append(title);
    if (board.projectName && board.projectName !== board.title && board.depth === 0) {
      const project = document.createElement('span');
      project.className = 'board__project';
      project.textContent = board.projectName;
      pick.append(project);
    }
    pick.addEventListener('click', () => {
      selected = board;
      boardPicked = true;
      result.hidden = true;
      void loadColumns(board.id);
      renderBoards();
    });
    item.append(pick);

    if (board.expandable) {
      const open = expanded.has(board.id);
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'board__toggle';
      toggle.dataset.boardKey = key;
      toggle.dataset.boardId = board.id;
      toggle.textContent = open ? '−' : '+';
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', t(open ? 'action_collapse' : 'action_expand'));
      toggle.addEventListener('click', () => void toggleBoard(board));
      item.append(toggle);
    }
    list.append(item);
  }
  // The banner says the server does not answer: "no boards" would be wrong.
  list.hidden = boards.length === 0 && !boardsLoading && !!boardsError;
  if (boards.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'board-empty ink-muted';
    empty.textContent = boardsLoading
      ? t('boards_loading')
      : t(search.value.trim() ? 'boards_none_found' : 'boards_none');
    list.append(empty);
  }
  if (focused) {
    const selector = focused.role === 'toggle' ? '.board__toggle' : '.board__pick';
    const buttons = [...list.querySelectorAll<HTMLButtonElement>(selector)];
    const target =
      (focused.key ? buttons.find((el) => el.dataset.boardKey === focused.key) : undefined) ??
      (focused.id ? buttons.find((el) => el.dataset.boardId === focused.id) : undefined);
    target?.focus();
  }
}

async function toggleBoard(board: BoardOption) {
  if (expanded.has(board.id)) expanded.delete(board.id);
  else {
    try {
      expanded.set(board.id, (await send('boards', { parent: board })).items);
    } catch (err) {
      showError(err);
      return;
    }
  }
  renderBoards();
}

search.addEventListener('input', () => {
  clearTimeout(searchTimer);
  const run = ++searchRun;
  const query = search.value.trim();
  if (query.length < 2) {
    found = [];
    renderBoards();
    return;
  }
  renderBoards();
  searchTimer = setTimeout(async () => {
    try {
      const { items } = await send('boards', { query });
      if (run !== searchRun) return;
      found = items;
      renderBoards();
    } catch (err) {
      if (run !== searchRun) return;
      showError(err);
    }
  }, 250);
});

function setMode(next: typeof mode) {
  mode = next;
  document.body.dataset.mode = next;
  $('page').hidden = next !== 'page';
  $('note-field').hidden = next !== 'page';
  $('images').hidden = next !== 'images';
  result.hidden = true;
  updateSelection();
}

function renderImages() {
  const list = images ?? [];
  $('mode-images').textContent = images
    ? t('mode_images_count', String(list.length))
    : t('mode_images');
  $('images-count').textContent = plural('images_selected', picked.size);
  $('images-empty').hidden = !images || list.length > 0;
  grid.hidden = list.length === 0;
  for (const id of ['images-all', 'images-none'])
    $<HTMLButtonElement>(id).disabled = list.length === 0;
  grid.replaceChildren(
    ...list.map((image) => {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'tile';
      tile.setAttribute('aria-pressed', String(picked.has(image.url)));
      tile.setAttribute('aria-label', imageLabel(image, t('images_untitled')));
      const thumb = document.createElement('img');
      thumb.alt = '';
      thumb.loading = 'lazy';
      // A picture that will not load stays a neutral tile, still selectable.
      thumb.addEventListener('error', () => tile.classList.add('is-broken'), { once: true });
      thumb.src = image.thumbUrl;
      const check = document.createElement('span');
      check.className = 'tile__check';
      check.setAttribute('aria-hidden', 'true');
      tile.append(thumb, check);
      if (image.width) {
        const size = document.createElement('span');
        size.className = 'tile__size';
        size.setAttribute('aria-hidden', 'true');
        size.textContent = `${image.width}×${image.height}`;
        tile.append(size);
      }
      const item = document.createElement('li');
      item.append(tile);
      tile.addEventListener('click', () => {
        if (picked.has(image.url)) picked.delete(image.url);
        else picked.add(image.url);
        tile.setAttribute('aria-pressed', String(picked.has(image.url)));
        $('images-count').textContent = plural('images_selected', picked.size);
        updateSelection();
      });
      return item;
    }),
  );
  updateSelection();
}

/**
 * The server refuses a clip whose column was deleted meanwhile: read the columns again before
 * blaming the content. `gone` and `error` (columns not read) are already explained by the popup;
 * `superseded` means another board was chosen, whose columns say nothing about this clip.
 */
async function columnRefused(
  board: BoardRef,
  sent: ColumnRef | undefined,
  errors: SerializedError[],
): Promise<'gone' | 'error' | 'kept' | 'superseded'> {
  if (!sent || !errors.some(isRefusal)) return 'kept';
  if (selected?.id !== board.id) return 'superseded';
  if (!(await loadColumns(board.id, sent)) || selected?.id !== board.id) return 'superseded';
  if (columns.error) return 'error';
  if (columns.gone?.id !== sent.id) return 'kept';
  $('column-gone').scrollIntoView({ block: 'center' });
  return 'gone';
}

/** A refusal by the server; without a status the content could not be read in the browser. */
function isRefusal(error: SerializedError): boolean {
  return error.kind === 'bad_request' && error.status === 400;
}

/** The service worker has just remembered it: the popup shows it as the last used. */
function columnSaved(board: BoardRef, sent: ColumnRef | undefined) {
  if (selected?.id !== board.id) return;
  columns.last = sent ?? null;
  columns.gone = null;
  updateColumnNotes();
}

async function showSavedImages(outcome: SavedImages, total: number, sent: ColumnRef | undefined) {
  const summary = imagesSummary(outcome, total);
  if (summary.saved) columnSaved(outcome.board, sent);
  let { failed } = outcome;
  const refused = await columnRefused(
    outcome.board,
    sent,
    failed.map((f) => f.error),
  );
  if (refused === 'gone') {
    // The notice under the column explains these; they stay selected.
    failed = failed.filter((f) => !isRefusal(f.error));
    summary.problem = imagesSummary({ ...outcome, failed }, total).problem;
  }
  for (const url of summary.deselect) picked.delete(url);
  renderImages();
  if (!summary.saved) {
    const doubtful = failed.find((f) => f.error.kind === 'clip_unconfirmed');
    if (summary.problem && (refused !== 'error' || doubtful))
      showResult(
        'error',
        summary.problem,
        saveAction((doubtful ?? failed[0])?.error.kind, outcome.board),
      );
    return;
  }
  if (outcome.failed.length === 0) tags.value = '';
  showResult('ok', summary.saved, openBoardAction(outcome.boardUrl), summary.problem);
}

async function saveImages() {
  if (!selected || tabId === undefined || picked.size === 0) return;
  const srcUrls = (images ?? []).filter((i) => picked.has(i.url)).map((i) => i.url);
  const sent = columns.items.find((c) => c.id === column.value);
  const outcome = await send('save-images', {
    board: selected,
    tabId,
    sourceUrl: pageUrl,
    srcUrls,
    columnId: sent?.id,
    columnTitle: sent?.title,
    tags: parseTags(tags.value),
  });
  await showSavedImages(outcome, srcUrls.length, sent);
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (save.disabled || !selected) return;
  const board = selected;
  if (mode === 'images') {
    saving = true;
    updateSelection();
    result.hidden = true;
    try {
      await saveImages();
    } catch (err) {
      showResult('error', errorText(err), saveAction(serializeError(err).kind, board));
    } finally {
      endSave();
    }
    return;
  }
  if (!pageUrl) return;
  const sent = columns.items.find((c) => c.id === column.value);
  saving = true;
  noteEdited = true; // A selection read late must not refill the note after this save.
  updateSelection();
  result.hidden = true;
  try {
    const saved = await send('save-page', {
      board,
      url: pageUrl,
      title: pageTitle,
      columnId: sent?.id,
      columnTitle: sent?.title,
      note: note.value.trim() || undefined,
      tags: parseTags(tags.value),
    });
    note.value = '';
    tags.value = '';
    columnSaved(board, sent);
    showResult('ok', t('toast_saved', boardLabel(saved.board)), openBoardAction(saved.boardUrl));
  } catch (err) {
    const error = serializeError(err);
    const refused = await columnRefused(board, sent, [error]);
    // The failure is told even after a change of board: silence would read as a saved page.
    if (refused === 'kept' || refused === 'superseded')
      showResult('error', errorText(err), saveAction(error.kind, board));
  } finally {
    endSave();
  }
});

function endSave() {
  saving = false;
  updateSelection();
  if (focusLost()) save.focus();
}

/** The button pressed was disabled (Save) or went away with its message (Retry). */
function focusLost(): boolean {
  const active = document.activeElement;
  return (
    active === document.body ||
    [result, loadBanner].some((box) => box.hidden && box.contains(active))
  );
}

column.addEventListener('change', () => {
  columns.last = null;
  columns.gone = null;
  updateColumnNotes();
});

note.addEventListener('input', () => {
  noteEdited = true;
});
for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="mode"]'))
  radio.addEventListener('change', () => setMode(radio.value === 'images' ? 'images' : 'page'));
$('images-all').addEventListener('click', () => {
  for (const image of images ?? []) picked.add(image.url);
  renderImages();
});
$('images-none').addEventListener('click', () => {
  picked.clear();
  renderImages();
});
$('open-options').addEventListener('click', openOptions);
$('connect').addEventListener('click', openOptions);

async function loadBoards() {
  const run = ++boardsRun; // A late answer must not undo a newer Retry.
  boardsLoading = true;
  boardsError = undefined;
  renderBoards();
  try {
    const { items, cached } = await send('boards', {});
    if (run !== boardsRun) return;
    starting = items;
    if (cached) boardsError = new ClipperError('offline');
    // Show the cached destination immediately, then adopt the refreshed server default.
    const fresh = await send('status', {});
    if (run !== boardsRun) return;
    if (!boardPicked) {
      const before = selected;
      selected = fresh.lastBoard;
      // The same board keeps the column the person may have chosen meanwhile.
      if (!selected) {
        if (before) columns.reset();
      } else if (selected.id !== before?.id) void loadColumns(selected.id);
    }
  } catch (err) {
    if (run !== boardsRun) return;
    boardsError = err;
  }
  boardsLoading = false;
  renderBoards();
  syncLoadError();
}

/** Retry after loadError(): the boards and the columns of the chosen one. */
async function reload() {
  result.hidden = true;
  await Promise.all([loadBoards(), selected ? loadColumns(selected.id) : undefined]);
  if (!focusLost()) return;
  if (loadError()) loadBanner.querySelector('button')?.focus();
  else (column.disabled ? search : column).focus();
}

async function start() {
  const [status, [tab]] = await Promise.all([
    send('status', {}),
    chrome.tabs.query({ active: true, currentWindow: true }),
  ]);
  if (!status.connected) {
    $('disconnected').hidden = false;
    $('disconnected-text').textContent = t(
      status.revoked ? 'error_unauthorized' : 'error_not_connected',
    );
    return;
  }
  serverUrl = status.serverUrl ?? '';
  form.hidden = false;
  save.hidden = false;
  $('modes').hidden = false;
  if (document.activeElement === document.body || document.activeElement === null) {
    search.focus();
  }
  renderImages();

  pageUrl = webUrl(tab?.url);
  pageTitle = tab?.title;
  $('page-title').textContent = tab?.title || tab?.url || '';
  $('page-url').textContent = pageUrl ? new URL(pageUrl).host : t('page_not_web');
  tabId = tab?.id;
  if (tab?.id !== undefined) {
    void readTabSelection(tab.id).then((text) => {
      if (!noteEdited) note.value = text;
    });
    void readTabImages(tab.id).then((found) => {
      images = found;
      renderImages();
    });
  } else {
    images = [];
    renderImages();
  }

  selected = status.lastBoard;
  if (selected) void loadColumns(selected.id);
  updateSelection();
  await loadBoards();
}

void start().catch(showError);
