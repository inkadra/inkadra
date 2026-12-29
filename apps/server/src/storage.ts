import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync } from 'node:fs';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { type Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { FileStore } from '@tus/file-store';
import { S3Store } from '@tus/s3-store';
import type { DataStore } from '@tus/utils';
import { sql } from 'drizzle-orm';
import type { Config } from './config.ts';
import type { Database } from './db/client.ts';

/**
 * File storage, on a local volume or an S3-compatible bucket.
 *
 * Keys are relative paths: originals at `originals/<assetId>` (written by the tus store, which
 * names files after the upload id), thumbnails at `variants/<assetId>/<size>.webp`, and the
 * moving copies of animated pictures at `variants/<assetId>/<size>-animated.webp`, and the
 * playable MP4 copy of a video at `variants/<assetId>/proxy-<gen>.mp4` (decision 0048; older
 * ones are `proxy.mp4`): a copy's key is always read from its row.
 * Files never change once written, so they can be cached forever.
 */
export interface Storage {
  /** Datastore for resumable uploads; file ids are storage keys. */
  readonly uploads: DataStore;
  /** `localCopy` downloads the file (a bucket) rather than giving its path on this disk. */
  readonly copiesToLocal?: boolean;
  /** Null when there is no such file; any other failure (a timeout, a 500) throws. */
  size(key: string): Promise<number | null>;
  /** Byte range is inclusive, as in HTTP. */
  read(key: string, range?: { start: number; end: number }): Promise<Readable>;
  write(key: string, body: Buffer, contentType: string): Promise<void>;
  /** Writes a file of unknown length from a stream (imports, backup copies). */
  writeStream(key: string, body: Readable, contentType: string): Promise<void>;
  /** A local path to the file, downloading it first when needed. Call `done` afterwards. */
  localCopy(
    key: string,
    tmpDir: string,
    signal?: AbortSignal,
  ): Promise<{ path: string; sha256?: string; done: () => Promise<void> }>;
  remove(keys: string[]): Promise<void>;
  /** Keys under `prefix` with their size; only the S3 driver (archives in a bucket, #899). */
  list?(prefix: string): Promise<Array<{ key: string; size: number }>>;
  /**
   * A short-lived URL browsers fetch the file from, straight from the bucket (#839). Only the S3
   * driver has it, and only with S3_PUBLIC_REDIRECT: otherwise every file goes through `read`.
   */
  signedUrl?(
    key: string,
    ttlS: number,
    disposition?: string,
    contentType?: string,
  ): Promise<string>;
}

/** Hours before an unfinished upload is removed. */
export const UPLOAD_EXPIRY_MS = 24 * 60 * 60 * 1000;

/**
 * Serializes, for one asset id and until the transaction ends, the moments that make or
 * remove an upload: a creation with clientAssetId, a cancellation and the pending purge.
 * Held for those short steps only, never while bytes arrive (decision 0097).
 */
export async function lockUpload(tx: Pick<Database, 'execute'>, assetId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`upload:${assetId}`}, 0))`);
}

export const originalKey = (assetId: string) => `originals/${assetId}`;
export const variantKey = (assetId: string, size: string) => `variants/${assetId}/${size}.webp`;
/** The moving copy of a thumbnail, for GIF and animated WebP sources. Served with `?animated=1`. */
export const animatedVariantKey = (assetId: string, size: string) =>
  `variants/${assetId}/${size}-animated.webp`;

/**
 * The playable H.264/AAC copy of a video browsers cannot play: the `proxy` variant row. Each
 * copy has a `generation` of its own, so a key recorded for removal is never written again;
 * without one, the single key of older copies.
 */
export const proxyKey = (assetId: string, generation?: string) =>
  `variants/${assetId}/proxy${generation ? `-${generation}` : ''}.mp4`;
export const isProxyKey = (key: string) => /\/proxy(-[A-Za-z0-9_-]{6})?\.mp4$/.test(key);
/** The peaks of an audio file as JSON (#327): the `waveform` variant row. */
export const waveformKey = (assetId: string) => `variants/${assetId}/waveform.json`;

/**
 * Office derivatives have deterministic keys. Whoever deletes an Office original adds these
 * keys (see `officeFiles`); other assets have none, so they cost no extra requests.
 */
export const officeKey = (id: string, name: string) => `variants/${id}/office-${name}`;
export function officeDerivativeKeys(id: string): string[] {
  return [
    officeKey(id, 'manifest.json'),
    ...Array.from({ length: 50 }, (_, i) => officeKey(id, `page-${i + 1}.webp`)),
  ];
}
const SAFE_KEY = /^[a-z]+(\/[A-Za-z0-9._-]+)+$/;
function checkKey(key: string) {
  if (!SAFE_KEY.test(key) || key.includes('..')) throw new Error(`Invalid storage key ${key}`);
}

/**
 * Mistakes that break playback once browsers fetch from the bucket (#839), told at startup: a
 * plain-http bucket under an https page (mixed content), or a Docker-internal address.
 */
export function redirectWarnings(
  config: Pick<
    Config,
    'STORAGE_DRIVER' | 'S3_PUBLIC_REDIRECT' | 'S3_ENDPOINT' | 'S3_PUBLIC_ENDPOINT' | 'PUBLIC_URL'
  >,
): string[] {
  const endpoint = config.S3_PUBLIC_ENDPOINT ?? config.S3_ENDPOINT;
  if (config.STORAGE_DRIVER !== 's3' || !config.S3_PUBLIC_REDIRECT || !endpoint) return [];
  const url = new URL(endpoint);
  const warnings: string[] = [];
  if (url.protocol === 'http:' && config.PUBLIC_URL.startsWith('https:'))
    warnings.push(
      `S3_PUBLIC_REDIRECT sends browsers to ${url.origin}, plain http under an https PUBLIC_URL: ` +
        'browsers block it. Set S3_PUBLIC_ENDPOINT to the https address of the bucket.',
    );
  if (!config.S3_PUBLIC_ENDPOINT && !url.hostname.includes('.'))
    warnings.push(
      `S3_PUBLIC_REDIRECT sends browsers to ${url.origin}, which looks like an address only the ` +
        'server reaches. Set S3_PUBLIC_ENDPOINT to the address browsers use.',
    );
  return warnings;
}

export function createStorage(config: Config): Storage {
  return config.STORAGE_DRIVER === 's3'
    ? s3Storage(config)
    : localStorage(join(config.DATA_DIR, 'files'));
}

/** A FileStore for a directory made already: it skips the mkdir its constructor starts. */
class MadeFileStore extends FileStore {}
// A private method of tus (2.1.2, pinned): fail at start-up rather than run its mkdir again.
if (typeof Reflect.get(FileStore.prototype, 'checkOrCreateDirectory') !== 'function')
  throw new Error('@tus/file-store no longer has checkOrCreateDirectory: update MadeFileStore');
Object.defineProperty(MadeFileStore.prototype, 'checkOrCreateDirectory', { value() {} });

export function localStorage(root: string): Storage {
  const base = resolve(root);
  const path = (key: string) => {
    checkKey(key);
    const full = resolve(base, key);
    if (!full.startsWith(base + sep)) throw new Error(`Invalid storage key ${key}`);
    return full;
  };
  // The folders exist once this returns: FileStore's own mkdir runs unawaited and throws
  // uncaught on failure, and one finishing late made a folder removed meanwhile again (#1052).
  mkdirSync(join(base, 'originals'), { recursive: true });
  const uploads = new MadeFileStore({
    directory: base,
    expirationPeriodInMilliseconds: UPLOAD_EXPIRY_MS,
  });

  return {
    uploads,
    async size(key) {
      try {
        return (await stat(path(key))).size;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTDIR') return null;
        throw err;
      }
    },
    async read(key, range) {
      return createReadStream(path(key), range);
    },
    async write(key, body) {
      const target = path(key);
      await mkdir(dirname(target), { recursive: true });
      // Keys are cached forever: a crash mid-write must never leave a truncated file at the key.
      // Each write has its own partial file, so two writes of one key never mix.
      const partial = `${target}.${randomUUID()}.partial`;
      try {
        await writeFile(partial, body);
        await rename(partial, target);
      } finally {
        await rm(partial, { force: true });
      }
    },
    async writeStream(key, body) {
      const target = path(key);
      await mkdir(dirname(target), { recursive: true });
      const partial = `${target}.${randomUUID()}.partial`;
      try {
        await pipeline(body, createWriteStream(partial));
        await rename(partial, target);
      } finally {
        await rm(partial, { force: true });
      }
    },
    async localCopy(key) {
      return { path: path(key), done: async () => {} };
    },
    async remove(keys) {
      for (const key of keys) {
        await rm(path(key), { force: true });
        // The tus store keeps upload state next to the file.
        if (key.startsWith('originals/')) await rm(`${path(key)}.json`, { force: true });
      }
    },
  };
}

function s3Storage(config: Config): Storage {
  const bucket = config.S3_BUCKET as string;
  const clientConfig: S3ClientConfig = {
    region: config.S3_REGION,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
    ...(config.S3_ENDPOINT ? { endpoint: config.S3_ENDPOINT } : {}),
    ...(config.S3_ACCESS_KEY_ID && config.S3_SECRET_ACCESS_KEY
      ? {
          credentials: {
            accessKeyId: config.S3_ACCESS_KEY_ID,
            secretAccessKey: config.S3_SECRET_ACCESS_KEY,
          },
        }
      : {}),
    // A silent bucket fails a request instead of holding it forever (#794): the backup
    // verification, imports and the sweep wait on these. Time without data, not in total, so
    // long downloads go on.
    requestHandler: { connectionTimeout: 10_000, requestTimeout: 60_000 },
  };
  const client = new S3Client(clientConfig);
  const uploads = new S3Store({
    s3ClientConfig: { ...clientConfig, bucket },
    expirationPeriodInMilliseconds: UPLOAD_EXPIRY_MS,
    // Tags would let a bucket lifecycle rule expire parts, but MinIO and Garage differ: skip.
    useTags: false,
  });

  const read = async (
    key: string,
    range?: { start: number; end: number },
    signal?: AbortSignal,
  ) => {
    checkKey(key);
    const res = await client.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {}),
      }),
      signal ? { abortSignal: signal } : {},
    );
    if (!res.Body) throw new Error(`Empty body for ${key}`);
    return res.Body as Readable;
  };

  // Signed for the address browsers reach the bucket at, which may not be the server's.
  const publicClient = config.S3_PUBLIC_ENDPOINT
    ? new S3Client({ ...clientConfig, endpoint: config.S3_PUBLIC_ENDPOINT })
    : client;

  return {
    uploads,
    copiesToLocal: true,
    ...(config.S3_PUBLIC_REDIRECT
      ? {
          signedUrl: async (
            key: string,
            ttlS: number,
            disposition?: string,
            contentType?: string,
          ) => {
            checkKey(key);
            return getSignedUrl(
              publicClient,
              new GetObjectCommand({
                Bucket: bucket,
                Key: key,
                ...(disposition ? { ResponseContentDisposition: disposition } : {}),
                ...(contentType ? { ResponseContentType: contentType } : {}),
              }),
              { expiresIn: ttlS },
            );
          },
        }
      : {}),
    async size(key) {
      checkKey(key);
      try {
        const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return head.ContentLength ?? null;
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    },
    read,
    async write(key, body, contentType) {
      checkKey(key);
      await client.send(
        new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }),
      );
    },
    async writeStream(key, body, contentType) {
      checkKey(key);
      // Parts of 16 MiB: S3 allows 10 000 parts, so up to 156 GiB per file.
      const PART = 16 * 1024 * 1024;
      const parts = chunks(body, PART);
      const first = await parts.next();
      const head = first.done ? Buffer.alloc(0) : first.value;
      if (head.length < PART) {
        await client.send(
          new PutObjectCommand({ Bucket: bucket, Key: key, Body: head, ContentType: contentType }),
        );
        return;
      }
      const { UploadId } = await client.send(
        new CreateMultipartUploadCommand({ Bucket: bucket, Key: key, ContentType: contentType }),
      );
      const done: Array<{ ETag: string | undefined; PartNumber: number }> = [];
      try {
        let part: Buffer | undefined = head;
        while (part) {
          const PartNumber = done.length + 1;
          const res = await client.send(
            new UploadPartCommand({ Bucket: bucket, Key: key, UploadId, PartNumber, Body: part }),
          );
          done.push({ ETag: res.ETag, PartNumber });
          const next = await parts.next();
          part = next.done ? undefined : next.value;
        }
        await client.send(
          new CompleteMultipartUploadCommand({
            Bucket: bucket,
            Key: key,
            UploadId,
            MultipartUpload: { Parts: done },
          }),
        );
      } catch (err) {
        await client
          .send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId }))
          .catch(() => {});
        throw err;
      }
    },
    async list(prefix) {
      const found: Array<{ key: string; size: number }> = [];
      let ContinuationToken: string | undefined;
      do {
        const page = await client.send(
          new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken }),
        );
        for (const o of page.Contents ?? [])
          if (o.Key) found.push({ key: o.Key, size: o.Size ?? 0 });
        ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (ContinuationToken);
      return found;
    },
    async localCopy(key, tmpDir, signal) {
      const target = join(tmpDir, key.replaceAll('/', '_'));
      await mkdir(tmpDir, { recursive: true });
      const hash = createHash('sha256');
      const tap = new Transform({
        transform(chunk, _encoding, cb) {
          hash.update(chunk);
          cb(null, chunk);
        },
      });
      try {
        await pipeline(
          await read(key, undefined, signal),
          tap,
          createWriteStream(target),
          signal ? { signal } : {},
        );
      } catch (err) {
        await rm(target, { force: true }).catch(() => {});
        throw err;
      }
      return { path: target, sha256: hash.digest('hex'), done: () => rm(target, { force: true }) };
    },
    async remove(keys) {
      for (const key of keys) checkKey(key);
      // An unfinished upload is an open multipart upload whose id only its `.info` holds: tus
      // aborts it before the `.info` goes, or its parts stay billed in the bucket (#802). When
      // the abort fails, remove throws: the `.info` stays with the id and the record is retried.
      const all: string[] = [];
      const originals: string[] = [];
      for (const key of keys) {
        all.push(key);
        if (key.startsWith('originals/')) originals.push(key);
      }
      let next = 0;
      const worker = async () => {
        while (next < originals.length) {
          const key = originals[next++] as string;
          all.push(`${key}.part`);
          if (await abortUpload(uploads, key)) all.push(`${key}.info`);
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(ABORT_CONCURRENCY, originals.length) }, worker),
      );
      for (let i = 0; i < all.length; i += 1000) {
        const { Errors } = await client.send(
          new DeleteObjectsCommand({
            Bucket: bucket,
            Delete: { Objects: all.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true },
          }),
        );
        // A key the bucket refuses to delete is told in an answer that is still 200.
        const refused = (Errors ?? []).filter((e) => e.Code !== 'NoSuchKey');
        if (refused.length)
          throw new Error(
            `${refused.length} files not removed from the bucket, the first ${refused[0]?.Key}: ${refused[0]?.Code}`,
          );
      }
    },
  };
}

const ABORT_CONCURRENCY = 16;

/**
 * Aborts the multipart upload of an original and removes its `.info`, if any. Not found (no
 * `.info`, an upload that finished) leaves nothing to abort. Any other error is thrown, so the
 * caller keeps the `.info` and the deletion record and the job or sweep retries (remove is
 * idempotent).
 */
export async function abortUpload(uploads: Pick<DataStore, 'remove'>, key: string) {
  try {
    await uploads.remove(key);
  } catch (err) {
    if ((err as { status_code?: number } | null)?.status_code !== 404) throw err;
  }
  return true;
}

/** HEAD of a key that is not there: 404 (`NotFound`), or `NoSuchKey` on some servers. */
export function isNotFound(err: unknown) {
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } } | null;
  return e?.name === 'NotFound' || e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404;
}

/** The stream in pieces of `size` bytes (the last one shorter). */
async function* chunks(stream: Readable, size: number): AsyncGenerator<Buffer> {
  let pending: Buffer[] = [];
  let length = 0;
  for await (const chunk of stream) {
    pending.push(chunk as Buffer);
    length += (chunk as Buffer).length;
    while (length >= size) {
      const all = Buffer.concat(pending);
      yield all.subarray(0, size);
      pending = [all.subarray(size)];
      length -= size;
    }
  }
  if (length > 0 || pending.length === 0) yield Buffer.concat(pending);
}

/** Reads a whole stream; for small files only (thumbnails, page snippets). */
export async function readAll(stream: Readable, limit = 64 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) {
      stream.destroy();
      throw new Error('File too large');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
