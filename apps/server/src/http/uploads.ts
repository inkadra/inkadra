import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import {
  API_PREFIX,
  type AssetKind,
  clientAssetUploadId,
  Id,
  UploadMetadata,
} from '@inkadra/shared';
import { Server as TusServer } from '@tus/server';
import type { DataStore, Upload } from '@tus/utils';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { type Actor, requireAssetRole, requireWriteAccess } from '../access.ts';
import type { Auth } from '../auth.ts';
import type { Config } from '../config.ts';
import type { Database } from '../db/client.ts';
import { asset, clientAsset } from '../db/schema.ts';
import { clearDeletions, recordDeletions } from '../file-deletions.ts';
import type { Jobs } from '../jobs.ts';
import { designExtension } from '../media/design.ts';
import { sniffImage } from '../media/heic.ts';
import { rawTypeOf } from '../media/raw.ts';
import { processFilesLater, removeFilesLater } from '../queues.ts';
import { lockUpload, originalKey, type Storage } from '../storage.ts';
import { reserveSpace, StorageFullError } from '../storage-limits.ts';
import { requireActor } from './auth-routes.ts';
import { HttpError, sendError } from './errors.ts';
import { containsNul } from './nul-char.ts';

interface Deps {
  config: Config;
  db: Database;
  auth: Auth;
  storage: Storage;
  jobs: Jobs;
  uploadMaxSize: number;
}

export const UPLOADS_PATH = `${API_PREFIX}/uploads`;
export const ASSET_ID_HEADER = 'Inkadra-Asset-Id';

/** Per-request state shared between the Fastify handler and the tus hooks. */
const context = new AsyncLocalStorage<{
  actor: Actor;
  assetId: string;
  raw: ServerResponse;
  /** The id was derived from clientAssetId (decision 0097). */
  clientId?: boolean;
  /** The stored upload was made under the lock already: tus must not make it again. */
  stored?: boolean;
}>();

const HEIC = /\.(heic|heif)$/i;
/** Audio files browsers often send without a type (#327). */
const AUDIO = /\.(mp3|m4a|aac|wav|flac|ogg|oga|opus|aif|aiff|caf)$/i;

/**
 * Asset kind from the declared type, falling back on the extension for HEIC from iPhones,
 * camera RAW files and audio files, which browsers often send without a type.
 */
export function kindOf(mime: string, filename: string): AssetKind {
  if (designExtension(filename)) return 'file';
  if (mime.startsWith('image/') || HEIC.test(filename) || rawTypeOf(filename)) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/') || (mime === 'application/octet-stream' && AUDIO.test(filename)))
    return 'audio';
  return 'file';
}

/** The declared type is a hint only: keep it to a plain `type/subtype`. */
export function cleanMime(mime: string, filename: string): string {
  const base = mime.split(';')[0]?.trim().toLowerCase() ?? '';
  if (/^[a-z]+\/[a-z0-9.+-]+$/.test(base) && base !== 'application/octet-stream') return base;
  if (HEIC.test(filename))
    return filename.toLowerCase().endsWith('.heif') ? 'image/heif' : 'image/heic';
  return rawTypeOf(filename) ?? 'application/octet-stream';
}

/** The files a demo sandbox may upload, by declared type, with their extensions. */
const DEMO_TYPES: Record<string, RegExp> = {
  'image/jpeg': /\.jpe?g$/i,
  'image/png': /\.png$/i,
  'image/webp': /\.webp$/i,
  'image/gif': /\.gif$/i,
  'application/pdf': /\.pdf$/i,
  'text/plain': /\.txt$/i,
};

export function demoTypeAllowed(mime: string, filename: string): boolean {
  return DEMO_TYPES[mime]?.test(filename) ?? false;
}

/** Control characters other than tab, line feed and carriage return, C1 controls included. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: finding control characters is the point.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

/**
 * Whether the bytes of an uploaded file match its type: no HTML or SVG named .png. Pictures
 * and PDFs by their first bytes, a PDF with its header right at the start (stricter than
 * `isPdf`, which tolerates leading junk for files outside the demo); text as a whole, valid
 * UTF-8 without control characters.
 */
export function demoBytesMatch(mime: string, bytes: Uint8Array): boolean {
  if (mime.startsWith('image/')) return sniffImage(bytes) === mime;
  if (mime === 'application/pdf')
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      .subarray(0, 5)
      .equals(Buffer.from('%PDF-'));
  if (mime === 'text/plain') {
    try {
      return !CONTROL.test(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      return false;
    }
  }
  return false;
}

async function demoContentMatches(storage: Storage, key: string, assetId: string, db: Database) {
  const [row] = await db.select({ mime: asset.mime }).from(asset).where(eq(asset.id, assetId));
  if (!row) return false;
  // Text is read whole (10 MB at most in the demo): binary after a page of text is refused.
  const range = row.mime === 'text/plain' ? undefined : { start: 0, end: 4095 };
  const chunks: Buffer[] = [];
  for await (const chunk of await storage.read(key, range)) chunks.push(chunk as Buffer);
  return demoBytesMatch(row.mime, Buffer.concat(chunks));
}

function tusError(status: number, message: string) {
  return { status_code: status, body: message };
}
/** An answer a tus hook gives in place of tus's own, written as is (onResponseError). */
class Answer {
  constructor(
    readonly status_code: number,
    readonly body: string,
  ) {}
}

/**
 * The upload store, with the pending asset of a cancelled upload removed before storage I/O.
 * The DB row is deleted and its key recorded in a short transaction (no S3 I/O inside the tx),
 * then `target.remove` runs outside the transaction before tus writes 204; if storage removal
 * fails, `removeFilesLater` + `pending_file_deletion` retries it cleanly.
 */
function removingAssets(
  store: DataStore,
  deps: { db: Database; storage: Storage; jobs: Jobs; log: FastifyInstance['log'] },
  pendingCreates: Map<string, Promise<void>>,
): DataStore {
  const { db, storage, jobs, log } = deps;
  return new Proxy(store, {
    get(target, prop) {
      if (prop === 'remove')
        return async (id: string) => {
          const assetId = id.slice('originals/'.length);
          for (;;) {
            const inflight = pendingCreates.get(assetId);
            if (!inflight) break;
            await inflight;
          }
          const deleted = await db.transaction(async (tx) => {
            await lockUpload(tx, assetId);
            const removed = await tx
              .delete(asset)
              .where(eq(asset.id, assetId))
              .returning({ id: asset.id });
            if (removed.length > 0) await recordDeletions(tx, [id]);
            return removed.length > 0;
          });
          try {
            await target.remove(id);
            if (deleted) await clearDeletions(db, [id]);
          } catch (err) {
            if (!deleted) throw err;
            if ((err as { status_code?: number } | null)?.status_code === 404) {
              // Keep pending_file_deletion on 404: in multi-replica deployments another replica
              // may still be mid-storage.uploads.create() and land the object moments later.
              // Because cancellation keeps client_asset, this id can never be reused and
              // sweepDeletions removes any late object idempotently after the grace period.
              return;
            }
            await removeFilesLater({ db, jobs, storage }, [id], log);
          }
        };
      if (prop === 'create')
        return async (upload: Upload) =>
          context.getStore()?.stored ? upload : target.create(upload);
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export function registerUploads(app: FastifyInstance, deps: Deps) {
  const { config, db, auth, storage, jobs } = deps;
  /** In-flight `storage.uploads.create()` calls for newly committed client-id uploads. */
  const pendingCreates = new Map<string, Promise<void>>();
  const datastore = removingAssets(
    storage.uploads,
    { db, storage, jobs, log: app.log },
    pendingCreates,
  );

  /** A refusal for lack of space, as the client reads it (StorageFull). */
  const full = (err: unknown) =>
    err instanceof StorageFullError ? tusError(413, JSON.stringify(err.refused)) : err;

  const tus = new TusServer({
    path: UPLOADS_PATH,
    datastore,
    relativeLocation: true,
    // Finished uploads are assets: they are deleted with their board or project, not here.
    disableTerminationForFinishedUploads: true,
    maxSize: deps.uploadMaxSize > 0 ? deps.uploadMaxSize : undefined,
    exposedHeaders: [ASSET_ID_HEADER],
    // The id in the URL is the asset id; the file id is its storage key.
    namingFunction: (_req, metadata) => {
      const ctx = context.getStore();
      if (!ctx) throw new Error('Upload outside a request');
      const chosen = metadata?.clientAssetId;
      if (chosen !== undefined) {
        const parsed = Id.safeParse(chosen);
        if (!parsed.success) throw tusError(400, 'clientAssetId must be a UUID.');
        // Derived, never taken as is: nobody can take or probe another person's id.
        ctx.assetId = clientAssetUploadId(ctx.actor.id, parsed.data);
        ctx.clientId = true;
        ctx.raw.setHeader(ASSET_ID_HEADER, ctx.assetId);
      }
      return originalKey(ctx.assetId);
    },
    generateUrl: (_req, { path, id }) => `${path}/${id.slice('originals/'.length)}`,
    getFileIdFromRequest: (_req, lastPath) =>
      lastPath && Id.safeParse(lastPath).success ? originalKey(lastPath) : undefined,
    async onUploadCreate(_req, upload) {
      const ctx = context.getStore();
      if (!ctx) throw tusError(500, 'Upload outside a request');
      // Runs after tus checked the protocol (version, headers, length, size): retries too.
      const meta = await checkCreation(ctx.actor, upload.size, upload.metadata);
      if (ctx.clientId) await createWithClientId(ctx, upload, meta);
      else await insertPending(db, ctx.actor, ctx.assetId, upload.size as number, meta);
      return {};
    },
    async onResponseError(_req, err) {
      if (err instanceof Answer) return { status_code: err.status_code, body: err.body };
    },
    async onUploadFinish(_req, upload) {
      const assetId = upload.id.slice('originals/'.length);
      // Checked again with the last byte: a limit lowered meanwhile still applies.
      const [row] = await db
        .select({ createdBy: asset.createdBy })
        .from(asset)
        .where(eq(asset.id, assetId));
      if (row?.createdBy && upload.size !== undefined)
        try {
          await reserveSpace(db, config, row.createdBy, upload.size, async () => {}, assetId);
        } catch (err) {
          if (err instanceof StorageFullError) await datastore.remove(upload.id);
          throw full(err);
        }
      // The demo checks what the file is, not only what it says (decision 0084).
      if (config.DEMO_MODE && !(await demoContentMatches(storage, upload.id, assetId, db))) {
        await datastore.remove(upload.id);
        throw tusError(415, 'The file is not what its type says.');
      }
      await processFilesLater({ db, jobs }, [assetId], app.log);
      return {};
    },
  });

  /** The metadata and access of a new upload, or the tus refusal. */
  async function checkCreation(actor: Actor, size: number | undefined, metadata: unknown) {
    if (size === undefined) throw tusError(400, 'Upload-Length is required.');
    const meta = UploadMetadata.safeParse(metadata ?? {});
    if (!meta.success)
      throw tusError(400, 'Upload-Metadata needs projectId, filename and filetype.');
    // Upload-Metadata is a header: the request hook that refuses U+0000 does not see it.
    if (containsNul(meta.data)) throw tusError(400, 'Text cannot contain the NUL character.');
    try {
      await requireWriteAccess(db, actor, meta.data.projectId, meta.data.boardId);
    } catch (err) {
      if (err instanceof HttpError)
        throw tusError(
          err.code === 'forbidden' ? 403 : err.code === 'bad_request' ? 400 : 404,
          err.message,
        );
      throw err;
    }
    if (
      config.DEMO_MODE &&
      !demoTypeAllowed(cleanMime(meta.data.filetype, meta.data.filename), meta.data.filename)
    )
      throw tusError(415, 'The demo takes JPEG, PNG, WebP, GIF, PDF and plain text files.');
    return meta.data;
  }

  /**
   * The pending asset; the declared size holds its place from now on (reserveSpace,
   * decision 0081). False when the id is taken: a concurrent creation with the same
   * clientAssetId won it.
   */
  async function insertPending(
    db: Parameters<typeof reserveSpace>[0],
    actor: Actor,
    assetId: string,
    size: number,
    { filename, filetype, projectId, boardId }: UploadMetadata,
  ): Promise<boolean> {
    const mime = cleanMime(filetype, filename);
    return reserveSpace(
      db,
      config,
      actor.id,
      size,
      async (tx) => {
        const made = await tx
          .insert(asset)
          .values({
            id: assetId,
            projectId,
            kind: kindOf(mime, filename),
            mime,
            filename,
            size,
            storageKey: originalKey(assetId),
            createdBy: actor.id,
            boardId: boardId ?? null,
          })
          .onConflictDoNothing({ target: asset.id })
          .returning({ id: asset.id });
        if (made.length > 0) await clearDeletions(tx, [originalKey(assetId)]);
        return made.length > 0;
      },
      assetId,
    ).catch((err) => {
      throw full(err);
    });
  }

  const expiration = datastore.hasExtension('expiration') ? datastore.getExpiration() : 0;

  /**
   * A creation carrying clientAssetId (decision 0097), under a short lock on the asset id
   * that the cancellation and the pending purge take too. The DB transaction only commits the
   * pending asset + client_asset rows (releasing `lockUpload` and the global `storage-limits`
   * lock in milliseconds); storage I/O (`storage.uploads.create` / `getUpload`) runs outside the
   * transaction so S3 latency never holds DB locks or pool connections. An existing one is
   * answered as tus answers a creation (Location, Upload-Expires, plus Upload-Offset) with its
   * bytes left alone. An id whose asset was deleted is refused: the client makes a new
   * clientAssetId.
   */
  async function createWithClientId(
    ctx: NonNullable<ReturnType<typeof context.getStore>>,
    upload: Upload,
    meta: UploadMetadata,
  ) {
    const size = upload.size as number;
    const created = (offset: number, since: string | undefined) => {
      ctx.raw.setHeader('Location', `${UPLOADS_PATH}/${ctx.assetId}`);
      ctx.raw.setHeader('Upload-Offset', String(offset));
      if (offset < size && expiration > 0 && since)
        ctx.raw.setHeader(
          'Upload-Expires',
          new Date(new Date(since).getTime() + expiration).toUTCString(),
        );
      return new Answer(201, '');
    };
    const deletedAnswer = () => {
      ctx.raw.setHeader('Content-Type', 'application/json; charset=utf-8');
      return new Answer(
        409,
        JSON.stringify({
          error: {
            code: 'conflict',
            message: 'This upload was deleted: send it with a new clientAssetId.',
            details: { reason: 'client_asset_deleted' },
          },
        }),
      );
    };
    const claimGate = () => {
      let resolve!: () => void;
      const gate = new Promise<void>((r) => {
        resolve = r;
      });
      pendingCreates.set(ctx.assetId, gate);
      return () => {
        if (pendingCreates.get(ctx.assetId) === gate) pendingCreates.delete(ctx.assetId);
        resolve();
      };
    };
    let finishCreate: (() => void) | undefined;
    try {
      const outcome = await db.transaction(async (tx) => {
        await lockUpload(tx, ctx.assetId);
        const [row] = await tx.select().from(asset).where(eq(asset.id, ctx.assetId));
        if (!row) {
          const [used] = await tx
            .select({ id: clientAsset.id })
            .from(clientAsset)
            .where(eq(clientAsset.id, ctx.assetId));
          if (used) return { kind: 'answer' as const, answer: deletedAnswer() };
          await insertPending(tx, ctx.actor, ctx.assetId, size, meta);
          await tx.insert(clientAsset).values({ id: ctx.assetId, userId: ctx.actor.id });
          // Register an in-flight create gate before releasing lockUpload so concurrent retries
          // and cancellations wait for storage.uploads.create() without holding any DB lock.
          finishCreate = claimGate();
          return { kind: 'new' as const };
        }
        if (
          row.createdBy !== ctx.actor.id ||
          row.projectId !== meta.projectId ||
          row.filename !== meta.filename ||
          row.size !== size
        )
          return {
            kind: 'answer' as const,
            answer: new Answer(409, 'This clientAssetId was used for another file.'),
          };
        // Finished: answered as it is, never written or processed again.
        if (row.status !== 'pending')
          return { kind: 'answer' as const, answer: created(row.size, undefined) };
        await tx.update(asset).set({ createdAt: new Date() }).where(eq(asset.id, ctx.assetId));
        return { kind: 'pending' as const };
      });
      if (outcome.kind === 'answer') throw outcome.answer;
      if (outcome.kind === 'new') {
        try {
          await storage.uploads.create(upload);
          ctx.stored = true;
          return;
        } catch (err) {
          // Release reserved quota immediately if storage creation fails; record the key in
          // pending_file_deletion so any partially created S3 multipart upload is still swept.
          await db
            .transaction(async (tx) => {
              await lockUpload(tx, ctx.assetId);
              const removed = await tx
                .delete(asset)
                .where(and(eq(asset.id, ctx.assetId), eq(asset.status, 'pending')))
                .returning({ id: asset.id });
              if (removed.length > 0) {
                await tx.delete(clientAsset).where(eq(clientAsset.id, ctx.assetId));
                await recordDeletions(tx, [upload.id]);
              }
            })
            .catch((cleanupErr) => {
              app.log.warn(
                { err: cleanupErr, assetId: ctx.assetId },
                'failed to roll back pending upload after storage creation error',
              );
            });
          throw err;
        }
      }
      // Wait for any in-flight creation/recovery of the same assetId, then claim our own gate
      // before inspecting or recreating the stored upload so concurrent retries and DELETEs
      // cannot race on storage.uploads.create().
      for (;;) {
        const inflight = pendingCreates.get(ctx.assetId);
        if (!inflight) break;
        await inflight;
      }
      finishCreate = claimGate();
      // Re-check DB state now that any prior in-flight create, rollback, or DELETE has settled.
      const [current] = await db
        .select({ status: asset.status, size: asset.size })
        .from(asset)
        .where(eq(asset.id, ctx.assetId));
      if (!current) {
        const [used] = await db
          .select({ id: clientAsset.id })
          .from(clientAsset)
          .where(eq(clientAsset.id, ctx.assetId));
        if (used) throw deletedAnswer();
        throw tusError(503, 'Upload creation did not complete: retry.');
      }
      if (current.status !== 'pending') throw created(current.size, undefined);
      const stored = await storage.uploads.getUpload(upload.id).catch(() => null);
      if (stored) throw created(stored.offset, stored.creation_date);
      // The row lost its stored upload (a crash between the two): made usable again.
      await storage.uploads.create(upload);
      // Guard against a concurrent DELETE on another replica while storage.uploads.create() ran.
      const [still] = await db
        .select({ status: asset.status })
        .from(asset)
        .where(eq(asset.id, ctx.assetId));
      if (!still) {
        await recordDeletions(db, [upload.id]);
        throw deletedAnswer();
      }
      throw created(0, upload.creation_date);
    } finally {
      finishCreate?.();
    }
  }

  // tus reads the request body itself: keep Fastify from parsing it.
  app.addContentTypeParser('application/offset+octet-stream', (_req, _payload, done) => done(null));

  async function handle(req: FastifyRequest, reply: FastifyReply) {
    // tus would run the method this header names, past the checks below for the real one.
    delete req.raw.headers['x-http-method-override'];
    if (req.method === 'OPTIONS') {
      reply.hijack();
      return tus.handle(req.raw, reply.raw);
    }
    const actor = await requireActor(auth, req, db);
    let assetId: string;
    if (req.method === 'POST') {
      // A clientAssetId replaces it with the derived id (namingFunction).
      assetId = randomUUID();
    } else {
      const { uploadId } = req.params as { uploadId?: string };
      if (!uploadId || !Id.safeParse(uploadId).success)
        return sendError(reply, 'not_found', 'Upload not found.');
      // Only the person who started an upload may resume, read or cancel it, while they can
      // still add files to the project.
      const { asset: row } = await requireAssetRole(db, actor, uploadId, 'editor');
      if (row.createdBy !== actor.id) return sendError(reply, 'not_found', 'Upload not found.');
      assetId = uploadId;
    }
    reply.raw.setHeader(ASSET_ID_HEADER, assetId);
    reply.hijack();
    await context.run({ actor, assetId, raw: reply.raw }, () => tus.handle(req.raw, reply.raw));
  }

  const methods = ['POST', 'OPTIONS'] as const;
  app.route({ method: [...methods], url: UPLOADS_PATH, handler: handle });
  app.route({
    method: ['HEAD', 'PATCH', 'DELETE', 'OPTIONS'],
    url: `${UPLOADS_PATH}/:uploadId`,
    // The tus HEAD response is not a GET without body: let tus answer it.
    exposeHeadRoute: false,
    handler: handle,
  });

  return tus;
}
