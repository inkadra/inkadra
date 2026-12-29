// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// In Vite browser builds, tus-js-client resolves to its browser entry (XHR + localStorage).
// @ts-expect-error tus-js-client only ships types for its root entry, not the browser subpath.
vi.mock('tus-js-client', () => import('tus-js-client/lib.esm/browser/index.js'));

type Uploads = typeof import('./uploads.ts');
let cancelUpload: Uploads['cancelUpload'];
let startUpload: Uploads['startUpload'];

interface SentRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  aborted: boolean;
  respond: (status: number, body?: string, headers?: Record<string, string>) => void;
}

/**
 * Minimal XHR double so the real `tus-js-client` runs end to end (request creation, abort,
 * `BaseUpload.terminate`, `DetailedError`, `onShouldRetry` and `localStorage` cleanup) without
 * opening sockets.
 */
class ScriptedXHR {
  static requests: SentRequest[] = [];
  static handler: ((req: SentRequest) => void) | null = null;
  status = 0;
  responseText = '';
  upload = {
    onprogress: null as ((e: { lengthComputable: boolean; loaded: number }) => void) | null,
  };
  onload: (() => void) | null = null;
  onerror: ((err: unknown) => void) | null = null;
  private method = '';
  private url = '';
  private headers: Record<string, string> = {};
  private responseHeaders: Record<string, string> = {};
  private settled = false;
  private record: SentRequest | null = null;

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string) {
    this.headers[name.toLowerCase()] = value;
  }

  getResponseHeader(name: string) {
    return this.responseHeaders[name.toLowerCase()] ?? null;
  }

  send() {
    const req: SentRequest = {
      method: this.method,
      url: this.url,
      headers: { ...this.headers },
      aborted: false,
      respond: (status, body = '', headers = {}) => {
        if (this.settled) return;
        this.settled = true;
        this.status = status;
        this.responseText = body;
        this.responseHeaders = Object.fromEntries(
          Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
        );
        this.onload?.();
      },
    };
    this.record = req;
    ScriptedXHR.requests.push(req);
    ScriptedXHR.handler?.(req);
  }

  abort() {
    this.settled = true;
    if (this.record) this.record.aborted = true;
  }
}

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await vi.advanceTimersByTimeAsync(0);
};

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  localStorage.clear();
  ScriptedXHR.requests = [];
  ScriptedXHR.handler = null;
  vi.stubGlobal('XMLHttpRequest', ScriptedXHR);
  ({ cancelUpload, startUpload } = await import('./uploads.ts'));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('tus upload cancellation races (real tus-js-client)', () => {
  it('keeps the card and finishes when the completing PATCH response is delayed and DELETE returns 400', async () => {
    const onAsset = vi.fn();
    const onComplete = vi.fn();
    const onCancelled = vi.fn();
    ScriptedXHR.handler = (req) => {
      if (req.method === 'POST') {
        req.respond(201, '', {
          Location: '/api/v1/uploads/asset-1',
          'Inkadra-Asset-Id': 'asset-1',
          'Tus-Resumable': '1.0.0',
        });
      }
      // PATCH response is intentionally held (server received all bytes; 204 still in flight).
      if (req.method === 'DELETE') {
        req.respond(400, 'Cannot terminate an already completed upload', {
          'Tus-Resumable': '1.0.0',
        });
      }
    };

    const key = startUpload({
      file: new File(['hello'], 'clip.mp4', { type: 'video/mp4', lastModified: 1_700_000_000_000 }),
      projectId: 'p1',
      boardId: 'b1',
      onAsset,
      onComplete,
      onCancelled,
    });
    await flush();

    expect(onAsset).toHaveBeenCalledExactlyOnceWith('asset-1');
    const patchReq = ScriptedXHR.requests.find((r) => r.method === 'PATCH');
    expect(patchReq).toBeDefined();

    cancelUpload(key);
    await flush();

    expect(patchReq!.aborted).toBe(true);
    expect(ScriptedXHR.requests.filter((r) => r.method === 'DELETE')).toHaveLength(1);
    expect(onCancelled).not.toHaveBeenCalled();
    expect(onComplete).toHaveBeenCalledExactlyOnceWith('asset-1');
    // Stale resume entry is cleared so dropping the same file again starts a fresh upload.
    expect(localStorage.length).toBe(0);
  });

  it('retries DELETE after a transient 423 and removes the card once 204 arrives', async () => {
    const onAsset = vi.fn();
    const onCancelled = vi.fn();
    let deleteAttempts = 0;
    ScriptedXHR.handler = (req) => {
      if (req.method === 'POST') {
        req.respond(201, '', {
          Location: '/api/v1/uploads/asset-2',
          'Inkadra-Asset-Id': 'asset-2',
          'Tus-Resumable': '1.0.0',
        });
      }
      if (req.method === 'DELETE') {
        deleteAttempts += 1;
        if (deleteAttempts === 1) {
          req.respond(423, 'Locked', { 'Tus-Resumable': '1.0.0' });
        } else {
          req.respond(204, '', { 'Tus-Resumable': '1.0.0' });
        }
      }
    };

    const key = startUpload({
      file: new File(['hello'], 'clip2.mp4', {
        type: 'video/mp4',
        lastModified: 1_700_000_000_000,
      }),
      projectId: 'p1',
      boardId: 'b1',
      onAsset,
      onCancelled,
    });
    await flush();
    expect(onAsset).toHaveBeenCalledExactlyOnceWith('asset-2');

    cancelUpload(key);
    await flush();

    expect(deleteAttempts).toBe(2);
    expect(onCancelled).toHaveBeenCalledExactlyOnceWith('asset-2');
    expect(localStorage.length).toBe(0);
  });

  it('sends DELETE and clears stored resume URL when cancelled synchronously inside onAsset', async () => {
    const onCancelled = vi.fn();
    ScriptedXHR.handler = (req) => {
      if (req.method === 'POST') {
        req.respond(201, '', {
          Location: '/api/v1/uploads/asset-3',
          'Inkadra-Asset-Id': 'asset-3',
          'Tus-Resumable': '1.0.0',
        });
      }
      if (req.method === 'DELETE') {
        req.respond(204, '', { 'Tus-Resumable': '1.0.0' });
      }
    };

    let key = '';
    key = startUpload({
      file: new File(['hello'], 'clip3.mp4', {
        type: 'video/mp4',
        lastModified: 1_700_000_000_000,
      }),
      projectId: 'p1',
      boardId: 'b1',
      onAsset: () => cancelUpload(key),
      onCancelled,
    });
    await flush();

    expect(ScriptedXHR.requests.filter((r) => r.method === 'PATCH')).toHaveLength(0);
    expect(ScriptedXHR.requests.filter((r) => r.method === 'DELETE')).toHaveLength(1);
    expect(onCancelled).toHaveBeenCalledExactlyOnceWith('asset-3');
    expect(localStorage.length).toBe(0);
  });
});
