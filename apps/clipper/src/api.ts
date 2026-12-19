// SPDX-License-Identifier: MPL-2.0
import type {
  ApiError,
  AppToken,
  Board,
  BoardColumn,
  ClipBoards,
  ClipRequest,
  ClipResult,
  ExchangeAppCode,
  Instance,
  Project,
  SearchHit,
} from '@inkadra/shared';
import { API_PREFIX } from '@inkadra/shared/constants';
import { ClipperError, type ErrorKind } from './errors.ts';

export interface ApiOptions {
  /** Server address from parseServerUrl, without a trailing slash. */
  baseUrl: string;
  token?: string;
  fetch?: typeof fetch;
}

/** Fields of a multipart clip, next to the `file` part (see POST /api/v1/clip). */
export interface ClipFileFields {
  boardId: string;
  columnId?: string;
  sourceUrl?: string;
  note?: string;
  /** One `tags` part each. */
  tags?: string[];
}

const STATUS_KINDS: Record<number, ErrorKind> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  413: 'too_large',
  429: 'rate_limited',
};

/** Reads, sign-in and the like: long enough for a slow server, never a wait without an end. */
const REQUEST_TIMEOUT_MS = 15_000;
/** A clip: the server may read the page or the image and wait for the board before it answers. */
const CLIP_TIMEOUT_MS = 120_000;
/** Slowest upload waited for. shortcut: fetch shows no progress, so a slower one is cut off. */
const MIN_UPLOAD_BYTES_PER_MS = 32;

/** Client for the few endpoints the clipper uses. Every failure becomes a ClipperError. */
export class InkadraApi {
  readonly baseUrl: string;
  private readonly token: string | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ApiOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.token = options.token;
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
  }

  instance(): Promise<Instance> {
    return this.request<Instance>('GET', '/instance', { auth: false });
  }

  exchangeCode(body: ExchangeAppCode): Promise<AppToken> {
    return this.request<AppToken>('POST', '/app-authorizations/token', { auth: false, json: body });
  }

  async revokeToken(tokenId: string): Promise<void> {
    await this.request<void>('DELETE', `/me/tokens/${encodeURIComponent(tokenId)}`);
  }

  async clipBoards(): Promise<ClipBoards['items']> {
    const page = await this.request<ClipBoards>('GET', '/me/clip-boards', {
      signal: AbortSignal.timeout(4000),
    });
    return page.items;
  }

  async forgetClipBoard(boardId: string): Promise<void> {
    await this.request<void>('DELETE', `/me/clip-boards/${encodeURIComponent(boardId)}`, {
      signal: AbortSignal.timeout(4000),
    });
  }

  async projects(): Promise<Project[]> {
    const page = await this.request<{ items: Project[] }>('GET', '/projects?limit=200');
    return page.items;
  }

  async projectBoards(projectId: string): Promise<Board[]> {
    const page = await this.request<{ items: Board[] }>(
      'GET',
      `/projects/${encodeURIComponent(projectId)}/boards`,
    );
    return page.items;
  }

  async sharedBoards(): Promise<Board[]> {
    const page = await this.request<{ items: Board[] }>('GET', '/shared-boards');
    return page.items;
  }

  async columns(boardId: string): Promise<BoardColumn[]> {
    try {
      const result = await this.request<{ items: BoardColumn[] }>(
        'GET',
        `/boards/${encodeURIComponent(boardId)}/columns`,
      );
      return result.items;
    } catch (err) {
      // Older servers do not implement this endpoint. Do not hide auth/network errors.
      if (err instanceof ClipperError && [404, 405, 501].includes(err.status ?? 0)) return [];
      throw err;
    }
  }

  async search(q: string, limit = 20): Promise<SearchHit[]> {
    const params = new URLSearchParams({ q, limit: String(limit) });
    const result = await this.request<{ items: SearchHit[] }>('GET', `/search?${params}`);
    return result.items;
  }

  clip(body: ClipRequest): Promise<ClipResult> {
    return this.sendClip(body.boardId, { json: body });
  }

  clipFile(fields: ClipFileFields, file: Blob, filename: string): Promise<ClipResult> {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields))
      for (const item of [value ?? []].flat()) form.append(key, item);
    // The file goes last so a streaming parser has the fields before the bytes.
    form.append('file', file, filename);
    return this.sendClip(fields.boardId, { form }, file.size);
  }

  /**
   * Only the card's own confirmation is a success, and only an answer that refuses the clip is a
   * plain failure. A server error, a lost connection, a timeout or an unreadable answer do not
   * mean the card is missing: retried blindly, it would be saved twice.
   */
  private async sendClip(
    boardId: string,
    options: { json?: ClipRequest; form?: FormData },
    uploadBytes = 0,
  ): Promise<ClipResult> {
    // Without any network the clip cannot have left the browser.
    const noNetwork = navigator.onLine === false;
    try {
      const result = await this.request<ClipResult | null>('POST', '/clip', {
        ...options,
        signal: AbortSignal.timeout(
          CLIP_TIMEOUT_MS + Math.ceil(uploadBytes / MIN_UPLOAD_BYTES_PER_MS),
        ),
      });
      if (!result?.elementId || result.boardId !== boardId)
        throw new ClipperError('invalid_server', 'The answer does not confirm the clip.');
      return result;
    } catch (err) {
      if (
        err instanceof ClipperError &&
        (err.kind === 'server' ||
          err.kind === 'invalid_server' ||
          (err.kind === 'offline' && !noNetwork) ||
          err.reason === 'outcome_unknown' ||
          err.status === 500)
      )
        throw new ClipperError('clip_unconfirmed', err.message, err);
      throw err;
    }
  }

  private async request<T>(
    method: string,
    path: string,
    options: { auth?: boolean; json?: unknown; form?: FormData; signal?: AbortSignal } = {},
  ): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (options.auth !== false) {
      if (!this.token) throw new ClipperError('not_connected');
      headers.Authorization = `Bearer ${this.token}`;
    }
    let body: BodyInit | undefined;
    if (options.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.json);
    } else if (options.form) {
      body = options.form;
    }

    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${API_PREFIX}${path}`, {
        method,
        headers,
        body,
        credentials: 'omit',
        signal: options.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      // fetch only rejects when no answer arrived: no network, DNS, TLS, a refused or lost
      // connection, or the deadline above.
      throw new ClipperError('offline', err instanceof Error ? err.message : undefined);
    }

    if (res.ok) {
      if (res.status === 204) return undefined as T;
      try {
        return (await res.json()) as T;
      } catch (err) {
        if (!(err instanceof SyntaxError))
          throw new ClipperError('offline', 'The answer was cut off.');
        throw new ClipperError('invalid_server', 'The answer is not JSON.');
      }
    }
    throw await toError(res);
  }
}

async function toError(res: Response): Promise<ClipperError> {
  let payload: ApiError | undefined;
  try {
    payload = (await res.json()) as ApiError;
  } catch {
    payload = undefined;
  }
  const code = payload?.error?.code;
  const details = payload?.error?.details;
  const full =
    typeof details === 'object' &&
    details !== null &&
    'code' in details &&
    details.code === 'storage_full';
  const kind: ErrorKind = full
    ? 'storage_full'
    : code === 'payload_too_large'
      ? 'too_large'
      : (STATUS_KINDS[res.status] ?? (res.status >= 500 ? 'server' : 'bad_request'));
  const reason =
    typeof details === 'object' &&
    details !== null &&
    'reason' in details &&
    typeof details.reason === 'string'
      ? details.reason
      : undefined;
  return new ClipperError(kind, payload?.error?.message ?? `HTTP ${res.status}`, {
    status: res.status,
    reason,
  });
}
