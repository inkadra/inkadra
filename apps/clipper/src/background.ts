// SPDX-License-Identifier: MPL-2.0
import { InkadraApi } from './api.ts';
import { childBoards, searchBoards, startingBoards } from './boards.ts';
import { boardUrl, type ClipContent, type ImageFetcher, saveClip } from './clip.ts';
import { ClipperError, type ErrorKind, serializeError } from './errors.ts';
import { errorText, t } from './i18n.ts';
import { whileClipping } from './keep-alive.ts';
import { menuItems, parseMenuId } from './menus.ts';
import { createRouter, type Handlers, type SavedClip, type SavedImages } from './messages.ts';
import { largestFor } from './page-images.ts';
import {
  collectImagesInPage,
  type PageToast,
  readImageInPage,
  showToastInPage,
} from './page-scripts.ts';
import {
  type BoardRef,
  boardLabel,
  type Connection,
  forgetBoard,
  getConnection,
  getLastBoard,
  getRecentBoards,
  markRevoked,
  refreshClipBoards,
  rememberBoard,
  rememberColumn,
  toBoardRef,
} from './storage.ts';

// Content scripts the clipper injects into pages must never read the token.
void chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });

async function connected(): Promise<{ api: InkadraApi; connection: Connection }> {
  const connection = await getConnection();
  if (!connection) throw new ClipperError('not_connected');
  if (!connection.token) throw new ClipperError('unauthorized');
  return {
    api: new InkadraApi({ baseUrl: connection.serverUrl, token: connection.token }),
    connection,
  };
}

async function handleFailure(err: unknown, board?: BoardRef): Promise<void> {
  if (!(err instanceof ClipperError)) return;
  if (err.kind === 'unauthorized') await markRevoked();
  // The board was deleted or moved out of reach: stop offering it.
  if (err.kind === 'not_found' && board) await forgetBoard(board.id).catch(() => {});
  // The role was lowered and may come back: only the server's list decides what to offer.
  if (err.kind === 'forbidden') await refreshClipBoards().catch(() => {});
}

const DIRECT_IMAGE_TIMEOUT_MS = 60_000;

/**
 * From the extension itself: data: addresses, CDNs that allow CORS, and the tab's own origin
 * (activeTab). Without cookies, since `Access-Control-Allow-Origin: *` refuses credentials;
 * pictures behind a login are read in the page first.
 */
export function directImageFetcher(maxBytes: number): ImageFetcher {
  return async (srcUrl) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DIRECT_IMAGE_TIMEOUT_MS);
    try {
      const res = await fetch(srcUrl, { credentials: 'omit', signal: controller.signal });
      if (!res.ok) return null;
      const length = Number(res.headers.get('content-length') ?? 0);
      if (maxBytes > 0 && length > maxBytes) {
        await res.body?.cancel().catch(() => {});
        throw new ClipperError('too_large');
      }
      const blob = await res.blob();
      if (maxBytes > 0 && blob.size > maxBytes) throw new ClipperError('too_large');
      return blob.type.startsWith('image/') || srcUrl.startsWith('data:image/') ? blob : null;
    } finally {
      clearTimeout(timer);
    }
  };
}

function pageImageFetcher(tabId: number, frameId: number, maxBytes: number): ImageFetcher {
  return async (srcUrl) => {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      injectImmediately: true, // A page that never finishes loading must not hold the save.
      func: readImageInPage,
      args: [srcUrl, maxBytes],
    });
    const result = injection?.result;
    if (!result) return null;
    if ('tooLarge' in result) throw new ClipperError('too_large');
    if ('failed' in result) return null;
    return (await fetch(result.dataUrl)).blob();
  };
}

async function clipTo(
  board: BoardRef,
  content: ClipContent,
  options: {
    columnId?: string;
    note?: string;
    tags?: string[];
    tabId?: number;
    frameId?: number;
  } = {},
): Promise<SavedClip> {
  return whileClipping(async () => {
    const { api, connection } = await connected();
    const imageFetchers: ImageFetcher[] = [];
    if (content.kind === 'image') {
      if (options.tabId !== undefined)
        imageFetchers.push(
          pageImageFetcher(options.tabId, options.frameId ?? 0, connection.uploadMaxBytes),
        );
      imageFetchers.push(directImageFetcher(connection.uploadMaxBytes));
    }
    try {
      const result = await saveClip(
        { api, imageFetchers, uploadMaxBytes: connection.uploadMaxBytes },
        { boardId: board.id, columnId: options.columnId, note: options.note, tags: options.tags },
        content,
      );
      // The card is on the board: a full browser storage must not turn it into a failure.
      await rememberBoard(board).catch(console.warn);
      return {
        board,
        boardUrl: boardUrl(connection.serverUrl, board),
        elementId: result.elementId,
      };
    } catch (err) {
      await handleFailure(err, board);
      if (err instanceof ClipperError && err.kind === 'too_large')
        throw new ClipperError(err.kind, err.message, {
          ...err,
          uploadMaxBytes: connection.uploadMaxBytes,
        });
      throw err;
    }
  });
}

// Feedback for the menus and the shortcut, which have no window of their own ---------------

async function toast(tab: chrome.tabs.Tab | undefined, message: PageToast): Promise<void> {
  if (tab?.id !== undefined) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        injectImmediately: true,
        func: showToastInPage,
        args: [message],
      });
      return;
    } catch {
      // chrome:// pages, the Web Store and PDFs do not take scripts: use the badge.
    }
  }
  await chrome.action.setBadgeBackgroundColor({
    color: message.tone === 'ok' ? '#46A758' : '#E5484D',
  });
  await chrome.action.setBadgeText({ text: message.tone === 'ok' ? '✓' : '!' });
  setTimeout(() => void chrome.action.setBadgeText({ text: '' }), 4000);
}

/** A right-clicked picture often is a thumbnail: save the largest its element lists. */
async function largestImage(tabId: number, frameId: number, srcUrl: string): Promise<string> {
  try {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      injectImmediately: true,
      func: collectImagesInPage,
    });
    const page = injection?.result;
    return page ? largestFor(page.images, page.baseUrl, srcUrl) : srcUrl;
  } catch {
    return srcUrl; // Pages that refuse scripts: the address Chrome gave.
  }
}

async function clipFromPage(
  content: ClipContent,
  tab: chrome.tabs.Tab | undefined,
  frameId?: number,
  boardId?: string,
): Promise<void> {
  try {
    await connected(); // Without it the empty board list would hide the real problem.
    const board = boardId
      ? (await getRecentBoards()).find((b) => b.id === boardId)
      : (await refreshClipBoards())[0];
    if (!board) throw new ClipperError(boardId ? 'not_found' : 'no_board');
    if (content.kind === 'image' && tab?.id !== undefined)
      content = { ...content, srcUrl: await largestImage(tab.id, frameId ?? 0, content.srcUrl) };
    const saved = await clipTo(board, content, { tabId: tab?.id, frameId });
    await toast(tab, {
      tone: 'ok',
      text: t('toast_saved', boardLabel(saved.board)),
      linkText: t('toast_open_board'),
      linkUrl: saved.boardUrl,
    });
  } catch (err) {
    const { kind } = serializeError(err);
    if (kind === 'not_connected' || kind === 'unauthorized') {
      await chrome.runtime.openOptionsPage();
      return;
    }
    if (kind === 'no_board') {
      // The popup lets the person pick a board; it needs a user gesture on some versions.
      try {
        await chrome.action.openPopup();
        return;
      } catch {
        // Fall through to the toast.
      }
    }
    await toast(tab, { tone: 'error', text: errorText(err) });
  }
}

function pageContent(tab: chrome.tabs.Tab | undefined): ClipContent | null {
  return tab?.url ? { kind: 'link', url: tab.url, title: tab.title } : null;
}

// Wiring ------------------------------------------------------------------------------------

async function rebuildMenus(): Promise<void> {
  const [connection, recent] = await Promise.all([getConnection(), getRecentBoards()]);
  await chrome.contextMenus.removeAll();
  await Promise.all(
    menuItems(connection?.token ? recent : []).map(
      (item) =>
        new Promise<void>((resolve) => {
          chrome.contextMenus.create(item, () => {
            if (chrome.runtime.lastError) console.warn(chrome.runtime.lastError.message);
            resolve();
          });
        }),
    ),
  );
}

let menuRebuild = Promise.resolve();

/** One rebuild at a time: a removeAll overlapping another's creates gives duplicate ids. */
function createMenus(): void {
  menuRebuild = menuRebuild.then(rebuildMenus).catch(console.warn);
}

chrome.runtime.onInstalled.addListener((details) => {
  createMenus();
  if (details.reason === chrome.runtime.OnInstalledReason.INSTALL)
    void chrome.runtime.openOptionsPage();
});

chrome.runtime.onStartup.addListener(createMenus);

// Covers connecting, disconnecting, switching server and every change to the recent boards.
chrome.storage.local.onChanged.addListener((changes) => {
  if ('connection' in changes || 'recentBoards' in changes) createMenus();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const target = parseMenuId(info.menuItemId);
  const sourceUrl = info.frameUrl ?? info.pageUrl ?? tab?.url;
  let content: ClipContent | null = null;
  if (target?.context === 'image' && info.srcUrl)
    content = { kind: 'image', srcUrl: info.srcUrl, sourceUrl };
  else if (target?.context === 'selection' && info.selectionText)
    content = { kind: 'text', text: info.selectionText, sourceUrl };
  else if (target?.context === 'link' && info.linkUrl)
    content = { kind: 'link', url: info.linkUrl, sourceUrl };
  else if (target?.context === 'page') content = pageContent(tab);
  if (content) void clipFromPage(content, tab, info.frameId, target?.boardId);
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'save-page') return;
  const content = pageContent(tab);
  if (content) void clipFromPage(content, tab);
});

/** Failures that are about the connection or the board, not about one picture. */
const STOP_ALL = new Set<ErrorKind>([
  'not_connected',
  'unauthorized',
  'forbidden',
  'not_found',
  'offline',
  'rate_limited',
  'clip_unconfirmed',
]);

/** Not in clipTo: the menus and the shortcut save to Unsorted and must not erase the choice. */
async function rememberPopupColumn(boardId: string, id?: string, title = ''): Promise<void> {
  // The card is on the board: a full browser storage must not turn it into a failure.
  await rememberColumn(boardId, id ? { id, title } : null).catch(console.warn);
}

const handlers: Handlers = {
  async status() {
    const [connection, lastBoard] = await Promise.all([getConnection(), getLastBoard()]);
    return {
      connected: !!connection?.token,
      revoked: !!connection && !connection.token,
      serverUrl: connection?.serverUrl ?? null,
      user: connection?.user ?? null,
      lastBoard,
    };
  },
  async boards({ query, parent }) {
    const { api } = await connected();
    if (parent) return { items: await childBoards(api, parent), cached: false };
    const q = query?.trim();
    if (q) return { items: await searchBoards(api, q), cached: false };
    const recent = await refreshClipBoards();
    try {
      return { items: await startingBoards(api, recent), cached: false };
    } catch (err) {
      if (!(err instanceof ClipperError) || err.kind !== 'offline') throw err;
      return {
        items: recent.map((b) => ({ ...b, section: 'recent', depth: 0, expandable: false })),
        cached: true,
      };
    }
  },
  async columns({ boardId }) {
    const { api } = await connected();
    return api.columns(boardId);
  },
  async 'save-page'({ board, url, title, columnId, columnTitle, note, tags }) {
    const saved = await clipTo(
      toBoardRef(board),
      { kind: 'link', url, title },
      { columnId, note, tags },
    );
    await rememberPopupColumn(board.id, columnId, columnTitle);
    return saved;
  },
  async 'save-images'({ board, tabId, sourceUrl, srcUrls, columnId, columnTitle, tags }) {
    const ref = toBoardRef(board);
    const out: SavedImages = { board: ref, boardUrl: '', saved: [], failed: [] };
    // One at a time: each is a separate upload, kept alive by clipTo like any other save.
    for (const [index, srcUrl] of srcUrls.entries()) {
      try {
        const saved = await clipTo(
          ref,
          { kind: 'image', srcUrl, sourceUrl },
          { columnId, tags, tabId },
        );
        out.board = saved.board;
        out.boardUrl = saved.boardUrl;
        out.saved.push(srcUrl);
      } catch (err) {
        const error = serializeError(err);
        out.failed.push({ srcUrl, error });
        // The rest would fail the same way: report them without asking the server again.
        if (STOP_ALL.has(error.kind)) {
          // Only this picture is in doubt: the rest were never sent and can be tried again.
          const restError =
            error.kind === 'clip_unconfirmed'
              ? serializeError(new ClipperError('server', 'Not sent.'))
              : error;
          for (const rest of srcUrls.slice(index + 1))
            out.failed.push({ srcUrl: rest, error: restError });
          break;
        }
      }
    }
    if (out.saved.length > 0) await rememberPopupColumn(ref.id, columnId, columnTitle);
    return out;
  },
};

chrome.runtime.onMessage.addListener(
  createRouter(handlers, { extensionId: chrome.runtime.id, onError: (err) => handleFailure(err) }),
);
