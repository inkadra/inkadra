import { isRawImageType, StorageFull } from '@inkadra/shared';
import { API_PREFIX } from '@inkadra/shared/constants';
import { useSyncExternalStore } from 'react';
import { Upload } from 'tus-js-client';
import { setBusy, setUnsaved } from '../pwa/busy.ts';
import { whenPictured } from './assets.ts';
import { isDesignFile } from './file-kinds.ts';

export interface UploadItem {
  key: string;
  name: string;
  size: number;
  sent: number;
  bytesPerSecond: number;
  remainingSeconds: number | null;
  /**
   * `offline`: paused while the browser has no network, resumes by itself when it is back.
   * `full`: refused for lack of space (decision 0081), never retried.
   */
  state: 'uploading' | 'offline' | 'done' | 'failed' | 'cancelled' | 'full';
  /** Why a `full` upload was refused. */
  refused?: StorageFull;
  /** Files added together (one drop, one picker) share it: a refusal is told once for all. */
  batch: number;
  /** A request failed and tus is retrying it, while the browser still reports a network. */
  reconnecting: boolean;
  /** Same file, same project: adding it again resumes this upload instead of starting another. */
  fingerprint: string;
  assetId: string | null;
  /** Object URL of the local file, shown by image cards until the server has a preview. */
  preview: string | null;
}

/** Chunks stay below the 100 MB request limit of Cloudflare and similar proxies. */
const CHUNK = 50 * 1024 * 1024;

let items: UploadItem[] = [];
/** Uploads that can still go on: running, paused offline or failed (for "Riprova"). */
const uploads = new Map<string, Upload>();
const listeners = new Set<() => void>();
let seq = 0;
let batch = 0;
let batchOpen = false;
/** Files started and finished in each batch: finished rows leave the panel before the rest. */
const batchCounts = new Map<number, { total: number; done: number }>();

export function batchCount(id: number) {
  return batchCounts.get(id) ?? { total: 0, done: 0 };
}

/** The refusal of a 413 for lack of space, or null for any other failure. */
export function storageRefusal(err: unknown): StorageFull | null {
  const res = (
    err as { originalResponse?: { getStatus(): number; getBody(): string } | null } | null
  )?.originalResponse;
  if (res?.getStatus() !== 413) return null;
  try {
    const parsed = StorageFull.safeParse(JSON.parse(res.getBody()));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const BUSY = 'uploads';

function changed() {
  // A reload for a new version waits for uploads that can still run (running, paused offline,
  // failed and retryable): their File is in memory only, and reloading would lose it.
  const live = items.some(
    (i) => i.state === 'uploading' || i.state === 'offline' || i.state === 'failed',
  );
  setBusy(BUSY, live);
  // Closing the tab now asks first, for the same reason.
  setUnsaved(BUSY, live);
  for (const l of listeners) l();
}

function emit() {
  items = [...items];
  changed();
}

function patch(key: string, change: Partial<UploadItem>) {
  items = items.map((i) => (i.key === key ? { ...i, ...change } : i));
  changed();
}

export interface StartUpload {
  file: File;
  projectId: string;
  /** The board the file goes on: people with access to some boards only upload there. */
  boardId: string;
  /** Called once, as soon as the server has created the asset (before the bytes arrive). */
  onAsset: (assetId: string) => void;
  /** `refused`: no space left for it (decision 0081); StorageNotice already tells the person. */
  onFailed?: (assetId: string | null, refused?: StorageFull) => void;
  onComplete?: (assetId: string) => void;
  /**
   * The person cancelled: the server drops the asset (null when it had none yet), so whatever
   * `onAsset` put on the board has to go too.
   */
  onCancelled?: (assetId: string | null) => void;
}

/** Those who asked again for a file already on its way: they hear how it ends too. */
const followers = new Map<
  string,
  Array<{ onComplete: StartUpload['onComplete']; onFailed: StartUpload['onFailed'] }>
>();

const cancelHooks = new Map<string, NonNullable<StartUpload['onCancelled']>>();

const online = () => typeof navigator === 'undefined' || navigator.onLine !== false;

if (typeof window !== 'undefined') {
  // Offline: pause, rather than wait on requests that may hang or fail one by one.
  window.addEventListener('offline', () => {
    for (const item of items) {
      if (item.state !== 'uploading') continue;
      void uploads.get(item.key)?.abort();
      patch(item.key, { state: 'offline', reconnecting: false });
    }
  });
  // Back online: every paused upload goes on from where the server stopped.
  window.addEventListener('online', () => {
    for (const item of items) if (item.state === 'offline') retryUpload(item.key);
  });
}

/** The key tus stores an interrupted upload under, to resume it in the same place only. */
export function resumeKey(projectId: string, boardId: string, file: File): string {
  return ['inkadra', projectId, boardId, file.name, file.type, file.size, file.lastModified].join(
    '|',
  );
}

/**
 * Resumable upload over tus; an interrupted upload resumes, also after a reload. Returns the
 * key of the upload in the panel. Adding a file that is already in the panel for the same
 * project resumes that upload (or leaves it running) instead of starting a second one, and
 * calls no `onAsset` again: its card already exists. `onComplete` and `onFailed` still follow it.
 */
export function startUpload({
  file,
  projectId,
  boardId,
  onAsset,
  onFailed,
  onComplete,
  onCancelled,
}: StartUpload): string {
  const fingerprint = [projectId, file.name, file.size, file.lastModified].join('|');
  const existing = items.find(
    (i) => i.fingerprint === fingerprint && i.state !== 'done' && i.state !== 'cancelled',
  );
  if (existing) {
    if (onComplete || onFailed)
      followers.set(existing.key, [
        ...(followers.get(existing.key) ?? []),
        { onComplete, onFailed },
      ]);
    if (existing.state !== 'uploading') retryUpload(existing.key);
    return existing.key;
  }
  seq += 1;
  const key = `u${seq}`;
  // Every upload started in the same task (a drop of 12 files) is one batch.
  if (!batchOpen) {
    batch += 1;
    batchOpen = true;
    queueMicrotask(() => {
      batchOpen = false;
    });
  }
  const isImage =
    file.type.startsWith('image/') && !isDesignFile(file.name) && !isRawImageType(file.type);
  items.push({
    key,
    name: file.name,
    size: file.size,
    sent: 0,
    bytesPerSecond: 0,
    remainingSeconds: null,
    state: 'uploading',
    reconnecting: false,
    fingerprint,
    assetId: null,
    preview: isImage ? URL.createObjectURL(file) : null,
    batch,
  });
  const counts = batchCount(batch);
  batchCounts.set(batch, { ...counts, total: counts.total + 1 });
  const myBatch = batch;
  emit();
  let sampledAt = performance.now();
  let sampledBytes = 0;
  let announced = false;
  const announce = (assetId: string | null) => {
    if (!uploads.has(key) || !assetId || announced) return;
    announced = true;
    patch(key, { assetId });
    onAsset(assetId);
  };
  const upload = new Upload(file, {
    endpoint: `${API_PREFIX}/uploads`,
    chunkSize: CHUNK,
    retryDelays: [0, 1000, 3000, 5000, 10000, 20000, 30000, 60000],
    // Offline, retrying only burns attempts: the upload pauses and resumes on "online".
    onShouldRetry: (err) => {
      if (!uploads.has(key) || !online()) return false;
      const status = err.originalResponse?.getStatus() ?? 0;
      const retry = status < 400 || status >= 500 || status === 409 || status === 423;
      if (retry) patch(key, { reconnecting: true });
      return retry;
    },
    // tus keys the resume entry by file and endpoint only, the same for every project: without
    // the project and board, the same file dropped elsewhere would resume into the first one.
    fingerprint: () => Promise.resolve(resumeKey(projectId, boardId, file)),
    storeFingerprintForResuming: true,
    removeFingerprintOnSuccess: true,
    metadata: {
      projectId,
      boardId,
      filename: file.name,
      filetype: file.type || 'application/octet-stream',
    },
    // tus can finish opening the File after abort() and reset its internal aborted flag.
    // Guard the request boundary as well, so that delayed work cannot restart a cancelled upload.
    onBeforeRequest: (req) => {
      if (!uploads.has(key) && req.getMethod() !== 'DELETE') throw new Error('Upload cancelled');
    },
    onAfterResponse: (_req, res) => announce(res.getHeader('Inkadra-Asset-Id') ?? null),
    onProgress: (sent) => {
      if (!uploads.has(key)) return;
      const now = performance.now();
      const elapsed = (now - sampledAt) / 1000;
      if (elapsed < 0.5 || sent < sampledBytes) {
        if (sent < sampledBytes) {
          sampledAt = now;
          sampledBytes = sent;
        }
        patch(key, { sent, reconnecting: false });
        return;
      }
      const bytesPerSecond = (sent - sampledBytes) / elapsed;
      sampledAt = now;
      sampledBytes = sent;
      patch(key, {
        sent,
        bytesPerSecond,
        remainingSeconds:
          bytesPerSecond > 0 ? Math.ceil((file.size - sent) / bytesPerSecond) : null,
        reconnecting: false,
      });
    },
    onSuccess: () => {
      if (!uploads.has(key)) return;
      patch(key, { state: 'done', sent: file.size, reconnecting: false });
      const counts = batchCount(myBatch);
      batchCounts.set(myBatch, { ...counts, done: counts.done + 1 });
      uploads.delete(key);
      cancelHooks.delete(key);
      const assetId = items.find((i) => i.key === key)?.assetId;
      if (assetId) {
        onComplete?.(assetId);
        for (const follower of followers.get(key) ?? []) follower.onComplete?.(assetId);
      }
      followers.delete(key);
      setTimeout(() => dismiss(key), 4000);
    },
    onError: (err) => {
      if (!uploads.has(key)) return;
      if (!online()) {
        patch(key, { state: 'offline', reconnecting: false });
        return;
      }
      const refused = storageRefusal(err);
      if (refused) {
        // The server keeps nothing of it: a card made for it goes, as on a cancel, and those
        // waiting for it hear it failed.
        const assetId = items.find((i) => i.key === key)?.assetId ?? null;
        const waiting = followers.get(key) ?? [];
        uploads.delete(key);
        followers.delete(key);
        patch(key, { state: 'full', refused, reconnecting: false });
        const hook = cancelHooks.get(key);
        cancelHooks.delete(key);
        if (assetId) hook?.(assetId);
        onFailed?.(assetId, refused);
        for (const follower of waiting) follower.onFailed?.(assetId, refused);
        return;
      }
      patch(key, { state: 'failed', reconnecting: false });
      const assetId = items.find((i) => i.key === key)?.assetId ?? null;
      onFailed?.(assetId);
      for (const follower of followers.get(key) ?? []) follower.onFailed?.(assetId);
    },
  });
  uploads.set(key, upload);
  if (onCancelled) cancelHooks.set(key, onCancelled);
  void upload
    .findPreviousUploads()
    .then((previous) => {
      if (!uploads.has(key)) return;
      const last = previous[0];
      if (last) upload.resumeFromPreviousUpload(last);
      upload.start();
    })
    .catch(() => {
      if (uploads.has(key)) upload.start();
    });
  return key;
}

/** Starts a paused or failed upload again; tus asks the server how much it already has. */
export function retryUpload(key: string) {
  const upload = uploads.get(key);
  if (!upload) return;
  patch(key, { state: 'uploading' });
  upload.start();
}

export function cancelUpload(key: string) {
  const upload = uploads.get(key);
  if (!upload) return;
  uploads.delete(key);
  followers.delete(key);
  void upload.abort(true).catch(() => {});
  patch(key, { state: 'cancelled' });
  const hook = cancelHooks.get(key);
  cancelHooks.delete(key);
  hook?.(items.find((i) => i.key === key)?.assetId ?? null);
  setTimeout(() => dismiss(key), 1500);
}

/** Takes refused uploads out of the panel once their notice is closed. */
export function dismissRefused(batchId: number) {
  for (const item of items) if (item.batch === batchId && item.state === 'full') dismiss(item.key);
}

function dismiss(key: string) {
  const item = items.find((i) => i.key === key);
  const { assetId, preview } = item ?? {};
  if (preview) {
    const release = () => {
      URL.revokeObjectURL(preview);
      if (assetId && previews.get(assetId) === preview) previews.delete(assetId);
    };
    // A card that showed the preview of a finished upload keeps it (`previews`), also through a
    // delete and its undo, until the server has pictures of the file: every card prefers those.
    // Any other preview can no longer be reached once the item is gone.
    // shortcut: a file the server never makes pictures of keeps its preview until the page
    // closes, being all its card has to show; count who shows it if such files become common.
    if (item?.state === 'done' && assetId && previews.get(assetId) === preview)
      whenPictured(assetId, release);
    else release();
  }
  items = items.filter((i) => i.key !== key);
  changed();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useUploads(): UploadItem[] {
  return useSyncExternalStore(
    subscribe,
    () => items,
    () => items,
  );
}

const previews = new Map<string, string>();

/** Local preview of an asset uploaded from this tab, if any. */
export function localPreview(assetId: string): string | null {
  const cached = previews.get(assetId);
  if (cached) return cached;
  const item = items.find((i) => i.assetId === assetId && i.preview);
  if (item?.preview) previews.set(assetId, item.preview);
  return item?.preview ?? null;
}

/** Upload progress of an asset sent from this tab, 0 to 1, or null when not uploading here. */
export function useUploadProgress(assetId: string | undefined): number | null {
  return useSyncExternalStore(subscribe, () => {
    const item = assetId ? items.find((i) => i.assetId === assetId) : undefined;
    if (item?.state !== 'uploading' && item?.state !== 'offline') return null;
    return item.size ? item.sent / item.size : 0;
  });
}
