import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { truncate } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { VideoRung } from '@inkadra/shared';
import { eq, inArray, like, sql } from 'drizzle-orm';
import pino from 'pino';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDatabase, runMigrations } from '../db/client.ts';
import {
  asset,
  assetRendition,
  assetVariant,
  instanceBackup,
  pendingFileDeletion,
  project,
} from '../db/schema.ts';
import { DELETION_GRACE_MS, sweepDeletions } from '../file-deletions.ts';
import { toProxy } from '../http/assets-routes.ts';
import { renditionsOf } from '../http/hls.ts';
import { projectFiles } from '../http/projects-routes.ts';
import { requeueStuckProxies, retried, STUCK_PROXY_MS } from '../queues.ts';
import {
  animatedVariantKey,
  officeKey,
  originalKey,
  proxyKey,
  readAll,
  variantKey,
} from '../storage.ts';
import { testDeps } from '../test-deps.ts';
import { writeZip } from '../transfers/zip.ts';
import { chooseVideoEncoder, forgetVideoEncoder, readVideoEncoder } from './encoder-setting.ts';
import { photoshopFixture } from './fixtures/photoshop.ts';
import { SOFTWARE_ENCODER } from './hwaccel.ts';
import { convertOffice } from './office.ts';
import { renderFirstPage } from './pdf.ts';
import {
  ANIMATED_CAPS,
  fitsAnimatedCaps,
  HEIC_MAX_BYTES,
  processAsset,
  SVG_MAX_BYTES,
  variantWidths,
} from './process.ts';
import { markProxyFailed, runProxy } from './proxy.ts';
import {
  DEFAULT_PROXY_SETTINGS,
  mediaTools,
  probeVideo,
  resetMediaTools,
  sniffVideo,
} from './video.ts';

vi.mock('./office.ts', async (original) => {
  const real = await original<typeof import('./office.ts')>();
  return { ...real, convertOffice: vi.fn(real.convertOffice) };
});
vi.mock('./pdf.ts', async (original) => {
  const real = await original<typeof import('./pdf.ts')>();
  return { ...real, renderFirstPage: vi.fn(real.renderFirstPage) };
});

const url = process.env.DATABASE_URL;
const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

/** A tiny animated GIF, generated on the fly: no binary fixture in the repository. */
async function animatedGif(frames: number, width = 120, height = 80, delay?: number[]) {
  const pages = await Promise.all(
    Array.from({ length: frames }, (_, i) =>
      sharp({
        create: {
          width,
          height,
          channels: 4,
          background: { r: (i * 70) % 256, g: 60, b: 150, alpha: 1 },
        },
      })
        .png()
        .toBuffer(),
    ),
  );
  return sharp(pages, { join: { animated: true } })
    .gif({ loop: 0, delay })
    .toBuffer();
}

/** The same frames as an animated WebP, which sharp decodes to RGB rather than RGBA. */
async function animatedWebp(frames: number, delay: number[]) {
  const pages = await Promise.all(
    Array.from({ length: frames }, (_, i) =>
      sharp({
        create: {
          width: 120,
          height: 80,
          channels: 3,
          background: { r: (i * 70) % 256, g: 60, b: 150 },
        },
      })
        .png()
        .toBuffer(),
    ),
  );
  return sharp(pages, { join: { animated: true } })
    .webp({ loop: 0, delay })
    .toBuffer();
}

/** A still picture, to re-process an asset whose source has stopped moving. */
async function stillPng(width = 120, height = 80) {
  return sharp({ create: { width, height, channels: 3, background: '#334455' } })
    .png()
    .toBuffer();
}

/**
 * The same GIF with a frame that no longer decodes: sharp still reads the metadata and the
 * poster, and fails when it has to decode every frame. No huge or binary fixture needed.
 */
async function brokenAnimation(gif: Buffer) {
  const decodes = async (body: Buffer, animated: boolean) => {
    try {
      const pipeline = sharp(body, { animated, failOn: 'error' });
      await (animated ? pipeline.rotate().raw() : pipeline.resize({ width: 32 }).webp()).toBuffer();
      return true;
    } catch {
      return false;
    }
  };
  for (let i = 32; i < gif.length; i++) {
    const body = Buffer.from(gif);
    body[i] = body[i] === 0xff ? 0x00 : 0xff;
    if (!(await decodes(body, false))) continue;
    if (!(await decodes(body, true))) return body;
  }
  throw new Error('could not corrupt the animation of this GIF');
}

describe('fitsAnimatedCaps', () => {
  it('counts the pixels of the source, not of the scaled variants', () => {
    // 60 frames of 4000×4000 are 960 MP for sharp, whatever width the variants end up at.
    expect(fitsAnimatedCaps({ frames: 60, width: 4000, height: 4000 }, ANIMATED_CAPS)).toBe(false);
    expect(fitsAnimatedCaps({ frames: 3, width: 120, height: 80 }, ANIMATED_CAPS)).toBe(true);
  });

  it('caps one frame and the frame count too', () => {
    // 25 MP per frame is past the per-frame cap, though 50 MP in all is not.
    expect(fitsAnimatedCaps({ frames: 2, width: 5000, height: 5000 }, ANIMATED_CAPS)).toBe(false);
    expect(fitsAnimatedCaps({ frames: 301, width: 120, height: 80 }, ANIMATED_CAPS)).toBe(false);
    expect(fitsAnimatedCaps({ frames: 1, width: 120, height: 80 }, ANIMATED_CAPS)).toBe(false);
    expect(fitsAnimatedCaps({ frames: 3, width: 0, height: 0 }, ANIMATED_CAPS)).toBe(false);
  });
});

describe('variantWidths', () => {
  it('never upscales and keeps the picture at its own width up to the largest size', () => {
    expect(variantWidths(6000)).toEqual([256, 512, 1024, 2048]);
    // 1024 holds the 800 pixels: exports and the viewer get the whole picture.
    expect(variantWidths(800)).toEqual([256, 512, 1024]);
    expect(variantWidths(2047)).toEqual([256, 512, 1024, 2048]);
    // A picture exactly as wide as a size keeps that size: a map would stop at half its pixels.
    expect(variantWidths(1024)).toEqual([256, 512, 1024]);
    expect(variantWidths(120)).toEqual([256]);
  });
});

describe.skipIf(!url)('processAsset (needs DATABASE_URL)', () => {
  const log = pino({ level: 'silent' });
  let db: ReturnType<typeof createDatabase>['db'];
  let client: ReturnType<typeof createDatabase>['sql'];
  let storage: ReturnType<typeof testDeps>['storage'];
  let root = '';
  let deps: {
    db: ReturnType<typeof createDatabase>['db'];
    storage: ReturnType<typeof testDeps>['storage'];
    tmpDir: string;
    heic: boolean;
  };
  let projectId = '';

  beforeAll(async () => {
    ({ db, sql: client } = createDatabase(url ?? 'postgres://unused', 2));
    ({ storage, root } = testDeps(db, log));
    deps = { db, storage, tmpDir: join(root, 'tmp'), heic: true };
    await runMigrations(url ?? '', migrationsFolder);
    await db.execute(sql`truncate table "user", project, instance_setting cascade`);
    const [p] = await db.insert(project).values({ name: 'Media', position: 'a0' }).returning();
    projectId = p?.id ?? '';
  });
  afterAll(() => client.end());

  async function upload(body: Buffer, mime: string, filename: string) {
    const id = randomUUID();
    await storage.write(originalKey(id), body, mime);
    await db.insert(asset).values({
      id,
      projectId,
      kind:
        mime.startsWith('image/') || filename.endsWith('.heic')
          ? 'image'
          : mime.startsWith('video/') || mime === 'application/vnd.apple.mpegurl'
            ? 'video'
            : mime.startsWith('audio/')
              ? 'audio'
              : 'file',
      mime,
      filename,
      size: body.length,
      storageKey: originalKey(id),
    });
    return id;
  }

  const load = async (id: string) => {
    const [row] = await db.select().from(asset).where(eq(asset.id, id));
    const variants = await db.select().from(assetVariant).where(eq(assetVariant.assetId, id));
    return { row, variants: variants.sort((a, b) => a.width - b.width) };
  };

  it('queues again a copy shown as queued with no job, once it is old enough', async () => {
    const stuck = await upload(Buffer.from('x'), 'video/quicktime', 'stuck.mov');
    const waiting = await upload(Buffer.from('x'), 'video/quicktime', 'waiting.mov');
    const fresh = await upload(Buffer.from('x'), 'video/quicktime', 'fresh.mov');
    const old = new Date(Date.now() - STUCK_PROXY_MS - 60_000);
    await db
      .update(asset)
      .set({ proxyStatus: 'queued', createdAt: old })
      .where(inArray(asset.id, [stuck, waiting]));
    await db.update(asset).set({ proxyStatus: 'processing' }).where(eq(asset.id, fresh));
    const made: string[] = [];
    const jobs = {
      processAsset: async () => {},
      deleteFiles: async () => {},
      makeProxy: async (id: string) => void made.push(id),
      proxyQueued: async (id: string) => id === waiting,
    };
    expect(await requeueStuckProxies(db, jobs)).toBe(1);
    expect(made).toEqual([stuck]);
  });

  it.each([1, 2])(
    'prefers the full v%s saved composite and persists layer count',
    async (version) => {
      const fixture = photoshopFixture({ version, rle: true, depth: 16, layers: -24 });
      const id = await upload(
        fixture.data,
        'image/vnd.adobe.photoshop',
        `composite.${version === 2 ? 'psb' : 'psd'}`,
      );
      expect((await processAsset(deps, id)).variants).toBeGreaterThan(0);
      const { row } = await load(id);
      expect(row).toMatchObject({ width: 4, height: 2, exif: { LayerCount: 24 }, status: 'ready' });
      expect(await readAll(await storage.read(originalKey(id)))).toEqual(fixture.data);
    },
  );

  it.each([1, 2])('extracts a generated Photoshop v%s thumbnail with exiftool', async (version) => {
    if (!(await mediaTools()).exiftool) return;
    const jpeg = await sharp(await stillPng())
      .jpeg()
      .toBuffer();
    const header = Buffer.alloc(26);
    header.write('8BPS');
    header.writeUInt16BE(version, 4);
    header.writeUInt16BE(3, 12);
    header.writeUInt32BE(80, 14);
    header.writeUInt32BE(120, 18);
    header.writeUInt16BE(8, 22);
    header.writeUInt16BE(3, 24);
    const thumb = Buffer.alloc(28);
    [1, 120, 80, 360, 28800, jpeg.length].forEach((n, i) => {
      thumb.writeUInt32BE(n, i * 4);
    });
    thumb.writeUInt16BE(24, 24);
    thumb.writeUInt16BE(1, 26);
    const resource = Buffer.alloc(12);
    resource.write('8BIM');
    resource.writeUInt16BE(1036, 4);
    resource.writeUInt32BE(thumb.length + jpeg.length, 8);
    const resources = Buffer.concat([resource, thumb, jpeg, Buffer.alloc(jpeg.length % 2)]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(resources.length);
    const body = Buffer.concat([
      header,
      Buffer.alloc(4),
      length,
      resources,
      Buffer.alloc(version === 2 ? 8 : 4),
      Buffer.from([0, 2]), // Unsupported ZIP composite exercises the thumbnail fallback.
    ]);
    const id = await upload(
      body,
      'image/vnd.adobe.photoshop',
      `art.${version === 2 ? 'psb' : 'psd'}`,
    );
    expect((await processAsset(deps, id)).variants).toBeGreaterThan(0);
    expect((await load(id)).row).toMatchObject({
      kind: 'file',
      width: 120,
      height: 80,
      status: 'ready',
    });
  });

  it.each([
    ['procreate', 'QuickLook/Thumbnail.png'],
    ['sketch', 'previews/preview.png'],
    ['afdesign', 'previews/preview.png'],
    ['afphoto', 'QuickLook/Thumbnail.png'],
  ])('makes normal variants from %s and preserves the original', async (ext, entry) => {
    const path = join(root, `generated-${ext}.zip`);
    const zip = writeZip(path);
    await zip.addBuffer(entry, await stillPng());
    await zip.close();
    const body = readFileSync(path);
    const id = await upload(body, 'application/octet-stream', `art.${ext}`);
    expect((await processAsset(deps, id)).variants).toBeGreaterThan(0);
    const result = await load(id);
    expect(result.row).toMatchObject({ kind: 'file', status: 'ready', width: 120, height: 80 });
    expect(await readAll(await storage.read(originalKey(id)))).toEqual(body);
  });

  it('rasterises an SVG without reading the other originals, by any reference', async () => {
    const red = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#f00' } })
      .png()
      .toBuffer();
    const sibling = await upload(red, 'image/png', 'other-project.png');
    const path = join(root, 'files', originalKey(sibling));
    const drawing = (href: string) =>
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="64" height="64"><image href="${href}" xlink:href="${href}" width="64" height="64"/></svg>`;
    const opaque = async (image: Buffer) => {
      const { data } = await sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      return Math.max(...data.filter((_, i) => i % 4 === 3));
    };
    for (const href of [sibling, path, pathToFileURL(path).href]) {
      // Control: opened by its path in the same folder, librsvg does draw the neighbour.
      const beside = join(root, 'files', 'originals', `control-${randomUUID()}.svg`);
      writeFileSync(beside, drawing(href));
      expect(await opaque(await sharp(beside).png().toBuffer())).toBe(255);

      const id = await upload(Buffer.from(drawing(href)), 'image/svg+xml', 'drawing.svg');
      expect(await processAsset(deps, id)).toMatchObject({ variants: 1 });
      const { variants } = await load(id);
      const thumb = await readAll(await storage.read(variants[0]?.storageKey ?? ''));
      // Transparent: the picture next to it in files/originals was not drawn.
      expect(await opaque(thumb)).toBe(0);
    }
  });

  it('keeps an SVG at the size of its viewBox in the largest thumbnail', async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect width="400" height="300" fill="#0a0"/></svg>`;
    const id = await upload(Buffer.from(svg), 'image/svg+xml', 'plan.svg');
    await processAsset(deps, id);
    const { row, variants } = await load(id);
    expect(row).toMatchObject({ width: 400, height: 300 });
    expect(variants.at(-1)).toMatchObject({ size: '512', width: 400, height: 300 });
  });

  it('keeps an SVG past the size cap ready, without thumbnails, old ones included', async () => {
    const small =
      '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>';
    const id = await upload(Buffer.from(small), 'image/svg+xml', 'huge.svg');
    expect(await processAsset(deps, id)).toMatchObject({ variants: 1 });
    // The same asset processed again once its file is past the cap.
    const body = `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><!--${'x'.repeat(SVG_MAX_BYTES)}--></svg>`;
    await storage.write(originalKey(id), Buffer.from(body), 'image/svg+xml');
    expect(await processAsset(deps, id)).toMatchObject({ variants: 0 });
    const { row, variants } = await load(id);
    expect(row?.status).toBe('ready');
    expect(variants).toEqual([]);
  });

  it('ignores disguised SVG previews and broken design files without failing the upload', async () => {
    const path = join(root, 'disguised.zip');
    const zip = writeZip(path);
    await zip.addBuffer(
      'previews/preview.png',
      '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>',
    );
    await zip.close();
    for (const [name, body] of [
      ['art.sketch', readFileSync(path)],
      ['broken.psd', Buffer.from('bad')],
    ] as const) {
      const id = await upload(body, 'application/octet-stream', name);
      expect(await processAsset(deps, id)).toMatchObject({ variants: 0 });
      expect((await load(id)).row?.status).toBe('ready');
    }
  });

  it('uses PDF page one for AI but keeps its MIME and download', async () => {
    const id = await upload(fixture('two-pages.pdf'), 'application/postscript', 'art.ai');
    await processAsset(deps, id);
    expect((await load(id)).row).toMatchObject({
      mime: 'application/postscript',
      status: 'ready',
      kind: 'file',
    });
    const broken = await upload(Buffer.from('%!PS no PDF'), 'application/postscript', 'old.ai');
    expect(await processAsset(deps, broken)).toMatchObject({ variants: 0 });
    expect((await load(broken)).row?.status).toBe('ready');
  });

  it('makes WebP thumbnails without location data, keeps camera EXIF', async () => {
    const jpeg = await sharp({
      create: { width: 1200, height: 800, channels: 3, background: '#C83C28' },
    })
      .jpeg()
      .withExif({
        IFD0: { Make: 'FUJIFILM', Model: 'X-T5' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '45/1 4/1 12/1' },
      })
      .toBuffer();
    // The camera data is really there, location included.
    expect((await sharp(jpeg).metadata()).exif?.length).toBeGreaterThan(0);

    const id = await upload(jpeg, 'application/octet-stream', 'IMG_0001.jpg');
    await processAsset(deps, id);
    const { row, variants } = await load(id);

    expect(row).toMatchObject({ status: 'ready', mime: 'image/jpeg', width: 1200, height: 800 });
    expect(row?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.exif).toMatchObject({ Make: 'FUJIFILM', Model: 'X-T5' });
    expect(JSON.stringify(row?.exif)).not.toMatch(/GPS|latitude/i);
    // JPEG shifts the colour by a unit or two.
    expect(row?.palette?.[0]).toMatch(/^#C[89A]3[BCD]2[789]$/);
    expect(variants.map((v) => [v.size, v.width, v.height])).toEqual([
      ['256', 256, 171],
      ['512', 512, 341],
      ['1024', 1024, 683],
      ['2048', 1200, 800],
    ]);
    const thumb = await readAll(await storage.read(variants[0]?.storageKey ?? ''));
    const meta = await sharp(thumb).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.exif).toBeUndefined();
  });

  it('applies the EXIF orientation to the pixels', async () => {
    const portrait = await sharp({
      create: { width: 600, height: 300, channels: 3, background: '#000000' },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const id = await upload(portrait, 'image/jpeg', 'rotated.jpg');
    await processAsset(deps, id);
    const { row, variants } = await load(id);
    expect([row?.width, row?.height]).toEqual([300, 600]);
    expect(variants[0]).toMatchObject({ width: 256, height: 512 });
  });

  it('never holds a large picture decoded at its full size, and keeps its real size', async () => {
    const large = await sharp({
      create: { width: 6000, height: 3000, channels: 3, background: '#336699' },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const id = await upload(large, 'image/jpeg', 'large.jpg');
    const decoded = vi.spyOn(sharp.prototype, 'toBuffer');
    try {
      await processAsset(deps, id);
      const sizes = await Promise.all(
        decoded.mock.results.map(async ({ value }) => {
          const out = (await value) as Buffer | { data: Buffer };
          return Buffer.isBuffer(out) ? out.length : out.data.length;
        }),
      );
      expect(Math.max(...sizes)).toBe(2048 * 4096 * 3);
    } finally {
      decoded.mockRestore();
    }
    const { row, variants } = await load(id);
    expect([row?.width, row?.height]).toEqual([3000, 6000]);
    expect(variants.map((v) => [v.size, v.width, v.height])).toEqual([
      ['256', 256, 512],
      ['512', 512, 1024],
      ['1024', 1024, 2048],
      ['2048', 2048, 4096],
    ]);
  });

  it('asks storage to remove nothing for a first upload', async () => {
    const remove = vi.fn(storage.remove);
    const counting = { ...deps, storage: { ...storage, remove } };
    await processAsset(counting, await upload(await stillPng(), 'image/png', 'still.png'));
    await processAsset(counting, await upload(await animatedGif(3), 'image/gif', 'first.gif'));
    expect(remove).not.toHaveBeenCalled();
  });

  it('writes moving thumbnails beside the posters of an animated GIF', async () => {
    const id = await upload(await animatedGif(3), 'image/gif', 'loop.gif');
    const result = await processAsset(deps, id);
    const { row, variants } = await load(id);

    expect(result).toEqual({ variants: 1, animated: 1 });
    expect(row).toMatchObject({ status: 'ready', mime: 'image/gif', width: 120, height: 80 });
    // The poster is the first frame; the moving copy keeps all three.
    const poster = await sharp(
      await readAll(await storage.read(variants[0]?.storageKey ?? '')),
    ).metadata();
    expect(poster.pages).toBeUndefined();
    expect(row?.animated).toBe(true);
    const key = animatedVariantKey(id, '256');
    expect(await storage.size(key)).toBeGreaterThan(0);
    const moving = await sharp(await readAll(await storage.read(key))).metadata();
    expect(moving).toMatchObject({ format: 'webp', pages: 3 });
  });

  it('makes the moving copies of every size from one decode, timings kept', async () => {
    // Wide enough for 256, 512 and 1024, all below the moving cap.
    const id = await upload(
      await animatedGif(3, 1200, 800, [100, 200, 300]),
      'image/gif',
      'wide.gif',
    );
    expect((await processAsset(deps, id)).animated).toBe(3);
    for (const size of ['256', '512', '1024']) {
      const moving = await sharp(
        await readAll(await storage.read(animatedVariantKey(id, size))),
      ).metadata();
      // The raw pixels carry no timings: they must come back from the source metadata.
      expect(moving).toMatchObject({ format: 'webp', pages: 3, delay: [100, 200, 300] });
    }
  });

  it('makes moving thumbnails of an animated WebP too', async () => {
    const id = await upload(await animatedWebp(3, [80, 90, 100]), 'image/webp', 'loop.webp');
    expect((await processAsset(deps, id)).animated).toBe(1);
    expect((await load(id)).row).toMatchObject({ status: 'ready', mime: 'image/webp' });
    const moving = await sharp(
      await readAll(await storage.read(animatedVariantKey(id, '256'))),
    ).metadata();
    expect(moving).toMatchObject({ format: 'webp', pages: 3, delay: [80, 90, 100] });
  });

  it('keeps the posters when a frame of the animation does not decode', async () => {
    const warnings: string[] = [];
    const id = await upload(await brokenAnimation(await animatedGif(3)), 'image/gif', 'broken.gif');
    const result = await processAsset(
      { ...deps, log: { warn: (_fields, message) => warnings.push(message) } },
      id,
    );
    const { row, variants } = await load(id);

    expect(result).toMatchObject({ variants: 1, animated: 0 });
    expect(row).toMatchObject({ status: 'ready', mime: 'image/gif', animated: false });
    expect(variants).toHaveLength(1);
    expect(await storage.size(animatedVariantKey(id, '256'))).toBeNull();
    expect(warnings).toEqual(['moving thumbnails failed: keeping the posters']);
  });

  it('removes stale moving copies when the source no longer moves', async () => {
    const id = await upload(await animatedGif(3), 'image/gif', 'loop.gif');
    expect((await processAsset(deps, id)).animated).toBe(1);
    expect(await storage.size(animatedVariantKey(id, '256'))).toBeGreaterThan(0);

    // The same asset is processed again from a still picture.
    await storage.write(originalKey(id), await stillPng(), 'image/png');
    const result = await processAsset(deps, id);
    expect(result).toMatchObject({ variants: 1, animated: 0 });
    for (const size of ['256', '512', '1024', '2048'])
      expect(await storage.size(animatedVariantKey(id, size))).toBeNull();
    expect((await load(id)).row).toMatchObject({ status: 'ready', mime: 'image/png' });
    expect((await load(id)).row?.animated).toBe(false);
  });

  it('falls back to the poster when the animation is past the caps', async () => {
    const id = await upload(await animatedGif(5), 'image/gif', 'long.gif');
    expect((await processAsset(deps, id)).animated).toBe(1);

    // Re-running under a cap drops the moving copies the first run wrote.
    const result = await processAsset(deps, id, { ...ANIMATED_CAPS, maxFrames: 2 });
    expect(result).toMatchObject({ variants: 1, animated: 0 });
    expect(await storage.size(animatedVariantKey(id, '256'))).toBeNull();
    const { row, variants } = await load(id);
    expect(row?.status).toBe('ready');
    expect(row?.animated).toBe(false);
    expect(variants).toHaveLength(1);
  });

  it('falls back to the poster when the frames are too many pixels, unscaled', async () => {
    // A small GIF, under a cap its source pixels do not fit: no fixture of a billion pixels.
    const id = await upload(await animatedGif(3), 'image/gif', 'big.gif');
    const caps = { ...ANIMATED_CAPS, maxPixels: 3 * 120 * 80 - 1 };
    expect((await processAsset(deps, id, caps)).animated).toBe(0);
    expect(await storage.size(animatedVariantKey(id, '256'))).toBeNull();
    expect((await load(id)).row).toMatchObject({ status: 'ready', animated: false });
  });

  it('falls back to the poster when one frame is too many pixels', async () => {
    const id = await upload(await animatedGif(3), 'image/gif', 'tall.gif');
    const caps = { ...ANIMATED_CAPS, maxFramePixels: 120 * 80 - 1 };
    expect((await processAsset(deps, id, caps)).animated).toBe(0);
    expect((await load(id)).row?.animated).toBe(false);
  });

  it('decodes HEIC photos from iPhones', async () => {
    const id = await upload(fixture('gradient.heic'), '', 'IMG_4321.HEIC');
    await processAsset(deps, id);
    const { row, variants } = await load(id);
    expect(row).toMatchObject({ status: 'ready', mime: 'image/heic', width: 320, height: 240 });
    // The largest thumbnail keeps the decoded size: an export stops at it.
    expect(variants.map((v) => [v.size, v.width, v.height])).toEqual([
      ['256', 256, 192],
      ['512', 320, 240],
    ]);
    expect(row?.palette?.length).toBeGreaterThan(1);
  });

  it('stores HEIC without previews when they are turned off', async () => {
    const id = await upload(fixture('gradient.heic'), 'image/heic', 'IMG_4322.HEIC');
    await processAsset({ ...deps, heic: false }, id);
    const { row, variants } = await load(id);
    expect(row?.status).toBe('ready');
    expect(variants).toHaveLength(0);
  });

  it('keeps a HEIC past the pixel or size budget ready, without decoding it', async () => {
    // The same picture, declaring 20000×20000 pixels in its header.
    const body = Buffer.from(fixture('gradient.heic'));
    const ispe = body.indexOf('ispe');
    body.writeUInt32BE(20_000, ispe + 8);
    body.writeUInt32BE(20_000, ispe + 12);
    const huge = await upload(body, 'image/heic', 'IMG_4323.HEIC');
    expect(await processAsset(deps, huge)).toMatchObject({ variants: 0 });
    expect((await load(huge)).row).toMatchObject({ status: 'ready', mime: 'image/heic' });

    // Processed once with thumbnails, then again once the file is past the cap: none are left.
    const long = await upload(fixture('gradient.heic'), 'image/heic', 'IMG_4324.HEIC');
    expect(await processAsset(deps, long)).toMatchObject({ variants: 2 });
    await truncate(join(root, 'files', originalKey(long)), HEIC_MAX_BYTES + 1);
    expect(await processAsset(deps, long)).toMatchObject({ variants: 0 });
    const { row, variants } = await load(long);
    expect(row?.status).toBe('ready');
    expect(variants).toEqual([]);
  });

  describe('camera RAW', async () => {
    const tools = await mediaTools();

    it.skipIf(!tools.exiftool)('makes upright thumbnails from the embedded preview', async () => {
      const body = fixture('orientation-6.dng');
      const id = await upload(body, 'application/octet-stream', 'IMG_0006.DNG');
      await processAsset(deps, id);
      const { row, variants } = await load(id);
      expect(row).toMatchObject({
        status: 'ready',
        kind: 'image',
        mime: 'image/x-adobe-dng',
        // The 320×200 preview, turned a quarter as the RAW says.
        width: 200,
        height: 320,
      });
      expect(row?.exif).toMatchObject({
        Make: 'Inkadra',
        Model: 'Test DNG',
        FNumber: 2.8,
        ExposureTime: 0.004,
        ISO: 400,
        FocalLength: 50,
        Orientation: 6,
      });
      expect(variants.map((v) => [v.size, v.width, v.height])).toEqual([['256', 200, 320]]);
      // Red was on the left of the sensor: on the top once upright.
      const thumb = await sharp(await readAll(await storage.read(variants[0]?.storageKey ?? '')))
        .raw()
        .toBuffer({ resolveWithObject: true });
      const px = (y: number) => {
        const at = y * thumb.info.width * thumb.info.channels;
        return [...thumb.data.subarray(at, at + 3)];
      };
      expect(px(10)[0]).toBeGreaterThan(200);
      expect(px(310)[2]).toBeGreaterThan(200);
      // The RAW itself is never changed.
      expect(await readAll(await storage.read(originalKey(id)))).toEqual(body);
    });

    it('keeps a RAW without a preview as a file of its RAW type', async () => {
      // TIFF magic and nothing else: no IFD, no preview.
      const body = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0, 0, 0, 0, ...new Array(64).fill(0)]);
      const id = await upload(body, 'application/octet-stream', 'DSC_0001.NEF');
      await processAsset(deps, id);
      const { row, variants } = await load(id);
      expect(row).toMatchObject({ status: 'ready', mime: 'image/x-nikon-nef', kind: 'file' });
      expect(variants).toHaveLength(0);
    });

    it.skipIf(!tools.exiftool)('makes no thumbnails when RAW previews are off', async () => {
      const id = await upload(fixture('orientation-6.dng'), 'image/x-adobe-dng', 'off.dng');
      await processAsset({ ...deps, raw: false }, id);
      const { row, variants } = await load(id);
      expect(row).toMatchObject({ status: 'ready', mime: 'image/x-adobe-dng' });
      expect(variants).toHaveLength(0);
    });
  });

  describe('GPX', () => {
    const route = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="46.30" lon="9.40"><ele>1000</ele></trkpt>
      <trkpt lat="46.35" lon="9.50"><ele>1200</ele></trkpt>
      <trkpt lat="46.40" lon="9.60"><ele>1150</ele></trkpt>
    </trkseg></trk></gpx>`;

    it('reads the route and draws its map from the tile server', async () => {
      const tile = await sharp({
        create: { width: 256, height: 256, channels: 3, background: { r: 200, g: 220, b: 200 } },
      })
        .png()
        .toBuffer();
      const requests: string[] = [];
      const server = createServer((req, res) => {
        requests.push(req.url ?? '');
        res.writeHead(200, { 'content-type': 'image/png' }).end(tile);
      });
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      const { port } = server.address() as AddressInfo;
      try {
        const id = await upload(Buffer.from(route), 'application/gpx+xml', 'trail.gpx');
        const maps = { tileUrl: `http://127.0.0.1:${port}/{z}/{x}/{y}.png`, userAgent: 'test' };
        await processAsset({ ...deps, maps }, id);
        const { row, variants } = await load(id);
        expect(row).toMatchObject({ status: 'ready', width: 1024, height: 560 });
        expect(row?.track?.elevationGainM).toBe(200);
        expect(row?.track?.distanceM).toBeGreaterThan(18_000);
        expect(row?.track?.points).toHaveLength(6);
        expect(variants.map((v) => v.size)).toEqual(['256', '512', '1024']);
        expect(requests.length).toBeGreaterThanOrEqual(15);
        expect(requests.every((r) => /^\/\d+\/\d+\/\d+\.png$/.test(r))).toBe(true);
        // A second pass (a retried job) takes every tile from the cache.
        const fetched = requests.length;
        await processAsset({ ...deps, maps }, id);
        expect(requests).toHaveLength(fetched);
        expect((await load(id)).variants).toHaveLength(3);
      } finally {
        server.close();
      }
    });

    it('keeps the route without a map when the tile server redirects', async () => {
      const server = createServer((_req, res) => {
        res.writeHead(302, { location: 'http://169.254.169.254/' }).end();
      });
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      const { port } = server.address() as AddressInfo;
      try {
        const id = await upload(Buffer.from(route), 'application/gpx+xml', 'moved.gpx');
        // Another area than the test above, so nothing comes from the cache.
        const maps = { tileUrl: `http://127.0.0.1:${port}/r/{z}/{x}/{y}.png`, userAgent: 'test' };
        await processAsset({ ...deps, maps, log: { warn: () => {} } }, id);
        const { row, variants } = await load(id);
        expect(row?.track?.points).toHaveLength(6);
        expect(variants).toHaveLength(0);
      } finally {
        server.close();
      }
    });

    it('keeps the route without a map when maps are off, and plain files as they are', async () => {
      const id = await upload(Buffer.from(route), 'application/octet-stream', 'trail.gpx');
      await processAsset(deps, id);
      const { row, variants } = await load(id);
      expect(row?.track?.points).toHaveLength(6);
      expect(variants).toHaveLength(0);

      const empty = await upload(
        Buffer.from('<?xml version="1.0"?><gpx/>'),
        'application/gpx+xml',
        'empty.gpx',
      );
      await processAsset(deps, empty);
      expect((await load(empty)).row).toMatchObject({ status: 'ready', track: null });
    });
  });

  describe('PDF', async () => {
    const tools = await mediaTools();
    const poppler = Boolean(tools.pdftoppm && tools.pdfinfo);

    it.skipIf(!poppler)('renders page 1 and counts the pages', async () => {
      const id = await upload(fixture('two-pages.pdf'), 'application/pdf', 'call-sheet.pdf');
      await processAsset(deps, id);
      const { row, variants } = await load(id);
      // Page 1 is A4 portrait (page 2 is landscape): 2048 high, its width in proportion.
      expect(row).toMatchObject({
        status: 'ready',
        kind: 'file',
        mime: 'application/pdf',
        pageCount: 2,
        width: 1448,
        height: 2048,
      });
      expect(variants.map((v) => v.size)).toEqual(['256', '512', '1024', '2048']);
      // Red on the top half, blue on the bottom one.
      const thumb = await sharp(await readAll(await storage.read(variants[0]?.storageKey ?? '')))
        .raw()
        .toBuffer({ resolveWithObject: true });
      const px = (y: number) => {
        const at = y * thumb.info.width * thumb.info.channels;
        return [...thumb.data.subarray(at, at + 3)];
      };
      expect(px(20)[0]).toBeGreaterThan(200);
      expect(px(thumb.info.height - 20)[2]).toBeGreaterThan(200);
    });

    it.skipIf(!poppler)('leaves no file of an Office conversion that fails half-way', async () => {
      const id = await upload(Buffer.from('docx'), 'application/msword', 'script.docx');
      vi.mocked(convertOffice).mockResolvedValueOnce(
        fileURLToPath(new URL('./fixtures/two-pages.pdf', import.meta.url)),
      );
      const real = vi.mocked(renderFirstPage).getMockImplementation();
      vi.mocked(renderFirstPage).mockImplementation(async (tool, file, out, page) =>
        page === 2 ? null : (real?.(tool, file, out, page) ?? null),
      );
      const written: string[] = [];
      const write: typeof storage.write = (...args) => {
        written.push(args[0]);
        return storage.write(...args);
      };
      try {
        await processAsset({ ...deps, storage: { ...storage, write } }, id);
      } finally {
        if (real) vi.mocked(renderFirstPage).mockImplementation(real);
      }
      expect(written).toContain(officeKey(id, 'page-1.webp'));
      const left = [];
      for (const key of written) if ((await storage.size(key)) !== null) left.push(key);
      expect(left).toEqual([officeKey(id, 'manifest.json')]);
      expect(await load(id)).toMatchObject({ row: { status: 'ready' }, variants: [] });
    });

    it.skipIf(!poppler)('leaves no Office thumbnail when one cannot be stored', async () => {
      const id = await upload(Buffer.from('docx'), 'application/msword', 'treatment.docx');
      vi.mocked(convertOffice).mockResolvedValueOnce(
        fileURLToPath(new URL('./fixtures/two-pages.pdf', import.meta.url)),
      );
      const write: typeof storage.write = async (key, ...rest) => {
        if (key === variantKey(id, '512')) throw new Error('storage does not answer');
        return storage.write(key, ...rest);
      };
      await processAsset({ ...deps, storage: { ...storage, write } }, id);
      expect(await storage.size(variantKey(id, '256'))).toBeNull();
      expect(await storage.size(officeKey(id, 'page-1.webp'))).toBeNull();
      expect(await load(id)).toMatchObject({ row: { status: 'ready' }, variants: [] });
    });

    it('keeps encrypted and broken PDFs ready, without thumbnails', async () => {
      const locked = await upload(fixture('encrypted.pdf'), 'application/pdf', 'locked.pdf');
      await processAsset(deps, locked);
      const a = await load(locked);
      expect(a.row).toMatchObject({ status: 'ready', mime: 'application/pdf', pageCount: null });
      expect(a.variants).toHaveLength(0);

      const broken = await upload(
        fixture('two-pages.pdf').subarray(0, 300),
        'application/octet-stream',
        'broken.pdf',
      );
      await processAsset(deps, broken);
      const b = await load(broken);
      expect(b.row).toMatchObject({ status: 'ready', mime: 'application/pdf', pageCount: null });
      expect(b.variants).toHaveLength(0);
    });

    it.skipIf(!poppler)('makes no thumbnails when PDF previews are off', async () => {
      const id = await upload(fixture('two-pages.pdf'), 'application/pdf', 'off.pdf');
      await processAsset({ ...deps, pdf: false }, id);
      const { row, variants } = await load(id);
      expect(row).toMatchObject({ status: 'ready', pageCount: null });
      expect(variants).toHaveLength(0);
    });
  });

  it('only checksums other files', async () => {
    const id = await upload(
      Buffer.from('%PDF-1.7 not really'),
      'application/pdf',
      'call-sheet.pdf',
    );
    await processAsset(deps, id);
    const { row, variants } = await load(id);
    expect(row?.status).toBe('ready');
    expect(row?.sha256).toHaveLength(64);
    expect(variants).toHaveLength(0);
  });

  it('rejects a broken image so the job can be retried and then marked failed', async () => {
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#fff' } })
      .png()
      .toBuffer();
    const id = await upload(png.subarray(0, 40), 'image/png', 'broken.png');
    await expect(processAsset(deps, id)).rejects.toThrow();
  });

  describe('videos', async () => {
    const tools = await mediaTools();
    // A 2 s, 640x360 clip with a red frame after 0.1 s, so the poster is not the first frame.
    const clip = (size = '640x360') => {
      const out = join(root, `clip-${randomUUID()}.mp4`);
      execFileSync(tools.ffmpeg ?? 'ffmpeg', [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        `color=c=black:s=${size}:r=24:d=0.1`,
        '-f',
        'lavfi',
        '-i',
        `color=c=red:s=${size}:r=24:d=1.9`,
        '-filter_complex',
        '[0][1]concat=n=2:v=1',
        '-pix_fmt',
        'yuv420p',
        out,
      ]);
      return readFileSync(out);
    };

    it.skipIf(!tools.ffmpeg)('makes a poster and reads the duration with ffmpeg', async () => {
      const id = await upload(clip(), 'video/mp4', 'take-4C.mp4');
      await processAsset(deps, id);
      const { row, variants } = await load(id);
      expect(row).toMatchObject({ status: 'ready', kind: 'video', mime: 'video/mp4' });
      expect([row?.width, row?.height]).toEqual([640, 360]);
      expect(row?.durationMs).toBeGreaterThan(1900);
      expect(row?.durationMs).toBeLessThan(2200);
      expect(variants.map((v) => v.size)).toEqual(['256', '512', '1024']);
      expect(row?.palette?.[0]).toMatch(/^#[EF][0-9A-F]/);
    });

    it.skipIf(!tools.ffmpeg || !tools.ffprobe)(
      'keeps source dimensions when the poster is scaled',
      async () => {
        const id = await upload(clip('3840x2160'), 'video/mp4', '4k.mp4');
        await processAsset(deps, id);
        const { row } = await load(id);
        expect(row).toMatchObject({ width: 3840, height: 2160 });
      },
    );

    it('never hands playlists to ffmpeg', async () => {
      const playlist = Buffer.from('#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n');
      expect(sniffVideo(playlist)).toBeNull();
      const id = await upload(playlist, 'application/vnd.apple.mpegurl', 'evil.m3u8');
      await processAsset(deps, id);
      const { row, variants } = await load(id);
      expect(row?.status).toBe('ready');
      expect(variants).toHaveLength(0);
    });

    it.skipIf(!tools.ffmpeg)('makes no playable copy of a video browsers play', async () => {
      const queued: string[] = [];
      const id = await upload(clip(), 'video/mp4', 'plays.mp4');
      await processAsset({ ...deps, enqueueProxy: async (a) => void queued.push(a) }, id);
      const { row } = await load(id);
      expect(row).toMatchObject({ proxyStatus: null, videoCodec: 'h264', frameRate: 24 });
      expect(queued).toEqual([]);
    });

    describe.skipIf(!tools.ffmpeg || !tools.ffprobe)('playable copies', () => {
      const withQueue = () => {
        const queued: string[] = [];
        return {
          queued,
          deps: { ...deps, enqueueProxy: async (a: string) => void queued.push(a) },
        };
      };

      it('encodes ProRes to H.264/AAC MP4, keeping the original', async () => {
        const body = fixture('prores-proxy.mov');
        const id = await upload(body, 'video/quicktime', 'A001_C002.mov');
        const q = withQueue();
        await processAsset(q.deps, id);
        let { row, variants } = await load(id);
        expect(row).toMatchObject({
          status: 'ready',
          videoCodec: 'prores',
          audioCodec: 'pcm_s16le',
          frameRate: 12,
          proxyStatus: 'queued',
        });
        expect(variants.map((v) => v.size)).toEqual(['256']);
        expect(q.queued).toEqual([id]);

        // Rows made before #745 took their size from the scaled poster: the copy corrects it.
        await db.update(asset).set({ width: 32, height: 18 }).where(eq(asset.id, id));
        const progress: number[] = [];
        await runProxy(deps, id, (p) => void progress.push(p));
        ({ row, variants } = await load(id));
        expect(row).toMatchObject({ proxyStatus: 'ready', proxyProgress: 100 });
        expect(row).toMatchObject({ width: 64, height: 36 });
        expect(progress.at(-1)).toBe(100);
        // The ladder (decision 0128): one rung for so small a source, never upscaled.
        const rungs = await db.select().from(assetRendition).where(eq(assetRendition.assetId, id));
        expect(rungs).toHaveLength(1);
        const proxy = rungs[0];
        expect(proxy).toMatchObject({ name: '480', status: 'ready', width: 64, height: 36 });
        expect(proxy?.bytes).toBeGreaterThan(0);
        expect(proxy?.playlist).toContain('#EXT-X-MAP:URI="480.mp4?v=');
        const out = join(root, `proxy-${id}.mp4`);
        writeFileSync(out, await readAll(await storage.read(proxy?.storageKey ?? '')));
        const made = await probeVideo(tools.ffprobe ?? '', out, 'video/mp4');
        expect(made).toMatchObject({
          videoCodec: 'h264',
          audioCodec: 'aac',
          pixelFormat: 'yuv420p',
        });
        // The original is untouched.
        expect(await readAll(await storage.read(originalKey(id)))).toEqual(body);

        // A second pass of the thumbnails keeps the copy and does not queue another.
        const again = withQueue();
        await processAsset(again.deps, id);
        ({ row, variants } = await load(id));
        expect(row?.proxyStatus).toBe('ready');
        expect(again.queued).toEqual([]);
      });

      it('removes a copy written for an asset deleted meanwhile', async () => {
        const id = randomUUID();
        await storage.write(proxyKey(id), Buffer.from('left over'), 'video/mp4');
        expect(await runProxy(deps, id)).toEqual({ skipped: 'gone' });
        expect(await storage.size(proxyKey(id))).toBeNull();
      });

      it('removes a rung whose asset is deleted while it is stored (#846)', async () => {
        const id = await upload(fixture('prores-proxy.mov'), 'video/quicktime', 'gone.mov');
        await processAsset(withQueue().deps, id);
        const written: string[] = [];
        // The person deletes the asset between the file write and the row update.
        const racing = {
          ...storage,
          writeStream: async (...args: Parameters<typeof storage.writeStream>) => {
            await storage.writeStream(...args);
            written.push(args[0]);
            await db.delete(asset).where(eq(asset.id, id));
          },
        };
        expect(await runProxy({ ...deps, storage: racing }, id)).toEqual({ skipped: 'gone' });
        expect(written).toHaveLength(1);
        expect(written[0]).toMatch(new RegExp(`^variants/${id}/r.+-480\\.mp4$`));
        expect(await storage.size(written[0] ?? '')).toBeNull();
      });

      describe('made again (decision 0128)', () => {
        const old = (id: string, name: string) => `variants/${id}/rOLD_-1-${name}.mp4`;
        /** A video with old rungs of these names and its single copy of before. */
        const video = async (names: Array<'480' | '720' | '2160'>, size = '1280x720') => {
          const source = join(root, `source-${randomUUID()}.mov`);
          execFileSync(tools.ffmpeg ?? 'ffmpeg', [
            ...['-v', 'error', '-f', 'lavfi', '-i', `color=c=red:s=${size}:r=12:d=0.5`],
            ...['-c:v', 'prores', '-pix_fmt', 'yuv422p10le', source],
          ]);
          const id = await upload(readFileSync(source), 'video/quicktime', 'again.mov');
          await processAsset(withQueue().deps, id);
          for (const name of names) {
            await storage.write(old(id, name), Buffer.from('old'), 'video/mp4');
            await db.insert(assetRendition).values({
              assetId: id,
              name,
              status: 'ready',
              recipe: 'h264/light/1',
              storageKey: old(id, name),
              playlist: '#EXTM3U',
            });
          }
          await storage.write(proxyKey(id), Buffer.from('old'), 'video/mp4');
          await db.insert(assetVariant).values({
            assetId: id,
            size: 'proxy',
            width: 1280,
            height: 720,
            storageKey: proxyKey(id),
            mime: 'video/mp4',
          });
          return id;
        };
        const rungsOfRow = (id: string) =>
          db
            .select({ name: assetRendition.name, key: assetRendition.storageKey })
            .from(assetRendition)
            .where(eq(assetRendition.assetId, id))
            .orderBy(assetRendition.name);
        const recorded = async (id: string) =>
          (
            await db
              .select({ key: pendingFileDeletion.key })
              .from(pendingFileDeletion)
              .where(like(pendingFileDeletion.key, `variants/${id}/%`))
          )
            .map((r) => r.key)
            .sort();
        const rungs: VideoRung[] = ['480', '720', '1080'];
        const again = (id: string, over: object = {}) =>
          runProxy(
            { ...deps, ...over, proxies: { ...DEFAULT_PROXY_SETTINGS, rungs } },
            id,
            undefined,
            { regenerate: true },
          );
        /** `storage` with `before` run ahead of every write of a copy. */
        const writing = (before: (key: string) => Promise<void>) => ({
          ...storage,
          writeStream: async (...args: Parameters<typeof storage.writeStream>) => {
            await before(args[0]);
            await storage.writeStream(...args);
          },
        });
        const filesOf = (id: string) =>
          readdirSync(join(root, 'files', 'variants', id))
            .filter((name) => name.endsWith('.mp4'))
            .map((name) => `variants/${id}/${name}`)
            .sort();
        const keysOf = async (id: string) => (await rungsOfRow(id)).map((r) => r.key).sort();

        it('fails only the rungs of a run that were not stored', async () => {
          const id = await video([], '1920x1080');
          const full = writing(async (key) => {
            if (key.endsWith('-1080.mp4')) throw new Error('bucket full');
          });
          await again(id, { storage: full });
          const rows = await db
            .select({ name: assetRendition.name, status: assetRendition.status })
            .from(assetRendition)
            .where(eq(assetRendition.assetId, id));
          expect(Object.fromEntries(rows.map((r) => [r.name, r.status]))).toEqual({
            480: 'ready',
            720: 'ready',
            1080: 'failed',
          });
        });

        it('keeps a single copy playing while and after a run that makes no other', async () => {
          const playing = async (id: string) => {
            const { row, variants } = await load(id);
            return row && toProxy(row, variants, await renditionsOf(db, [id]));
          };
          const copy = { status: 'ready', url: expect.any(String) };
          const during: unknown[] = [];
          // The save refused, then ffmpeg failing on a source that is cut short.
          const id = await video([]);
          const day = writing(async (key) => {
            during.push(await playing(id));
            await db
              .update(pendingFileDeletion)
              .set({ createdAt: new Date(Date.now() - DELETION_GRACE_MS) })
              .where(eq(pendingFileDeletion.key, key));
          });
          await expect(again(id, { storage: day })).rejects.toThrow(/too long/);
          // Killed here: the rows stay as the run left them.
          expect((await load(id)).row?.proxyStatus).toBe('processing');
          during.push(await playing(id));
          await markProxyFailed(db, id);
          during.push(await playing(id));
          expect(during).toHaveLength(4);
          for (const at of during) expect(at).toMatchObject(copy);

          const broken = await video([]);
          const source = await readAll(await storage.read(originalKey(broken)));
          await storage.write(originalKey(broken), source.subarray(0, 4000), 'video/quicktime');
          await expect(again(broken)).rejects.toThrow();
          await markProxyFailed(db, broken);
          expect(await playing(broken)).toMatchObject(copy);
          expect(await storage.size(proxyKey(broken))).not.toBeNull();
        });

        it('never takes back a rung another run stored', async () => {
          const id = await video([]);
          await db.delete(assetVariant).where(eq(assetVariant.assetId, id));
          const status = async () =>
            (
              await db
                .select({ status: assetRendition.status })
                .from(assetRendition)
                .where(eq(assetRendition.assetId, id))
            ).map((r) => r.status);
          const one = { proxies: { ...DEFAULT_PROXY_SETTINGS, rungs: ['480' as const] } };
          const seen: string[][] = [];
          // The second run starts on the rows as they are before the first ends, reports its
          // progress, then fails to store its file.
          const full = writing(async () => {
            seen.push(await status());
            throw new Error('bucket full');
          });
          let first = true;
          await runProxy({ ...deps, ...one, storage: full }, id, undefined, {
            onStart: async () => {
              if (!first) return;
              first = false;
              await runProxy({ ...deps, ...one }, id);
              expect(await status()).toEqual(['ready']);
            },
          });
          expect(seen).toEqual([['ready']]);
          expect(await status()).toEqual(['ready']);
          expect((await load(id)).row?.proxyStatus).toBe('ready');
        });

        it('leaves no file behind when two runs overlap', async () => {
          const id = await video(['480', '720']);
          let other: Promise<unknown> | undefined;
          // The second run starts and ends while the first writes its first rung.
          const slow = writing(async () => {
            other ??= again(id);
            await other;
          });
          await again(id, { storage: slow });
          expect(filesOf(id)).toEqual(await keysOf(id));
          expect(await recorded(id)).toEqual([]);
        });

        it('has a new file recorded for removal until its row is saved', async () => {
          const id = await video(['480', '720']);
          const kept = await keysOf(id);
          const seen: boolean[] = [];
          // A write that lasted almost as long as the sweep waits is not saved.
          const day = writing(async (key) => {
            seen.push((await recorded(id)).includes(key));
            await db
              .update(pendingFileDeletion)
              .set({ createdAt: new Date(Date.now() - DELETION_GRACE_MS + 30 * 60_000) })
              .where(eq(pendingFileDeletion.key, key));
          });
          await again(id, { storage: day });
          expect(seen).toEqual([true, true]);
          expect(await keysOf(id)).toEqual(kept);
          expect(filesOf(id)).toEqual([...kept, proxyKey(id)].sort());
          expect(await recorded(id)).toEqual([]);
        });

        it('keeps a single copy made while the sweep removes the one before', async () => {
          const id = await upload(fixture('h264-opus.mkv'), 'video/x-matroska', 'swept.mkv');
          await processAsset(withQueue().deps, id);
          await storage.write(proxyKey(id), Buffer.from('old'), 'video/mp4');
          await db.insert(pendingFileDeletion).values({
            key: proxyKey(id),
            createdAt: new Date(Date.now() - 2 * DELETION_GRACE_MS),
          });
          let made = false;
          await sweepDeletions(db, {
            ...storage,
            remove: async (keys) => {
              if (!made && keys.includes(proxyKey(id))) {
                made = true;
                await runProxy(deps, id);
              }
              await storage.remove(keys);
            },
          });
          expect(made).toBe(true);
          const copy = (await load(id)).variants.find((v) => v.size === 'proxy');
          expect(await storage.size(copy?.storageKey ?? '')).toBe(copy?.bytes);
          expect(filesOf(id)).toEqual([copy?.storageKey]);
          expect(await recorded(id)).toEqual([]);
        });

        it('stores every rung though old files are not removed, and records those', async () => {
          const id = await video(['480', '720', '2160']);
          const broken = {
            ...storage,
            remove: () => Promise.reject(new Error('bucket down')),
          };
          await again(id, { storage: broken });
          const rows = await rungsOfRow(id);
          expect(rows.map((r) => r.name)).toEqual(['480', '720']);
          for (const { key } of rows) {
            expect(key).not.toMatch(/OLD/);
            expect(await storage.size(key ?? '')).toBeGreaterThan(0);
          }
          expect(await recorded(id)).toEqual(
            [proxyKey(id), old(id, '480'), old(id, '720'), old(id, '2160')].sort(),
          );
          expect((await load(id)).row?.proxyStatus).toBe('ready');
        });

        it('keeps the old copies until every new rung is stored', async () => {
          const id = await video(['480', '2160']);
          const full = writing(async (key) => {
            if (key.endsWith('-720.mp4')) throw new Error('bucket full');
          });
          await again(id, { storage: full });
          expect((await rungsOfRow(id)).map((r) => r.name)).toEqual(['2160', '480', '720']);
          expect(await storage.size(old(id, '2160'))).not.toBeNull();
          expect(await storage.size(proxyKey(id))).not.toBeNull();
          // The next run makes what is missing, then takes the old ones away.
          await again(id);
          expect((await rungsOfRow(id)).map((r) => r.name)).toEqual(['480', '720']);
          for (const key of [old(id, '480'), old(id, '2160'), proxyKey(id)])
            expect(await storage.size(key)).toBeNull();
          expect(await recorded(id)).toEqual([]);
          expect(await storage.size(originalKey(id))).not.toBeNull();
        });
      });

      it('only remuxes H.264 out of Matroska, with the sound as AAC', async () => {
        const id = await upload(fixture('h264-opus.mkv'), 'video/x-matroska', 'take.mkv');
        const q = withQueue();
        await processAsset(q.deps, id);
        expect((await load(id)).row?.proxyStatus).toBe('queued');
        await runProxy(deps, id);
        const { variants } = await load(id);
        const proxy = variants.find((v) => v.size === 'proxy');
        const out = join(root, `remux-${id}.mp4`);
        writeFileSync(out, await readAll(await storage.read(proxy?.storageKey ?? '')));
        expect(await probeVideo(tools.ffprobe ?? '', out, 'video/mp4')).toMatchObject({
          videoCodec: 'h264',
          audioCodec: 'aac',
        });
      });

      it('makes the copy again with libx264 when the hardware encoder fails', async () => {
        const id = await upload(fixture('prores-proxy.mov'), 'video/quicktime', 'gpu.mov');
        await processAsset(withQueue().deps, id);
        const warned: string[] = [];
        // No such render node: the VAAPI run fails at once, as a GPU refusing a file would.
        const gpu = { backend: 'vaapi' as const, device: '/nonexistent/renderD128', label: 'x' };
        const result = await runProxy(
          {
            ...deps,
            proxies: { ...DEFAULT_PROXY_SETTINGS, encoder: gpu },
            log: { warn: (_fields, message) => void warned.push(message) },
          },
          id,
        );
        expect(result).toMatchObject({ encoder: 'software' });
        expect(warned).toEqual(['hardware encoding failed: making the video ladder with libx264']);
        const { row } = await load(id);
        expect(row).toMatchObject({ proxyStatus: 'ready', proxyProgress: 100 });
        const rungs = await db.select().from(assetRendition).where(eq(assetRendition.assetId, id));
        expect(rungs.map((r) => [r.name, r.status, r.encoder])).toEqual([
          ['480', 'ready', 'software'],
        ]);
      });

      it('tries a CPU decode before libx264 when the GPU decoded the source', async () => {
        // H.264 in Matroska, larger than the copy: transcoded, and decodable by a GPU.
        const out = join(root, `gpu-${randomUUID()}.mkv`);
        execFileSync(tools.ffmpeg ?? 'ffmpeg', [
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          'testsrc2=size=640x360:rate=24:duration=0.5',
          '-pix_fmt',
          'yuv420p',
          '-c:v',
          'libx264',
          out,
        ]);
        const id = await upload(readFileSync(out), 'video/x-matroska', 'gpu.mkv');
        await processAsset(withQueue().deps, id);
        const warned: string[] = [];
        const gpu = { backend: 'qsv' as const, device: '/nonexistent/renderD128', label: 'x' };
        const result = await runProxy(
          {
            ...deps,
            proxies: { ...DEFAULT_PROXY_SETTINGS, resolution: 180, encoder: gpu },
            log: { warn: (_fields, message) => void warned.push(message) },
          },
          id,
        );
        expect(result).toMatchObject({ encoder: 'software' });
        expect(warned).toEqual([
          'hardware decoding failed: decoding on the CPU, encoding on the GPU',
          'hardware encoding failed: making the video ladder with libx264',
        ]);
        const rungs = await db.select().from(assetRendition).where(eq(assetRendition.assetId, id));
        expect(rungs[0]).toMatchObject({ name: '480', width: 320, height: 180 });
      });

      it('saves the encoder the worker chose, for Diagnostics', async () => {
        const logged: string[] = [];
        const log = {
          info: (_f: unknown, m: string) => void logged.push(m),
          warn: (_f: unknown, m: string) => void logged.push(m),
        };
        const encoder = await chooseVideoEncoder(
          db,
          { mode: 'qsv', vaapiDevice: '/dev/dri/renderD128' },
          log,
          async (_ffmpeg, opts) => ({
            encoder: SOFTWARE_ENCODER,
            requested: opts.mode,
            rejected: [{ backend: 'qsv', reason: 'test encode failed' }],
          }),
        );
        expect(encoder).toBe(SOFTWARE_ENCODER);
        expect(logged).toEqual(['VIDEO_PROXY_HWACCEL=qsv does not work here: using libx264']);
        expect(await readVideoEncoder(db)).toMatchObject({
          backend: 'software',
          label: 'Software (libx264)',
          requested: 'qsv',
        });
        await forgetVideoEncoder(db);
        expect(await readVideoEncoder(db)).toBeNull();
      });

      it('says skipped when proxies are turned off or the video is too long', async () => {
        const off = withQueue();
        const id = await upload(fixture('prores-proxy.mov'), 'video/quicktime', 'off.mov');
        await processAsset(
          { ...off.deps, proxies: { ...DEFAULT_PROXY_SETTINGS, enabled: false } },
          id,
        );
        expect((await load(id)).row?.proxyStatus).toBe('skipped');
        expect(off.queued).toEqual([]);

        // Turned off after it was queued: the job gives up without running ffmpeg.
        await processAsset(withQueue().deps, id);
        await runProxy({ ...deps, proxies: { ...DEFAULT_PROXY_SETTINGS, maxDurationS: 0.1 } }, id);
        const { row, variants } = await load(id);
        expect(row?.proxyStatus).toBe('skipped');
        expect(variants.some((v) => v.size === 'proxy')).toBe(false);
      });
    });

    it.skipIf(!tools.ffmpeg)('stores videos without poster when ffmpeg is missing', async () => {
      const body = clip();
      process.env.FFMPEG_PATH = '/nonexistent/ffmpeg';
      resetMediaTools();
      try {
        const id = await upload(body, 'video/mp4', 'no-tools.mp4');
        await processAsset(deps, id);
        const { row, variants } = await load(id);
        expect(row?.status).toBe('ready');
        expect(variants).toHaveLength(0);
      } finally {
        delete process.env.FFMPEG_PATH;
        resetMediaTools();
      }
    });
  });
  describe('audio (#327)', async () => {
    const tools = await mediaTools();
    // 1 s of silence, then 1 s of tone: the waveform starts flat and ends at its loudest.
    const tone = (ext: string) => {
      const out = join(root, `tone-${randomUUID()}.${ext}`);
      execFileSync(tools.ffmpeg ?? 'ffmpeg', [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=44100:cl=mono:d=1',
        '-f',
        'lavfi',
        '-i',
        'sine=f=440:r=44100:d=1',
        '-filter_complex',
        '[0][1]concat=n=2:v=0:a=1',
        out,
      ]);
      return readFileSync(out);
    };

    it.skipIf(!tools.ffmpeg || !tools.ffprobe)(
      'reads the duration and the waveform, and copies nothing a browser plays',
      async () => {
        const queued: string[] = [];
        const id = await upload(tone('wav'), 'audio/wav', 'nota.wav');
        await processAsset({ ...deps, enqueueProxy: async (a) => void queued.push(a) }, id);
        const { row, variants } = await load(id);
        expect(row).toMatchObject({ status: 'ready', audioCodec: 'pcm_s16le', proxyStatus: null });
        expect(row?.durationMs).toBeGreaterThan(1900);
        expect(row?.durationMs).toBeLessThan(2200);
        expect(queued).toEqual([]);
        expect(variants.map((v) => v.size)).toEqual(['waveform']);
        const json = JSON.parse(
          (await readAll(await storage.read(variants[0]?.storageKey ?? ''))).toString(),
        ) as { peaks: number[] };
        expect(json.peaks).toHaveLength(160);
        expect(json.peaks[0]).toBe(0);
        expect(json.peaks.at(-1)).toBeGreaterThan(90);
      },
    );

    it.skipIf(!tools.ffmpeg || !tools.ffprobe)(
      'makes an AAC copy of what not every browser plays',
      async () => {
        const queued: string[] = [];
        const id = await upload(tone('aiff'), 'audio/aiff', 'take.aif');
        await processAsset({ ...deps, enqueueProxy: async (a) => void queued.push(a) }, id);
        expect((await load(id)).row?.proxyStatus).toBe('queued');
        expect(queued).toEqual([id]);
        await runProxy(deps, id);
        const { row, variants } = await load(id);
        expect(row?.proxyStatus).toBe('ready');
        const proxy = variants.find((v) => v.size === 'proxy');
        expect(proxy?.mime).toBe('audio/mp4');
        const out = join(root, `audio-proxy-${id}.m4a`);
        writeFileSync(out, await readAll(await storage.read(proxy?.storageKey ?? '')));
        const made = await probeVideo(tools.ffprobe ?? '', out, 'audio/mp4');
        expect(made).toMatchObject({ videoCodec: null, audioCodec: 'aac' });
        // The waveform outlives the copy job.
        expect(variants.some((v) => v.size === 'waveform')).toBe(true);
      },
    );

    it('keeps a file that is no audio ready, without a waveform', async () => {
      const id = await upload(Buffer.from('not a sound'), 'audio/mpeg', 'fake.mp3');
      await processAsset(deps, id);
      const { row, variants } = await load(id);
      expect(row?.status).toBe('ready');
      expect(variants).toHaveLength(0);
    });
  });

  describe('an asset deleted while it is processed', () => {
    /** The storage of `deps`, deleting the asset right after the pass writes its first file. */
    const deleting = (id: string) => {
      const written: string[] = [];
      const racing = {
        ...storage,
        write: async (...args: Parameters<typeof storage.write>) => {
          await storage.write(...args);
          written.push(args[0]);
          if (written.length === 1) await db.delete(asset).where(eq(asset.id, id));
        },
      };
      return { written, storage: racing };
    };

    /** The removals still recorded for the asset `id`, left to the sweep. */
    const recorded = async (id: string) =>
      (
        await db
          .select({ key: pendingFileDeletion.key })
          .from(pendingFileDeletion)
          .where(like(pendingFileDeletion.key, `variants/${id}/%`))
      ).map((r) => r.key);

    it('removes the thumbnails and moving copies it wrote', async () => {
      const id = await upload(await animatedGif(3), 'image/gif', 'gone.gif');
      const racing = deleting(id);
      expect(await processAsset({ ...deps, storage: racing.storage }, id)).toEqual({
        skipped: 'gone',
      });
      expect(racing.written).toEqual([variantKey(id, '256'), animatedVariantKey(id, '256')]);
      for (const key of racing.written) expect(await storage.size(key)).toBeNull();
      expect(await recorded(id)).toEqual([]);
    });

    it('keeps the files a kept backup may list, recorded for the sweep (#794)', async () => {
      const id = await upload(await stillPng(), 'image/png', 'backed-up.png');
      const [backup] = await db
        .insert(instanceBackup)
        .values({ trigger: 'manual', status: 'ready' })
        .returning();
      try {
        const racing = deleting(id);
        expect(await processAsset({ ...deps, storage: racing.storage }, id)).toEqual({
          skipped: 'gone',
        });
        expect(racing.written).toEqual([variantKey(id, '256')]);
        expect(await storage.size(variantKey(id, '256'))).toBeGreaterThan(0);
        // A picture: no waveform, no Office pages among the keys.
        expect((await recorded(id)).sort()).toEqual(
          ['256', '512', '1024', '2048']
            .flatMap((size) => [variantKey(id, size), animatedVariantKey(id, size)])
            .sort(),
        );
      } finally {
        await db.delete(instanceBackup).where(eq(instanceBackup.id, backup?.id ?? ''));
      }
    });

    it('leaves the files to the sweep when storage fails to remove them', async () => {
      const id = await upload(await stillPng(), 'image/png', 'stuck.png');
      const racing = deleting(id);
      const failing = {
        ...racing.storage,
        remove: async () => {
          throw new Error('bucket unavailable');
        },
      };
      expect(await processAsset({ ...deps, storage: failing }, id)).toEqual({ skipped: 'gone' });
      expect(await storage.size(variantKey(id, '256'))).toBeGreaterThan(0);
      expect(await recorded(id)).toContain(variantKey(id, '256'));
    });

    it('removes what an earlier attempt wrote when a retry finds the asset gone', async () => {
      // The first attempt's save timed out behind the deletion, which then committed.
      const id = randomUUID();
      await storage.write(variantKey(id, '512'), Buffer.from('left over'), 'image/webp');
      await storage.write(officeKey(id, 'manifest.json'), Buffer.from('{}'), 'application/json');
      expect(await processAsset(deps, id)).toEqual({ skipped: 'gone' });
      expect(await storage.size(variantKey(id, '512'))).toBeNull();
      expect(await storage.size(officeKey(id, 'manifest.json'))).toBeNull();
      expect(await recorded(id)).toEqual([]);
    });

    it('records nothing for a first attempt that finds its asset gone', async () => {
      // The queued jobs of a project deleted before they started wrote nothing.
      const id = randomUUID();
      await storage.write(variantKey(id, '512'), Buffer.from('not ours'), 'image/webp');
      expect(await processAsset(deps, id, undefined, false)).toEqual({ skipped: 'gone' });
      expect(await storage.size(variantKey(id, '512'))).toBeGreaterThan(0);
      expect(await recorded(id)).toEqual([]);
      await storage.remove([variantKey(id, '512')]);
    });

    it('tells a retry or a stalled job from a first attempt', () => {
      const job = { attemptsStarted: 1, attemptsMade: 0, stalledCounter: 0 };
      expect(retried(job)).toBe(false);
      expect(retried({ ...job, attemptsStarted: 2 })).toBe(true);
      expect(retried({ ...job, attemptsMade: 1 })).toBe(true);
      expect(retried({ ...job, stalledCounter: 1 })).toBe(true);
    });

    it('removes the Office manifest it wrote, though the save found no row', async () => {
      const id = await upload(Buffer.from('a,b\n1,2\n'), 'text/csv', 'gone.csv');
      const racing = deleting(id);
      expect(await processAsset({ ...deps, storage: racing.storage }, id)).toEqual({
        skipped: 'gone',
      });
      expect(racing.written).toContain(officeKey(id, 'manifest.json'));
      for (const key of racing.written) expect(await storage.size(key)).toBeNull();
    });

    it('makes a project deletion wait for a save in progress, and read its copies', async () => {
      const id = await upload(await stillPng(), 'image/png', 'saving.png');
      const key = variantKey(id, '256');
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let started = () => {};
      const saved = new Promise<void>((resolve) => {
        started = resolve;
      });
      // A pass of the job inside its `save`: the asset's row and copy written, not committed.
      const saving = db.transaction(async (tx) => {
        await tx.update(asset).set({ status: 'ready' }).where(eq(asset.id, id));
        await tx
          .insert(assetVariant)
          .values({ assetId: id, size: '256', width: 1, height: 1, storageKey: key, bytes: 1 });
        started();
        await held;
      });
      await saved;
      let files: string[] | null = null;
      const reading = db
        .transaction((tx) => projectFiles(tx, [projectId]))
        .then((f) => {
          files = f;
        });
      await new Promise((resolve) => setTimeout(resolve, 300));
      const early = files;
      release();
      await Promise.all([saving, reading]);
      expect(early).toBeNull();
      expect(files).toContain(key);
    });

    it('hashes an image during localCopy without a second full storage.read', async () => {
      const png = await stillPng(160, 100);
      const expectedHash = (await import('node:crypto'))
        .createHash('sha256')
        .update(png)
        .digest('hex');
      const id = await upload(png, 'image/png', 'single-pass.png');
      const fullReads: string[] = [];
      let localCopies = 0;
      const singlePassStorage = {
        ...storage,
        copiesToLocal: true,
        async read(key: string, range?: { start: number; end: number }) {
          if (!range) fullReads.push(key);
          return storage.read(key, range);
        },
        async localCopy(key: string, dir: string, signal?: AbortSignal) {
          localCopies += 1;
          const copy = await storage.localCopy(key, dir, signal);
          return { ...copy, sha256: expectedHash };
        },
      };
      const result = await processAsset({ ...deps, storage: singlePassStorage }, id);
      expect(result.variants).toBeGreaterThan(0);
      expect(fullReads).toEqual([]);
      expect(localCopies).toBe(1);
      const [row] = await db.select({ sha256: asset.sha256 }).from(asset).where(eq(asset.id, id));
      expect(row?.sha256).toBe(expectedHash);
    });
  });
});
