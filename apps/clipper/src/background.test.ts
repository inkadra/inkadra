// SPDX-License-Identifier: MPL-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Reply } from './messages.ts';

const extensionId = 'abcdefghijklmnopabcdefghijklmnop';
const board = { id: 'b', projectId: 'p', title: 'Board', projectName: null };
const result = { boardId: board.id, elementId: 'e', assetId: null };
const response = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const event = () => ({ addListener: vi.fn() });
let chromeMock: ReturnType<typeof mockChrome>;
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
const menuIds = new Set<string>();
let duplicateIds = 0;

function mockChrome() {
  return {
    runtime: {
      id: extensionId,
      onInstalled: event(),
      onStartup: event(),
      openOptionsPage: vi.fn(async () => {}),
      OnInstalledReason: { INSTALL: 'install' },
      onMessage: event(),
      getPlatformInfo: vi.fn(async () => ({ os: 'linux', arch: 'x86-64' })),
    },
    contextMenus: {
      onClicked: event(),
      removeAll: vi.fn(async () => {
        await Promise.resolve();
        menuIds.clear();
      }),
      create: vi.fn(({ id }: { id: string }, done: () => void) => {
        duplicateIds += menuIds.has(id) ? 1 : 0;
        menuIds.add(id);
        setTimeout(done, 1);
      }),
    },
    commands: { onCommand: event() },
    storage: {
      local: {
        onChanged: event(),
        setAccessLevel: vi.fn(),
        set: vi.fn(async () => {}),
        remove: vi.fn(async () => {}),
        get: vi.fn(async (key: string) => ({
          [key]:
            key === 'connection'
              ? {
                  serverUrl: 'https://ink.example',
                  token: 'test-token',
                  uploadMaxBytes: 1024,
                }
              : key === 'recentBoards'
                ? [board]
                : [],
        })),
      },
    },
    scripting: { executeScript: vi.fn(async () => []) },
    i18n: { getMessage: vi.fn((key: string) => key) },
  };
}

beforeEach(async () => {
  menuIds.clear();
  duplicateIds = 0;
  vi.useFakeTimers();
  vi.resetModules();
  chromeMock = mockChrome();
  fetchMock = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
    // Like the server, name the board the card went to.
    const body = init?.body;
    const boardId =
      body instanceof FormData ? body.get('boardId') : body && JSON.parse(String(body)).boardId;
    return response(201, { ...result, boardId: boardId ?? result.boardId });
  });
  vi.stubGlobal('chrome', chromeMock);
  vi.stubGlobal('fetch', fetchMock);
  await import('./background.ts');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function send(message: unknown): Promise<Reply<unknown>> {
  const listener = chromeMock.runtime.onMessage.addListener.mock.calls[0]![0];
  return new Promise((resolve) =>
    listener(
      message,
      { id: extensionId, url: `chrome-extension://${extensionId}/popup.html` },
      resolve,
    ),
  );
}
const flush = () => vi.advanceTimersByTimeAsync(0);

describe('background clip entry points', () => {
  it('shows cached status immediately and lists cached destinations offline', async () => {
    expect(await send({ type: 'status' })).toMatchObject({ ok: true, data: { lastBoard: board } });
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockRejectedValue(new TypeError('offline'));
    expect(await send({ type: 'boards' })).toMatchObject({
      ok: true,
      data: { items: [{ ...board, section: 'recent' }], cached: true },
    });
  });

  it('routes the column request and popup title/column to the API', async () => {
    fetchMock.mockResolvedValueOnce(response(200, { items: [{ id: 'col', title: '' }] }));
    expect(await send({ type: 'columns', boardId: 'b' })).toEqual({
      ok: true,
      data: [{ id: 'col', title: '' }],
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://ink.example/api/v1/boards/b/columns');
    await send({
      type: 'save-page',
      board,
      url: 'https://a.example',
      title: 'Tab title',
      columnId: 'col',
    });
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toMatchObject({
      title: 'Tab title',
      columnId: 'col',
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('says whether the board list comes from the server, for every kind of request', async () => {
    fetchMock.mockImplementation(async () => response(200, { items: [] }));
    for (const request of [{}, { query: 'mood' }, { parent: board }])
      expect(await send({ type: 'boards', ...request })).toEqual({
        ok: true,
        data: { items: [], cached: false },
      });
  });

  it('remembers the column of a confirmed popup save, and Unsorted forgets it', async () => {
    const written = () =>
      chromeMock.storage.local.set.mock.calls
        .map(([items]: unknown[]) => items as { lastColumns?: object })
        .filter((items) => items.lastColumns);
    const page = { type: 'save-page', board, url: 'https://a.example' };
    await send({ ...page, columnId: 'col', columnTitle: 'References' });
    expect(written()).toEqual([
      { lastColumns: { b: { id: 'col', title: 'References', savedAt: Date.now() } } },
    ]);
    const read = chromeMock.storage.local.get.getMockImplementation()!;
    chromeMock.storage.local.get.mockImplementation((async (key: string) =>
      key === 'lastColumns' ? written().at(-1) : read(key)) as never);
    await send(page);
    expect(written().at(-1)).toEqual({ lastColumns: {} });

    const images = { type: 'save-images', board, tabId: 7, columnId: 'img', columnTitle: 'Set' };
    await send({ ...images, srcUrls: ['blob:https://a.example/x'] });
    expect(written()).toHaveLength(2); // Nothing was saved, nothing is remembered.
    await send({ ...images, srcUrls: ['https://a.example/1.jpg'] });
    expect(written().at(-1)).toMatchObject({ lastColumns: { b: { id: 'img', title: 'Set' } } });

    fetchMock.mockImplementation(async () => response(500, {}));
    await send({ ...page, columnId: 'other' });
    expect(written()).toHaveLength(3);
  });

  it('leaves the remembered column alone when saving from a menu or the shortcut', async () => {
    const tab = { id: 1, url: 'https://a.example', title: 'Tab title' };
    chromeMock.commands.onCommand.addListener.mock.calls[0]![0]('save-page', tab);
    await flush();
    chromeMock.contextMenus.onClicked.addListener.mock.calls[0]![0](
      { menuItemId: 'save-to-page:b' },
      tab,
    );
    await flush();
    expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST')).toHaveLength(2);
    expect(JSON.stringify(chromeMock.storage.local.set.mock.calls)).not.toContain('lastColumns');
  });

  it.each(['shortcut', 'page-menu'])('includes the tab title via %s', async (entry) => {
    const tab = { id: 1, url: 'https://a.example', title: 'Tab title' };
    if (entry === 'shortcut')
      chromeMock.commands.onCommand.addListener.mock.calls[0]![0]('save-page', tab);
    else
      chromeMock.contextMenus.onClicked.addListener.mock.calls[0]![0](
        { menuItemId: 'save-page' },
        tab,
      );
    await flush();
    expect(
      JSON.parse(String(fetchMock.mock.calls.find((c) => c[1]?.method === 'POST')?.[1]?.body)),
    ).toMatchObject({
      title: 'Tab title',
    });
  });

  it('keeps a confirmed save a success when the browser cannot store the recent board', async () => {
    chromeMock.storage.local.set.mockRejectedValue(new Error('Quota exceeded'));
    expect(await send({ type: 'save-page', board, url: 'https://a.example' })).toMatchObject({
      ok: true,
      data: { elementId: 'e' },
    });
  });

  it('does not label a different link with the source tab title', async () => {
    chromeMock.contextMenus.onClicked.addListener.mock.calls[0]![0](
      { menuItemId: 'save-link', linkUrl: 'https://other.example', pageUrl: 'https://a.example' },
      { id: 1, url: 'https://a.example', title: 'Source title' },
    );
    await flush();
    expect(
      JSON.parse(String(fetchMock.mock.calls.find((c) => c[1]?.method === 'POST')?.[1]?.body)),
    ).not.toHaveProperty('title');
  });

  it.each([413, 429, 500])(
    'returns %i once with structured details and the instance limit',
    async (status) => {
      fetchMock.mockResolvedValue(
        response(status, { error: { code: 'internal', details: { reason: 'outcome_unknown' } } }),
      );
      // Only a 500 uses outcome_unknown in the server contract.
      if (status !== 500) fetchMock.mockResolvedValue(response(status, { error: {} }));
      const reply = await send({ type: 'save-page', board, url: 'https://a.example' });
      expect(reply).toMatchObject({
        ok: false,
        error: {
          kind: status === 413 ? 'too_large' : status === 429 ? 'rate_limited' : 'clip_unconfirmed',
          ...(status === 413 ? { uploadMaxBytes: 1024 } : {}),
          ...(status === 500 ? { reason: 'outcome_unknown' } : {}),
        },
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each([201, 500])(
    'keeps a menu image upload alive beyond 30s without a popup, then stops (%i)',
    async (status) => {
      let finish!: (response: Response) => void;
      fetchMock
        .mockResolvedValueOnce(response(200, { items: [{ ...board, myRole: 'editor' }] }))
        .mockResolvedValueOnce(new Response(new Blob(['image'], { type: 'image/png' })))
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        );
      chromeMock.contextMenus.onClicked.addListener.mock.calls[0]![0](
        { menuItemId: 'save-image', srcUrl: 'https://a.example/a.png' },
        { id: 1 },
      );
      await flush();
      await vi.waitFor(() =>
        expect(fetchMock.mock.calls.find((c) => c[1]?.method === 'POST')?.[1]?.body).toBeInstanceOf(
          FormData,
        ),
      );
      await vi.advanceTimersByTimeAsync(65_000);
      expect(chromeMock.runtime.getPlatformInfo).toHaveBeenCalledTimes(3);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      finish(response(status, status === 201 ? result : { error: { code: 'internal' } }));
      await flush();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(chromeMock.runtime.getPlatformInfo).toHaveBeenCalledTimes(3);
      expect(vi.getTimerCount()).toBe(0);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    },
  );

  it('keeps concurrent saves alive independently and cleans up network failures', async () => {
    let finish!: (response: Response) => void;
    let fail!: (error: Error) => void;
    fetchMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            fail = reject;
          }),
      );
    const one = send({ type: 'save-page', board, url: 'https://one.example' });
    const two = send({ type: 'save-page', board, url: 'https://two.example' });
    await flush();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(chromeMock.runtime.getPlatformInfo).toHaveBeenCalledTimes(2);
    finish(response(201, result));
    await one;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(chromeMock.runtime.getPlatformInfo).toHaveBeenCalledTimes(3);
    fail(new TypeError('Network failure'));
    expect(await two).toMatchObject({ ok: false });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('save-to menus', () => {
  const other = { id: 'o', projectId: 'p', title: 'Other', projectName: null };
  const click = (info: object) =>
    chromeMock.contextMenus.onClicked.addListener.mock.calls[0]![0](info, { id: 1 });
  const storageChange = (changes: object) =>
    chromeMock.storage.local.onChanged.addListener.mock.calls[0]![0](changes);
  const stored = (connection: unknown, recentBoards: unknown) =>
    chromeMock.storage.local.get.mockImplementation((async (key: string) => ({
      [key]: key === 'connection' ? connection : key === 'recentBoards' ? recentBoards : undefined,
    })) as never);
  const connection = { serverUrl: 'https://ink.example', token: 'test-token', uploadMaxBytes: 0 };
  const clipBody = () =>
    JSON.parse(String(fetchMock.mock.calls.find((c) => c[1]?.method === 'POST')?.[1]?.body));

  it('rebuilds on install, startup and storage changes, without overlapping', async () => {
    chromeMock.runtime.onInstalled.addListener.mock.calls[0]![0]({ reason: 'update' });
    chromeMock.runtime.onStartup.addListener.mock.calls[0]![0]();
    await vi.advanceTimersByTimeAsync(10);
    expect(menuIds).toContain('save-to-page:b');
    expect(menuIds).not.toContain('save-page');
    stored(connection, [other]);
    for (let i = 0; i < 3; i++) storageChange({ recentBoards: {} });
    await vi.advanceTimersByTimeAsync(10);
    expect(duplicateIds).toBe(0);
    expect(menuIds).toContain('save-to-page:o');
    expect(menuIds).not.toContain('save-to-page:b');
  });

  it.each([
    ['disconnected', undefined, [other]],
    ['revoked', { ...connection, token: null }, [other]],
    ['connected without recent boards', connection, []],
  ])('keeps only the one-click item when %s', async (_state, current, recent) => {
    stored(current, recent);
    storageChange({ connection: {} });
    await vi.advanceTimersByTimeAsync(10);
    expect(menuIds).toContain('save-page');
    expect([...menuIds].filter((id) => id.startsWith('save-to-'))).toEqual([]);
  });

  it('lists first the board the shortcut saves to', async () => {
    stored(connection, [other, board]);
    storageChange({ recentBoards: {} });
    await vi.advanceTimersByTimeAsync(10);
    const created = chromeMock.contextMenus.create.mock.calls.map(([item]) => item.id);
    expect(created.find((id) => id.startsWith('save-to-page:'))).toBe('save-to-page:o');
    fetchMock.mockResolvedValueOnce(
      response(200, {
        items: [
          { ...other, myRole: 'editor' },
          { ...board, myRole: 'editor' },
        ],
      }),
    );
    chromeMock.commands.onCommand.addListener.mock.calls[0]![0]('save-page', {
      id: 1,
      url: 'https://a.example',
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(clipBody()).toMatchObject({ boardId: 'o' });
  });

  it('ignores storage changes that do not affect the menus', async () => {
    storageChange({ lastBoard: {} });
    await vi.advanceTimersByTimeAsync(10);
    expect(chromeMock.contextMenus.removeAll).not.toHaveBeenCalled();
  });

  it('saves to the chosen board, not the last one', async () => {
    stored(connection, [board, other]);
    click({
      menuItemId: 'save-to-selection:o',
      selectionText: 'quote',
      pageUrl: 'https://a.example',
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(clipBody()).toMatchObject({ boardId: 'o', text: 'quote' });
    expect(chromeMock.scripting.executeScript.mock.calls.at(-1)).toMatchObject([
      { args: [{ tone: 'ok', text: 'toast_saved' }] },
    ]);
  });

  it('forgets a chosen board that no longer exists and reports it', async () => {
    stored(connection, [board, other]);
    fetchMock.mockImplementation(async () => response(404, { error: {} }));
    click({ menuItemId: 'save-to-link:o', linkUrl: 'https://l.example' });
    await vi.advanceTimersByTimeAsync(10);
    expect(chromeMock.storage.local.set).toHaveBeenCalledWith({ recentBoards: [board] });
    expect(chromeMock.scripting.executeScript.mock.calls.at(-1)).toMatchObject([
      { args: [{ tone: 'error', text: 'error_not_found' }] },
    ]);
  });

  it('refreshes the list and keeps the choice honest when the role was lowered', async () => {
    stored(connection, [other, board]);
    fetchMock.mockImplementation(async (_url, init) =>
      init?.method === 'POST'
        ? response(403, { error: {} })
        : response(200, { items: [{ ...board, myRole: 'editor' }] }),
    );
    click({ menuItemId: 'save-to-link:o', linkUrl: 'https://l.example' });
    await vi.advanceTimersByTimeAsync(10);
    expect(chromeMock.storage.local.set).toHaveBeenCalledWith(
      expect.objectContaining({ recentBoards: [board] }),
    );
    expect(chromeMock.scripting.executeScript.mock.calls.at(-1)).toMatchObject([
      { args: [{ tone: 'error', text: 'error_forbidden' }] },
    ]);
  });

  it.each([
    ['disconnected', undefined],
    ['revoked', { ...connection, token: null }],
  ])('opens the settings on a click when %s, without saving', async (_state, current) => {
    stored(current, [other]);
    click({ menuItemId: 'save-to-link:o', linkUrl: 'https://l.example' });
    await vi.advanceTimersByTimeAsync(10);
    expect(chromeMock.runtime.openOptionsPage).toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports a chosen board that left the recent list, without saving', async () => {
    stored(connection, [board]);
    click({ menuItemId: 'save-to-link:gone', linkUrl: 'https://l.example' });
    await vi.advanceTimersByTimeAsync(10);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(chromeMock.scripting.executeScript.mock.calls.at(-1)).toMatchObject([
      { args: [{ tone: 'error', text: 'error_not_found' }] },
    ]);
  });
});

describe('save-images', () => {
  const posts = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST');
  const request = (srcUrls: string[]) => ({
    type: 'save-images',
    board,
    tabId: 7,
    sourceUrl: 'https://site.example/project',
    srcUrls,
    tags: ['ref'],
  });

  it('saves each picture as its own card and reports the ones that could not be read', async () => {
    const reply = await send(
      request(['https://a.example/1.jpg', 'blob:https://a.example/x', 'https://a.example/2.jpg']),
    );
    expect(reply).toMatchObject({
      ok: true,
      data: {
        saved: ['https://a.example/1.jpg', 'https://a.example/2.jpg'],
        failed: [{ srcUrl: 'blob:https://a.example/x', error: { kind: 'bad_request' } }],
        boardUrl: 'https://ink.example/p/p/b/b',
      },
    });
    // Read in the tab first, like a right-click save.
    expect(chromeMock.scripting.executeScript.mock.calls[0]).toMatchObject([
      { target: { tabId: 7, frameIds: [0] }, args: ['https://a.example/1.jpg', 1024] },
    ]);
    expect(posts().map((c) => JSON.parse(String(c[1]?.body)))).toEqual([
      expect.objectContaining({ url: 'https://a.example/1.jpg', tags: ['ref'] }),
      expect.objectContaining({ url: 'https://a.example/2.jpg', tags: ['ref'] }),
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops at a failure that would repeat for every picture', async () => {
    fetchMock.mockImplementation(async (_url, init) =>
      init?.method === 'POST' ? response(401, { error: {} }) : response(404, {}),
    );
    const reply = await send(request(['https://a.example/1.jpg', 'https://a.example/2.jpg']));
    expect(reply).toMatchObject({
      ok: true,
      data: {
        saved: [],
        failed: [
          { srcUrl: 'https://a.example/1.jpg', error: { kind: 'unauthorized' } },
          { srcUrl: 'https://a.example/2.jpg', error: { kind: 'unauthorized' } },
        ],
      },
    });
    expect(posts()).toHaveLength(1);
  });

  it.each([
    ['a lost answer', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a server error', async () => response(502, {})],
  ])('stops after %s, and tells that picture from the ones never sent', async (_case, answer) => {
    let sent = 0;
    fetchMock.mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST') return response(404, {});
      sent += 1;
      return sent === 1 ? response(201, result) : answer();
    });
    const urls = [1, 2, 3, 4].map((n) => `https://a.example/${n}.jpg`);
    expect(await send(request(urls))).toMatchObject({
      ok: true,
      data: {
        saved: [urls[0]],
        failed: [
          { srcUrl: urls[1], error: { kind: 'clip_unconfirmed' } },
          { srcUrl: urls[2], error: { kind: 'server' } },
          { srcUrl: urls[3], error: { kind: 'server' } },
        ],
      },
    });
    expect(posts()).toHaveLength(2);
  });
});

describe('directImageFetcher', () => {
  it('rejects early on oversized Content-Length without reading the body', async () => {
    const { directImageFetcher } = await import('./background.ts');
    const cancel = vi.fn(async () => {});
    const blob = vi.fn(async () => new Blob(['should-not-run'], { type: 'image/png' }));
    fetchMock.mockResolvedValueOnce({
      ok: true,
      headers: new Headers({ 'content-length': '2048', 'content-type': 'image/png' }),
      body: { cancel },
      blob,
    } as unknown as Response);
    await expect(directImageFetcher(1024)('https://cdn.example/huge.png')).rejects.toMatchObject({
      kind: 'too_large',
    });
    expect(blob).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts the underlying fetch after 60s and clears its timer on success', async () => {
    const { directImageFetcher } = await import('./background.ts');
    let seenSignal: AbortSignal | undefined;
    fetchMock.mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          seenSignal = init?.signal ?? undefined;
          seenSignal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        }),
    );
    const pending = directImageFetcher(1024)('https://cdn.example/slow.png');
    const settled = pending.catch((err) => err);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seenSignal?.aborted).toBe(true);
    expect(await settled).toBeInstanceOf(DOMException);
    expect(vi.getTimerCount()).toBe(0);

    // Normal completion leaves no pending timeout timer behind.
    fetchMock.mockResolvedValueOnce(
      new Response(new Blob(['ok'], { type: 'image/png' }), {
        headers: { 'content-length': '2', 'content-type': 'image/png' },
      }),
    );
    const img = await directImageFetcher(1024)('https://cdn.example/ok.png');
    expect(img).toBeInstanceOf(Blob);
    expect(vi.getTimerCount()).toBe(0);
  });
});
