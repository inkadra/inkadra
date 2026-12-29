// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Busy = typeof import('../pwa/busy.ts');
type Uploads = typeof import('./uploads.ts');
let isBusy: Busy['isBusy'];
let whenIdle: Busy['whenIdle'];
let cancelUpload: Uploads['cancelUpload'];
let localPreview: Uploads['localPreview'];
let retryUpload: Uploads['retryUpload'];
let startUpload: Uploads['startUpload'];
let useUploads: Uploads['useUploads'];

function Snapshot() {
  return JSON.stringify(useUploads());
}

async function readUploads(): Promise<Array<Record<string, unknown>>> {
  const { createRoot } = await import('react-dom/client');
  const { act, createElement } = await import('react');
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () => root.render(createElement(Snapshot)));
  const parsed = JSON.parse(host.textContent ?? '[]') as Array<Record<string, unknown>>;
  await act(async () => root.unmount());
  return parsed;
}

/**
 * A scripted double for `tus-js-client`'s Upload: each `start()` runs the next behaviour in
 * `script`, so the tests decide whether the request fails or succeeds.
 */
const { FakeUpload } = vi.hoisted(() => {
  class FakeUpload {
    static all: FakeUpload[] = [];
    static terminated: string[] = [];
    static nextTerminate: (() => Promise<void>) | null = null;
    static terminate = (url: string) => {
      FakeUpload.terminated.push(url);
      const next = FakeUpload.nextTerminate;
      FakeUpload.nextTerminate = null;
      return next ? next() : Promise.resolve();
    };
    // The tus options the upload was created with (onError, onSuccess, …).
    options: Record<string, (...args: unknown[]) => unknown> = {};
    script: Array<() => void> = [];
    starts = 0;
    aborted = false;
    abortWithTerminate: boolean | undefined;
    url: string | null = null;
    abortResult: Promise<void> = Promise.resolve();
    constructor(_file: File, options: Record<string, (...args: unknown[]) => unknown>) {
      this.options = options;
      FakeUpload.all.push(this);
    }
    findPreviousUploads = () => Promise.resolve([]);
    resumeFromPreviousUpload = () => {};
    start = () => {
      this.starts += 1;
      const step = this.script.shift();
      step?.();
    };
    abort = (shouldTerminate?: boolean) => {
      this.aborted = true;
      this.abortWithTerminate = shouldTerminate;
      return this.abortResult;
    };
  }
  return { FakeUpload };
});

vi.mock('tus-js-client', () => ({ Upload: FakeUpload }));
const server = vi.hoisted(() => ({ asset: {} as Record<string, unknown> }));
vi.mock('../lib/api.ts', async (original) => ({
  ...(await original<typeof import('../lib/api.ts')>()),
  api: { get: async () => ({ ...server.asset }) },
}));

// A fixed date, like a file picked twice from disk: `lastModified` is part of the fingerprint
// and Node's File takes it from the real clock, which fake timers do not stop.
const pdf = (name: string) =>
  new File(['x'], name, { type: 'application/pdf', lastModified: 1_700_000_000_000 });

const start = ({ name, onFailed }: { name: string; onFailed?: () => void }) => {
  const key = startUpload({
    file: pdf(name),
    projectId: 'p1',
    boardId: 'b1',
    onAsset: vi.fn(),
    onFailed,
  });
  const upload = FakeUpload.all.at(-1)!;
  // The request fails once, while the browser still reports a network: tus gives up,
  // the item is failed and can be retried from memory.
  upload.script.push(() => upload.options.onError!());
  return { key, upload };
};

// Fresh modules for each test: the uploads panel and the busy reasons are module state, and an
// upload left running by one test must not hold the guard in the next.
beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  FakeUpload.all = [];
  FakeUpload.terminated = [];
  FakeUpload.nextTerminate = null;
  ({ isBusy, whenIdle } = await import('../pwa/busy.ts'));
  ({ cancelUpload, localPreview, retryUpload, startUpload, useUploads } = await import(
    './uploads.ts'
  ));
});
afterEach(() => vi.useRealTimers());

/** Lets the tus client act on a mocked response (its callbacks run in a microtask). */
const flush = () => vi.advanceTimersByTimeAsync(0);

describe('the reload guard and tus uploads', () => {
  it('resumes an interrupted upload only in the project and board it was dropped into', async () => {
    const file = pdf('take.pdf');
    const keys: unknown[] = [];
    for (const [projectId, boardId] of [
      ['p1', 'b1'],
      ['p2', 'b1'],
      ['p1', 'b2'],
    ] as const) {
      cancelUpload(startUpload({ file, projectId, boardId, onAsset: vi.fn() }));
      keys.push(await FakeUpload.all.at(-1)!.options.fingerprint!());
    }
    expect(new Set(keys).size).toBe(3);
  });

  it.each([
    ['poster.psd', 'image/vnd.adobe.photoshop'],
    ['sample.NEF', 'image/x-nikon-nef'],
  ])('leaves %s previews to the worker even with an image MIME', (filename, mime) => {
    const preview = vi.spyOn(URL, 'createObjectURL');
    const key = startUpload({
      file: new File(['unsupported image bytes'], filename, { type: mime }),
      projectId: 'p1',
      boardId: 'b1',
      onAsset: vi.fn(),
    });
    expect(preview).not.toHaveBeenCalled();
    cancelUpload(key);
    preview.mockRestore();
  });

  it('holds it for a failed upload that can still be retried, and releases it on cancel', async () => {
    const onFailed = vi.fn();
    const { key, upload } = start({ name: 'failed.pdf', onFailed });
    await flush();
    expect(upload.starts).toBe(1);
    expect(onFailed).toHaveBeenCalledTimes(1);

    // The file is still in memory and "Retry" can use it: a reload for a new version would
    // lose it, so the update must wait for this upload like for a running one.
    expect(isBusy()).toBe(true);
    const release = vi.fn();
    whenIdle(release);
    expect(release).not.toHaveBeenCalled();

    // Explicit removal makes the upload non-retryable: the guard is released.
    cancelUpload(key);
    expect(upload.aborted).toBe(true);
    expect(isBusy()).toBe(false);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('releases it when the retry of a failed upload succeeds', async () => {
    const { key, upload } = start({ name: 'retry.pdf' });
    await flush();
    expect(isBusy()).toBe(true);

    upload.script.push(() => upload.options.onSuccess!());
    retryUpload(key);
    await flush();
    expect(upload.starts).toBe(2);
    expect(isBusy()).toBe(false);

    const release = vi.fn();
    whenIdle(release);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('keeps holding it when the same file is added again to resume a failed upload', async () => {
    const { key, upload } = start({ name: 'again.pdf' });
    await flush();
    expect(isBusy()).toBe(true);

    // Dropping the same file again resumes the failed upload instead of starting another.
    const again = startUpload({
      file: pdf('again.pdf'),
      projectId: 'p1',
      boardId: 'b1',
      onAsset: vi.fn(),
    });
    expect(again).toBe(key);
    expect(FakeUpload.all.at(-1)).toBe(upload);
    expect(upload.starts).toBe(2);
    expect(isBusy()).toBe(true);

    cancelUpload(key);
    expect(isBusy()).toBe(false);
  });

  it('tells whoever asks again for a file on its way how it ends', async () => {
    const onComplete = vi.fn();
    const file = new File(['x'], 'same.png', { type: 'image/png' });
    const key = startUpload({ file, projectId: 'p', boardId: 'b', onAsset: vi.fn() });
    expect(startUpload({ file, projectId: 'p', boardId: 'b', onAsset: vi.fn(), onComplete })).toBe(
      key,
    );
    await vi.advanceTimersByTimeAsync(0);
    const upload = FakeUpload.all.at(-1)!;
    upload.options.onAfterResponse!({} as never, { getHeader: () => 'asset-1' } as never);
    upload.options.onSuccess!({} as never);
    expect(onComplete).toHaveBeenCalledWith('asset-1');
  });

  it('keeps holding it while an upload is still running, and releases it on cancel', async () => {
    const key = startUpload({
      file: pdf('running.pdf'),
      projectId: 'p1',
      boardId: 'b1',
      onAsset: vi.fn(),
    });
    const upload = FakeUpload.all.at(-1)!;
    await flush();
    expect(upload.starts).toBe(1);
    expect(isBusy()).toBe(true);

    const release = vi.fn();
    whenIdle(release);
    expect(release).not.toHaveBeenCalled();

    cancelUpload(key);
    expect(upload.aborted).toBe(true);
    expect(isBusy()).toBe(false);
    expect(release).toHaveBeenCalledTimes(1);
  });
});

it.each([
  ['releases the preview of a finished upload that no card showed', false],
  ['keeps the preview of a finished upload a card shows', true],
])('%s', async (_name, shown) => {
  const created = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview');
  const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const file = new File(['x'], 'shot.png', { type: 'image/png' });
  startUpload({ file, projectId: 'p', boardId: 'b', onAsset: vi.fn() });
  await flush();
  const upload = FakeUpload.all.at(-1)!;
  upload.options.onAfterResponse!({} as never, { getHeader: () => 'asset-1' } as never);
  if (shown) expect(localPreview('asset-1')).toBe('blob:preview');
  upload.options.onSuccess!({} as never);
  // The finished upload leaves the panel after a few seconds.
  await vi.advanceTimersByTimeAsync(5000);
  expect(localPreview('asset-1')).toBe(shown ? 'blob:preview' : null);
  expect(revoked).toHaveBeenCalledTimes(shown ? 0 : 1);
  created.mockRestore();
  revoked.mockRestore();
});

it('releases a preview a card showed once the server has pictures of the file', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview');
  const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const asset = { id: 'asset-1', kind: 'image', mime: 'image/png', url: '/file', variants: [] };
  server.asset = { ...asset, status: 'processing' };
  const file = new File(['x'], 'shot.png', { type: 'image/png' });
  startUpload({ file, projectId: 'p', boardId: 'b', onAsset: vi.fn() });
  await flush();
  const upload = FakeUpload.all.at(-1)!;
  upload.options.onAfterResponse!({} as never, { getHeader: () => 'asset-1' } as never);
  expect(localPreview('asset-1')).toBe('blob:preview');
  upload.options.onSuccess!({} as never);
  // No card is mounted, as after a delete that can still be undone: the preview waits.
  await vi.advanceTimersByTimeAsync(20_000);
  server.asset = { ...asset, status: 'ready' };
  await vi.advanceTimersByTimeAsync(1000);
  expect(localPreview('asset-1')).toBe('blob:preview');
  expect(revoked).not.toHaveBeenCalled();
  server.asset = { ...asset, status: 'ready', variants: [{ width: 480, url: '/480' }] };
  await vi.advanceTimersByTimeAsync(5000);
  expect(revoked).toHaveBeenCalledExactlyOnceWith('blob:preview');
  expect(localPreview('asset-1')).toBeNull();
  vi.restoreAllMocks();
});

it.each([
  ['failed', { status: 'failed' }],
  ['ready without pictures', { status: 'ready' }],
])('keeps the preview and stops asking about a file that is %s', async (_, settled) => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview');
  const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const removed = vi.spyOn(document, 'removeEventListener');
  const asset = { id: 'asset-1', kind: 'image', mime: 'image/png', url: '/file', variants: [] };
  server.asset = { ...asset, ...settled };
  const file = new File(['x'], 'shot.png', { type: 'image/png' });
  startUpload({ file, projectId: 'p', boardId: 'b', onAsset: vi.fn() });
  await flush();
  const upload = FakeUpload.all.at(-1)!;
  upload.options.onAfterResponse!({} as never, { getHeader: () => 'asset-1' } as never);
  expect(localPreview('asset-1')).toBe('blob:preview');
  upload.options.onSuccess!({} as never);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(revoked).not.toHaveBeenCalled();
  expect(localPreview('asset-1')).toBe('blob:preview');
  // Nobody listens for it any more.
  expect(removed).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
  vi.restoreAllMocks();
});

it('forgets the preview of a cancelled upload a card had shown', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview');
  const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const file = new File(['x'], 'shot.png', { type: 'image/png' });
  const key = startUpload({ file, projectId: 'p', boardId: 'b', onAsset: vi.fn() });
  await flush();
  const upload = FakeUpload.all.at(-1)!;
  upload.options.onAfterResponse!({} as never, { getHeader: () => 'asset-1' } as never);
  expect(localPreview('asset-1')).toBe('blob:preview');
  cancelUpload(key);
  await vi.advanceTimersByTimeAsync(2000);
  expect(revoked).toHaveBeenCalledWith('blob:preview');
  // Released, so no card gets it any more.
  expect(localPreview('asset-1')).toBeNull();
  vi.restoreAllMocks();
});

it('rejects requests and ignores late responses after cancellation', async () => {
  const onAsset = vi.fn();
  const key = startUpload({
    file: pdf('cancel-race.pdf'),
    projectId: 'p1',
    boardId: 'b1',
    onAsset,
  });
  await flush();
  const upload = FakeUpload.all.at(-1)!;
  cancelUpload(key);
  expect(() => upload.options.onBeforeRequest!({ getMethod: () => 'PATCH' })).toThrow();
  expect(() => upload.options.onBeforeRequest!({ getMethod: () => 'DELETE' })).not.toThrow();
  upload.options.onAfterResponse!(null, { getHeader: () => 'late-asset' });
  upload.options.onError!();
  expect(onAsset).not.toHaveBeenCalled();
  expect(isBusy()).toBe(false);
});

it('tells the caller which asset a cancelled upload had, once', async () => {
  const onCancelled = vi.fn();
  const key = startUpload({
    file: pdf('cancel-card.pdf'),
    projectId: 'p1',
    boardId: 'b1',
    onAsset: vi.fn(),
    onCancelled,
  });
  await flush();
  const upload = FakeUpload.all.at(-1)!;
  upload.url = '/api/v1/uploads/asset-1';
  upload.options.onAfterResponse!(null, { getHeader: () => 'asset-1' });
  cancelUpload(key);
  cancelUpload(key);
  await flush();
  expect(onCancelled).toHaveBeenCalledTimes(1);
  expect(onCancelled).toHaveBeenCalledWith('asset-1');
});

it('keeps the card and finishes when cancel loses the race to completion (DELETE 400)', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:raced');
  const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const onCancelled = vi.fn();
  const onComplete = vi.fn();
  const followerComplete = vi.fn();
  const file = new File(['hello'], 'raced.png', { type: 'image/png' });
  const key = startUpload({
    file,
    projectId: 'p1',
    boardId: 'b1',
    onAsset: vi.fn(),
    onComplete,
    onCancelled,
  });
  startUpload({
    file,
    projectId: 'p1',
    boardId: 'b1',
    onAsset: vi.fn(),
    onComplete: followerComplete,
  });
  await flush();
  const upload = FakeUpload.all.at(-1)!;
  upload.url = '/api/v1/uploads/asset-raced';
  const removeUpload = vi.fn(() => Promise.resolve());
  upload.options.urlStorage = { removeUpload } as never;
  upload.findPreviousUploads = () =>
    Promise.resolve([{ uploadUrl: '/api/v1/uploads/asset-raced', urlStorageKey: 'k1' }] as never);
  upload.options.onAfterResponse!(null, { getHeader: () => 'asset-raced' });
  expect(localPreview('asset-raced')).toBe('blob:raced');

  let rejectDelete!: (err: unknown) => void;
  upload.abortResult = new Promise<void>((_, reject) => {
    rejectDelete = reject;
  });
  cancelUpload(key);
  // While DELETE is in flight, the card has not been removed yet.
  expect(onCancelled).not.toHaveBeenCalled();

  rejectDelete({
    originalResponse: {
      getStatus: () => 400,
      getBody: () => 'Cannot terminate an already completed upload',
    },
  });
  await flush();

  expect(onCancelled).not.toHaveBeenCalled();
  expect(onComplete).toHaveBeenCalledExactlyOnceWith('asset-raced');
  expect(followerComplete).toHaveBeenCalledExactlyOnceWith('asset-raced');
  expect(removeUpload).toHaveBeenCalledExactlyOnceWith('k1');
  expect((await readUploads()).find((i) => i.key === key)).toMatchObject({
    state: 'done',
    sent: file.size,
  });
  // Preview is kept past the cancel dismiss window because the upload completed.
  await vi.advanceTimersByTimeAsync(2000);
  expect(revoked).not.toHaveBeenCalled();
  expect(localPreview('asset-raced')).toBe('blob:raced');
  vi.restoreAllMocks();
});

it('retries transient DELETE failures after cancel without marking the item reconnecting', async () => {
  const key = startUpload({
    file: pdf('retry-delete.pdf'),
    projectId: 'p1',
    boardId: 'b1',
    onAsset: vi.fn(),
  });
  await flush();
  const upload = FakeUpload.all.at(-1)!;
  upload.url = '/api/v1/uploads/asset-del';
  upload.options.onAfterResponse!(null, { getHeader: () => 'asset-del' });
  cancelUpload(key);

  const req = (method: string) => ({ getMethod: () => method });
  const res = (status: number) => ({ getStatus: () => status });
  const shouldRetry = upload.options.onShouldRetry!;

  // PATCH must never retry once cancelled.
  expect(shouldRetry({ originalRequest: req('PATCH'), originalResponse: res(503) })).toBe(false);
  // DELETE retries transient errors (423, 500, 503, network) up to its cap, never 400.
  expect(shouldRetry({ originalRequest: req('DELETE'), originalResponse: res(400) })).toBe(false);
  expect(shouldRetry({ originalRequest: req('DELETE'), originalResponse: res(423) })).toBe(true);
  expect(shouldRetry({ originalRequest: req('DELETE'), originalResponse: res(500) })).toBe(true);
  expect(shouldRetry({ originalRequest: req('DELETE'), originalResponse: res(503) })).toBe(true);
  expect(shouldRetry({ originalRequest: req('DELETE'), originalResponse: null })).toBe(true);
  // Capped so cancel does not stall for minutes if the server stays down.
  expect(shouldRetry({ originalRequest: req('DELETE'), originalResponse: res(503) })).toBe(false);
  expect((await readUploads()).find((i) => i.key === key)?.reconnecting).toBe(false);
});

it('still sends DELETE when cancelled inside onAsset before tus sets upload.url', async () => {
  const onCancelled = vi.fn();
  let key = '';
  key = startUpload({
    file: pdf('sync-cancel.pdf'),
    projectId: 'p1',
    boardId: 'b1',
    onAsset: () => cancelUpload(key),
    onCancelled,
  });
  await flush();
  const upload = FakeUpload.all.at(-1)!;
  // upload.url is still null when onAfterResponse runs on POST 201.
  upload.options.onAfterResponse!(
    { getMethod: () => 'POST' },
    { getHeader: (h: string) => (h === 'Inkadra-Asset-Id' ? 'asset-sync' : null) },
  );
  await flush();
  expect(FakeUpload.terminated).toEqual(['/api/v1/uploads/asset-sync']);
  expect(onCancelled).toHaveBeenCalledExactlyOnceWith('asset-sync');
});

it('sends DELETE when POST 201 arrives after cancelUpload already ran', async () => {
  const key = startUpload({
    file: pdf('late-post.pdf'),
    projectId: 'p1',
    boardId: 'b1',
    onAsset: vi.fn(),
  });
  await flush();
  const upload = FakeUpload.all.at(-1)!;
  cancelUpload(key);
  upload.options.onAfterResponse!(
    { getMethod: () => 'POST' },
    {
      getStatus: () => 201,
      getHeader: (h: string) =>
        h === 'Inkadra-Asset-Id'
          ? 'asset-late'
          : h === 'Location'
            ? '/api/v1/uploads/asset-late'
            : null,
    },
  );
  await flush();
  expect(FakeUpload.terminated).toEqual(['/api/v1/uploads/asset-late']);
});

it('says there is no asset when an upload is cancelled before the server made one', async () => {
  const onCancelled = vi.fn();
  const key = startUpload({
    file: pdf('cancel-early.pdf'),
    projectId: 'p1',
    boardId: 'b1',
    onAsset: vi.fn(),
    onCancelled,
  });
  await flush();
  cancelUpload(key);
  expect(onCancelled).toHaveBeenCalledWith(null);
});

it('reports speed and remaining time from progress samples', async () => {
  const now = vi.spyOn(performance, 'now').mockReturnValue(0);
  const key = startUpload({
    file: new File(['1234567890'], 'speed.bin'),
    projectId: 'p1',
    boardId: 'b1',
    onAsset: vi.fn(),
  });
  await flush();
  const upload = FakeUpload.all.at(-1)!;
  now.mockReturnValue(1000);
  upload.options.onProgress!(5);
  // The external-store snapshot is also the one consumed by the progress panel.
  const { createRoot } = await import('react-dom/client');
  const { act, createElement } = await import('react');
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () => root.render(createElement(Snapshot)));
  const html = host.innerHTML;
  expect(html).toContain('"bytesPerSecond":5');
  expect(html).toContain('"remainingSeconds":1');
  cancelUpload(key);
  await act(async () => root.unmount());
  now.mockRestore();
});
