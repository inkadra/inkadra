import type { ChildProcess, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdir, readdir, stat, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { DEFAULT_VIDEO_SETTINGS } from '@inkadra/shared';
import { describe, expect, it, vi } from 'vitest';
import type { asset } from '../db/schema.ts';
import type { Storage } from '../storage.ts';
import { tempDir } from '../test-tmpdir.ts';
import type { VideoEncoder } from './hwaccel.ts';
import {
  LiveSessions,
  liveBlocker,
  liveEligible,
  livePlaylist,
  liveRungs,
  liveVariant,
} from './live.ts';
import { DEFAULT_PROXY_SETTINGS } from './video.ts';

const row = (over: Partial<typeof asset.$inferSelect> = {}) =>
  ({
    id: 'a1',
    kind: 'video',
    status: 'ready',
    durationMs: 9_000,
    width: 1920,
    height: 1080,
    videoCodec: 'h264',
    audioCodec: 'aac',
    frameRate: 25,
    mediaInfo: { hdr: null, bits: 8, pixelFormat: 'yuv420p', interlaced: false, rotated: false },
    ...over,
  }) as typeof asset.$inferSelect;
/** The videos with a copy in the source cache: each folder is `<asset id>-<random>`. */
const copies = async (root: string) =>
  (await readdir(root)).map((name) => name.replace(/-[^-]+$/, '')).sort();
const qsv: VideoEncoder = { backend: 'qsv', label: '' };

describe('live playback', () => {
  it('names why a source never plays live, for the card', () => {
    const media = (over: object) => ({
      mediaInfo: {
        hdr: null,
        bits: 8,
        pixelFormat: 'yuv420p',
        interlaced: false,
        rotated: false,
        ...over,
      },
    });
    expect(liveBlocker(row(), qsv)).toBeNull();
    // Nothing to say without a GPU: live playback does not run at all.
    expect(liveBlocker(row({ videoCodec: 'prores' }), undefined)).toBeNull();
    expect(liveBlocker(row({ videoCodec: 'prores' }), qsv)).toBe('prores');
    expect(liveBlocker(row({ videoCodec: 'dnxhd' }), qsv)).toBe('dnx');
    expect(liveBlocker(row(media({ pixelFormat: 'yuv422p10le', bits: 10 })), qsv)).toBe('chroma');
    expect(liveBlocker(row(media({ interlaced: true })), qsv)).toBe('interlaced');
    expect(liveBlocker(row(media({ rotated: true })), qsv)).toBe('rotated');
    expect(
      liveBlocker(
        row({ videoCodec: 'hevc', ...media({ hdr: 'hlg', bits: 10, pixelFormat: 'yuv420p10le' }) }),
        qsv,
      ),
    ).toBe('hdr');
  });

  it('lists two-second segments from the duration alone', () => {
    const text = livePlaylist(9_000, '720');
    expect(text).toContain('#EXT-X-TARGETDURATION:2');
    expect(text).toContain('#EXT-X-MAP:URI="720/init.mp4"');
    expect(text.match(/#EXTINF/g)).toHaveLength(5);
    expect(text).toContain('#EXTINF:1.000,\n720/seg-4.m4s');
    expect(text.trimEnd().endsWith('#EXT-X-ENDLIST')).toBe(true);
  });

  it('encodes live only what the GPU decodes and encodes on its own (Matteo, 13 Nov)', () => {
    const uhd = { width: 3840, height: 2160 };
    expect(liveEligible(row(), qsv)).toBe(true);
    expect(liveEligible(row({ ...uhd, videoCodec: 'hevc' }), qsv)).toBe(true);
    // No GPU: never live, whatever the size.
    expect(liveEligible(row(), undefined)).toBe(false);
    expect(liveEligible(row(), { backend: 'software', label: '' })).toBe(false);
    // The card cannot decode it (ProRes, 4:2:2), or the CPU would have to (rotated, interlaced,
    // HDR tone mapping, a card left decoding on the CPU).
    expect(liveEligible(row({ ...uhd, videoCodec: 'prores' }), qsv)).toBe(false);
    const media = (over: object) => ({
      mediaInfo: {
        hdr: null,
        bits: 8,
        pixelFormat: 'yuv420p',
        interlaced: false,
        rotated: false,
        ...over,
      },
    });
    expect(liveEligible(row(media({ pixelFormat: 'yuv422p10le', bits: 10 })), qsv)).toBe(false);
    expect(liveEligible(row(media({ rotated: true })), qsv)).toBe(false);
    expect(liveEligible(row(media({ interlaced: true })), qsv)).toBe(false);
    expect(
      liveEligible(
        row({ videoCodec: 'hevc', ...media({ hdr: 'hlg', bits: 10, pixelFormat: 'yuv420p10le' }) }),
        qsv,
      ),
    ).toBe(false);
    expect(liveEligible(row(), { ...qsv, cpuDecode: true })).toBe(false);
    expect(liveEligible(row({ status: 'processing' }), qsv)).toBe(false);
  });

  it('offers live the rungs not ready yet, or never stored', () => {
    expect(liveRungs(row(), ['480'], DEFAULT_VIDEO_SETTINGS, qsv)).toEqual(['720', '1080']);
    const liveOnly = {
      ...DEFAULT_VIDEO_SETTINGS,
      rungs: { '480': 'stored', '720': 'stored', '1080': 'live', '2160': 'off' },
    } as const;
    expect(liveRungs(row(), ['480', '720'], liveOnly, qsv)).toEqual(['1080']);
    const off = {
      ...DEFAULT_VIDEO_SETTINGS,
      live: { ...DEFAULT_VIDEO_SETTINGS.live, enabled: false },
    };
    expect(liveRungs(row(), [], off, qsv)).toEqual([]);
  });

  it('describes a live rung for the master playlist', () => {
    expect(liveVariant(row(), '720', DEFAULT_PROXY_SETTINGS)).toEqual({
      name: '720',
      width: 1280,
      height: 720,
      bandwidth: 4_628_000,
      average: 3_128_000,
      frameRate: 25,
      codecs: 'avc1.64001f,mp4a.40.2',
    });
  });

  it('keeps sessions within the instance and per-viewer limits', async () => {
    const sessions = new LiveSessions({ storage: {} as never, tmpDir: '/unused' });
    const limits = { maxSessions: 2, perViewer: 1 };
    const anna = { id: 'user:anna', group: 'user:anna' };
    const guest = (n: number) => ({ id: `guest:${n}`, group: 'link:l1' });
    expect(sessions.reserve(anna, 'v1', limits)).toBe(true);
    // The same viewer and video: the same session.
    expect(sessions.reserve(anna, 'v1', limits)).toBe(true);
    expect(sessions.reserve(anna, 'v2', limits)).toBe(false);
    expect(sessions.reserve(guest(1), 'v1', limits)).toBe(true);
    // The link's guests share its limit; the instance is full anyway.
    expect(sessions.reserve(guest(2), 'v1', limits)).toBe(false);
    expect(sessions.count()).toBe(2);
    await sessions.close();
    expect(sessions.count()).toBe(0);
  });

  it('starts one ffmpeg for init.mp4 and seg-0 asked at once, and lets the source go', async () => {
    const tmpDir = tempDir('inkadra-live-');
    const spawned: string[][] = [];
    const children: EventEmitter[] = [];
    const fake = ((_file: string, argv: string[]) => {
      spawned.push(argv);
      const child = Object.assign(new EventEmitter(), {
        stderr: null,
        kill: () => {
          setImmediate(() => child.emit('close', null));
          return true;
        },
      });
      children.push(child);
      // As ffmpeg: the init segment, then the first segment, a moment later.
      const dir = dirname(argv[argv.indexOf('-hls_segment_filename') + 1] as string);
      const start = argv[argv.indexOf('-start_number') + 1];
      setTimeout(async () => {
        await writeFile(join(dir, 'init.mp4'), 'i');
        await writeFile(join(dir, `seg-${start}.m4s`), 's');
      }, 30);
      return child as unknown as ChildProcess;
    }) as unknown as typeof spawn;
    let storageReads = 0;
    const storage = {
      copiesToLocal: true,
      async localCopy(_key: string, dir: string) {
        const path = join(dir, 'source.mov');
        await writeFile(path, 'x');
        return { path, done: async () => {} };
      },
      async read() {
        storageReads += 1;
        return Readable.from([Buffer.alloc(16)]);
      },
    } as unknown as Storage;
    const sessions = new LiveSessions({
      storage,
      tmpDir,
      encoder: qsv,
      ffmpeg: 'ffmpeg',
      spawn: fake,
      folder: 'p1',
    });
    const who = { id: 'user:anna', group: 'user:anna' };
    const limits = { maxSessions: 2, perViewer: 1 };
    const video = row({ storageKey: 'originals/a1', size: 1000 });
    const settings = { ...DEFAULT_PROXY_SETTINGS, custom: { '720': { peak: 5_000_000 } } };
    const [init, first] = await Promise.all([
      sessions.file(who, video, '720', 'init', limits, settings),
      sessions.file(who, video, '720', 0, limits, settings),
    ]);
    expect(init).toMatch(/init\.mp4$/);
    expect(first).toMatch(/seg-0\.m4s$/);
    expect(spawned).toHaveLength(1);
    expect(storageReads).toBe(0);
    const args = spawned[0] ?? [];
    expect(args[args.indexOf('-maxrate') + 1]).toBe('5000000');
    expect(sessions.sources.users('a1')).toBe(1);
    await sessions.close();
    expect(sessions.sources.users('a1')).toBe(0);
  });

  it('clears its own folders at start and only stale ones of other processes', async () => {
    const tmpDir = tempDir('inkadra-live-');
    const folder = (parent: string, name: string) => join(tmpDir, parent, name);
    for (const parent of ['live', 'live-src'])
      for (const name of ['p1', 'other', 'gone'])
        await mkdir(folder(parent, name), { recursive: true });
    const old = new Date(Date.now() - 60 * 60_000);
    for (const parent of ['live', 'live-src']) await utimes(folder(parent, 'gone'), old, old);
    const sessions = new LiveSessions({ storage: {} as never, tmpDir, folder: 'p1' });
    await sessions.start();
    await sessions.close();
    // Its own (a previous run): gone. Another replica's, touched recently: kept. A dead one: gone.
    expect((await readdir(join(tmpDir, 'live'))).sort()).toEqual(['other']);
    expect((await readdir(join(tmpDir, 'live-src'))).sort()).toEqual(['other']);
  });

  it('removes a failed copy, and goes back under the cache limit as sessions end', async () => {
    const tmpDir = tempDir('inkadra-live-');
    const storage = {
      copiesToLocal: true,
      async localCopy(key: string, dir: string) {
        await writeFile(join(dir, 'partial'), 'x');
        if (key === 'broken') throw new Error('bucket unreachable');
        const path = join(dir, 'source.mov');
        await writeFile(path, 'x');
        return { path, done: async () => {} };
      },
    } as unknown as Storage;
    const sessions = new LiveSessions({ storage, tmpDir, folder: 'p1', cacheBytes: 15 });
    const root = join(tmpDir, 'live-src', 'p1');
    await expect(
      sessions.sources.acquire(row({ id: 'b', storageKey: 'broken', size: 10 })),
    ).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 20));
    expect(await readdir(root)).toEqual([]);
    const a = await sessions.sources.acquire(row({ id: 'a', storageKey: 'a', size: 10 }));
    const b = await sessions.sources.acquire(row({ id: 'c', storageKey: 'c', size: 10 }));
    // Both in use: over the limit for now.
    expect(await copies(root)).toEqual(['a', 'c']);
    await a.release();
    expect(await copies(root)).toEqual(['c']);
    await b.release();
  });

  it('makes room for a source before copying it, and gives every copy its own folder', async () => {
    const tmpDir = tempDir('inkadra-live-');
    const root = join(tmpDir, 'live-src', 'p1');
    const during: string[][] = [];
    const folders: string[] = [];
    const storage = {
      copiesToLocal: true,
      async localCopy(_key: string, dir: string) {
        during.push(await copies(root));
        folders.push(dir);
        if (folders.length === 3) throw new Error('bucket unreachable');
        const path = join(dir, 'source.mov');
        await writeFile(path, 'x');
        return { path, done: async () => {} };
      },
    } as unknown as Storage;
    const { sources } = new LiveSessions({ storage, tmpDir, folder: 'p1', cacheBytes: 15 });
    const video = (id: string) => row({ id, storageKey: id, size: 10 });
    await (await sources.acquire(video('a'))).release();
    // `a` is idle and there is no room for both: it goes before the copy of `b` starts.
    await (await sources.acquire(video('b'))).release();
    expect(during[1]).toEqual(['b']);
    // A failed copy and the next one of the same video never share a folder.
    await expect(sources.acquire(video('a'))).rejects.toThrow('bucket unreachable');
    const again = await sources.acquire(video('a'));
    expect(new Set(folders).size).toBe(4);
    expect(await copies(root)).toEqual(['a']);
    await again.release();
  });

  it('keeps an idle copy taken again while others are removed', async () => {
    const tmpDir = tempDir('inkadra-live-');
    const storage = {
      copiesToLocal: true,
      async localCopy(_key: string, dir: string) {
        const path = join(dir, 'source.mov');
        await writeFile(path, 'x');
        return { path, done: async () => {} };
      },
    } as unknown as Storage;
    const { sources } = new LiveSessions({ storage, tmpDir, folder: 'p1', cacheBytes: 25 });
    const video = (id: string, size = 10) => row({ id, storageKey: id, size });
    await (await sources.acquire(video('a'))).release();
    await new Promise((r) => setTimeout(r, 5));
    await (await sources.acquire(video('b'))).release();
    // Room for a large one needs both gone, but `b` is taken before its turn.
    const [large, b] = await Promise.all([
      sources.acquire(video('large', 25)),
      sources.acquire(video('b')),
    ]);
    expect((await stat(b.path)).isFile()).toBe(true);
    await Promise.all([large.release(), b.release()]);
  });

  it('handles spawn errors with undefined pid without throwing an uncaught exception', async () => {
    const tmpDir = tempDir('inkadra-live-err-');
    const warn = vi.fn();
    const fake = (() => {
      const child = Object.assign(new EventEmitter(), {
        pid: undefined,
        stderr: null,
        kill: () => true,
      });
      setImmediate(() =>
        child.emit('error', Object.assign(new Error('spawn EAGAIN'), { code: 'EAGAIN' })),
      );
      return child as unknown as ChildProcess;
    }) as unknown as typeof spawn;
    const storage = {
      copiesToLocal: true,
      async localCopy(_key: string, dir: string) {
        const path = join(dir, 'source.mov');
        await writeFile(path, 'x');
        return { path, done: async () => {} };
      },
      async read() {
        return Readable.from([Buffer.alloc(16)]);
      },
    } as unknown as Storage;
    const sessions = new LiveSessions({
      storage,
      tmpDir,
      encoder: qsv,
      ffmpeg: 'ffmpeg',
      spawn: fake,
      folder: 'p-err',
      log: { warn },
    });
    const who = { id: 'user:anna', group: 'user:anna' };
    const limits = { maxSessions: 2, perViewer: 1 };
    const video = row({ storageKey: 'originals/a1', size: 1000 });
    const segment = await sessions.file(who, video, '720', 0, limits, DEFAULT_PROXY_SETTINGS);
    expect(segment).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        assetId: 'a1',
        rung: '720',
        encoder: 'qsv',
        err: expect.stringContaining('EAGAIN'),
      }),
      'live encoding failed to start',
    );
    await sessions.close();
  });
});
