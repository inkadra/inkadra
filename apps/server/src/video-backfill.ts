import type { VideoBackfill, VideoRung } from '@inkadra/shared';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import type { Database } from './db/client.ts';
import { asset, type assetRendition, instanceSetting } from './db/schema.ts';
import { HttpError } from './http/errors.ts';
import type { Jobs } from './jobs.ts';
import { recipesOf, videoPlan } from './media/ladder.ts';
import { type LiveRow, rowInfo } from './media/live.ts';
import type { ProxySettings } from './media/video.ts';

type Reader = Pick<Database, 'select' | 'execute'>;

/** Key of the regeneration in `instance_setting` (decision 0128). */
const KEY = 'video-backfill';
/** Assets queued at a time; the next block waits for the queue to drain. */
export const BACKFILL_BLOCK = 200;
/** Queued regenerations past which the next block waits. */
const BACKLOG = 50;

/** Past every asset id. */
const LAST_ID = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

interface State {
  scope: 'missing' | 'outdated';
  status: 'running' | 'stopped' | 'done';
  total: number;
  queued: number;
  startedAt: string;
  /** The last asset id queued: blocks go by id. */
  cursor: string | null;
}

/** What the choice reads of a video and of its rungs. */
type Video = LiveRow & Pick<typeof asset.$inferSelect, 'size' | 'proxyStatus'>;
type Rung = Pick<typeof assetRendition.$inferSelect, 'name' | 'status' | 'recipe'>;

/**
 * Whether a regeneration with these settings (applyVideoSettings) has something to make for a
 * video: `missing`, it has no copies and would get some; `outdated`, it has a single copy of
 * before the ladder, or rungs that are not those of now (another recipe, no longer chosen,
 * chosen since, failed). The rule is the worker's own, videoPlan, on what the row tells: the
 * container is not in it, but without a copy status the original plays in the browser (or the
 * row is older than the copies, and its codec tells), and with one it does not.
 */
export function copiesNeeded(
  row: Video,
  rungs: Rung[],
  /** It has the single `proxy` copy. */
  single: boolean,
  settings: ProxySettings,
  /** Of these settings; given by a caller with many videos. */
  recipes = recipesOf(settings),
): State['scope'] | null {
  // Not a video ffmpeg opens.
  if (!row.videoCodec && !row.width) return null;
  const known = rowInfo(row);
  // What older rows do not say is taken for the most common, which plays.
  const videoCodec = known.videoCodec ?? 'h264';
  const info = { ...known, videoCodec, pixelFormat: known.pixelFormat ?? 'yuv420p' };
  const container =
    row.proxyStatus !== null
      ? 'video/quicktime'
      : ['vp8', 'vp9'].includes(videoCodec)
        ? 'video/webm'
        : 'video/mp4';
  const plan = videoPlan(container, info, row.size, settings);
  if (plan.kind !== 'ladder' && plan.kind !== 'remux') return null;
  if (!single && !rungs.some((r) => r.status === 'ready'))
    return row.proxyStatus === 'queued' || row.proxyStatus === 'processing' ? null : 'missing';
  if (plan.kind !== 'ladder') return null;
  const chosen = plan.rungs;
  const made = (name: VideoRung) =>
    rungs.some((r) => r.name === name && r.status !== 'failed' && r.recipe === recipes[name]);
  return single || rungs.some((r) => !chosen.includes(r.name)) || !chosen.every(made)
    ? 'outdated'
    : null;
}

/** `name status recipe`, comma separated: none of them holds a space or a comma. */
const parseRungs = (text: string | null) =>
  (text?.split(',') ?? []).map((rung) => {
    const [name, status, recipe] = rung.split(' ');
    return { name, status, recipe } as Rung;
  });

/** Videos read at a time. */
const PAGE = 2000;

/** The videos of `scope` past `after`, by id; `outdated` includes the missing ones. */
export async function* needingCopies(
  db: Reader,
  scope: State['scope'],
  settings: ProxySettings,
  after: string | null = null,
) {
  const recipes = recipesOf(settings);
  let cursor = after;
  for (;;) {
    const videos = await db
      .select({
        id: asset.id,
        kind: asset.kind,
        status: asset.status,
        size: asset.size,
        durationMs: asset.durationMs,
        width: asset.width,
        height: asset.height,
        videoCodec: asset.videoCodec,
        audioCodec: asset.audioCodec,
        frameRate: asset.frameRate,
        mediaInfo: asset.mediaInfo,
        proxyStatus: asset.proxyStatus,
        // One row a video, as text: the settings page counts the whole library when it opens.
        rungs: sql<
          string | null
        >`(select string_agg(r.name || ' ' || r.status || ' ' || r.recipe, ',')
          from asset_rendition r where r.asset_id = "asset"."id")`,
        single: sql<boolean>`exists (select 1 from asset_variant v
          where v.asset_id = "asset"."id" and v.size = 'proxy')`,
      })
      .from(asset)
      .where(
        and(
          eq(asset.kind, 'video'),
          eq(asset.status, 'ready'),
          cursor ? gt(asset.id, cursor) : undefined,
        ),
      )
      .orderBy(asc(asset.id))
      .limit(PAGE);
    if (videos.length === 0) return;
    for (const v of videos) {
      const need = copiesNeeded(v, parseRungs(v.rungs), v.single, settings, recipes);
      if (need && (scope === 'outdated' || need === scope)) yield v.id;
    }
    if (videos.length < PAGE) return;
    cursor = videos.at(-1)?.id ?? null;
  }
}

export async function countNeeding(db: Reader, scope: State['scope'], settings: ProxySettings) {
  let n = 0;
  for await (const _ of needingCopies(db, scope, settings)) n += 1;
  return n;
}

async function readState(db: Pick<Database, 'select'>): Promise<State | null> {
  const [row] = await db.select().from(instanceSetting).where(eq(instanceSetting.key, KEY));
  const v = row?.value as Partial<State> | undefined;
  if (!v || (v.scope !== 'missing' && v.scope !== 'outdated') || typeof v.status !== 'string')
    return null;
  return {
    scope: v.scope,
    status: v.status === 'running' || v.status === 'stopped' ? v.status : 'done',
    total: Number(v.total) || 0,
    queued: Number(v.queued) || 0,
    startedAt: typeof v.startedAt === 'string' ? v.startedAt : new Date(0).toISOString(),
    cursor: typeof v.cursor === 'string' ? v.cursor : null,
  };
}

async function writeState(db: Pick<Database, 'insert'>, state: State) {
  const value = { ...state };
  await db
    .insert(instanceSetting)
    .values({ key: KEY, value })
    .onConflictDoUpdate({ target: instanceSetting.key, set: { value, updatedAt: new Date() } });
}

/** Starts a regeneration (an admin's action, never automatic); 409 while one runs. */
export async function startBackfill(
  db: Database,
  jobs: Jobs,
  scope: State['scope'],
  settings: ProxySettings,
) {
  if (!jobs.makeProxy || !jobs.runVideoBackfill)
    throw new HttpError('conflict', 'This server makes no video copies.');
  if ((await readState(db))?.status === 'running')
    throw new HttpError('conflict', 'A regeneration is already running.');
  await writeState(db, {
    scope,
    status: 'running',
    total: await countNeeding(db, scope, settings),
    queued: 0,
    startedAt: new Date().toISOString(),
    cursor: null,
  });
  await jobs.runVideoBackfill();
}

/** Stops it: nothing more is queued and the regenerations still waiting are dropped. */
export async function stopBackfill(db: Database, jobs: Jobs) {
  const state = await readState(db);
  if (state?.status !== 'running') return;
  await writeState(db, { ...state, status: 'stopped' });
  await jobs.cancelRegenerations?.();
}

/**
 * One step of the regeneration (job `maintenance:video-backfill`): queues the next block of
 * assets at a low priority, so uploads go first, once fewer than 50 wait. Returns whether it
 * should run again.
 */
export async function stepBackfill(db: Database, jobs: Jobs, settings: ProxySettings) {
  const state = await readState(db);
  if (state?.status !== 'running' || !jobs.makeProxy) return false;
  const waiting = (await jobs.regenerationsWaiting?.()) ?? 0;
  if (waiting >= BACKLOG) return true;
  const ids: string[] = [];
  for await (const id of needingCopies(db, state.scope, settings, state.cursor))
    if (ids.push(id) === BACKFILL_BLOCK) break;
  for (const id of ids) await jobs.makeProxy(id, { regenerate: true });
  const next: State = {
    ...state,
    queued: state.queued + ids.length,
    // A block that is not full read every video there is: the next step has none to look at.
    cursor: ids.length < BACKFILL_BLOCK ? LAST_ID : (ids.at(-1) ?? null),
  };
  // Every block queued and none left waiting: done.
  if (ids.length === 0 && waiting === 0) {
    await writeState(db, { ...next, status: 'done' });
    return false;
  }
  await writeState(db, next);
  return true;
}

/** The regeneration as the Video page shows it, or null when none ever ran. */
export async function readBackfill(db: Reader, jobs?: Jobs): Promise<VideoBackfill | null> {
  const state = await readState(db);
  if (!state) return null;
  const waiting = state.status === 'running' ? ((await jobs?.regenerationsWaiting?.()) ?? 0) : 0;
  return {
    scope: state.scope,
    status: state.status,
    total: Math.max(state.total, state.queued),
    done: Math.max(0, state.queued - waiting),
    startedAt: state.startedAt,
  };
}
