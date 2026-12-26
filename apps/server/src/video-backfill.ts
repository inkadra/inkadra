import { ladderFor, VIDEO_RUNGS, type VideoBackfill } from '@inkadra/shared';
import { eq, type SQL, sql } from 'drizzle-orm';
import type { Database } from './db/client.ts';
import { instanceSetting } from './db/schema.ts';
import { HttpError } from './http/errors.ts';
import type { Jobs } from './jobs.ts';
import { HEAVY_BITRATE, HEAVY_FPS, HEAVY_SIDE, recipesOf } from './media/ladder.ts';
import type { ProxySettings } from './media/video.ts';

type Reader = Pick<Database, 'select' | 'execute'>;

/** Key of the regeneration in `instance_setting` (decision 0128). */
const KEY = 'video-backfill';
/** Assets queued at a time; the next block waits for the queue to drain. */
export const BACKFILL_BLOCK = 200;
/** Queued regenerations past which the next block waits. */
const BACKLOG = 50;

interface State {
  scope: 'missing' | 'outdated';
  status: 'running' | 'stopped' | 'done';
  total: number;
  queued: number;
  startedAt: string;
  /** The last asset id queued: blocks go by id. */
  cursor: string | null;
}

/** Copies are on and `a` is within the limits (withinLimits): else the worker makes nothing. */
const within = (s: ProxySettings) => sql`(${s.enabled}::boolean
  ${s.maxDurationS > 0 ? sql`and coalesce(a.duration_ms, 0) <= ${s.maxDurationS * 1000}` : sql``}
  ${s.maxSourceBytes > 0 ? sql`and a.size <= ${s.maxSourceBytes}` : sql``})`;

/**
 * An asset without a copy status: an original that plays, which gets the ladder as `playable`
 * says (videoPlan), or one of before the copies, whose codec tells that it does not play.
 */
const wantedOriginal = (s: ProxySettings) => {
  const heavy = sql`(least(a.width, a.height) > ${HEAVY_SIDE} or a.frame_rate > ${HEAVY_FPS}
    or (a.duration_ms > 0 and a.size * 8000.0 / a.duration_ms > ${HEAVY_BITRATE}))`;
  const wanted = {
    heavy,
    always: sql`(a.video_codec is not null or ${heavy})`,
    never: sql`(a.video_codec not in ('h264', 'vp8', 'vp9') and ${heavy})`,
  }[s.playable];
  return s.rungs.length > 0 ? sql`(${within(s)} and ${wanted})` : sql`false`;
};

/**
 * Videos whose copies are missing although they would get the ladder now: none was made
 * (skipped by an older limit, failed, restored from a backup), or an original that plays and is
 * to have it. The worker decides for good (videoPlan); this only chooses whom to ask.
 */
const missing = (s: ProxySettings) => sql`(a.kind = 'video' and a.status = 'ready'
  and not exists(select 1 from asset_rendition r
    where r.asset_id = a.id and r.status = 'ready' and ${sameRecipe(s)})
  and not exists(select 1 from asset_variant v where v.asset_id = a.id and v.size = 'proxy')
  and (a.proxy_status in ('skipped', 'failed')
    or (a.proxy_status is null and ${wantedOriginal(s)})))`;

/**
 * Videos with copies made otherwise: a single copy of before the ladder (not a remux of light
 * H.264, which stays as it is), or a ladder that is not the one of now: a rung of another recipe,
 * one no longer chosen, or one chosen since (or failed); and the missing ones.
 */
const outdated = (s: ProxySettings) =>
  s.rungs.length === 0
    ? missing(s)
    : sql`(a.kind = 'video' and a.status = 'ready' and (${missing(s)} or (${within(s)} and (
  (exists(select 1 from asset_variant v where v.asset_id = a.id and v.size = 'proxy')
    and not (a.video_codec = 'h264' and least(a.width, a.height) <= 1080))
  or (exists(select 1 from asset_rendition r where r.asset_id = a.id)
    and (a.proxy_status is not null or ${wantedOriginal(s)})
    and not (${rungsNow(s)} @> array(select r.name from asset_rendition r where r.asset_id = a.id)
      and ${rungsNow(s)} <@ array(select r.name from asset_rendition r
        where r.asset_id = a.id and r.status <> 'failed' and ${sameRecipe(s)})))))))`;

/** The rungs `a` gets now (rungsOf), as a text[]: ladderFor at every side where it changes. */
function rungsNow({ rungs, resolution }: ProxySettings) {
  const ladders: Array<{ upTo: number; names: string }> = [];
  for (let side = 1; side <= resolution; side++) {
    const names = `{${ladderFor(rungs, side).join()}}`;
    const last = ladders.at(-1);
    if (last?.names === names) last.upTo = side;
    else ladders.push({ upTo: side, names });
  }
  return sql`(case ${sql.join(
    ladders.map(
      ({ upTo, names }) =>
        sql`when least(a.width, a.height, ${resolution}::int) <= ${upTo}::int then ${names}::text[]`,
    ),
    sql` `,
  )} end)`;
}

/** The rung `r` was made with the recipe of its name (custom values differ by rung). */
const sameRecipe = (s: ProxySettings) => {
  const recipes = recipesOf(s);
  return sql`(r.recipe = case r.name ${sql.join(
    VIDEO_RUNGS.map((name) => sql`when ${name} then ${recipes[name]}`),
    sql` `,
  )} end)`;
};

/** `settings`: those of the copies with the choices of Settings → Video (applyVideoSettings). */
export const needsCopies = (scope: State['scope'], settings: ProxySettings): SQL =>
  scope === 'missing' ? missing(settings) : outdated(settings);

export async function countNeeding(db: Reader, scope: State['scope'], settings: ProxySettings) {
  const [row] = await db.execute<{ n: string }>(
    sql`select count(*)::text as n from asset a where ${needsCopies(scope, settings)}`,
  );
  return Number(row?.n ?? 0);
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
  const rows = await db.execute<{ id: string }>(
    sql`select a.id from asset a where ${needsCopies(state.scope, settings)}
      ${state.cursor ? sql`and a.id > ${state.cursor}` : sql``}
      order by a.id limit ${BACKFILL_BLOCK}`,
  );
  for (const { id } of rows) await jobs.makeProxy(id, { regenerate: true });
  const next: State = {
    ...state,
    queued: state.queued + rows.length,
    cursor: rows.at(-1)?.id ?? state.cursor,
  };
  // Every block queued and none left waiting: done.
  if (rows.length === 0 && waiting === 0) {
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
