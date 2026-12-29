import type { BoardNotice } from '@inkadra/doc-schema';
import type { BackupSettings, BoardColumn, ServerQueueId } from '@inkadra/shared';
import { type Job, Queue, QueueEvents, UnrecoverableError, Worker } from 'bullmq';
import { and, eq, inArray, lt } from 'drizzle-orm';
import IORedis from 'ioredis';
import type { Logger } from 'pino';
import { sweepAccessExpiry } from './access-expiry.ts';
import { purgeAudit } from './audit.ts';
import {
  type BackupDeps,
  type BackupRemote,
  backupCron,
  readBackupSettings,
  reapStaleBackups,
  runBackup,
  STARTUP_STALE_MS,
  serverTimeZone,
  startBackup,
  sweepPartialBackups,
} from './backup.ts';
import type { BoardReader, StoredElement } from './board-content.ts';
import { type BoardNotifier, NOTICE_TTL_MS, noticeAssetBoards } from './board-notices.ts';
import {
  type AddCard,
  type AddCardResult,
  BoardEditNotStarted,
  type BoardWriter,
  CardOutcomeUnknown,
} from './board-writer.ts';
import { pruneWriters } from './board-writers.ts';
import { VERSION } from './config.ts';
import type { Database } from './db/client.ts';
import { asset, clientAsset, creationRequest } from './db/schema.ts';
import {
  clearDeletions,
  recordDeletions,
  removeDeletedFiles,
  removeFiles,
  sweepDeletions,
} from './file-deletions.ts';
import type { Jobs } from './jobs.ts';
import { type LoadTestDeps, runLoadTestJob, sweepLoadTests } from './loadtest/runs.ts';
import { type Mailer, noMailer } from './mailer.ts';
import { officeConverterInstalled } from './media/office.ts';
import { type MediaDeps, markFailed, processAsset, proxySettings } from './media/process.ts';
import { markProxyFailed, runProxy } from './media/proxy.ts';
import { ProxyTimeout } from './media/video.ts';
import { jobProblem, recordProblem } from './monitor/problems.ts';
import type { MonitorStore } from './monitor/store.ts';
import { purgeNotifications, sendDigests, sendImmediateEmails } from './notifications.ts';
import { enqueueReleaseNews, sendReleaseNews } from './release-news.ts';
import { withRequestId } from './request-context.ts';
import {
  purgeExpiredInvitations,
  purgeExpiredSessions,
  purgeExpiredVerifications,
} from './retention.ts';
import { clearExpiredGuestNames } from './share-links.ts';
import { settledWithin } from './shutdown.ts';
import { lockUpload, type Storage, UPLOAD_EXPIRY_MS } from './storage.ts';
import { reconcileStorageTotals, type StorageEnv } from './storage-limits.ts';
import { purgeRevokedTokens } from './tokens.ts';
import { runTransfer, sweepTransfers } from './transfers/service.ts';
import { checkForUpdates, RETRY_MS } from './updates.ts';
import {
  applyVersionRetention,
  type RestoreVersion,
  type RestoreVersionResult,
  type SaveVersion,
  type SaveVersionResult,
  type VersionWriter,
} from './versions.ts';
import { stepBackfill } from './video-backfill.ts';
import { runBenchmark } from './video-settings.ts';

/**
 * Background job queues. Producers live in the web process, consumers in `inkadra worker`.
 * Job names and payloads are part of the contract between those two processes.
 */
export const QUEUES = {
  /** Thumbnails, WebP, EXIF, palette, video posters (wave 1). */
  media: 'media',
  /**
   * Playable MP4 copies of videos browsers cannot play (decision 0048): long and CPU heavy,
   * so apart from the thumbnails and one at a time by default (VIDEO_PROXY_CONCURRENCY).
   */
  proxies: 'media-proxies',
  /**
   * Office documents where `OFFICE_PREVIEWS=true` (decision 0065): read only by workers that
   * have LibreOffice, so an `all` container beside an `-office` worker never takes them.
   */
  office: 'office',
  /** Outgoing email (wave 2). */
  email: 'email',
  /** Housekeeping: trash purge, upload cleanup, backups (wave 3). */
  maintenance: 'maintenance',
  /**
   * Cards the web role adds to board documents, named versions and restores, applied by
   * `inkadra collab` (split mode).
   */
  collab: 'collab',
  /** Project exports and imports, one at a time (decision 0037). */
  transfers: 'transfers',
  /** Load tests of Settings → Server, one at a time (#908). */
  loadtest: 'loadtest',
} as const;

export type JobPayloads = {
  'maintenance:ping': { at: number };
  'maintenance:delete-files': { keys: string[] };
  'maintenance:purge-uploads': Record<string, never>;
  'maintenance:anonymise-guests': Record<string, never>;
  'media:process': { assetId: string };
  /** `regenerate`: a regeneration from Settings → Video, made again over older copies. */
  'media-proxies:make': { assetId: string; regenerate?: boolean };
  /** The next block of a regeneration of video copies (decision 0128). */
  'maintenance:video-backfill': Record<string, never>;
  /** Detection of the encoder and live benchmark asked from Settings → Video. */
  'maintenance:video-benchmark': Record<string, never>;
  'office:convert': { assetId: string };
  'collab:read-element': { boardId: string; elementId: string; expiresAt: number };
  'collab:read-columns': { boardId: string; expiresAt: number };
  'collab:add-card': AddCard & { expiresAt: number };
  'collab:save-version': SaveVersion & { expiresAt: number };
  'collab:restore-version': RestoreVersion & { expiresAt: number };
  'maintenance:version-retention': Record<string, never>;
  /** A stateless message for the open clients of a board (comments, reviews). */
  'collab:notice': { boardId: string; notice: BoardNotice; sentAt: number };
  'collab:recheck-access': { sentAt: number };
  'maintenance:purge-notifications': Record<string, never>;
  /** Warns about and removes ended memberships and grants (decision 0041), every minute. */
  'maintenance:access-expiry': Record<string, never>;
  /** A backup started from the settings; the nightly one carries no id. */
  'maintenance:backup': { backupId?: string };
  'maintenance:transfer-sweep': Record<string, never>;
  'transfers:run': { transferId: string };
  'loadtest:run': { runId: string };
  /** Grouped `immediate` notification emails, every minute. */
  'email:notifications': Record<string, never>;
  /** `daily` digests, checked every hour. */
  'email:digest': Record<string, never>;
  'email:release-news': { version: string };
};

const ATTEMPTS = { attempts: 3, backoff: { type: 'exponential', delay: 10_000 } } as const;
const KEEP = { removeOnComplete: { age: 3600, count: 1000 }, removeOnFail: { age: 7 * 86400 } };
/** Whether an earlier attempt of `job` may have run: a retry, or a job taken back after a stall. */
export const retried = (job: Pick<Job, 'attemptsStarted' | 'attemptsMade' | 'stalledCounter'>) =>
  job.attemptsStarted > 1 || job.attemptsMade > 0 || job.stalledCounter > 0;

export function createRedis(url: string) {
  return new IORedis(url, { maxRetriesPerRequest: null, lazyConnect: true });
}

/**
 * BullMQ re-emits every connection error of its Redis client, and prints the raw error when
 * nothing listens. While Valkey is down that is a stack trace per queue per attempt: log one
 * line a minute instead, with the code only (the driver error may carry the connection string).
 */
export function queueErrors(log: Pick<Logger, 'warn'>) {
  let last = Number.NEGATIVE_INFINITY;
  return (queue: string) => (err: Error & { code?: string }) => {
    if (Date.now() - last < 60_000) return;
    last = Date.now();
    log.warn({ queue, code: err.code }, 'queue connection error');
  };
}

/**
 * Removes a finished or failed job with `jobId` before adding another with the same id: BullMQ
 * keeps those around for a while and treats an add with a taken id as a no-op, while a waiting,
 * active or delayed job stays deduplicated.
 */
async function clearFinishedJob(queue: Queue, jobId: string) {
  const old = await queue.getJob(jobId);
  if (old && ['completed', 'failed'].includes(await old.getState())) await old.remove();
}

/** Whether the job is waiting or running, a retry to come included. */
async function isQueued(queue: Queue, jobId: string) {
  const state = await (await queue.getJob(jobId))?.getState();
  return ['waiting', 'active', 'delayed', 'prioritized', 'waiting-children'].includes(state ?? '');
}

/**
 * True once BullMQ will not run the job again: its attempts are used up, or it ended before
 * them (a timeout, or a file that crashed the worker twice).
 */
export function gaveUp(job: Job | undefined, err: Error): job is Job {
  return (
    job !== undefined &&
    (job.attemptsMade >= (job.opts.attempts ?? 1) || err instanceof UnrecoverableError)
  );
}

export function createQueues(
  url: string,
  opts: { prefix?: string; log?: Pick<Logger, 'warn'> } = {},
) {
  const connection = createRedis(url);
  const media = new Queue(QUEUES.media, { connection, prefix: opts.prefix });
  const maintenance = new Queue(QUEUES.maintenance, { connection, prefix: opts.prefix });
  const transfers = new Queue(QUEUES.transfers, { connection, prefix: opts.prefix });
  const proxies = new Queue(QUEUES.proxies, { connection, prefix: opts.prefix });
  const office = new Queue(QUEUES.office, { connection, prefix: opts.prefix });
  const email = new Queue(QUEUES.email, { connection, prefix: opts.prefix });
  const loadtest = new Queue(QUEUES.loadtest, { connection, prefix: opts.prefix });
  if (opts.log) {
    const onError = queueErrors(opts.log);
    for (const [name, q] of Object.entries({
      media,
      maintenance,
      transfers,
      proxies,
      office,
      email,
      loadtest,
    }))
      q.on('error', onError(name));
  }
  const jobs: Jobs = {
    async processAsset(assetId) {
      const jobId = `process-${assetId}`;
      await clearFinishedJob(media, jobId);
      await media.add('process', withRequestId({ assetId }), {
        jobId,
        ...ATTEMPTS,
        ...KEEP,
      });
    },
    async processQueued(assetId) {
      // In this order: the first job of an Office document ends once it has queued the second.
      return (await isQueued(media, `process-${assetId}`)) || isQueued(office, `office-${assetId}`);
    },
    async makeProxy(assetId, opts) {
      const jobId = `proxy-${assetId}`;
      await clearFinishedJob(proxies, jobId);
      // Two tries: a copy that fails twice is a source ffmpeg cannot read, not bad luck.
      await proxies.add(
        'make',
        withRequestId({ assetId, ...(opts?.regenerate ? { regenerate: true } : {}) }),
        {
          jobId,
          attempts: 2,
          backoff: { type: 'fixed', delay: 60_000 },
          // A regeneration waits behind every upload (jobs without a priority go first).
          ...(opts?.regenerate ? { priority: 10 } : {}),
          ...KEEP,
        },
      );
    },
    async runVideoBenchmark() {
      await maintenance.add('video-benchmark', withRequestId({}), {
        jobId: `video-benchmark-${Date.now()}`,
        ...KEEP,
      });
    },
    async runVideoBackfill(delayMs = 0) {
      await maintenance.add('video-backfill', withRequestId({}), {
        jobId: `video-backfill-${Date.now()}`,
        delay: delayMs,
        ...KEEP,
      });
    },
    async regenerationsWaiting() {
      return proxies.getPrioritizedCount();
    },
    async cancelRegenerations() {
      for (const job of await proxies.getJobs(['prioritized'], 0, 10_000))
        if ((job.data as { regenerate?: boolean }).regenerate) await job.remove().catch(() => {});
    },
    async proxyQueued(assetId) {
      return isQueued(proxies, `proxy-${assetId}`);
    },
    async convertOffice(assetId) {
      const jobId = `office-${assetId}`;
      await clearFinishedJob(office, jobId);
      await office.add('convert', withRequestId({ assetId }), { jobId, ...ATTEMPTS, ...KEEP });
    },
    async deleteFiles(keys) {
      for (let i = 0; i < keys.length; i += 500)
        await maintenance.add('delete-files', withRequestId({ keys: keys.slice(i, i + 500) }), {
          ...ATTEMPTS,
          ...KEEP,
        });
    },
    async runTransfer(transferId) {
      // Not retried: a failure is written to the row and the person starts again.
      await transfers.add('run', withRequestId({ transferId }), {
        jobId: `transfer-${transferId}`,
        ...KEEP,
      });
    },
    async runBackup(backupId) {
      await maintenance.add('backup', withRequestId({ backupId }), {
        jobId: `backup-${backupId}`,
        ...KEEP,
      });
    },
    async scheduleBackups(settings) {
      await scheduleBackups(maintenance, settings);
    },
    async runLoadTest(runId, delayMs) {
      // Not retried: the row says how it ended, and a second delivery finds it claimed.
      await loadtest.add('run', withRequestId({ runId }), {
        jobId: `loadtest-${runId}`,
        delay: Math.max(0, delayMs),
        ...KEEP,
      });
    },
    async cancelLoadTest(runId) {
      await (await loadtest.getJob(`loadtest-${runId}`))?.remove();
    },
  };
  return {
    connection,
    jobs,
    /** For the Server page (#514): counts, the progress of copies, retries. */
    queues: { media, maintenance, transfers, proxies, office, email } satisfies Record<
      ServerQueueId,
      Queue
    >,
    async close() {
      await Promise.all([
        media.close(),
        maintenance.close(),
        transfers.close(),
        proxies.close(),
        office.close(),
        email.close(),
        loadtest.close(),
      ]);
      connection.disconnect();
    },
  };
}

/**
 * Removes uploads that never finished and re-queues finished ones that were never processed
 * (for example when Redis was down at the time).
 *
 * This is not a cleanup of unused files: a finished upload is kept whether or not a card
 * shows it. Anything that ever removes files no card uses must also look inside board
 * versions (`board_version`), because restoring a version brings its cards and their files
 * back (decision 0013), and count `meta.animaticAudio` as a reference: the storyboard keeps
 * its sound track although no screen plays it (decision 0047).
 */
export async function purgeUploads(
  db: Database,
  storage: Storage,
  jobs: Jobs,
  log?: Pick<Logger, 'error'>,
) {
  await db.delete(creationRequest).where(lt(creationRequest.expiresAt, new Date()));
  await purgeRevokedTokens(db);
  const cutoff = new Date(Date.now() - UPLOAD_EXPIRY_MS);
  const stale = await db
    .select({ id: asset.id, key: asset.storageKey })
    .from(asset)
    .where(and(eq(asset.status, 'pending'), lt(asset.createdAt, cutoff)));
  let removed = 0;
  let requeued = 0;
  let failed = 0;
  for (const { id, key } of stale) {
    try {
      // Check stored size outside any DB transaction so S3 latency never holds locks or pool slots.
      const storedSize = await storage.size(key);
      // Under the lock a creation with clientAssetId takes too, and checked again: the row may
      // have been refreshed or replaced by a newer upload with the same id by now (decision 0097).
      const outcome = await db.transaction(async (tx) => {
        await lockUpload(tx, id);
        const [row] = await tx
          .select({ key: asset.storageKey, size: asset.size })
          .from(asset)
          .where(and(eq(asset.id, id), eq(asset.status, 'pending'), lt(asset.createdAt, cutoff)));
        if (!row) return { status: 'skipped' as const };
        if (storedSize === row.size) return { status: 'complete' as const };
        await tx.delete(asset).where(eq(asset.id, id));
        // Never finished: the same clientAssetId may start it again.
        await tx.delete(clientAsset).where(eq(clientAsset.id, id));
        await recordDeletions(tx, [row.key]);
        return { status: 'removed' as const, key: row.key };
      });
      if (outcome.status === 'complete') {
        await jobs.processAsset(id);
        requeued += 1;
      }
      if (outcome.status === 'removed') {
        removed += 1;
        // Remove stored bytes outside the transaction; if a retry already recreated the asset
        // with the same id, keep the new upload's file and clear the deletion record.
        try {
          const [recreated] = await db.select({ id: asset.id }).from(asset).where(eq(asset.id, id));
          if (!recreated) await removeFiles(db, storage, [outcome.key]);
          else await clearDeletions(db, [outcome.key]);
        } catch (err) {
          log?.error({ err, assetId: id }, 'upload purge file removal left to deletion sweep');
        }
      }
    } catch (err) {
      failed += 1;
      log?.error({ err, assetId: id }, 'upload purge failed for asset, continuing');
    }
  }
  return failed > 0 ? { removed, requeued, failed } : { removed, requeued };
}

/** A copy shown as queued or processing this long without a job is queued again. */
export const STUCK_PROXY_MS = 15 * 60_000;

/**
 * Queues again the copies of videos shown as `queued` or `processing` for over fifteen minutes
 * with no job waiting or running: Redis lost the queue, or a job stalled past BullMQ's limit
 * and failed without its asset. Without this the card would wait for ever (decision 0128).
 */
export async function requeueStuckProxies(db: Database, jobs: Jobs) {
  if (!jobs.makeProxy || !jobs.proxyQueued) return 0;
  const rows = await db
    .select({ id: asset.id })
    .from(asset)
    .where(
      and(
        inArray(asset.proxyStatus, ['queued', 'processing']),
        lt(asset.createdAt, new Date(Date.now() - STUCK_PROXY_MS)),
      ),
    )
    .limit(200);
  let requeued = 0;
  for (const { id } of rows) {
    if (await jobs.proxyQueued(id)) continue;
    await jobs.makeProxy(id);
    requeued += 1;
  }
  return requeued;
}

/** How often a worker registers the recurring jobs again (#798). */
const SCHEDULER_REFRESH_MS = 5 * 60 * 1000;

/** The nightly backup at the time of the settings, in the server's time zone. */
async function scheduleBackups(queue: Queue, settings: BackupSettings) {
  if (!settings.enabled) {
    await queue.removeJobScheduler('backup-nightly');
    return;
  }
  await queue.upsertJobScheduler(
    'backup-nightly',
    { pattern: backupCron(settings), tz: serverTimeZone() },
    { name: 'backup', data: {}, opts: KEEP },
  );
}

/** What exports, imports and backups need besides the media dependencies. */
export interface TransferWorkerDeps {
  dataDir: string;
  uploadMaxSize: number;
  importMaxSize: number;
  /** STORAGE_LIMIT and STORAGE_LIMIT_PER_USER, which imports respect (decision 0081). */
  storageEnv?: StorageEnv;
  migrationsFolder: string;
  /** BACKUP_DIR or `DATA_DIR/backups` (#899). */
  backupDir: string;
  /** Where archives are copied once verified (`backupRemote`), or null. */
  backupRemote: BackupRemote | null;
  /** Backups dump the database over a connection of their own. */
  databaseUrl: string;
}

/** Runs a backup job: the nightly one starts its own row, skipped while another runs. */
export async function backupJob(deps: BackupDeps, backupId?: string) {
  const row = backupId ? { id: backupId } : await startBackup(deps.db, 'scheduled', null);
  if (!row) return { skipped: 'running' as const };
  const done = await runBackup(deps, row.id);
  return { status: done?.status ?? 'gone' };
}

export async function startWorkers(
  url: string,
  log: Logger,
  deps: MediaDeps & {
    db: Database;
    storage: Storage;
    /** Exports, imports and backups; off without it. */
    transfers?: TransferWorkerDeps;
    /** Notification emails; off without it. */
    mailer?: Mailer;
    /** Playable copies of videos made at once (VIDEO_PROXY_CONCURRENCY). */
    proxyConcurrency?: number;
    publicUrl?: string;
    instanceName?: string;
    /** Where failures go for the Server page (#514), as `role`. */
    monitor?: { store: MonitorStore; role: 'worker' | 'all' };
    /** WORKER_QUEUES=office: reads the office queue and nothing else, no recurring jobs. */
    officeOnly?: boolean;
    /** Open boards told when a regeneration remakes the copies of their files (#787). */
    notices?: BoardNotifier;
    /** Where load tests reach the instance (#908); off without it or without `monitor`. */
    loadTest?: LoadTestDeps['target'];
  },
  opts: { prefix?: string } = {},
) {
  const connection = createRedis(url);
  const queues = createQueues(url, { ...opts, log });
  const onError = queueErrors(log);
  const monitor = deps.monitor;
  const watch = (w: Worker) => {
    w.on('error', onError(w.name));
    w.on('failed', (job, err) => {
      const requestId = (job?.data as { requestId?: string } | undefined)?.requestId;
      log.error({ queue: w.name, job: job?.id, requestId, err }, 'job failed');
      // Only once it gave up: a retry that works is not a problem.
      if (monitor && gaveUp(job, err))
        recordProblem(monitor.store, jobProblem(monitor.role, w.name, job, err), log);
    });
  };

  // Office documents (decision 0065): with OFFICE_PREVIEWS=true they go to the `office` queue,
  // which only a worker with LibreOffice reads; without it they are read here, grids only.
  const officePreviews = process.env.OFFICE_PREVIEWS === 'true';
  const converter = officePreviews && (await officeConverterInstalled());
  if (deps.officeOnly && !converter)
    log.error('WORKER_QUEUES=office needs OFFICE_PREVIEWS=true and the -office image: idle');
  else if (officePreviews && !converter)
    log.info('OFFICE_PREVIEWS is on without LibreOffice here: an -office worker converts them');
  const enqueueProxy = (id: string) => queues.jobs.makeProxy?.(id) ?? Promise.resolve();
  const enqueueOffice = officePreviews
    ? (id: string) => queues.jobs.convertOffice?.(id) ?? Promise.resolve()
    : undefined;
  // Else the asset stays "processing" and the hourly sweep queues a file that crashes the
  // worker again and again.
  const markAssetFailed = (job: Job | undefined, err: Error) => {
    if (gaveUp(job, err))
      void markFailed(deps.db, (job.data as JobPayloads['media:process']).assetId).catch((e) =>
        log.error({ err: e }, 'could not mark asset failed'),
      );
  };

  // A conversion holds up to 4 GiB: one at a time.
  const office = converter
    ? new Worker(
        QUEUES.office,
        async (job) => {
          if (job.name !== 'convert') throw new Error(`Unknown job ${job.name}`);
          const { assetId } = job.data as JobPayloads['office:convert'];
          return processAsset({ ...deps, log, enqueueProxy }, assetId, undefined, retried(job));
        },
        { connection, concurrency: 1, prefix: opts.prefix, lockDuration: 5 * 60 * 1000 },
      )
    : undefined;
  office?.on('failed', markAssetFailed);

  if (deps.officeOnly) {
    if (office) watch(office);
    return {
      async close() {
        await Promise.all([office?.close(), queues.close()]);
        connection.disconnect();
      },
    };
  }

  const backupDeps: BackupDeps | undefined = deps.transfers && {
    db: deps.db,
    storage: deps.storage,
    backupDir: deps.transfers.backupDir,
    migrationsFolder: deps.transfers.migrationsFolder,
    remote: deps.transfers.backupRemote,
    databaseUrl: deps.transfers.databaseUrl,
    log,
  };

  // Stops a running load test when the worker closes, so it cleans up before the process goes.
  const shutdown = new AbortController();
  const loadTestDeps: LoadTestDeps | undefined =
    deps.loadTest && deps.monitor
      ? {
          db: deps.db,
          store: deps.monitor.store,
          log,
          removeFiles: (keys) =>
            removeFilesLater({ db: deps.db, jobs: queues.jobs, storage: deps.storage }, keys, log),
          target: deps.loadTest,
          shutdown: shutdown.signal,
        }
      : undefined;

  const maintenance = new Worker(
    QUEUES.maintenance,
    async (job) => {
      if (job.name === 'ping') return { pong: Date.now() };
      if (job.name === 'delete-files') {
        const { keys } = job.data as JobPayloads['maintenance:delete-files'];
        return { removed: await removeDeletedFiles(deps.db, deps.storage, keys) };
      }
      if (job.name === 'video-benchmark') {
        const measure = deps.benchmark;
        await runBenchmark(deps.db, async () => measure?.());
        return { measured: Boolean(measure) };
      }
      if (job.name === 'video-backfill') {
        const again = await stepBackfill(deps.db, queues.jobs, await proxySettings(deps));
        if (again) await queues.jobs.runVideoBackfill?.(60_000);
        return { again };
      }
      if (job.name === 'purge-uploads') {
        const errors: unknown[] = [];
        const step = async <T>(name: string, work: () => Promise<T>, fallback: T): Promise<T> => {
          try {
            return await work();
          } catch (err) {
            log.error({ err, step: name }, 'hourly maintenance step failed');
            errors.push(err);
            return fallback;
          }
        };
        const uploads = await step(
          'purge-uploads',
          () => purgeUploads(deps.db, deps.storage, queues.jobs, log),
          { removed: 0, requeued: 0 },
        );
        const proxies = await step(
          'requeue-stuck-proxies',
          () => requeueStuckProxies(deps.db, queues.jobs),
          0,
        );
        const deletions = await step(
          'sweep-deletions',
          () => sweepDeletions(deps.db, deps.storage, log),
          0,
        );
        if (errors.length === 1) throw errors[0];
        if (errors.length > 1) throw new AggregateError(errors, 'hourly maintenance failed');
        return { ...uploads, proxies, deletions };
      }
      if (job.name === 'version-retention') {
        const versions = await applyVersionRetention(deps.db);
        return { ...versions, writers: (await pruneWriters(deps.db)).removed };
      }
      if (job.name === 'purge-notifications') {
        const errors: unknown[] = [];
        const failed: string[] = [];
        const step = async <T>(name: string, work: () => Promise<T>, fallback: T): Promise<T> => {
          try {
            return await work();
          } catch (err) {
            log.error({ err, step: name }, 'daily maintenance step failed');
            errors.push(err);
            failed.push(name);
            return fallback;
          }
        };
        const notifications = await step('purge-notifications', () => purgeNotifications(deps.db), {
          removed: 0,
        });
        const audit = await step('purge-audit', () => purgeAudit(deps.db), { removed: 0 });
        const verifications = await step(
          'purge-verifications',
          () => purgeExpiredVerifications(deps.db),
          { removed: 0 },
        );
        const sessions = await step('purge-sessions', () => purgeExpiredSessions(deps.db), {
          removed: 0,
        });
        const invitations = await step(
          'purge-invitations',
          () => purgeExpiredInvitations(deps.db),
          { removed: 0 },
        );
        const storageTotals = await step(
          'reconcile-storage-totals',
          () => reconcileStorageTotals(deps.db),
          { corrected: 0 },
        );
        if (errors.length === 1) throw errors[0];
        if (errors.length > 1)
          throw new AggregateError(errors, `daily maintenance failed: ${failed.join(', ')}`);
        return {
          ...notifications,
          audit: audit.removed,
          verifications: verifications.removed,
          sessions: sessions.removed,
          invitations: invitations.removed,
          storageTotals,
        };
      }
      if (job.name === 'access-expiry')
        return sweepAccessExpiry(deps.db, undefined, log, () => deps.notices?.recheckAccess());
      // Asks GitHub only when the stored answer is 6 hours old, or 15 minutes after a failure.
      if (job.name === 'update-check') return checkForUpdates(deps.db);
      if (job.name === 'anonymise-guests') return clearExpiredGuestNames(deps.db);
      if (job.name === 'backup' && backupDeps)
        return backupJob(backupDeps, (job.data as JobPayloads['maintenance:backup']).backupId);
      if (job.name === 'loadtest-sweep' && loadTestDeps) return sweepLoadTests(loadTestDeps);
      if (job.name === 'transfer-sweep' && deps.transfers) {
        await reapStaleBackups(deps.db);
        await sweepPartialBackups(deps.transfers.backupDir);
        return sweepTransfers({
          db: deps.db,
          dataDir: deps.transfers.dataDir,
          jobs: queues.jobs,
        });
      }
      throw new Error(`Unknown job ${job.name}`);
    },
    // Backups and deletion sweeps can run for minutes: keep the lock alive past the 30 s default.
    { connection, concurrency: 2, prefix: opts.prefix, lockDuration: 5 * 60 * 1000 },
  );

  // Image work is CPU and memory heavy: two at a time keeps a small server responsive.
  const media = new Worker(
    QUEUES.media,
    async (job) => {
      if (job.name !== 'process') throw new Error(`Unknown job ${job.name}`);
      const { assetId } = job.data as JobPayloads['media:process'];
      return processAsset(
        { ...deps, log, enqueueProxy, enqueueOffice },
        assetId,
        undefined,
        retried(job),
      );
    },
    { connection, concurrency: 2, prefix: opts.prefix },
  );
  media.on('failed', markAssetFailed);

  // Playable copies of videos: a transcode can take as long as the video, so the lock is long
  // and progress goes to the job as well as to the asset row.
  const proxies = new Worker(
    QUEUES.proxies,
    async (job) => {
      if (job.name !== 'make') throw new Error(`Unknown job ${job.name}`);
      const { assetId, regenerate } = job.data as JobPayloads['media-proxies:make'];
      const notices = regenerate ? deps.notices : undefined;
      try {
        return await runProxy({ ...deps, log }, assetId, (percent) => job.updateProgress(percent), {
          regenerate: regenerate === true,
          // Its boards poll the file once told, until the copies are ready: no notice at the end.
          ...(notices && {
            onStart: () =>
              noticeAssetBoards(deps.db, notices, assetId).catch((err) =>
                log.warn({ err, assetId }, 'asset notice not sent'),
              ),
          }),
        });
      } catch (err) {
        // A copy that ran out of time would run out of time again.
        if (err instanceof ProxyTimeout) throw new UnrecoverableError(err.message);
        throw err;
      }
    },
    {
      connection,
      concurrency: deps.proxyConcurrency ?? 1,
      prefix: opts.prefix,
      lockDuration: 5 * 60 * 1000,
    },
  );
  proxies.on('failed', (job, err) => {
    if (gaveUp(job, err))
      void markProxyFailed(deps.db, (job.data as JobPayloads['media-proxies:make']).assetId).catch(
        (e) => log.error({ err: e }, 'could not mark the playable copy failed'),
      );
  });

  // Notification emails check access again when they are sent. One at a time, so a slow SMTP
  // server cannot have two runs pick the same person.
  const mailDeps = {
    db: deps.db,
    mailer: deps.mailer ?? noMailer,
    log,
    publicUrl: deps.publicUrl ?? '',
    instanceName: deps.instanceName ?? 'Inkadra',
  };
  const email = new Worker(
    QUEUES.email,
    async (job) => {
      if (job.name === 'notifications') return sendImmediateEmails(mailDeps);
      if (job.name === 'release-news')
        return sendReleaseNews(deps.db, mailDeps.mailer, job.data.version, mailDeps);
      if (job.name === 'digest') return sendDigests(mailDeps);
      throw new Error(`Unknown job ${job.name}`);
    },
    { connection, concurrency: 1, prefix: opts.prefix },
  );

  const scheduler = new Queue(QUEUES.maintenance, { connection, prefix: opts.prefix });
  scheduler.on('error', onError('scheduler'));
  const mailScheduler = new Queue(QUEUES.email, { connection, prefix: opts.prefix });
  mailScheduler.on('error', onError('mail-scheduler'));
  if (deps.mailer?.enabled)
    await enqueueReleaseNews(deps.db, VERSION, deps.mailer, async (version) => {
      const jobId = `release-news-${version}`;
      await clearFinishedJob(mailScheduler, jobId);
      await mailScheduler.add(
        'release-news',
        { version },
        {
          jobId,
          ...ATTEMPTS,
          ...KEEP,
          removeOnComplete: true,
        },
      );
    });
  const QUIET = { removeOnComplete: { age: 600, count: 100 }, removeOnFail: { age: 86400 } };
  // Schedulers live in Valkey only: registered again every few minutes, so a flushed, evicted or
  // replaced Valkey gets them back without a restart (#798). Upserting the same one is a no-op.
  const registerSchedulers = async () => {
    await scheduler.upsertJobScheduler(
      'purge-uploads',
      { every: 60 * 60 * 1000 },
      { name: 'purge-uploads', data: {}, opts: KEEP },
    );
    await scheduler.upsertJobScheduler(
      'version-retention',
      { every: 60 * 60 * 1000 },
      { name: 'version-retention', data: {}, opts: KEEP },
    );
    await scheduler.upsertJobScheduler(
      'purge-notifications',
      { every: 24 * 60 * 60 * 1000 },
      { name: 'purge-notifications', data: {}, opts: KEEP },
    );
    // Decision 0080: new releases on GitHub; the job does nothing while the check is off.
    await scheduler.upsertJobScheduler(
      'update-check',
      { every: RETRY_MS },
      { name: 'update-check', data: {}, opts: KEEP },
    );
    await scheduler.upsertJobScheduler(
      'access-expiry',
      { every: 60 * 1000 },
      {
        name: 'access-expiry',
        data: {},
        opts: { ...KEEP, removeOnComplete: { age: 600, count: 100 } },
      },
    );
    await mailScheduler.upsertJobScheduler(
      'notifications',
      { every: 60 * 1000 },
      { name: 'notifications', data: {}, opts: QUIET },
    );
    await mailScheduler.upsertJobScheduler(
      'digest',
      { every: 60 * 60 * 1000 },
      { name: 'digest', data: {}, opts: QUIET },
    );
    await scheduler.upsertJobScheduler(
      'anonymise-guests',
      { every: 60 * 60 * 1000 },
      { name: 'anonymise-guests', data: {}, opts: KEEP },
    );
    // Every 5 minutes: a restart quicker than a stale heartbeat is caught by the next one.
    if (loadTestDeps)
      await scheduler.upsertJobScheduler(
        'loadtest-sweep',
        { every: 5 * 60 * 1000 },
        { name: 'loadtest-sweep', data: {}, opts: KEEP },
      );
    if (deps.transfers) {
      await scheduler.upsertJobScheduler(
        'transfer-sweep',
        { every: 60 * 60 * 1000 },
        { name: 'transfer-sweep', data: {}, opts: KEEP },
      );
      await scheduleBackups(scheduler, await readBackupSettings(deps.db));
    }
  };
  await registerSchedulers();
  const reregister = setInterval(
    () =>
      void registerSchedulers().catch((err) => log.warn({ err }, 'job schedulers not registered')),
    SCHEDULER_REFRESH_MS,
  );
  reregister.unref();

  // Exports and imports read and write whole projects: one at a time.
  const transfers = new Worker(
    QUEUES.transfers,
    async (job) => {
      if (job.name !== 'run' || !deps.transfers) throw new Error(`Unknown job ${job.name}`);
      const { transferId } = job.data as JobPayloads['transfers:run'];
      await runTransfer(
        { ...deps.transfers, db: deps.db, storage: deps.storage, jobs: queues.jobs, log },
        transferId,
      );
    },
    // Big archives take long: keep the lock alive well past the default 30 seconds.
    { connection, concurrency: 1, prefix: opts.prefix, lockDuration: 5 * 60 * 1000 },
  );
  // One at a time, long: the lock outlives the 5-minute preset with room to spare.
  const loadtest = loadTestDeps
    ? new Worker(
        QUEUES.loadtest,
        async (job) => {
          if (job.name !== 'run') throw new Error(`Unknown job ${job.name}`);
          return runLoadTestJob(loadTestDeps, (job.data as JobPayloads['loadtest:run']).runId);
        },
        { connection, concurrency: 1, prefix: opts.prefix, lockDuration: 60 * 1000 },
      )
    : undefined;
  if (loadTestDeps) {
    // A run left by a process that stopped mid-test: marked, and its account and project go.
    await sweepLoadTests(loadTestDeps).catch((err) => log.error({ err }, 'load test sweep failed'));
  }
  if (deps.transfers) {
    // Backups run only in workers: one left running by a worker that died is over.
    const reaped = await reapStaleBackups(deps.db, STARTUP_STALE_MS);
    if (reaped) log.warn({ reaped }, 'backups left running by a stopped worker marked interrupted');
  }

  for (const w of [
    maintenance,
    media,
    proxies,
    email,
    transfers,
    ...(office ? [office] : []),
    ...(loadtest ? [loadtest] : []),
  ])
    watch(w);
  if (monitor) {
    const event = (kind: 'video_ready' | 'video_failed', job: Job) => {
      const ms = (job.finishedOn ?? Date.now()) - (job.processedOn ?? Date.now());
      monitor.store
        .event({ t: Date.now(), kind, ms })
        .catch((err) => log.warn({ err }, 'server event not saved'));
    };
    // A copy not needed (made already, not a video, turned off) is not one made.
    proxies.on('completed', (job, result) => {
      if (!(result && typeof result === 'object' && 'skipped' in result)) event('video_ready', job);
    });
    proxies.on('failed', (job, err) => {
      if (gaveUp(job, err)) event('video_failed', job);
    });
  }
  return {
    async close() {
      clearInterval(reregister);
      shutdown.abort();
      await Promise.all([
        loadtest?.close(),
        maintenance.close(),
        media.close(),
        proxies.close(),
        office?.close(),
        email.close(),
        transfers.close(),
        scheduler.close(),
        mailScheduler.close(),
        queues.close(),
      ]);
      connection.disconnect();
    },
  };
}

/** How long the web role waits for the collaboration server to apply a card. */
const ADD_CARD_TIMEOUT_MS = 10_000;
/**
 * Extra wait for a job that was already running at the deadline: it checked the deadline
 * before writing, so its answer comes within an in-memory edit.
 */
const ADD_CARD_GRACE_MS = 5_000;
/** Queued cards carry what the person wrote: keep failed ones only long enough to debug. */
const ADD_CARD_KEEP = { removeOnComplete: { age: 3600 }, removeOnFail: { age: 3600 } };
/** How long the board worker's close waits at shutdown (within SHUTDOWN_DEADLINE_MS). */
const BOARD_WORKER_CLOSE_MS = 5_000;

export { CardOutcomeUnknown };

const WAITING = new Set(['waiting', 'wait', 'delayed', 'prioritized']);
const timedOut = (err: unknown) => err instanceof Error && /timed out/.test(err.message);
/** A job that stalled may have written its card before its worker stopped answering. */
// A job error crosses the queue as its message only: a stalled job, or an outcome the worker
// could not tell (`CardOutcomeUnknown`, whose messages say so).
const unknownIfStalled = (err: unknown) =>
  err instanceof Error && /stalled|outcome unknown/i.test(err.message)
    ? new CardOutcomeUnknown('The collaboration server stopped while making the change.')
    : err;

/**
 * How long a request waits to queue background work. A queue that went away after connecting
 * never fails an add: it waits for the connection to come back.
 */
export const ENQUEUE_TIMEOUT_MS = 2_000;

/**
 * Removes the files of rows a request just deleted, never failing it nor waiting long (#758):
 * queued when the queue answers in time, otherwise removed here in the background. The rows' transaction
 * recorded the keys (`recordDeletions`), so what fails here is removed by the hourly sweep.
 */
export async function removeFilesLater(
  deps: {
    db: Pick<Database, 'delete' | 'select'>;
    jobs: Pick<Jobs, 'deleteFiles'>;
    storage: Storage;
  },
  keys: string[],
  log?: Pick<Logger, 'warn' | 'error'>,
) {
  if (keys.length === 0) return;
  try {
    await within(deps.jobs.deleteFiles(keys), ENQUEUE_TIMEOUT_MS, 'The job queue did not answer.');
  } catch (err) {
    log?.warn({ err, files: keys.length }, 'Files not queued for removal: removing them now');
    // Not awaited: S3 removal checks each upload, and the keys are recorded for the sweep anyway.
    void removeDeletedFiles(deps.db, deps.storage, keys).catch((e) =>
      log?.error({ err: e, files: keys.length }, 'Files not removed: the sweep will retry'),
    );
  }
}

/**
 * Queues files whose bytes are all stored for processing, never failing the request nor waiting
 * long (#758). They leave `pending` first: they are served from now on, and the hourly sweep of
 * files left `processing` (`sweepTransfers`) queues those the queue does not take here.
 */
export async function processFilesLater(
  deps: { db: Pick<Database, 'update'>; jobs: Pick<Jobs, 'processAsset'> },
  ids: string[],
  log: Pick<Logger, 'error'>,
) {
  if (ids.length === 0) return;
  try {
    await deps.db
      .update(asset)
      .set({ status: 'processing' })
      .where(and(inArray(asset.id, ids), eq(asset.status, 'pending')));
    await within(
      Promise.all(ids.map((id) => deps.jobs.processAsset(id))),
      ENQUEUE_TIMEOUT_MS,
      'The job queue did not answer.',
    );
  } catch (err) {
    log.error({ err, ids }, 'files not queued for processing');
  }
}

/** `promise`, or a rejection with `message` after `ms`. The work itself is not stopped. */
export function within<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), Math.max(1, ms));
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Board edits from a web role that has no collaboration server of its own: they go through
 * the `collab` queue to the one that has the document open (decision 0014). Cards, named
 * versions and restores (decision 0013) share the same rules.
 *
 * An edit must never land after the client was told it failed. The job carries a deadline
 * that the worker checks right before writing, and is neither retried nor re-run when stalled.
 * A job not started by the deadline is removed (and would be refused anyway); one already
 * running gets a short grace to answer, and if it still does not, the outcome is reported as
 * unknown rather than as a failure.
 */
export function queuedBoardWriter(
  url: string,
  opts: {
    prefix?: string;
    timeoutMs?: number;
    graceMs?: number;
    /** Where connection errors go; without it BullMQ prints them to the console. */
    log?: Pick<Logger, 'warn'>;
  } = {},
) {
  const timeoutMs = opts.timeoutMs ?? ADD_CARD_TIMEOUT_MS;
  const graceMs = opts.graceMs ?? ADD_CARD_GRACE_MS;
  const connection = createRedis(url);
  const queue = new Queue(QUEUES.collab, { connection, prefix: opts.prefix });
  // QueueEvents blocks on its connection: it needs one of its own.
  const events = new QueueEvents(QUEUES.collab, {
    connection: createRedis(url),
    prefix: opts.prefix,
  });
  if (opts.log) {
    const onError = queueErrors(opts.log);
    queue.on('error', onError(QUEUES.collab));
    events.on('error', onError(`${QUEUES.collab}-events`));
  }

  async function run<T>(
    name: CollabJob,
    input: object,
  ): Promise<T | { ok: false; reason: 'expired' }> {
    const expiresAt = Date.now() + timeoutMs;
    const left = () => expiresAt - Date.now();
    // Readiness alone cannot write. Once add is attempted, a missing acknowledgement may
    // hide a job already applied by collab: the deadline only prevents future writes.
    let submitted = false;
    const adding = events.waitUntilReady().then(() => {
      if (left() <= 0) throw new BoardEditNotStarted('The collaboration queue is unreachable.');
      submitted = true;
      return queue.add(name, { ...input, expiresAt }, { attempts: 1, ...ADD_CARD_KEEP });
    });
    const job = await within(adding, left(), 'The collaboration queue is unreachable.').catch(
      (err) => {
        adding.then((late) => late.remove()).catch(() => {});
        if (submitted)
          throw new CardOutcomeUnknown('The collaboration queue is unreachable.', { cause: err });
        throw new BoardEditNotStarted('The collaboration queue is unreachable.', { cause: err });
      },
    );
    try {
      return (await job.waitUntilFinished(events, Math.max(1, left()))) as T;
    } catch (err) {
      if (!timedOut(err)) throw unknownIfStalled(err);
    }
    const state = await within(job.getState(), graceMs, 'state').catch(() => 'unknown');
    if (WAITING.has(state)) {
      // Past the deadline the worker refuses it anyway; removing it keeps it from running.
      // Removal fails if a worker took it meanwhile: then it answers below.
      const removed = await within(job.remove(), graceMs, 'remove').then(
        () => true,
        () => false,
      );
      if (removed) return { ok: false, reason: 'expired' };
    }
    try {
      return (await job.waitUntilFinished(events, graceMs)) as T;
    } catch (err) {
      if (timedOut(err))
        throw new CardOutcomeUnknown('The collaboration server did not answer in time.');
      throw unknownIfStalled(err);
    }
  }

  const writer: BoardWriter = {
    addCard: (input) => run<AddCardResult>('add-card', input),
  };
  const versions: VersionWriter = {
    save: (input) => run<SaveVersionResult>('save-version', input),
    restore: (input) => run<RestoreVersionResult>('restore-version', input),
  };
  return {
    writer,
    versions,
    reader: {
      async element(boardId: string, elementId: string) {
        const result = await run<{ element: StoredElement | null }>('read-element', {
          boardId,
          elementId,
        });
        if ('ok' in result) throw new Error('The collaboration read expired.');
        return result.element;
      },
      async columns(boardId: string) {
        const result = await run<{ columns: BoardColumn[] }>('read-columns', { boardId });
        if ('ok' in result) throw new Error('The collaboration read expired.');
        return result.columns;
      },
    } satisfies BoardReader,
    async close() {
      await Promise.all([queue.close(), events.close()]);
      connection.disconnect();
    },
  };
}

type CollabJob = 'read-element' | 'read-columns' | 'add-card' | 'save-version' | 'restore-version';

/**
 * Run by `inkadra collab`: applies the edits queued by web roles to the live documents, and
 * passes their notices on to open boards. Without `versions`, version jobs fail.
 */
export function startBoardWorker(
  url: string,
  writer: BoardWriter,
  log: Logger,
  opts: {
    prefix?: string;
    versions?: VersionWriter;
    notices?: BoardNotifier;
    reader?: BoardReader;
    /** How long `close` waits for running jobs and Valkey before forcing it. */
    closeMs?: number;
  } = {},
) {
  const connection = createRedis(url);
  const worker = new Worker(
    QUEUES.collab,
    async (job) => {
      if (job.name === 'notice') {
        const { boardId, notice, sentAt } = job.data as JobPayloads['collab:notice'];
        if (Date.now() - sentAt > NOTICE_TTL_MS) return { sent: false };
        opts.notices?.notify(boardId, notice);
        return { sent: true };
      }
      if (job.name === 'recheck-access') {
        const { sentAt } = job.data as JobPayloads['collab:recheck-access'];
        // The periodic check has run since.
        if (Date.now() - sentAt > NOTICE_TTL_MS) return { sent: false };
        opts.notices?.recheckAccess();
        return { sent: true };
      }
      const name = job.name as CollabJob;
      const input = job.data as { expiresAt: number };
      // Checked again inside the write; this one spares opening the document.
      if (Date.now() > input.expiresAt) return { ok: false, reason: 'expired' };
      if (name === 'read-element' && opts.reader) {
        const { boardId, elementId } = job.data as JobPayloads['collab:read-element'];
        return { element: await opts.reader.element(boardId, elementId) };
      }
      if (name === 'read-columns' && opts.reader) {
        const { boardId } = job.data as JobPayloads['collab:read-columns'];
        return { columns: await opts.reader.columns(boardId) };
      }
      if (name === 'add-card') return writer.addCard(job.data as JobPayloads['collab:add-card']);
      if (name === 'save-version' && opts.versions)
        return opts.versions.save(job.data as JobPayloads['collab:save-version']);
      if (name === 'restore-version' && opts.versions)
        return opts.versions.restore(job.data as JobPayloads['collab:restore-version']);
      throw new Error(`Unknown job ${job.name}`);
    },
    // A stalled job (crash, long block) is failed, not re-run: a re-run could add a second card.
    { connection, concurrency: 4, prefix: opts.prefix, maxStalledCount: 0 },
  );
  worker.on('failed', (job, err) =>
    log.error({ queue: worker.name, job: job?.id, err }, 'job failed'),
  );
  worker.on('error', queueErrors(log)(worker.name));
  return {
    /**
     * Bounded: a Valkey that stopped answering (a network partition) keeps BullMQ's close
     * waiting for ever, and the shutdown would then end at its deadline before the boards are
     * stored. A job cut short this way runs again or ends as `outcome_unknown` for its sender.
     */
    async close() {
      if (!(await settledWithin(worker.close(), opts.closeMs ?? BOARD_WORKER_CLOSE_MS))) {
        log.warn({ queue: worker.name }, 'board worker not closed in time: forced');
        void worker.close(true).catch(() => undefined);
      }
      connection.disconnect();
    },
  };
}

/**
 * Runs jobs in the calling process, for installs and tests without Redis. Failures are
 * logged; nothing is retried.
 */
export function inlineJobs(
  deps: MediaDeps,
  log: Logger,
  transfers?: TransferWorkerDeps,
  /** Failed files for the Server page (#514). */
  monitor?: MonitorStore,
): Jobs & { idle(): Promise<void> } {
  const running = new Set<Promise<unknown>>();
  const track = (work: Promise<unknown>) => {
    const p = work
      .catch((err) => log.error({ err }, 'background job failed'))
      .finally(() => running.delete(p));
    running.add(p);
  };
  // Playable copies run one after the other, as with the default worker concurrency.
  let proxyChain: Promise<unknown> = Promise.resolve();
  // Regenerations queued here and not started yet, and stops so far (decision 0128).
  let regenerations = 0;
  let cancelled = 0;
  // Backfill steps waiting for their timer, with what runs them.
  const backfills = new Map<ReturnType<typeof setTimeout>, () => void>();
  const self: Jobs & { idle(): Promise<void> } = {
    async processAsset(assetId) {
      track(
        processAsset(
          { ...deps, log, enqueueProxy: (id) => self.makeProxy?.(id) ?? Promise.resolve() },
          assetId,
          undefined,
          // In this process a pass runs once: nothing earlier can have written files.
          false,
        ).catch(async (err) => {
          await markFailed(deps.db, assetId);
          recordProblem(
            monitor,
            jobProblem('web', QUEUES.media, { name: 'process', data: { assetId } }, err),
            log,
          );
          throw err;
        }),
      );
    },
    async makeProxy(assetId, opts) {
      // The copies made and failed today on the Server page, as the worker's events tell them.
      const event = (kind: 'video_ready' | 'video_failed', started: number) =>
        monitor
          ?.event({ t: Date.now(), kind, ms: Date.now() - started })
          .catch((err) => log.warn({ err }, 'server event not saved'));
      if (opts?.regenerate) regenerations += 1;
      const generation = cancelled;
      const run = proxyChain.then(() => {
        const started = Date.now();
        if (opts?.regenerate) regenerations -= 1;
        // Stopped since it was queued: dropped, as the queue drops its waiting jobs.
        if (opts?.regenerate && generation !== cancelled) return;
        return runProxy({ ...deps, log }, assetId, undefined, opts).then(
          (result) => {
            if (!('skipped' in result)) void event('video_ready', started);
          },
          async (err) => {
            await markProxyFailed(deps.db, assetId);
            recordProblem(
              monitor,
              jobProblem('web', QUEUES.proxies, { name: 'make', data: { assetId } }, err),
              log,
            );
            void event('video_failed', started);
            throw err;
          },
        );
      });
      proxyChain = run.catch(() => {});
      track(run);
    },
    async runVideoBackfill(delayMs = 0) {
      const run = () => {
        backfills.delete(timer);
        const step = proxySettings(deps).then((settings) => stepBackfill(deps.db, self, settings));
        track(step.then((again) => (again ? self.runVideoBackfill?.(60_000) : undefined)));
      };
      const timer = setTimeout(run, delayMs);
      timer.unref?.();
      backfills.set(timer, run);
    },
    async regenerationsWaiting() {
      return regenerations;
    },
    async runVideoBenchmark() {
      track(runBenchmark(deps.db, async () => deps.benchmark?.()));
    },
    async cancelRegenerations() {
      cancelled += 1;
    },
    async deleteFiles(keys) {
      track(removeDeletedFiles(deps.db, deps.storage, keys));
    },
    ...(transfers
      ? {
          async runTransfer(transferId: string) {
            track(runTransfer({ ...transfers, ...deps, jobs: self, log }, transferId));
          },
          async runBackup(backupId: string) {
            track(
              runBackup(
                {
                  db: deps.db,
                  storage: deps.storage,
                  backupDir: transfers.backupDir,
                  migrationsFolder: transfers.migrationsFolder,
                  databaseUrl: transfers.databaseUrl,
                  remote: transfers.backupRemote,
                  log,
                },
                backupId,
              ),
            );
          },
          // Without a worker there is no schedule: backups run when asked for.
          async scheduleBackups() {},
        }
      : {}),
    // Every job done, a backfill step still waiting for its timer included: run now, not waited for.
    async idle() {
      while (running.size > 0 || backfills.size > 0) {
        for (const [timer, run] of backfills) {
          clearTimeout(timer);
          run();
        }
        await Promise.all(running);
      }
    },
  };
  return self;
}

/**
 * From a web role without a collaboration server of its own (split mode): a `notice` job on the
 * `collab` queue, which `inkadra collab` turns into the message (decision 0014). Not retried
 * and dropped once stale: the next change or a reload brings clients up to date anyway.
 */
export function queuedBoardNotifier(url: string, log: Logger, opts: { prefix?: string } = {}) {
  const connection = new IORedis(url, {
    maxRetriesPerRequest: 1,
    lazyConnect: true,
    enableOfflineQueue: false,
  });
  const queue = new Queue(QUEUES.collab, { connection, prefix: opts.prefix });
  queue.on('error', queueErrors(log)(QUEUES.collab));
  const send = (name: string, data: object, boardId?: string) => {
    if (connection.status !== 'ready') {
      log.warn({ boardId }, 'board notice dropped: Redis is not ready');
      return;
    }
    const adding = queue.add(
      name,
      { ...data, sentAt: Date.now() },
      { attempts: 1, removeOnComplete: true, removeOnFail: { age: 3600 } },
    );
    within(adding, ENQUEUE_TIMEOUT_MS, 'The collaboration queue is unreachable.').catch((err) =>
      log.warn({ err, boardId }, 'board notice not queued'),
    );
  };
  const notifier: BoardNotifier = {
    notify(boardId, notice) {
      send('notice', { boardId, notice }, boardId);
    },
    recheckAccess() {
      send('recheck-access', {});
    },
  };
  return {
    notifier,
    async close() {
      await queue.close();
      connection.disconnect();
    },
  };
}
