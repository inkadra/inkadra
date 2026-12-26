import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { BoardNotice } from '@inkadra/doc-schema';
import type { VideoRung } from '@inkadra/shared';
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
  project,
} from './db/schema.ts';
import type { Jobs } from './jobs.ts';
import { recipesFor } from './media/ladder.ts';
import { DEFAULT_PROXY_SETTINGS, type ProxySettings } from './media/video.ts';
import { inlineJobs } from './queues.ts';
import { localStorage } from './storage.ts';
import { tempDir } from './test-tmpdir.ts';
import {
  BACKFILL_BLOCK,
  countNeeding,
  needsCopies,
  readBackfill,
  startBackfill,
  stepBackfill,
  stopBackfill,
} from './video-backfill.ts';

const url = process.env.DATABASE_URL;
const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));
const RECIPE = recipesFor('balanced');
const SETTINGS = DEFAULT_PROXY_SETTINGS;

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
      const rows = await db.execute<{ id: string }>(
        sql`select a.id from asset a where a.project_id = ${own.projectId}
          and ${needsCopies(scope, { ...SETTINGS, resolution: 2160, ...over })}`,
      );
      return rows.map((r) => r.id).sort();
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
