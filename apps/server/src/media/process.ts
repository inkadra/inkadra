import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { MOVING_THUMBNAIL_MAX_WIDTH, ThumbnailSize } from '@inkadra/shared';
import { and, eq, ne } from 'drizzle-orm';
import sharp, { type Sharp } from 'sharp';
import type { Database } from '../db/client.ts';
import { asset, assetRendition, assetVariant } from '../db/schema.ts';
import { recordDeletions, removeDeletedFiles } from '../file-deletions.ts';
import { withToolLabel } from '../monitor/children.ts';
import {
  animatedVariantKey,
  officeDerivativeKeys,
  readAll,
  type Storage,
  variantKey,
  waveformKey,
} from '../storage.ts';
import { applyVideoSettings, readVideoSettings, type VideoEnv } from '../video-settings.ts';
import { archiveDesignPreview, designExtension, photoshopPreview } from './design.ts';
import { readExif } from './exif.ts';
import { readFileMetadata } from './file-metadata.ts';
import { GPX_MAX_BYTES, parseGpx, trackStats } from './gpx.ts';
import { decodeHeic, sniffImage } from './heic.ts';
import { recipesOf, videoPlan } from './ladder.ts';
import { MAP_HEIGHT, MAP_WIDTH, type MapSettings, renderMap, routeLine, viewOf } from './maps.ts';
import { convertOffice, OFFICE_CAPS, officeExtension, officeKey } from './office.ts';
import {
  decodeCsv,
  type OfficeSheet,
  overLimits,
  oversizedSheet,
  parseCsv,
  readXlsx,
  SHEET_LIMITS,
} from './office-sheets.ts';
import { palette } from './palette.ts';
import { isPdf, readPdfInfo, renderFirstPage } from './pdf.ts';
import { readPhotoshop } from './photoshop.ts';
import { extractRawPreview, orientedPixels, readRawExif, sniffRaw } from './raw.ts';
import { ensureFreeSpace, privateInput, readPrefix, withJobDir } from './scratch.ts';
import {
  DEFAULT_PROXY_SETTINGS,
  extractPoster,
  mediaTools,
  type ProxySettings,
  probeVideo,
  sniffAudio,
  sniffVideo,
  type VideoInfo,
} from './video.ts';
import { readPeaks } from './waveform.ts';

export interface MediaDeps {
  db: Database;
  storage: Storage;
  tmpDir: string;
  heic: boolean;
  /** Camera RAW thumbnails from their embedded JPEG (RAW_PREVIEWS); on if unset. */
  raw?: boolean;
  /** Thumbnails of page 1 of PDFs and their page count (PDF_PREVIEWS); on if unset. */
  pdf?: boolean;
  /** Tile server for the map behind GPX routes (decision 0053); no map when unset. */
  maps?: MapSettings;
  /** Playable copies of videos browsers cannot play (decision 0048); on with defaults if unset. */
  proxies?: ProxySettings;
  /**
   * The environment of Settings → Video (decision 0128): when given, every job reads the
   * choices of that page over `proxies`.
   */
  videoEnv?: VideoEnv;
  /**
   * Detects the encoder and measures live playback again, as at start (Settings → Video →
   * Advanced); where this process makes copies.
   */
  benchmark?: () => Promise<unknown>;
  /**
   * Queues the playable copy of a video. Without it (tests, tools) none is made and the asset
   * says `skipped`.
   */
  enqueueProxy?: (assetId: string) => Promise<void>;
  /**
   * Hands an Office document to the `office` queue, read only by workers with LibreOffice
   * (decision 0065), instead of reading it here. Set where `OFFICE_PREVIEWS=true`.
   */
  enqueueOffice?: (assetId: string) => Promise<void>;
  /** Where a failed pass of the moving variants is reported; the posters are still saved. */
  log?: { warn: (fields: Record<string, unknown>, message: string) => void };
}

/** Limits on the moving variants of a GIF or an animated WebP, beyond which cards stay static. */
export interface AnimatedCaps {
  /** Frames decodable at once: a GIF with more is shown as a poster only. */
  maxFrames: number;
  /** Widest moving variant; a larger poster in the viewer stays static. */
  maxWidth: number;
  /**
   * Pixels of the whole source (frames × source frame area), unscaled: sharp decodes every
   * frame at the size of the original before resizing, so 60 frames of 4000×4000 are a
   * billion pixels even though the variants are small.
   */
  maxPixels: number;
  /** Pixels of one source frame, so a single huge frame is never decoded at all. */
  maxFramePixels: number;
  /** Total bytes of the moving variants; past this they are dropped altogether. */
  maxBytes: number;
}

/**
 * Moving WebP thumbnails are cheap while they fit: up to three sizes and an ordinary GIF
 * length. A long or huge GIF keeps only its poster, and so do animated WebPs like it.
 */
export const ANIMATED_CAPS: AnimatedCaps = {
  maxFrames: 300,
  maxWidth: MOVING_THUMBNAIL_MAX_WIDTH,
  maxPixels: 64_000_000,
  // 4096×4096: one frame of a GIF this big already costs 67 MB of raw pixels.
  maxFramePixels: 16_777_216,
  maxBytes: 6 * 1024 * 1024,
};

/**
 * Largest SVG rasterised. librsvg is given the bytes, never the path: given a path it resolves
 * relative references (`<image href>`, `xi:include`) next to it, the folder of every original.
 */
export const SVG_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Pixels of a picture decoded for its thumbnails: sharp's own default, stated, and the budget of
 * a HEIC decode too. Past it a HEIC stays ready without thumbnails.
 */
export const MAX_INPUT_PIXELS = 0x3fff * 0x3fff;

/** shortcut: a HEIC is decoded whole in memory, so larger ones keep no thumbnails; stream if needed. */
export const HEIC_MAX_BYTES = 256 * 1024 * 1024;

const SIZES = ThumbnailSize.options.map(Number).sort((a, b) => a - b);

/** Formats sharp reads with its bundled libvips, mapped to the type we store. */
const SHARP_MIME: Record<string, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  tiff: 'image/tiff',
  svg: 'image/svg+xml',
  heif: 'image/avif',
};

/**
 * Widths to render for an image `width` pixels wide, never upscaled: every size below it, and the
 * next one up, which holds the picture at its own width. Without it a 320 px picture stopped at
 * its 256 thumbnail, and so did whatever shows or exports it.
 */
export function variantWidths(width: number): number[] {
  const next = SIZES.find((s) => s >= width);
  return [...SIZES.filter((s) => s < width), ...(next ? [next] : [])];
}

/** Every moving variant an asset could have, whatever sizes the posters ended up at. */
const animatedKeys = (assetId: string) =>
  ThumbnailSize.options.map((size) => animatedVariantKey(assetId, size));

/**
 * Whether the moving thumbnails of `meta` are worth making. The caps are on the source
 * pixels, not on the variants: sharp decodes each frame at full size before resizing it.
 */
export function fitsAnimatedCaps(
  meta: { frames: number; width: number; height: number },
  caps: AnimatedCaps,
) {
  const framePixels = meta.width * meta.height;
  return (
    meta.frames > 1 &&
    framePixels > 0 &&
    meta.frames <= caps.maxFrames &&
    framePixels <= caps.maxFramePixels &&
    meta.frames * framePixels <= caps.maxPixels
  );
}

async function sha256(storage: Storage, key: string) {
  const hash = createHash('sha256');
  await pipeline(await storage.read(key), hash);
  return hash.digest('hex');
}

async function sha256File(path: string) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

/**
 * Turns an uploaded original into a ready asset: checksum always; for images also the real
 * type, dimensions, EXIF without location, palette and WebP thumbnails without metadata; for
 * videos, when ffmpeg is installed, the duration, codecs and thumbnails of a poster frame,
 * and the playable copy queued when browsers cannot play the original (decision 0048).
 * Animated GIFs and animated WebPs also get moving thumbnails, when they fit `caps`. Camera
 * RAW files get the thumbnails of their embedded JPEG preview, with exiftool; PDFs those of
 * page 1 and their page count, with poppler.
 * Safe to run twice: variants are overwritten.
 */
/** What a pass did, for the job result and the tests. */
export interface ProcessResult {
  skipped?: 'gone';
  /** Left to the `office` queue. */
  queued?: 'office';
  variants?: number;
  animated?: number;
  proxy?: (typeof asset.$inferInsert)['proxyStatus'];
  pageCount?: number | null;
}

export async function processAsset(
  deps: MediaDeps,
  assetId: string,
  caps = ANIMATED_CAPS,
  /**
   * Whether an earlier attempt of this job may have run (a retry, a job taken back from a
   * worker that died). Only then is an asset found gone at the start cleaned up after: the
   * jobs of a deleted project that never started wrote nothing, and would otherwise record
   * every possible key of each of their files.
   */
  retried = true,
): Promise<ProcessResult> {
  const [row] = await deps.db.select().from(asset).where(eq(asset.id, assetId));
  if (!row) {
    // The earlier attempt wrote files just as the asset was deleted: its save timed out behind
    // the deletion's locks, or the worker died.
    if (retried) await dropFiles(deps, derivedKeys(assetId), assetId);
    return { skipped: 'gone' as const };
  }
  let result: ProcessResult;
  try {
    // The programs it runs show the file's name on the Server page.
    result = await withToolLabel(row.filename, () => processRow(deps, row, caps));
  } catch (err) {
    if (await removeIfGone(deps, row)) return { skipped: 'gone' as const };
    throw err;
  }
  if (await removeIfGone(deps, row)) return { skipped: 'gone' as const };
  return result;
}

/**
 * Every file a pass may write for an asset, whatever sizes it ended up at; when its row is known,
 * only those of its kind. The rows only come at the end (`save`): if the asset was deleted
 * meanwhile, its deletion recorded none of these.
 */
function derivedKeys(assetId: string, row?: { kind: string; filename: string }) {
  return [
    ...ThumbnailSize.options.map((size) => variantKey(assetId, size)),
    ...animatedKeys(assetId),
    ...(!row || row.kind === 'audio' ? [waveformKey(assetId)] : []),
    ...(!row || (row.kind === 'file' && officeExtension(row.filename))
      ? officeDerivativeKeys(assetId)
      : []),
  ];
}

/**
 * Removes what passes wrote for a deleted asset: nothing else would ever find those files.
 * Recorded first, as any deletion (#801): a kept backup may list them (#794), and a removal
 * that fails is retried by the sweep.
 */
async function dropFiles(deps: MediaDeps, keys: string[], assetId: string) {
  await recordDeletions(deps.db, keys);
  await removeDeletedFiles(deps.db, deps.storage, keys).catch((err) => {
    deps.log?.warn({ err, assetId }, 'files of a deleted asset left to the deletion sweep');
  });
}

/** True when the asset was deleted while it was processed, after dropping what was written. */
async function removeIfGone(deps: MediaDeps, row: typeof asset.$inferSelect) {
  const [still] = await deps.db.select({ id: asset.id }).from(asset).where(eq(asset.id, row.id));
  if (still) return false;
  await dropFiles(deps, derivedKeys(row.id, row), row.id);
  return true;
}

async function processRow(
  deps: MediaDeps,
  row: typeof asset.$inferSelect,
  caps: AnimatedCaps,
): Promise<ProcessResult> {
  const { db, storage } = deps;
  const assetId = row.id;
  await db.update(asset).set({ status: 'processing' }).where(eq(asset.id, assetId));

  // Read only the first 256 bytes to classify the file; paths that acquire a local copy compute
  // sha256 during that single download instead of pulling the original from S3 twice.
  const head = await readAll(await storage.read(row.storageKey, { start: 0, end: 255 }));
  // Most RAW formats are TIFF inside: they are told apart before the photos.
  const rawType = sniffRaw(head, row.filename, row.mime);
  if (rawType) return processRaw(deps, row, rawType);
  const design = designExtension(row.filename);
  if (design) return processDesign(deps, row, design, head);
  const office = officeExtension(row.filename);
  if (row.kind === 'file' && office) {
    if (!deps.enqueueOffice) return processOffice(deps, row, office);
    await deps.enqueueOffice(row.id);
    return { queued: 'office' as const };
  }
  if (row.kind === 'file' && isPdf(head)) return processPdf(deps, row);
  if (row.kind === 'audio') return processAudio(deps, row, head);
  if (row.kind === 'file' && isGpx(row, head)) return processGpx(deps, row);
  const filePreview =
    row.kind === 'file'
      ? await readFileMetadata(storage, row.storageKey, row.filename, row.size, deps.tmpDir)
      : null;
  const sniffed = sniffImage(head);
  // SVG is rasterised only when it was declared as such: it cannot be sniffed safely.
  const svg = !sniffed && row.kind === 'image' && row.mime === 'image/svg+xml';
  const video = !sniffed && !svg && row.kind === 'video' ? sniffVideo(head) : null;
  const tools = video ? await mediaTools() : null;
  if (!sniffed && !svg && !(video && tools?.ffmpeg)) {
    const digest = await sha256(storage, row.storageKey);
    await db
      .update(asset)
      .set({
        sha256: digest,
        status: 'ready',
        animated: false,
        ...(filePreview ? { exif: { ...row.exif, filePreview } } : {}),
      })
      .where(eq(asset.id, assetId));
    return { variants: 0 };
  }

  return withJobDir(deps.tmpDir, async (dir) => {
    const copy = await localSource(storage, row, dir);
    const digest = copy.sha256;
    const posterPath = join(dir, 'poster.png');
    try {
      if (video && tools?.ffmpeg) {
        // ffmpeg reads the original through a link in a folder of its own (see privateInput).
        const input = await privateInput(dir, copy.path);
        const info: VideoInfo | null = tools.ffprobe
          ? await probeVideo(tools.ffprobe, input, video).catch(() => null)
          : null;
        const durationMs = info?.durationMs ?? null;
        await extractPoster(tools.ffmpeg, input, posterPath, durationMs, video);
        const result = await thumbnails(deps, assetId, sharp(posterPath, { failOn: 'error' }));
        const { status: proxyStatus, enqueue } = await proxyState(
          deps,
          assetId,
          video,
          info,
          row.size,
        );
        await save(db, assetId, result.variants, {
          sha256: digest,
          width: info?.width ?? result.width,
          height: info?.height ?? result.height,
          durationMs,
          videoCodec: info?.videoCodec ?? null,
          audioCodec: info?.audioCodec ?? null,
          frameRate: info?.frameRate ?? null,
          mediaInfo: info?.videoCodec
            ? {
                hdr: info.hdr ?? null,
                bits: info.bits ?? 8,
                pixelFormat: info.pixelFormat,
                interlaced: info.interlaced ?? false,
                rotated: info.rotated ?? false,
              }
            : null,
          proxyStatus,
          proxyProgress: proxyStatus === 'ready' ? 100 : null,
          palette: result.palette,
          status: 'ready',
          animated: false,
        });
        if (enqueue) await deps.enqueueProxy?.(assetId);
        return { variants: result.variants.length, proxy: proxyStatus };
      }

      let mime = sniffed ?? row.mime;
      let input: Sharp;
      // Frames and frame size, for the moving variants: 1 frame for a still picture.
      let frames = 1;
      let frameWidth = 0;
      let frameHeight = 0;
      let delays: number[] | undefined;
      if (mime === 'image/heic') {
        if (!deps.heic || !(await heicFits(copy.path))) {
          await save(db, assetId, [], {
            sha256: digest,
            mime,
            kind: 'image',
            status: 'ready',
            animated: false,
          });
          return { variants: 0 };
        }
        const image = await decodeHeic(await readFile(copy.path));
        input = sharp(image.data, {
          raw: { width: image.width, height: image.height, channels: 4 },
          limitInputPixels: MAX_INPUT_PIXELS,
        });
      } else {
        if (svg && (await stat(copy.path)).size > SVG_MAX_BYTES) {
          await save(db, assetId, [], { sha256: digest, status: 'ready', animated: false });
          return { variants: 0 };
        }
        const source = svg ? await readPrefix(copy.path, SVG_MAX_BYTES) : copy.path;
        input = sharp(source, {
          failOn: 'error',
          animated: false,
          limitInputPixels: MAX_INPUT_PIXELS,
        });
        const meta = await input.metadata();
        mime = (meta.format && SHARP_MIME[meta.format]) ?? mime;
        frames = meta.pages ?? 1;
        frameWidth = meta.width ?? 0;
        frameHeight = meta.height ?? 0;
        delays = meta.delay;
      }

      const exif = await readExif(copy.path);
      const result = await thumbnails(deps, assetId, input);
      // A previous run may have made moving copies: the source may no longer move, or no longer fit.
      if (row.animated) await deps.storage.remove(animatedKeys(assetId));
      let animated = 0;
      if (frames > 1 && (mime === 'image/gif' || mime === 'image/webp')) {
        animated = await animatedThumbnails(deps, assetId, copy.path, result.widths, caps, {
          frames,
          width: frameWidth,
          height: frameHeight,
          delays,
        });
      }
      await save(db, assetId, result.variants, {
        sha256: digest,
        mime,
        kind: 'image',
        width: result.width,
        height: result.height,
        exif,
        palette: result.palette,
        status: 'ready',
        animated: animated > 0,
      });
      return { variants: result.variants.length, animated };
    } finally {
      await copy.done();
    }
  });
}

/** True when a HEIC is small enough to read whole and declares a size within the budget. */
async function heicFits(path: string) {
  if ((await stat(path)).size > HEIC_MAX_BYTES) return false;
  const meta = await sharp(path)
    .metadata()
    .catch(() => null);
  return !!meta?.width && !!meta.height && meta.width * meta.height <= MAX_INPUT_PIXELS;
}

/** A path to the original inside `dir` and its SHA-256, computed in one pass when copied from S3. */
async function localSource(storage: Storage, row: typeof asset.$inferSelect, dir: string) {
  if (storage.copiesToLocal) await ensureFreeSpace(dir, row.size, 'the copy of the original');
  const copy = await storage.localCopy(row.storageKey, dir);
  const digest = copy.sha256 ?? (await sha256File(copy.path));
  return { ...copy, sha256: digest };
}

/** A missing/broken embedded preview leaves the untouched original as an icon card. */
async function processDesign(
  deps: MediaDeps,
  row: typeof asset.$inferSelect,
  ext: string,
  head: Buffer,
) {
  // Keep AI's type: a PDF-compatible Illustrator file still belongs to the design family.
  if (ext === 'ai' && isPdf(head)) return processPdf(deps, row, row.mime);
  // shortcut: source files above 2 GiB keep their icon; raise with a streaming use case.
  if (row.size > 2 * 1024 ** 3 || ext === 'ai') {
    const digest = await sha256(deps.storage, row.storageKey);
    await save(deps.db, row.id, [], {
      sha256: digest,
      status: 'ready' as const,
      animated: false,
      kind: 'file' as const,
    });
    return { variants: 0 };
  }
  return withJobDir(deps.tmpDir, async (dir) => {
    const copy = await localSource(deps.storage, row, dir);
    const plain = {
      sha256: copy.sha256,
      status: 'ready' as const,
      animated: false,
      kind: 'file' as const,
    };
    try {
      const photoshop = ext === 'psd' || ext === 'psb' ? await readPhotoshop(copy.path) : null;
      const metadata =
        photoshop?.layerCount !== null && photoshop?.layerCount !== undefined
          ? { exif: { LayerCount: photoshop.layerCount } }
          : {};
      if (photoshop?.pixels) {
        const { data, ...raw } = photoshop.pixels;
        const result = await thumbnails(deps, row.id, sharp(data, { raw }));
        await save(deps.db, row.id, result.variants, {
          ...plain,
          ...metadata,
          width: photoshop.document.width,
          height: photoshop.document.height,
          palette: result.palette,
        });
        return { variants: result.variants.length };
      }
      const preview = await (async () => {
        if (ext === 'psd' || ext === 'psb') {
          if (head.toString('ascii', 0, 4) !== '8BPS') return null;
          const { exiftool } = await mediaTools();
          return exiftool ? photoshopPreview(exiftool, copy.path) : null;
        }
        return archiveDesignPreview(copy.path, ext);
      })().catch(() => null);
      // Archive names are hints: accept only raster PNG/JPEG bytes, never SVG or documents.
      if (preview && ['image/png', 'image/jpeg'].includes(sniffImage(preview) ?? '')) {
        const pixels = await sharp(preview, { failOn: 'error', limitInputPixels: 100_000_000 })
          .rotate()
          .raw()
          .toBuffer({ resolveWithObject: true })
          .catch(() => null);
        if (pixels) {
          const result = await thumbnails(
            deps,
            row.id,
            sharp(pixels.data, {
              raw: {
                width: pixels.info.width,
                height: pixels.info.height,
                channels: pixels.info.channels,
              },
            }),
          );
          await save(deps.db, row.id, result.variants, {
            ...plain,
            ...metadata,
            width: result.width,
            height: result.height,
            palette: result.palette,
          });
          return { variants: result.variants.length };
        }
      }
      await save(deps.db, row.id, [], { ...plain, ...metadata });
      return { variants: 0 };
    } finally {
      await copy.done();
    }
  });
}

/**
 * A camera RAW file: thumbnails from the largest JPEG preview the camera embedded, turned by
 * the orientation of the RAW, and its EXIF, read by exiftool. The RAW itself is never
 * developed. Without exiftool, or without a preview, the file is ready with no thumbnails and
 * keeps its kind: a file card with its RAW type.
 */
async function processRaw(deps: MediaDeps, row: typeof asset.$inferSelect, mime: string) {
  const { db, storage } = deps;
  const { exiftool } = await mediaTools();
  if (deps.raw === false || !exiftool) {
    const digest = await sha256(storage, row.storageKey);
    await save(db, row.id, [], { sha256: digest, mime, status: 'ready' as const, animated: false });
    return { variants: 0 };
  }
  return withJobDir(deps.tmpDir, async (dir) => {
    const copy = await localSource(storage, row, dir);
    const plain = { sha256: copy.sha256, mime, status: 'ready' as const, animated: false };
    try {
      const [preview, meta] = await Promise.all([
        extractRawPreview(exiftool, copy.path, join(dir, 'previews')),
        readRawExif(exiftool, copy.path),
      ]);
      const pixels = preview
        ? await orientedPixels(preview, meta.orientation).catch((err) => {
            // A broken preview is not a broken upload: the RAW is kept, without thumbnails.
            deps.log?.warn({ err, assetId: row.id }, 'RAW preview does not decode');
            return null;
          })
        : null;
      if (!pixels) {
        await save(db, row.id, [], { ...plain, exif: meta.exif });
        return { variants: 0 };
      }
      const { data, ...raw } = pixels;
      const result = await thumbnails(deps, row.id, sharp(data, { raw }));
      await save(db, row.id, result.variants, {
        ...plain,
        kind: 'image',
        width: result.width,
        height: result.height,
        exif: meta.exif,
        palette: result.palette,
      });
      return { variants: result.variants.length };
    } finally {
      await copy.done();
    }
  });
}

/**
 * A PDF: its page count and thumbnails of page 1, rendered by poppler with time and memory
 * limits. Encrypted or broken PDFs, or a server without poppler, leave the file ready with no
 * thumbnails: the card falls back to its badge.
 */
async function processPdf(
  deps: MediaDeps,
  row: typeof asset.$inferSelect,
  mime = 'application/pdf',
) {
  const { db, storage } = deps;
  const { pdftoppm, pdfinfo } = await mediaTools();
  if (deps.pdf === false || !pdftoppm || !pdfinfo) {
    const digest = await sha256(storage, row.storageKey);
    await save(db, row.id, [], {
      sha256: digest,
      mime,
      status: 'ready' as const,
      kind: 'file' as const,
      pageCount: null,
    });
    return { variants: 0 };
  }
  return withJobDir(deps.tmpDir, async (dir) => {
    const copy = await localSource(storage, row, dir);
    const plain = {
      sha256: copy.sha256,
      mime,
      status: 'ready' as const,
      kind: 'file' as const,
    };
    const prefix = join(dir, 'page1');
    try {
      const { pageCount } = await readPdfInfo(pdfinfo, copy.path);
      const page = pageCount ? await renderFirstPage(pdftoppm, copy.path, prefix) : null;
      if (!page) {
        await save(db, row.id, [], { ...plain, pageCount });
        return { variants: 0, pageCount };
      }
      const result = await thumbnails(deps, row.id, sharp(page, { failOn: 'error' }));
      await save(db, row.id, result.variants, {
        ...plain,
        pageCount,
        width: result.width,
        height: result.height,
        palette: result.palette,
      });
      return { variants: result.variants.length, pageCount };
    } finally {
      await copy.done();
    }
  });
}

/** A GPX file: by its name or type, and XML inside. */
function isGpx(row: typeof asset.$inferSelect, head: Buffer): boolean {
  const named = row.filename.toLowerCase().endsWith('.gpx') || row.mime === 'application/gpx+xml';
  const text = head
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart();
  return named && (text.startsWith('<?xml') || text.startsWith('<gpx'));
}

/**
 * A GPX file (decision 0053): the length and climb of its route and the line to draw, and,
 * when the instance has maps, thumbnails of the map around it. A file past the size limit or
 * without points stays a plain file; a map that cannot be fetched leaves the route alone.
 */
async function processGpx(deps: MediaDeps, row: typeof asset.$inferSelect) {
  const { db, storage } = deps;
  if (row.size > GPX_MAX_BYTES) {
    const digest = await sha256(storage, row.storageKey);
    await save(db, row.id, [], { sha256: digest, status: 'ready' as const, track: null });
    return { variants: 0 };
  }
  const bytes = await readAll(await storage.read(row.storageKey));
  const plain = {
    sha256: createHash('sha256').update(bytes).digest('hex'),
    status: 'ready' as const,
    track: null,
  };
  const xml = bytes.toString('utf8');
  const segments = parseGpx(xml);
  if (segments.length === 0) {
    await save(db, row.id, [], plain);
    return { variants: 0 };
  }
  const view = viewOf(segments.flat());
  const fields = {
    ...plain,
    track: { ...trackStats(segments), points: routeLine(segments, view), view },
    width: MAP_WIDTH,
    height: MAP_HEIGHT,
  };
  if (!deps.maps) {
    await save(db, row.id, [], fields);
    return { variants: 0 };
  }
  try {
    const result = await thumbnails(deps, row.id, sharp(await renderMap(deps.maps, view)));
    await save(db, row.id, result.variants, fields);
    return { variants: result.variants.length };
  } catch (err) {
    deps.log?.warn({ err, assetId: row.id }, 'map of a GPX route not made: keeping the route');
    await save(db, row.id, [], fields);
    return { variants: 0 };
  }
}

/**
 * An audio file (#327): duration and codec from ffprobe, the peaks of its waveform as a small
 * JSON variant, and an AAC copy queued when browsers do not all play the original. Without
 * ffmpeg, or for a file that is no audio container, it is ready as it is: the card still
 * plays it, over a flat bar. The real type replaces a vague declared one.
 */
async function processAudio(deps: MediaDeps, row: typeof asset.$inferSelect, head: Uint8Array) {
  const { db, storage } = deps;
  const container = sniffAudio(head);
  const mimeField = container && !row.mime.startsWith('audio/') ? { mime: container } : {};
  const { ffmpeg, ffprobe } = await mediaTools();
  if (!container || !ffmpeg || !ffprobe) {
    const digest = await sha256(storage, row.storageKey);
    await save(db, row.id, [], {
      sha256: digest,
      status: 'ready' as const,
      animated: false,
      ...mimeField,
    });
    return { variants: 0 };
  }
  return withJobDir(deps.tmpDir, async (dir) => {
    const copy = await localSource(storage, row, dir);
    const plain = {
      sha256: copy.sha256,
      status: 'ready' as const,
      animated: false,
      ...mimeField,
    };
    try {
      const input = await privateInput(dir, copy.path);
      const info = await probeVideo(ffprobe, input, container).catch(() => null);
      const durationMs = info?.durationMs ?? null;
      const peaks = info?.audioCodec
        ? await readPeaks(ffmpeg, input, container, durationMs).catch((err) => {
            // No waveform is not a broken upload: the card plays over a flat bar.
            deps.log?.warn({ err, assetId: row.id }, 'audio waveform failed');
            return null;
          })
        : null;
      const variants: Array<typeof assetVariant.$inferInsert> = [];
      if (peaks && peaks.length > 0) {
        const key = waveformKey(row.id);
        const data = Buffer.from(JSON.stringify({ peaks }));
        await storage.write(key, data, 'application/json');
        variants.push({
          assetId: row.id,
          size: 'waveform',
          width: peaks.length,
          height: 100,
          storageKey: key,
          mime: 'application/json',
          bytes: data.length,
        });
      }
      const { status: proxyStatus, enqueue } = await proxyState(
        deps,
        row.id,
        container,
        info,
        row.size,
      );
      await save(db, row.id, variants, {
        ...plain,
        durationMs,
        audioCodec: info?.audioCodec ?? null,
        proxyStatus,
        proxyProgress: proxyStatus === 'ready' ? 100 : null,
      });
      if (enqueue) await deps.enqueueProxy?.(row.id);
      return { variants: variants.length, proxy: proxyStatus };
    } finally {
      await copy.done();
    }
  });
}

/**
 * Where the playable copy of a video stands before the poster is saved: `queued` when one is
 * to be made (the caller queues it), `ready` when an earlier run made it, `skipped` when the
 * instance does not make it, null when the original plays as it is. A heavy original that
 * plays still gets the ladder (decision 0128): its status stays null, `enqueue` is true.
 */
async function proxyState(
  deps: MediaDeps,
  assetId: string,
  container: string,
  info: VideoInfo | null,
  size: number,
): Promise<{ status: (typeof asset.$inferInsert)['proxyStatus']; enqueue: boolean }> {
  if (!info) return { status: null, enqueue: false };
  const plan = videoPlan(container, info, size, await proxySettings(deps));
  if (plan.kind === 'none') return { status: null, enqueue: false };
  if (plan.kind === 'skip' || !deps.enqueueProxy) return { status: 'skipped', enqueue: false };
  if (plan.kind === 'ladder') {
    // A second pass (a reprocess, an import) keeps rungs already made with these settings.
    const recipes = recipesOf(await proxySettings(deps));
    const ready = await deps.db
      .select({ name: assetRendition.name, recipe: assetRendition.recipe })
      .from(assetRendition)
      .where(and(eq(assetRendition.assetId, assetId), eq(assetRendition.status, 'ready')));
    const done = plan.rungs.every((r) =>
      ready.some((x) => x.name === r && x.recipe === recipes[r]),
    );
    if (plan.original) return { status: null, enqueue: !done };
    return done ? { status: 'ready', enqueue: false } : { status: 'queued', enqueue: true };
  }
  const [made] = await deps.db
    .select({ size: assetVariant.size })
    .from(assetVariant)
    .where(and(eq(assetVariant.assetId, assetId), eq(assetVariant.size, 'proxy')));
  return made ? { status: 'ready', enqueue: false } : { status: 'queued', enqueue: true };
}

/** The copies settings of this job: the instance's, with the choices of Settings → Video. */
export async function proxySettings(deps: Pick<MediaDeps, 'db' | 'proxies' | 'videoEnv'>) {
  const base = deps.proxies ?? DEFAULT_PROXY_SETTINGS;
  if (!deps.videoEnv) return base;
  return applyVideoSettings(base, (await readVideoSettings(deps.db, deps.videoEnv)).settings);
}

/** WebP thumbnails and dominant colours of a picture, upright. */
async function thumbnails(deps: MediaDeps, assetId: string, input: Sharp) {
  const { width, height } = (await input.metadata()).autoOrient;
  // Orientation is applied to the pixels, so the variants need no EXIF to display upright. Never
  // decoded wider than the largest variant: a 100 megapixel photo would take 300 MB of memory.
  const { data: pixels, info } = await input
    .rotate()
    .resize({ width: SIZES.at(-1), withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const raw = { width: info.width, height: info.height, channels: info.channels };
  const base = () => sharp(pixels, { raw });
  const colours = await base().resize(64, 64, { fit: 'inside' }).removeAlpha().raw().toBuffer();

  const widths = variantWidths(width);
  const variants: Array<typeof assetVariant.$inferInsert> = [];
  for (const width of widths) {
    const { data, info: out } = await base()
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: 80, effort: 4 })
      .toBuffer({ resolveWithObject: true });
    const size = String(width) as ThumbnailSize;
    const key = variantKey(assetId, size);
    await deps.storage.write(key, data, 'image/webp');
    variants.push({
      assetId,
      size,
      width: out.width,
      height: out.height,
      storageKey: key,
      bytes: data.length,
    });
  }
  return { variants, widths, width, height, palette: palette(colours) };
}

/**
 * Moving WebP copies of the thumbnails of an animated source, at keys of their own
 * (`variants/<assetId>/<size>-animated.webp`), never rows: the database has no room for a
 * second variant at the same size, and whether one exists is derived from these caps.
 * Returns how many were written; 0 when the source is too long or the result too heavy,
 * and the posters stay the only variants. A source that does not decode frame by frame is
 * never an error for the asset: the posters are already saved, and this pass just gives up.
 */
async function animatedThumbnails(
  deps: MediaDeps,
  assetId: string,
  source: string,
  widths: number[],
  caps: AnimatedCaps,
  meta: { frames: number; width: number; height: number; delays?: number[] | undefined },
) {
  if (!fitsAnimatedCaps(meta, caps)) return 0;
  const targets = widths
    .filter((w) => w <= caps.maxWidth)
    .map((width) => ({ width, key: animatedVariantKey(assetId, String(width)) }));
  if (targets.length === 0) return 0;

  try {
    // Every frame is decoded once, at its own size: decoding the source again for each
    // variant is what the caps above are about, and it would pay that cost three times.
    const { data: pixels, info } = await sharp(source, { animated: true, failOn: 'none' })
      .rotate()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const pageHeight = info.pageHeight;
    if (!pageHeight || pageHeight >= info.height) return 0;
    const pages = Math.round(info.height / pageHeight);
    const raw = {
      width: info.width,
      height: info.height,
      // Animated WebPs decode to RGB, GIFs to RGBA: the buffer is as wide as it says.
      channels: info.channels as 3 | 4,
      pageHeight,
    };
    // Timings are lost in the raw pixels: they come from the metadata of the source.
    const delay = meta.delays?.length === pages ? meta.delays : undefined;

    const rendered: Array<{ key: string; data: Buffer }> = [];
    let bytes = 0;
    for (const target of targets) {
      const { data } = await sharp(pixels, { raw, animated: true })
        .resize({ width: target.width, withoutEnlargement: true })
        .webp({ quality: 80, effort: 4, loop: 0, delay })
        .toBuffer({ resolveWithObject: true });
      bytes += data.length;
      if (bytes > caps.maxBytes) return 0;
      rendered.push({ key: target.key, data });
    }
    for (const r of rendered) await deps.storage.write(r.key, r.data, 'image/webp');
    return rendered.length;
  } catch (err) {
    // A corrupt frame must not cost the asset: the posters are saved, the motion is not.
    deps.log?.warn({ err, assetId }, 'moving thumbnails failed: keeping the posters');
    await deps.storage.remove(animatedKeys(assetId));
    return 0;
  }
}

async function save(
  db: Database,
  assetId: string,
  variants: Array<typeof assetVariant.$inferInsert>,
  fields: Partial<typeof asset.$inferInsert>,
) {
  await db.transaction(async (tx) => {
    // The file's row first, then its copies (which lock the uploader's storage total): the order
    // of an account deletion, so the two never wait on each other (#879).
    await tx.update(asset).set(fields).where(eq(asset.id, assetId));
    // The playable copy of a video is made by a job of its own and outlives a second pass.
    await tx
      .delete(assetVariant)
      .where(and(eq(assetVariant.assetId, assetId), ne(assetVariant.size, 'proxy')));
    if (variants.length > 0) await tx.insert(assetVariant).values(variants);
  });
}

/** Called when the last retry failed. */
export async function markFailed(db: Database, assetId: string) {
  await db.update(asset).set({ status: 'failed' }).where(eq(asset.id, assetId));
}

/** Office uses the same bounded Poppler render and thumbnails as PDFs. */
async function processOffice(deps: MediaDeps, row: typeof asset.$inferSelect, ext: string) {
  return withJobDir(deps.tmpDir, async (dir) => {
    if (row.size > OFFICE_CAPS.input) {
      const digest = await sha256(deps.storage, row.storageKey);
      await save(deps.db, row.id, [], {
        sha256: digest,
        status: 'ready' as const,
        pageCount: null,
      });
      return { variants: 0 };
    }
    const copy = await localSource(deps.storage, row, dir);
    const plain = { sha256: copy.sha256, status: 'ready' as const, pageCount: null };
    let sheets: OfficeSheet[] = [];
    try {
      try {
        sheets = await readSheets(copy.path, row.filename, row.size, ext);
      } catch (err) {
        deps.log?.warn({ err, assetId: row.id }, 'Spreadsheet cannot be previewed');
        // Too big is said in the viewer; a file that is not a spreadsheet has no grid at all.
        if (overLimits(err)) sheets = [oversizedSheet(row.filename)];
      }
      let pageCount = 0;
      let written = 0;
      const revision = createHash('sha256').update(JSON.stringify(sheets));
      let first: Awaited<ReturnType<typeof thumbnails>> | null = null;
      try {
        const pdf = await convertOffice(copy.path, dir, ext);
        const { pdftoppm, pdfinfo } = await mediaTools();
        if (pdf && pdftoppm && pdfinfo) {
          const info = await readPdfInfo(pdfinfo, pdf);
          if (!info.pageCount || info.pageCount > OFFICE_CAPS.pages)
            throw new Error('Office page cap');
          const deadline = Date.now() + 120_000;
          let total = 0;
          let cover = '';
          for (let n = 1; n <= info.pageCount; n++) {
            if (Date.now() > deadline) throw new Error('Office rendering timeout');
            const page = await renderFirstPage(pdftoppm, pdf, join(dir, `page${n}`), n);
            if (!page) throw new Error('Cannot render Office page');
            const image = sharp(page, { failOn: 'error' });
            const data = await image.webp({ quality: 85 }).toBuffer();
            total += data.length;
            revision.update(data);
            if (total > 32 * 1024 ** 2) throw new Error('Office page bytes cap');
            await deps.storage.write(officeKey(row.id, `page-${n}.webp`), data, 'image/webp');
            written = n;
            if (n === 1) cover = page;
          }
          // Only once every page is in: without rows, nothing would ever remove these files.
          first = await thumbnails(deps, row.id, sharp(cover, { failOn: 'error' }));
          pageCount = info.pageCount;
        }
      } catch (err) {
        first = null;
        // Some thumbnails may be in already; without an earlier conversion no row points at them.
        if (written && !row.pageCount)
          await deps.storage.remove(ThumbnailSize.options.map((size) => variantKey(row.id, size)));
        deps.log?.warn({ err, assetId: row.id }, 'Office conversion unavailable');
      }
      await deps.storage.write(
        officeKey(row.id, 'manifest.json'),
        Buffer.from(
          JSON.stringify({ pageCount, revision: revision.digest('hex').slice(0, 16), sheets }),
        ),
        'application/json',
      );
      // Pages of an earlier, longer conversion, or of this one when it failed half-way, are not
      // served: do not keep them.
      const stored = Math.max(row.pageCount ?? 0, written);
      if (stored > pageCount)
        await deps.storage.remove(
          Array.from({ length: stored - pageCount }, (_, i) =>
            officeKey(row.id, `page-${pageCount + i + 1}.webp`),
          ),
        );
      const { OfficeSheetCount: _before, ...exif } = row.exif ?? {};
      const grid = sheets.some((s) => s.rows.length > 0);
      await save(deps.db, row.id, first?.variants ?? [], {
        ...plain,
        pageCount: pageCount || null,
        exif: { ...exif, ...(grid ? { OfficeSheetCount: sheets.length } : {}) },
        ...(first ? { width: first.width, height: first.height } : {}),
      });
      return { variants: first?.variants.length ?? 0, pageCount: pageCount || null };
    } finally {
      await copy.done();
    }
  });
}

/** The grids of a CSV or XLSX, up to the limits; none for other Office files. */
async function readSheets(path: string, filename: string, size: number, ext: string) {
  if (ext !== 'csv' && ext !== 'xlsx') return [];
  if (size > SHEET_LIMITS.bytes) return [oversizedSheet(filename)];
  if (ext === 'xlsx') return readXlsx(path);
  const { rows, truncated } = parseCsv(decodeCsv(await readFile(path)));
  return [{ name: filename.replace(/\.[^.]*$/, ''), rows, ...(truncated ? { truncated } : {}) }];
}
