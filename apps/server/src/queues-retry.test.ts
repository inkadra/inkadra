import { randomUUID } from 'node:crypto';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { createQueues, createRedis, gaveUp, QUEUES } from './queues.ts';

const redisUrl = process.env.REDIS_URL;

it('counts a job BullMQ ended before its last attempt as given up', () => {
  const job = { attemptsMade: 1, opts: { attempts: 3 } } as Job;
  expect(gaveUp(job, new Error('a retry follows'))).toBe(false);
  // How BullMQ ends a job whose worker crashed twice.
  expect(gaveUp(job, new UnrecoverableError('job stalled more than allowable limit'))).toBe(true);
  expect(gaveUp({ attemptsMade: 3, opts: { attempts: 3 } } as Job, new Error('last'))).toBe(true);
  expect(gaveUp(undefined, new Error('no job'))).toBe(false);
});

describe.skipIf(!redisUrl)('processAsset job deduplication and retries (needs REDIS_URL)', () => {
  it('requeues a completed or failed asset while keeping waiting and active ones deduplicated', async () => {
    const prefix = `inkadra-retry-${randomUUID()}`;
    const log = pino({ level: 'silent' });
    const q = createQueues(redisUrl as string, { prefix, log });
    const workerConn = createRedis(redisUrl as string);
    let releaseActive!: () => void;
    const activePaused = new Promise<void>((resolve) => {
      releaseActive = resolve;
    });
    let signalActive!: () => void;
    const becameActive = new Promise<void>((resolve) => {
      signalActive = resolve;
    });
    const failedId = randomUUID();
    const completedId = randomUUID();
    const activeId = randomUUID();
    const waitingId = randomUUID();
    const settled = new Map<string, () => void>();
    const waitFor = (id: string) =>
      new Promise<void>((resolve) => {
        settled.set(id, resolve);
      });

    const worker = new Worker(
      QUEUES.media,
      async (job) => {
        const { assetId } = job.data as { assetId: string };
        if (assetId === failedId) throw new Error('simulated failure');
        if (assetId === activeId) {
          signalActive();
          await activePaused;
        }
        return { ok: true };
      },
      { connection: workerConn, prefix, concurrency: 2 },
    );
    worker.on('failed', (job) => {
      const id = (job?.data as { assetId?: string } | undefined)?.assetId;
      if (id) settled.get(id)?.();
    });
    worker.on('completed', (job) => {
      const id = (job?.data as { assetId?: string } | undefined)?.assetId;
      if (id) settled.get(id)?.();
    });

    try {
      const failedDone = waitFor(failedId);
      const completedDone = waitFor(completedId);
      await q.queues.media.add(
        'process',
        { assetId: failedId },
        { jobId: `process-${failedId}`, attempts: 1, removeOnFail: { age: 7 * 86400 } },
      );
      await q.queues.media.add(
        'process',
        { assetId: completedId },
        { jobId: `process-${completedId}`, attempts: 1, removeOnComplete: { age: 3600 } },
      );
      await Promise.all([failedDone, completedDone]);
      expect(await (await q.queues.media.getJob(`process-${failedId}`))?.getState()).toBe('failed');
      expect(await (await q.queues.media.getJob(`process-${completedId}`))?.getState()).toBe(
        'completed',
      );

      // Pause the queue so newly added jobs stay waiting and we can inspect states directly.
      await q.queues.media.pause();

      // Completed and failed jobs are cleared and queued again.
      await q.jobs.processAsset(failedId);
      await q.jobs.processAsset(completedId);
      expect(await (await q.queues.media.getJob(`process-${failedId}`))?.getState()).toBe(
        'waiting',
      );
      expect(await (await q.queues.media.getJob(`process-${completedId}`))?.getState()).toBe(
        'waiting',
      );

      // A waiting job is still deduplicated (not replaced or duplicated).
      await q.jobs.processAsset(waitingId);
      const waitingBefore = await q.queues.media.getJob(`process-${waitingId}`);
      await q.jobs.processAsset(waitingId);
      const waitingAfter = await q.queues.media.getJob(`process-${waitingId}`);
      expect(waitingAfter?.timestamp).toBe(waitingBefore?.timestamp);

      // Resume long enough for `activeId` to become active, then retry it while active.
      await q.queues.media.drain();
      await q.queues.media.resume();
      await q.jobs.processAsset(activeId);
      await becameActive;
      const activeBefore = await q.queues.media.getJob(`process-${activeId}`);
      expect(await activeBefore?.getState()).toBe('active');
      await q.jobs.processAsset(activeId);
      const activeAfter = await q.queues.media.getJob(`process-${activeId}`);
      expect(await activeAfter?.getState()).toBe('active');
      expect(activeAfter?.timestamp).toBe(activeBefore?.timestamp);
      const activeDone = waitFor(activeId);
      releaseActive();
      await activeDone;
    } finally {
      releaseActive();
      await worker.close();
      await q.queues.media.obliterate({ force: true });
      await q.close();
      workerConn.disconnect();
    }
  }, 20_000);
});
