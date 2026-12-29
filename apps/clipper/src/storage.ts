// SPDX-License-Identifier: MPL-2.0
import { CLIP_BOARD_HISTORY_LIMIT } from '@inkadra/shared/constants';
import { atLeast } from '@inkadra/shared/permissions';
import { InkadraApi } from './api.ts';
import { ClipperError } from './errors.ts';

/** The server the clipper is connected to, kept in chrome.storage.local (never synced). */
export interface Connection {
  serverUrl: string;
  /** Null once the server answered 401: the address stays so reconnecting is one click. */
  token: string | null;
  tokenId: string | null;
  user: { name: string; email: string };
  /** Instance.limits.uploadMaxBytes at connect time; 0 means no limit. */
  uploadMaxBytes: number;
}

export interface BoardRef {
  id: string;
  projectId: string;
  title: string;
  projectName: string | null;
}

/** Keeps only the fields worth storing, whatever object the board came from. */
export function toBoardRef(board: BoardRef): BoardRef {
  return {
    id: board.id,
    projectId: board.projectId,
    title: board.title,
    projectName: board.projectName,
  };
}

/** The name to confirm a save with: two boards can share a title. */
export function boardLabel(board: BoardRef): string {
  return board.projectName && board.projectName !== board.title
    ? `${board.title} · ${board.projectName}`
    : board.title;
}

export interface ColumnRef {
  id: string;
  title: string;
}

interface Stored {
  connection?: Connection;
  lastBoard?: BoardRef;
  recentBoards?: BoardRef[];
  /** By board id. `savedAt` orders them: Chrome does not keep the order of an object's keys. */
  lastColumns?: Record<string, ColumnRef & { savedAt: number }>;
}

let cacheRevision = 0;

async function read<K extends keyof Stored>(key: K): Promise<Stored[K]> {
  const items = (await chrome.storage.local.get(key)) as Stored;
  return items[key];
}

export async function getConnection(): Promise<Connection | null> {
  return (await read('connection')) ?? null;
}

export async function setConnection(connection: Connection): Promise<void> {
  cacheRevision++;
  await chrome.storage.local.set({ connection });
}

/** Forgets the server and the boards picked on it. */
export async function clearConnection(): Promise<void> {
  cacheRevision++;
  await chrome.storage.local.remove(['connection', 'lastBoard', 'recentBoards', 'lastColumns']);
}

export async function markRevoked(): Promise<void> {
  const connection = await getConnection();
  if (connection?.token) await setConnection({ ...connection, token: null, tokenId: null });
}

export async function getLastBoard(): Promise<BoardRef | null> {
  return (await getRecentBoards())[0] ?? null;
}

export async function getRecentBoards(): Promise<BoardRef[]> {
  return (await read('recentBoards')) ?? [];
}

/** The board becomes the default for the menus and the shortcut, and moves to the top. */
export async function rememberBoard(board: BoardRef): Promise<void> {
  board = toBoardRef(board);
  cacheRevision++;
  const recent = await getRecentBoards();
  const recentBoards = [board, ...recent.filter((b) => b.id !== board.id)].slice(
    0,
    CLIP_BOARD_HISTORY_LIMIT,
  );
  await chrome.storage.local.set({ recentBoards });
}

/** The column of the last save made from the popup on this board. */
export async function getLastColumn(boardId: string): Promise<ColumnRef | null> {
  const all = (await read('lastColumns')) ?? {};
  return Object.hasOwn(all, boardId) ? (all[boardId] ?? null) : null;
}

/** An entry without a valid time (damaged storage) counts as the oldest. */
function savedAt(entry: unknown): number {
  const time = (entry as { savedAt?: unknown } | null)?.savedAt;
  return typeof time === 'number' && Number.isFinite(time) ? time : 0;
}

/** After a confirmed save from the popup; null (Unsorted) forgets the board's column. */
export async function rememberColumn(boardId: string, column: ColumnRef | null): Promise<void> {
  const all = (await read('lastColumns')) ?? {};
  if (!column && !Object.hasOwn(all, boardId)) return;
  const kept = Object.entries(all)
    .filter(([id]) => id !== boardId)
    .sort(([, a], [, b]) => savedAt(b) - savedAt(a))
    .slice(0, column ? CLIP_BOARD_HISTORY_LIMIT - 1 : CLIP_BOARD_HISTORY_LIMIT);
  const lastColumns = Object.fromEntries(kept);
  if (column) lastColumns[boardId] = { id: column.id, title: column.title, savedAt: Date.now() };
  await chrome.storage.local.set({ lastColumns });
}

/** Forgets a column that is no longer on the board, unless another was remembered meanwhile. */
export async function forgetColumn(boardId: string, columnId: string): Promise<void> {
  if ((await getLastColumn(boardId))?.id === columnId) await rememberColumn(boardId, null);
}

/** Refresh only on user events: no timers that depend on a persistent MV3 worker. */
export async function refreshClipBoards(): Promise<BoardRef[]> {
  const connection = await getConnection();
  if (!connection?.token) return getRecentBoards();
  const revision = cacheRevision;
  try {
    const api = new InkadraApi({ baseUrl: connection.serverUrl, token: connection.token });
    const items = await api.clipBoards();
    const current = await getConnection();
    if (
      revision !== cacheRevision ||
      current?.token !== connection.token ||
      current.serverUrl !== connection.serverUrl
    )
      return getRecentBoards();
    // A board the user can no longer edit must not stay the default destination.
    const recentBoards = items.filter((b) => atLeast(b.myRole, 'editor')).map(toBoardRef);
    await chrome.storage.local.set({ recentBoards });
    await chrome.storage.local.remove('lastBoard');
    return recentBoards;
  } catch (err) {
    const current = await getConnection();
    if (
      err instanceof ClipperError &&
      err.kind === 'unauthorized' &&
      current?.token === connection.token &&
      current.serverUrl === connection.serverUrl
    )
      await markRevoked();
    // Offline and older servers keep the browser cache. An empty successful list replaces it.
    return getRecentBoards();
  }
}

export async function forgetBoard(boardId: string): Promise<void> {
  cacheRevision++;
  const recent = await getRecentBoards();
  await chrome.storage.local.set({ recentBoards: recent.filter((b) => b.id !== boardId) });
  await chrome.storage.local.remove('lastBoard');
  await rememberColumn(boardId, null);
  const connection = await getConnection();
  if (!connection?.token) return;
  const api = new InkadraApi({ baseUrl: connection.serverUrl, token: connection.token });
  try {
    await api.forgetClipBoard(boardId);
  } catch (err) {
    // Older servers have no history endpoint; keep their existing local-only behaviour.
    if (err instanceof ClipperError && [404, 405, 501].includes(err.status ?? 0)) return;
    throw err;
  }
}
