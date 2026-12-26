#!/usr/bin/env node

import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { VideoRung } from '@inkadra/shared';
import IORedis from 'ioredis';
import pino, { type Logger } from 'pino';
import { startInlineExpirySweep } from './access-expiry.ts';
import { disableAdminTwoFactor } from './admin-two-factor.ts';
import { createAuth } from './auth.ts';
import { authSecurity, authSource } from './auth-security.ts';
import {
  archiveToRestore,
  backupBeforeMigrating,
  backupDirOf,
  backupRemote,
  backupRemoteLabel,
  checkBackupDir,
  restoreBackup,
  restoreBackupFiles,
  runBackup,
  startBackup,
} from './backup.ts';
import { type BoardReader, directBoardReader } from './board-content.ts';
import { type BoardNotifier, directBoardNotifier } from './board-notices.ts';
import { type BoardWriter, directBoardWriter } from './board-writer.ts';
import {
  attachCollab,
  createCollabServer,
  DEMO_COLLAB_LIMITS,
  replayUnsavedBoards,
  unsavedBoardsDir,
} from './collab.ts';
import { CollabLeaseLostError, takeCollabEpoch } from './collab-epoch.ts';
import { type Config, loadConfig, VERSION } from './config.ts';
import {
  createDatabase,
  requireCurrentSchema,
  runMigrations,
  waitForMigrations,
} from './db/client.ts';
import { startSandboxSweep } from './demo.ts';
import { createApp } from './http/app.ts';
import { sweepClipTemp } from './http/clip-routes.ts';
import type { LiveContext } from './http/hls.ts';
import { startingListener } from './http/starting.ts';
import type { Jobs } from './jobs.ts';
import { acquireLease, type Lease, type LeaseRole } from './lease.ts';
import { createMailer } from './mailer.ts';
import { chooseVideoEncoder, forgetVideoEncoder } from './media/encoder-setting.ts';
import type { VideoEncoder } from './media/hwaccel.ts';
import { detectVideoEncoder } from './media/hwaccel.ts';
import { LiveSessions } from './media/live.ts';
import { mapUserAgent } from './media/maps.ts';
import { DEFAULT_VIDEO_QUALITY } from './media/quality.ts';
import { sweepJobDirs } from './media/scratch.ts';
import { mediaTools } from './media/tools.ts';
import { checkHealth } from './monitor/health.ts';
import { LatencyRecorder, startSampler } from './monitor/sampler.ts';
import { type MonitorStore, memoryStore, monitorRedis, redisStore } from './monitor/store.ts';
import {
  createQueues,
  inlineJobs,
  queuedBoardNotifier,
  queuedBoardWriter,
  startBoardWorker,
  startWorkers,
} from './queues.ts';
import { configureRateLimits } from './rate-limits.ts';
import { startIndexBackfill } from './search/index-doc.ts';
import {
  closeAll,
  SHUTDOWN_DEADLINE_MS,
  settledWithin,
  shutdownOnce,
  WORKER_CLOSE_MS,
} from './shutdown.ts';
import { createStorage, redirectWarnings } from './storage.ts';
import { directVersionWriter, type VersionWriter } from './versions.ts';
import { cachedVideoSettings } from './video-settings.ts';

const COMMANDS = [
  'web',
  'collab',
  'worker',
  'all',
  'migrate',
  'unlock-auth',
  'admin-2fa',
  'backup',
] as const;
type Command = (typeof COMMANDS)[number];

const here = dirname(fileURLToPath(import.meta.url));
/** Kept in step with scripts/healthcheck.mjs. */
const WORKER_HEARTBEAT = '/tmp/inkadra-worker-heartbeat';
// In the image the bundle sits in dist/ next to drizzle/; in development main.ts is in src/.
const migrationsFolder = process.env.MIGRATIONS_DIR || join(here, '..', 'drizzle');
/**
 * Releases the leases of a start that failed, so the next start need not wait for them to expire
 * (a process killed while starting leaves them for their TTL). Cleared once started.
 */
let releaseOnFailedStart: (() => Promise<void>) | undefined;

async function main() {
  const command = (process.argv[2] ?? 'all') as Command;
  if (!COMMANDS.includes(command)) {
    console.error(`Usage: inkadra <${COMMANDS.join('|')}>`);
    process.exit(2);
  }

  const config = loadConfig();
  const limits = config.DEMO_MODE
    ? DEMO_COLLAB_LIMITS
    : {
        maxPayload: 16 * 1024 * 1024,
        stateBytes: config.BOARD_MAX_STATE_BYTES,
        elements: config.BOARD_MAX_ELEMENTS,
      };
  const log = pino({ level: config.LOG_LEVEL, base: { service: command } });
  log.info({ version: VERSION }, 'starting inkadra');

  // Host/container administrators only; deliberately not an HTTP endpoint.
  if (command === 'unlock-auth') {
    const address = process.argv[3]?.trim().toLowerCase();
    if (!address?.includes('@') || !config.REDIS_URL)
      throw new Error('Usage: inkadra unlock-auth <email> [source-ip]; REDIS_URL required');
    const security = authSecurity(config, log);
    try {
      await security.ready();
      await security.storage.delete(`account:${address}`);
      await security.storage.delete(`mail:${address}`);
      const source = process.argv[4];
      if (source) {
        await security.storage.delete(`login:${address}:${authSource(source)}`);
        await security.storage.delete(`mail:${address}:${authSource(source)}`);
      }
      log.info('Authentication account budgets cleared');
    } finally {
      security.close();
    }
    return;
  }

  // Requires access to the host and configured database; never exposed over HTTP.
  if (command === 'admin-2fa') {
    if (process.argv[3] !== 'off' || process.argv[4] !== undefined)
      throw new Error('Usage: inkadra admin-2fa off');
    const { db, sql } = createDatabase(config.DATABASE_URL);
    try {
      await disableAdminTwoFactor(db);
      log.info('Administrator two-step enrollment requirement disabled');
    } finally {
      await sql.end({ timeout: 5 });
    }
    return;
  }

  // Host/container administrators only: `backup create` or `backup restore <file>`.
  if (command === 'backup') {
    await backupCommand(config, log, process.argv.slice(3));
    return;
  }

  // Filled in once everything to close is known; a lost lease before then waits for it.
  const closers: Array<() => Promise<unknown>> = [];
  const stop = shutdownOnce(async (signal) => {
    log.info({ signal }, 'shutting down');
    const done = await closeAll(closers, log);
    if (!done) log.error({ deadlineMs: SHUTDOWN_DEADLINE_MS }, 'shutdown deadline passed');
    process.exit(done ? 0 : 1);
  });

  // One process per role (#790, #819), taken before migrations so a second web never runs them.
  const leases: Lease[] = [];
  let leaseRedis: IORedis | undefined;
  let collabLease: Lease | undefined;
  // A lease lost while starting ends the start before it serves anything (stop waits until then).
  let leaseLost = false;
  const leaseRoles: LeaseRole[] =
    command === 'all'
      ? ['web', 'collab']
      : command === 'web' || command === 'collab'
        ? [command]
        : [];
  if (leaseRoles.length > 0 && config.REDIS_URL) {
    leaseRedis = new IORedis(config.REDIS_URL, { maxRetriesPerRequest: 3, lazyConnect: false });
    leaseRedis.on('error', () => undefined);
    try {
      for (const role of leaseRoles) {
        const lease = await acquireLease(leaseRedis, role, log, {
          onLost: () => {
            leaseLost = true;
            stop.request('lease lost');
          },
        });
        leases.push(lease);
        if (role === 'collab') collabLease = lease;
      }
    } catch (err) {
      await Promise.all(leases.map((l) => l.release()));
      leaseRedis.disconnect();
      throw err;
    }
    const held = leaseRedis;
    releaseOnFailedStart = async () => {
      await Promise.all(leases.map((l) => l.release()));
      held.disconnect();
    };
  } else if (leaseRoles.length > 0)
    log.warn('REDIS_URL is not set: run only one inkadra process for this instance');

  // The roles that write backups (the one before an upgrade, nightly, manual) refuse to start
  // without a folder they can write to (#899).
  if (['migrate', 'web', 'all', 'worker'].includes(command)) {
    await checkBackupDir(backupDirOf(config));
    const remote = backupRemoteLabel(config);
    if (remote && !config.BACKUP_AGE_RECIPIENT)
      log.warn(
        { remote },
        'backups are copied to the bucket unencrypted: set BACKUP_AGE_RECIPIENT to encrypt them',
      );
  }

  // `collab` and `all` answer as starting until their boards can open: after the collab epoch,
  // which may wait for the writes of a previous process, and the replay below.
  let startingUntilBoards:
    | { close(): Promise<unknown>; setReason(reason: string): void }
    | undefined;
  if (command === 'migrate' || command === 'web' || command === 'all') {
    // Alive, not ready, while the backup before an upgrade and the migrations run (#805): a
    // long backup must not get the container marked unhealthy and restarted.
    const starting =
      command === 'migrate'
        ? undefined
        : await startingListener({
            host: config.HOST,
            port: config.PORT,
            reason: 'database migrations (and the backup before them)',
            live: ['/livez'],
          });
    try {
      await runMigrations(config.DATABASE_URL, migrationsFolder, {
        productionBoards: config.PRODUCTION_BOARD_MOVE,
        log,
        beforeMigrating: backupBeforeMigrating(
          { storage: createStorage(config), log, ...backupDeps(config) },
          { skip: config.SKIP_PRE_MIGRATION_BACKUP },
        ),
      });
    } catch (err) {
      await starting?.close();
      throw err;
    }
    if (command === 'all') startingUntilBoards = starting;
    else await starting?.close();
    log.info('database migrations applied');
    if (command === 'migrate') return;
  } else if (command === 'collab' || command === 'worker') {
    // Started next to a web role that may still be backing up and migrating (#805): its code
    // needs the new schema. Alive meanwhile for the container health check. The data steps
    // after the migrations (mergeCastLinks, moveToProductionBoards) may still run in the web
    // role: both are idempotent (advisory lock / per-project transaction, rows marked done),
    // and this role does not depend on their result.
    const starting =
      command === 'collab'
        ? await startingListener({
            port: config.COLLAB_PORT,
            reason: 'waiting for the database migrations',
            live: ['/', '/livez'],
          })
        : undefined;
    const beat = () => void writeFile(WORKER_HEARTBEAT, String(Date.now())).catch(() => {});
    const heartbeat = command === 'worker' ? setInterval(beat, 10_000) : undefined;
    if (heartbeat) beat();
    try {
      await waitForMigrations(
        config.DATABASE_URL,
        migrationsFolder,
        log,
        undefined,
        () => leaseLost,
      );
    } catch (err) {
      await starting?.close();
      throw err;
    } finally {
      clearInterval(heartbeat);
    }
    startingUntilBoards = starting;
  }

  const timeouts = {
    statementMs: config.DATABASE_STATEMENT_TIMEOUT_MS,
    lockMs: config.DATABASE_LOCK_TIMEOUT_MS,
    idleInTransactionMs: config.DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS,
  };
  const { db, sql } = createDatabase(config.DATABASE_URL, config.DATABASE_POOL_MAX, timeouts);
  const mailer = createMailer(config, log);
  const auth = createAuth(config, db, { mailer, log });
  const storage = createStorage(config);
  for (const warning of redirectWarnings(config)) log.warn(warning);
  const tmpDir = join(config.DATA_DIR, 'tmp');
  await mkdir(tmpDir, { recursive: true });
  // Scratch folders of media jobs a crash left behind (not those of a job still running).
  const sweptJobs = await sweepJobDirs(tmpDir);
  if (sweptJobs > 0) log.info({ swept: sweptJobs }, 'removed stale media job folders');
  // The encoder of playable copies, where they are made: tried once, at start (#358).
  let encoder: VideoEncoder | undefined;
  if (command === 'worker' || command === 'all' || (command === 'web' && !config.REDIS_URL)) {
    if (config.VIDEO_PROXIES)
      encoder = await chooseVideoEncoder(
        db,
        { mode: config.VIDEO_PROXY_HWACCEL, vaapiDevice: config.VIDEO_PROXY_VAAPI_DEVICE },
        log,
      );
    else await forgetVideoEncoder(db);
  }
  const media = {
    db,
    storage,
    tmpDir,
    heic: config.HEIC_PREVIEWS,
    raw: config.RAW_PREVIEWS,
    pdf: config.PDF_PREVIEWS,
    ...(config.MAPS
      ? { maps: { tileUrl: config.MAP_TILE_URL, userAgent: mapUserAgent(config.PUBLIC_URL) } }
      : {}),
    proxies: {
      enabled: config.VIDEO_PROXIES,
      maxDurationS: config.VIDEO_PROXY_MAX_DURATION,
      maxSourceBytes: config.VIDEO_PROXY_MAX_SOURCE_SIZE,
      resolution: config.VIDEO_PROXY_RESOLUTION ?? 1080,
      quality: DEFAULT_VIDEO_QUALITY,
      bitrate: config.VIDEO_PROXY_BITRATE ?? null,
      rungs: ['480', '720', '1080'] as VideoRung[],
      playable: 'heavy' as const,
      threads: config.VIDEO_PROXY_THREADS,
      ...(encoder ? { encoder } : {}),
    },
    // Settings → Video (decision 0128), read by every job.
    videoEnv: config,
    // Advanced → "Rifai il test di prestazioni": detection and live benchmark again, saved for
    // the page and Diagnostics. The encoder of copies stays the one found at start.
    ...(encoder
      ? {
          benchmark: () =>
            chooseVideoEncoder(
              db,
              { mode: config.VIDEO_PROXY_HWACCEL, vaapiDevice: config.VIDEO_PROXY_VAAPI_DEVICE },
              log,
            ),
        }
      : {}),
  };
  const transfers = transferDeps(config);
  const closeRateLimits = await configureRateLimits(config, log);
  closers.push(
    async () => closeRateLimits(),
    async () => auth.closeSecurity(),
    () => sql.end({ timeout: 5 }),
  );

  // The Server page (#514): every role samples itself and tells the others it is alive.
  const monitorConnection = config.REDIS_URL ? monitorRedis(config.REDIS_URL, log) : undefined;
  const monitor: MonitorStore = monitorConnection ? redisStore(monitorConnection) : memoryStore();
  if (monitorConnection) closers.push(async () => monitorConnection.disconnect());
  const latency = command === 'web' || command === 'all' ? new LatencyRecorder() : undefined;

  // Boards told when a regeneration remakes their videos' copies (#787): through the collab
  // queue from a worker of its own, straight to the collaboration server below with `all`.
  let workerNotices: BoardNotifier | undefined;
  if (command === 'worker' && config.REDIS_URL) {
    const queued = queuedBoardNotifier(config.REDIS_URL, log);
    workerNotices = queued.notifier;
    closers.unshift(() => queued.close());
  }
  if (command === 'worker' || command === 'all') {
    if (!config.REDIS_URL) throw new Error('REDIS_URL is required by the worker.');
    const workers = await startWorkers(config.REDIS_URL, log, {
      notices: {
        notify: (boardId, notice) => workerNotices?.notify(boardId, notice),
        recheckAccess: () => workerNotices?.recheckAccess(),
      },
      ...media,
      proxyConcurrency:
        config.VIDEO_PROXY_CONCURRENCY ?? (encoder && encoder.backend !== 'software' ? 2 : 1),
      mailer,
      publicUrl: config.PUBLIC_URL,
      instanceName: config.INSTANCE_NAME,
      transfers,
      monitor: { store: monitor, role: command },
      // Load tests (#908): with `all` the HTTP server of this process, on the loopback when it
      // listens on every address; a separate worker goes through the public address.
      loadTest:
        command === 'all'
          ? {
              baseUrl: `http://${['0.0.0.0', '::'].includes(config.HOST) ? '127.0.0.1' : config.HOST}:${config.PORT}`,
              origin: new URL(config.PUBLIC_URL).origin,
            }
          : { baseUrl: config.PUBLIC_URL, origin: new URL(config.PUBLIC_URL).origin },
    });
    closers.unshift(async () => {
      // Jobs still running past the wait are left to BullMQ, which runs them again (#796).
      if (!(await settledWithin(workers.close(), WORKER_CLOSE_MS)))
        log.warn('jobs still running at shutdown: they run again after the restart');
    });
    log.info('worker started');
  }

  let collab: ReturnType<typeof createCollabServer> | undefined;
  if (command === 'collab' || command === 'all') {
    // In `all`, collab loads and stores get their own small pool: a slow request or job on the
    // main pool can never starve them (#800).
    const own =
      command === 'all'
        ? createDatabase(config.DATABASE_URL, config.DATABASE_COLLAB_POOL_MAX, timeouts)
        : undefined;
    if (own) closers.push(() => own.sql.end({ timeout: 5 }));
    // The fencing token of the collab lease (F-24): taken after the lease, before any board
    // write, so a collab process that kept running after losing the lease writes nothing more.
    if (leaseLost) throw new CollabLeaseLostError('The collab lease was lost while starting.');
    startingUntilBoards?.setReason(
      'waiting for the board writes of the previous collab process, then the boards kept on disk',
    );
    const epoch = await takeCollabEpoch(db, { lease: collabLease, log });
    log.info({ epoch }, 'collab epoch taken');
    // Before any board opens, and before the server merges files of that folder on its own: what
    // the last shutdown could not store (#795).
    await replayUnsavedBoards(db, unsavedBoardsDir(config.DATA_DIR), log, epoch, limits);
    await startingUntilBoards?.close();
    collab = createCollabServer({
      db: own?.db ?? db,
      auth,
      log,
      publicUrl: config.PUBLIC_URL,
      trustProxy: config.TRUST_PROXY,
      monitor: { store: monitor, role: command },
      ...(limits ? { limits } : {}),
      unsavedDir: unsavedBoardsDir(config.DATA_DIR),
      fence: { epoch, onStale: () => stop.request('newer collab process') },
    });
    const server = collab;
    if (command === 'all') workerNotices = directBoardNotifier(server);
    const backfill = startIndexBackfill(db, log, undefined, { store: monitor, role: command });
    closers.unshift(async () => backfill.stop());
    if (command === 'collab') {
      // In split mode the web role sends its board edits (clips, versions) through the queue.
      if (config.REDIS_URL) {
        const boardWorker = startBoardWorker(
          config.REDIS_URL,
          directBoardWriter(server, log),
          log,
          {
            versions: directVersionWriter(server, db, log, config.DEMO_MODE ? limits : undefined),
            notices: directBoardNotifier(server),
            reader: directBoardReader(server, db),
          },
        );
        closers.unshift(() => boardWorker.close());
      } else log.warn('REDIS_URL is not set: clips from a separate web role cannot reach boards');
      // First of all: open boards are stored (or kept on disk) and sockets close before anything
      // that may wait on Valkey. With the web role the HTTP server carries the WebSockets: both
      // close together (below).
      closers.unshift(() => server.destroy());
      await server.listen(config.COLLAB_PORT);
      log.info({ port: config.COLLAB_PORT }, 'collab listening');
    }
  }

  if (command === 'web' || command === 'all') {
    let pingQueue: (() => Promise<boolean>) | undefined;
    let jobs: Jobs;
    let queueHandles: ReturnType<typeof createQueues> | undefined;
    if (config.REDIS_URL) {
      const queues = createQueues(config.REDIS_URL, { log });
      queueHandles = queues;
      jobs = queues.jobs;
      closers.unshift(() => queues.close());
      pingQueue = async () => {
        try {
          // The monitor connection gives up after a timeout; the queue one would wait.
          return (await monitorConnection?.ping()) === 'PONG';
        } catch {
          return false;
        }
      };
    } else {
      log.warn('REDIS_URL is not set: processing uploads inside the web process');
      jobs = inlineJobs(media, log, transfers, monitor);
      // Without a worker, ended access is swept here (decision 0041).
      const stopSweep = startInlineExpirySweep(db, log);
      closers.unshift(async () => stopSweep());
    }
    // Left behind by a clip that was being received when the server stopped.
    const swept = await sweepClipTemp(tmpDir);
    if (swept > 0) log.info({ swept }, 'removed stale clip folders');
    let boards: BoardWriter | undefined;
    let boardReader: BoardReader | undefined;
    let versions: VersionWriter | undefined;
    let notices: BoardNotifier | undefined;
    if (collab) {
      boards = directBoardWriter(collab, log);
      boardReader = directBoardReader(collab, db);
      versions = directVersionWriter(collab, db, log, config.DEMO_MODE ? limits : undefined);
      notices = directBoardNotifier(collab);
    } else if (config.REDIS_URL) {
      const queued = queuedBoardWriter(config.REDIS_URL, { log });
      boards = queued.writer;
      boardReader = queued.reader;
      versions = queued.versions;
      closers.unshift(() => queued.close());
      const queuedNotices = queuedBoardNotifier(config.REDIS_URL, log);
      notices = queuedNotices.notifier;
      closers.unshift(() => queuedNotices.close());
    }
    // Live playback of video rungs runs where requests arrive (decision 0128).
    let live: LiveContext | undefined;
    if (config.VIDEO_PROXIES) {
      const { ffmpeg } = await mediaTools();
      const liveEncoder =
        encoder ??
        (ffmpeg
          ? (
              await detectVideoEncoder(ffmpeg, {
                mode: config.VIDEO_PROXY_HWACCEL,
                vaapiDevice: config.VIDEO_PROXY_VAAPI_DEVICE,
              }).catch(() => null)
            )?.encoder
          : undefined);
      // Live playback needs a hardware encoder (decision 0128): never libx264.
      const hardware = liveEncoder && liveEncoder.backend !== 'software' ? liveEncoder : undefined;
      if (hardware) {
        const sessions = new LiveSessions({
          storage,
          tmpDir,
          encoder: hardware,
          proxies: media.proxies,
          log,
        });
        await sessions.start();
        closers.unshift(() => sessions.close());
        live = {
          sessions,
          encoder: hardware,
          proxies: media.proxies,
          settings: cachedVideoSettings(db, config),
        };
      } else log.info('live video playback is off here: it needs GPU hardware encoding');
    }
    const webDist = config.WEB_DIST ?? join(here, '..', 'web');
    const app = await createApp({
      ...(live ? { live } : {}),
      config: { ...config, WEB_DIST: webDist },
      db,
      auth,
      log,
      storage,
      jobs,
      mailer,
      pingQueue,
      boards,
      boardReader,
      versions,
      notices,
      tmpDir,
      monitor: {
        store: monitor,
        latency,
        queues: queueHandles?.queues,
        redis: monitorConnection,
      },
    });
    if (config.DEMO_MODE) {
      // The only automatic deletion of Inkadra: sandboxes past their hour, now and every minute.
      const stopDemo = startSandboxSweep({ db, jobs, config, storage, log });
      closers.unshift(async () => stopDemo());
      // Production refuses to start without them (loadConfig); development and tests say so.
      if (!config.TURNSTILE_SECRET)
        log.error(
          'DEMO_MODE without TURNSTILE_SITE_KEY and TURNSTILE_SECRET: anyone, bots included, can ' +
            'open sandboxes up to DEMO_MAX_SANDBOXES. Set both before the demo is public.',
        );
    }
    const health = setInterval(
      () =>
        void checkHealth({
          db,
          store: monitor,
          mailer,
          log,
          config,
          instanceName: config.INSTANCE_NAME,
          publicUrl: config.PUBLIC_URL,
        }).catch((err) => log.warn({ err }, 'server health check failed')),
      60_000,
    );
    health.unref();
    closers.unshift(async () => clearInterval(health));
    if (collab) {
      attachCollab(app.server, collab);
    }
    // New connections stop at once, while open boards are stored: `app.close()` waits for the
    // collab WebSockets too, which only `destroy()` ends (#796).
    const ownCollab = collab;
    closers.unshift(() => Promise.all([app.close(), ownCollab?.destroy()]));
    await app.listen({ host: config.HOST, port: config.PORT });
  }

  // Last of all, once boards are stored: the next process may start.
  const heldLeases = leaseRedis;
  if (heldLeases)
    closers.push(async () => {
      await Promise.all(leases.map((l) => l.release()));
      heldLeases.disconnect();
    });

  const sampler = startSampler({
    role: command as 'web' | 'collab' | 'worker' | 'all',
    store: monitor,
    log,
    latency,
    ...(collab
      ? { presence: collab.presence, stores: collab.stores, boardBytes: collab.boardBytes }
      : {}),
  });
  closers.unshift(async () => sampler.stop());
  if (command === 'worker') {
    // Read by the container health check (scripts/healthcheck.mjs, #816): a worker whose event
    // loop hangs stops writing it, though its process is still alive. Never on the shared /data.
    const beat = () => void writeFile(WORKER_HEARTBEAT, String(Date.now())).catch(() => {});
    beat();
    const heartbeat = setInterval(beat, 10_000);
    heartbeat.unref();
    closers.unshift(async () => clearInterval(heartbeat));
  }

  // `on`, not `once`: a second signal while boards are stored must not kill the process.
  process.on('SIGTERM', () => stop.request('SIGTERM'));
  process.on('SIGINT', () => stop.request('SIGINT'));
  releaseOnFailedStart = undefined;
  stop.ready();
}

/** What a backup needs from the configuration (#899). */
function backupDeps(config: Config, remote = backupRemote(config)) {
  return {
    backupDir: backupDirOf(config),
    remote,
    migrationsFolder,
    databaseUrl: config.DATABASE_URL,
  };
}

function transferDeps(config: Config) {
  return {
    dataDir: config.DATA_DIR,
    uploadMaxSize: config.UPLOAD_MAX_SIZE,
    importMaxSize: config.IMPORT_MAX_SIZE,
    storageEnv: {
      STORAGE_LIMIT: config.STORAGE_LIMIT,
      STORAGE_LIMIT_PER_USER: config.STORAGE_LIMIT_PER_USER,
    },
    migrationsFolder,
    backupDir: backupDirOf(config),
    backupRemote: backupRemote(config),
    databaseUrl: config.DATABASE_URL,
  };
}

async function backupCommand(config: Config, log: Logger, args: string[]) {
  const [action, file] = args;
  const dir = backupDirOf(config);
  const remote = backupRemote(config);
  if (action === 'list' && args.length === 1) {
    // The archives on this server and in the backup bucket (#899), oldest first.
    const local = (await readdir(dir).catch(() => [] as string[])).filter((n) =>
      /^inkadra-backup-.*\.zip$/.test(n),
    );
    for (const name of local.sort())
      process.stdout.write(`${join(dir, name)}\t${(await stat(join(dir, name))).size}\n`);
    if (remote?.storage.list)
      for (const o of (await remote.storage.list(remote.prefix)).sort((a, b) =>
        a.key.localeCompare(b.key),
      ))
        if (/\.zip(\.age)?$/.test(o.key))
          process.stdout.write(`${remote.label}${o.key.slice(remote.prefix.length)}\t${o.size}\n`);
    return;
  }
  if (action === 'restore' && file && args.length === 2) {
    const tmpDir = join(config.DATA_DIR, 'tmp');
    await mkdir(tmpDir, { recursive: true });
    const archive = await archiveToRestore(file, dir, remote, log, config.BACKUP_AGE_IDENTITY_FILE);
    const report = await restoreBackup({
      file: archive.path,
      databaseUrl: config.DATABASE_URL,
      migrationsFolder,
      storage: createStorage(config),
      tmpDir,
      log,
      // Hashing what storage already has costs a read: cheap on a local disk only.
      hashExisting: config.STORAGE_DRIVER === 'local',
    });
    log.info(report, 'backup restored');
    // Boards a shutdown kept on disk belong to the database just replaced: set aside, not
    // replayed into the restored one (moved, never deleted).
    const unsaved = unsavedBoardsDir(config.DATA_DIR);
    const aside = `${unsaved}-before-restore-${Date.now()}`;
    await rename(unsaved, aside).then(
      () => log.warn({ dir: aside }, 'boards kept on disk before the restore set aside'),
      (err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') throw err;
      },
    );
    await reportFiles(report.files, archive, file, log);
    return;
  }
  if (action === 'restore-files' && file && args.length === 2) {
    const archive = await archiveToRestore(file, dir, remote, log, config.BACKUP_AGE_IDENTITY_FILE);
    const files = await restoreBackupFiles({
      file: archive.path,
      storage: createStorage(config),
      log,
      hashExisting: config.STORAGE_DRIVER === 'local',
    });
    log.info(files, 'files of the backup restored');
    await reportFiles(files, archive, file, log);
    return;
  }
  if (action === 'create' && args.length === 1) {
    await checkBackupDir(dir);
    const { db, sql } = createDatabase(config.DATABASE_URL, 2);
    try {
      await requireCurrentSchema(sql, migrationsFolder);
      const row = await startBackup(db, 'manual', null);
      if (!row) throw new Error('A backup is already running.');
      const done = await runBackup(
        { db, storage: createStorage(config), log, ...backupDeps(config, remote) },
        row.id,
      );
      if (done?.status !== 'ready') throw new Error('The backup failed, see the log above.');
      log.info({ file: join(dir, done.fileName ?? '') }, 'backup written');
    } finally {
      await sql.end({ timeout: 5 });
    }
    return;
  }
  throw new Error(
    'Usage: inkadra backup create | inkadra backup list | inkadra backup restore <file or name> | inkadra backup restore-files <file or name>',
  );
}

/**
 * Says what a restore left out (#899). Files that could not be written make the command exit
 * with 1 and keep a downloaded archive for `backup restore-files`; otherwise the download, a
 * copy of what the bucket keeps, is removed.
 */
async function reportFiles(
  files: {
    failed: number;
    failedExamples: string[];
    missing: number;
    unverified: number;
    examples: string[];
  },
  archive: { path: string; downloaded: boolean },
  name: string,
  log: Logger,
) {
  if (files.missing > 0)
    log.warn(
      { missing: files.missing, examples: files.examples },
      'some files listed by the backup are not in storage: restore the data volume or bucket too',
    );
  if (files.unverified > 0)
    log.warn(
      { unverified: files.unverified },
      'storage did not answer for some listed files: they were not checked',
    );
  if (files.failed > 0) {
    log.error(
      { failed: files.failed, examples: files.failedExamples, archive: archive.path },
      `some files of the backup were not restored: run "backup restore-files ${name}" again`,
    );
    process.exitCode = 1;
    return;
  }
  if (archive.downloaded) {
    await rm(archive.path, { force: true });
    log.info({ file: archive.path }, 'downloaded backup removed: the bucket keeps it');
  }
}

main().catch((err) => {
  // pino's `err` serializer keeps the stack and the `cause` chain (a failed migration's real
  // PostgreSQL error is the cause of drizzle's "Failed query"). The configured logger may not
  // exist yet (a config error), so this one is standalone.
  const log = pino({ base: { service: process.argv[2] ?? 'all' } });
  log.fatal({ err }, 'inkadra failed to start');
  void settledWithin(releaseOnFailedStart?.() ?? Promise.resolve(), 3000).then(() =>
    process.exit(1),
  );
});
