import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { BoardNotice } from '@inkadra/doc-schema';
import { VIDEO_RUNGS, type VideoRung } from '@inkadra/shared';
import { and, eq, sql } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { noticeAssetBoards } from './board-notices.ts';
import { createDatabase, runMigrations } from './db/client.ts';
import {
  asset,
  assetRendition,
  assetVariant,
  board,
  boardElementIndex,
  instanceSetting,
  project,
} from './db/schema.ts';
import type { Jobs } from './jobs.ts';
import { recipesFor, recipesOf, videoPlan } from './media/ladder.ts';
import { rowInfo } from './media/live.ts';
import { DEFAULT_PROXY_SETTINGS, type ProxySettings } from './media/video.ts';
import { inlineJobs } from './queues.ts';
import { localStorage } from './storage.ts';
import { tempDir } from './test-tmpdir.ts';
import {
  BACKFILL_BLOCK,
  copiesNeeded,
  countNeeding,
  needingCopies,
  readBackfill,
  startBackfill,
  stepBackfill,
  stopBackfill,
} from './video-backfill.ts';

const url = process.env.DATABASE_URL;
const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));
const RECIPE = recipesFor('balanced');
const SETTINGS = DEFAULT_PROXY_SETTINGS;

/** The rule of the regeneration against the worker's own functions, no database. */
describe('copiesNeeded', () => {
  type Video = Parameters<typeof copiesNeeded>[0];
  type Rung = Parameters<typeof copiesNeeded>[1][number];
  /** An asset as the worker leaves it. */
  interface State {
    row: Video;
    rungs: Rung[];
    single: boolean;
  }
  const video = (over: Partial<Video> = {}): Video => ({
    kind: 'video',
    status: 'ready',
    size: 10_000_000,
    durationMs: 60_000,
    width: 1920,
    height: 1080,
    videoCodec: 'h264',
    audioCodec: 'aac',
    frameRate: 25,
    mediaInfo: null,
    proxyStatus: null,
    ...over,
  });
  /** What runProxy makes of the video with `s`, for a source in `container`. */
  const worker = (from: State, container: string, s: ProxySettings): State => {
    const { row } = from;
    const plan = videoPlan(container, rowInfo(row), row.size, s);
    if (plan.kind === 'ladder') {
      const recipes = recipesOf(s);
      return {
        row: plan.original ? row : { ...row, proxyStatus: 'ready' },
        rungs: plan.rungs.map((name) => ({ name, status: 'ready', recipe: recipes[name] })),
        single: false,
      };
    }
    if (plan.kind === 'remux')
      return { ...from, row: { ...row, proxyStatus: 'ready' }, single: true };
    return { ...from, row: { ...row, proxyStatus: plan.kind === 'skip' ? 'skipped' : null } };
  };

  it('asks for what the worker would make, and for nothing once it is made', () => {
    // A fixed seed (mulberry32): the same videos and settings on every run.
    let seed = 1142;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
    };
    const one = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)] as T;
    const settings = (): ProxySettings => ({
      ...DEFAULT_PROXY_SETTINGS,
      enabled: random() > 0.05,
      quality: one(['light', 'balanced', 'high']),
      rungs: VIDEO_RUNGS.filter(() => random() > 0.4),
      playable: one(['heavy', 'always', 'never']),
      resolution: one([360, 720, 1080, 2160]),
      maxDurationS: one([0, 30, 7200]),
      maxSourceBytes: one([0, 20_000_000]),
    });
    const seen = { made: 0, nothing: 0 };
    for (let i = 0; i < 600; i++) {
      const container = one(['video/mp4', 'video/quicktime', 'video/webm', 'video/mp2t']);
      const [width, height] = one([
        [3840, 2160],
        [1080, 1920],
        [1600, 900],
        [640, 360],
        [0, 0],
        [null, null],
      ] as const);
      const ten = random() > 0.7;
      const row = video({
        width,
        height,
        videoCodec: one(['h264', 'hevc', 'prores', 'vp9', 'av1']),
        audioCodec: one([null, 'aac', 'opus']),
        frameRate: one([null, 25, 50, 120]),
        durationMs: one([null, 10_000, 60_000]),
        size: one([1_000_000, 15_000_000, 500_000_000]),
        mediaInfo: {
          hdr: null,
          bits: ten ? 10 : 8,
          pixelFormat: ten ? 'yuv420p10le' : 'yuv420p',
          interlaced: false,
          rotated: false,
        },
      });
      const before = worker({ row, rungs: [], single: false }, container, settings());
      const now = settings();
      const plan = videoPlan(container, rowInfo(row), row.size, now);
      const need = copiesNeeded(before.row, before.rungs, before.single, now);
      const label = JSON.stringify({ container, before, now, plan });
      // Asked only when the worker has something to make.
      if (need) expect(['ladder', 'remux'], label).toContain(plan.kind);
      // Asked whenever a ladder is due and is not there as it should be.
      if (plan.kind === 'ladder') {
        const recipes = recipesOf(now);
        const right =
          !before.single &&
          before.rungs.length === plan.rungs.length &&
          plan.rungs.every((n) =>
            before.rungs.some((r) => r.name === n && r.recipe === recipes[n]),
          );
        expect(need === null, label).toBe(right);
      }
      if (plan.kind === 'remux' && !before.single && before.rungs.length === 0)
        expect(need, label).toBe('missing');
      const after = worker(before, container, now);
      expect(copiesNeeded(after.row, after.rungs, after.single, now), label).toBeNull();
      seen[need ? 'made' : 'nothing'] += 1;
    }
    // Both answers are well covered.
    expect(Math.min(seen.made, seen.nothing)).toBeGreaterThan(100);
  });

  it('reads older rows, and tells missing copies from old ones', () => {
    const need = (row: Partial<Video>, rungs: Rung[] = [], over: Partial<ProxySettings> = {}) =>
      copiesNeeded(video(row), rungs, false, { ...DEFAULT_PROXY_SETTINGS, ...over });
    // Light, of before the copies had a status, in a codec browsers do not play.
    expect(need({ videoCodec: 'prores' })).toBe('missing');
    expect(need({})).toBeNull();
    // No codec known: a heavy one is asked, a light one plays.
    expect(need({ videoCodec: null, width: 3840, height: 2160 })).toBe('missing');
    expect(need({ videoCodec: null })).toBeNull();
    expect(
      need({ videoCodec: null, width: null, height: null }, [], { playable: 'always' }),
    ).toBeNull();
    // A playable original with rungs of an earlier preset has copies: old, not missing.
    const old: Rung[] = [{ name: '1080', status: 'ready', recipe: 'h264/light/1' }];
    expect(need({ width: 3840, height: 2160 }, old)).toBe('outdated');
    // On its way already.
    expect(need({ videoCodec: 'prores', proxyStatus: 'queued' })).toBeNull();
  });
});

describe.skipIf(!url)('video backfill (needs DATABASE_URL)', () => {
  const { db, sql: client } = createDatabase(url ?? 'postgres://unused', 2);
  let projectId = '';
  const video = async (fields: Partial<typeof asset.$inferInsert>) => {
    const id = randomUUID();
    await db.insert(asset).values({
      id,
      projectId,
      kind: 'video',
      mime: 'video/quicktime',
      filename: 'clip.mov',
      size: 10_000_000,
      storageKey: `originals/${id}`,
      status: 'ready',
      width: 3840,
      height: 2160,
      durationMs: 60_000,
      frameRate: 25,
      videoCodec: 'prores',
      ...fields,
    });
    return id;
  };

  beforeAll(async () => {
    await runMigrations(url ?? '', migrationsFolder);
    await db.execute(sql`truncate table "user", project, instance_setting cascade`);
    const [p] = await db.insert(project).values({ name: 'Videos', position: 'a0' }).returning();
    projectId = p?.id ?? '';
  });
  afterAll(() => client.end());

  it('chooses missing and outdated copies, never a light remux', async () => {
    const skipped = await video({ proxyStatus: 'skipped' });
    const old = await video({ proxyStatus: 'ready' });
    await db.insert(assetVariant).values({
      assetId: old,
      size: 'proxy',
      width: 1920,
      height: 1080,
      storageKey: `variants/${old}/proxy.mp4`,
      mime: 'video/mp4',
    });
    const remux = await video({
      proxyStatus: 'ready',
      videoCodec: 'h264',
      width: 1920,
      height: 1080,
    });
    await db.insert(assetVariant).values({
      assetId: remux,
      size: 'proxy',
      width: 1920,
      height: 1080,
      storageKey: `variants/${remux}/proxy.mp4`,
      mime: 'video/mp4',
    });
    const done = await video({ proxyStatus: 'ready' });
    await db.insert(assetRendition).values(
      SETTINGS.rungs.map((name) => ({
        assetId: done,
        name,
        status: 'ready' as const,
        recipe: RECIPE[name],
      })),
    );
    const light = await video({ proxyStatus: 'ready' });
    await db
      .insert(assetRendition)
      .values({ assetId: light, name: '480', status: 'ready', recipe: 'h264/light/1' });
    expect(await countNeeding(db, 'missing', SETTINGS)).toBe(1);
    expect(await countNeeding(db, 'outdated', SETTINGS)).toBe(3);
    void skipped;
  });

  it('finds the videos a change of resolutions or of the playable choice reaches', async () => {
    const before = await db.select({ id: asset.id }).from(asset);
    const [p] = await db.insert(project).values({ name: 'Rungs', position: 'a1' }).returning();
    const own = { projectId: p?.id ?? '' };
    // Counts of this test's videos only: the others of the file are left out.
    const count = async (scope: 'missing' | 'outdated', over: Partial<ProxySettings> = {}) => {
      const others = new Set(before.map((r) => r.id));
      const found: string[] = [];
      for await (const id of needingCopies(db, scope, { ...SETTINGS, resolution: 2160, ...over }))
        if (!others.has(id)) found.push(id);
      return found.sort();
    };
    const ladder = async (id: string, names: VideoRung[], fields = {}) => {
      await db.insert(assetRendition).values(
        names.map((name) => ({
          assetId: id,
          name,
          status: 'ready' as const,
          recipe: RECIPE[name],
          ...fields,
        })),
      );
    };
    const uhd = await video({ ...own, proxyStatus: 'ready' });
    await ladder(uhd, ['480', '720', '1080']);
    const hd = await video({ ...own, proxyStatus: 'ready', width: 1080, height: 1920 });
    await ladder(hd, ['480', '720', '1080']);
    const small = await video({ ...own, proxyStatus: 'ready', width: 960, height: 540 });
    await ladder(small, ['720']);
    const light = await video({
      ...own,
      proxyStatus: null,
      videoCodec: 'h264',
      width: 1920,
      height: 1080,
    });
    const ids = (...list: string[]) => list.sort();

    expect(await count('outdated')).toEqual([]);
    // One added: only the video large enough for it, and only where the server allows it.
    const rungs: VideoRung[] = ['480', '720', '1080', '2160'];
    expect(await count('outdated', { rungs })).toEqual([uhd]);
    expect(await count('outdated', { rungs, resolution: 1080 })).toEqual([]);
    expect(await count('missing', { rungs })).toEqual([]);
    // While it is made it is not asked again; once failed it is.
    await ladder(uhd, ['2160'], { status: 'processing' });
    expect(await count('outdated', { rungs })).toEqual([]);
    await db
      .update(assetRendition)
      .set({ status: 'failed' })
      .where(and(eq(assetRendition.assetId, uhd), eq(assetRendition.name, '2160')));
    expect(await count('outdated', { rungs })).toEqual([uhd]);
    await db
      .delete(assetRendition)
      .where(and(eq(assetRendition.assetId, uhd), eq(assetRendition.name, '2160')));
    // One removed: every video that has it.
    expect(await count('outdated', { rungs: ['720', '1080'] })).toEqual(ids(uhd, hd));
    // Past the limits, or with nothing to store, the worker would make nothing.
    expect(await count('outdated', { rungs: ['720'], maxDurationS: 30 })).toEqual([]);
    expect(await count('outdated', { rungs: ['720'], maxSourceBytes: 5e9 })).toEqual(ids(uhd, hd));
    expect(await count('outdated', { rungs: [], playable: 'always' })).toEqual([]);

    // A light original that plays: copies only with "always".
    expect(await count('missing', { playable: 'always' })).toEqual([light]);
    expect(await count('outdated', { playable: 'always' })).toEqual([light]);
    // A heavy one: not with "never".
    await db.update(asset).set({ frameRate: 120 }).where(eq(asset.id, light));
    expect(await count('missing')).toEqual([light]);
    expect(await count('missing', { playable: 'never' })).toEqual([]);

    await db.delete(asset).where(eq(asset.projectId, own.projectId));
    expect(await db.select({ id: asset.id }).from(asset)).toHaveLength(before.length);
  });

  it('queues blocks at a low priority, waits for the queue, and can be stopped', async () => {
    const queued: Array<{ id: string; regenerate?: boolean }> = [];
    let waiting = 0;
    let steps = 0;
    const jobs: Jobs = {
      processAsset: async () => {},
      deleteFiles: async () => {},
      makeProxy: async (id, opts) => void queued.push({ id, ...opts }),
      runVideoBackfill: async () => {
        steps += 1;
      },
      regenerationsWaiting: async () => waiting,
      cancelRegenerations: async () => {},
    };
    await startBackfill(db, jobs, 'outdated', SETTINGS);
    expect(steps).toBe(1);
    await expect(startBackfill(db, jobs, 'outdated', SETTINGS)).rejects.toThrow(/already/);
    expect(await stepBackfill(db, jobs, SETTINGS)).toBe(true);
    expect(queued).toHaveLength(3);
    expect(queued.every((q) => q.regenerate)).toBe(true);
    expect(queued.length).toBeLessThanOrEqual(BACKFILL_BLOCK);
    // Nothing more past the cursor; the queue still works on them.
    waiting = 2;
    expect(await stepBackfill(db, jobs, SETTINGS)).toBe(true);
    // The videos after the last one queued were looked at once: none is read again.
    const [state] = await db
      .select()
      .from(instanceSetting)
      .where(eq(instanceSetting.key, 'video-backfill'));
    expect(state?.value).toMatchObject({ cursor: 'ffffffff-ffff-ffff-ffff-ffffffffffff' });
    expect(await readBackfill(db, jobs)).toMatchObject({ status: 'running', total: 3, done: 1 });
    waiting = 0;
    expect(await stepBackfill(db, jobs, SETTINGS)).toBe(false);
    expect(await readBackfill(db, jobs)).toMatchObject({ status: 'done', done: 3 });
    await startBackfill(db, jobs, 'missing', SETTINGS);
    await stopBackfill(db, jobs);
    expect((await readBackfill(db, jobs))?.status).toBe('stopped');
    expect(await stepBackfill(db, jobs, SETTINGS)).toBe(false);
  });

  it('tells the boards that show a video when its copies are made again (#787)', async () => {
    const id = await video({ proxyStatus: 'skipped' });
    const other = await video({ proxyStatus: 'skipped' });
    const [shows, lacks] = [randomUUID(), randomUUID()];
    await db.insert(board).values({ id: shows, projectId, title: 'Shows', position: 'a0' });
    await db
      .insert(board)
      .values({ id: lacks, projectId, parentBoardId: shows, title: 'Lacks', position: 'a1' });
    await db.insert(boardElementIndex).values([
      { boardId: shows, elementId: 'a', projectId, type: 'file', assetId: id },
      { boardId: shows, elementId: 'b', projectId, type: 'file', assetId: id },
      { boardId: lacks, elementId: 'c', projectId, type: 'file', assetId: other },
    ]);
    const sent: Array<[string, BoardNotice]> = [];
    await noticeAssetBoards(db, { notify: (b, n) => sent.push([b, n]), recheckAccess() {} }, id);
    expect(sent).toEqual([[shows, { type: 'asset', assetId: id }]]);
  });

  it('runs a backfill step still waiting for its timer when the in-process jobs go idle', async () => {
    await db.execute(sql`delete from asset`);
    const root = tempDir('backfill-');
    const jobs = inlineJobs(
      { db, storage: localStorage(root), tmpDir: root, heic: false },
      pino({ level: 'silent' }),
    );
    // Started with nothing to copy: its first step marks it done, but only in a minute.
    await startBackfill(db, { ...jobs, runVideoBackfill: async () => {} }, 'missing', SETTINGS);
    await jobs.runVideoBackfill?.(60_000);
    await jobs.idle();
    expect((await readBackfill(db, jobs))?.status).toBe('done');
  });
});
