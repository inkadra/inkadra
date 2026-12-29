import pino from 'pino';
import { afterEach, expect, it, vi } from 'vitest';
import type { Database } from './db/client.ts';
import { officeConverterInstalled } from './media/office.ts';
import { processAsset } from './media/process.ts';
import { startWorkers } from './queues.ts';
import { clearExpiredGuestNames } from './share-links.ts';
import type { Storage } from './storage.ts';

const harness = vi.hoisted(() => ({
  processors: new Map<string, (job: { name: string }) => Promise<unknown>>(),
  workerOpts: new Map<string, Record<string, unknown>>(),
  schedule: vi.fn(),
  add: vi.fn(),
}));

vi.mock('bullmq', () => ({
  Queue: class {
    constructor(readonly name: string) {}
    upsertJobScheduler = harness.schedule;
    add = (...args: unknown[]) => harness.add(this.name, ...args);
    getJob = vi.fn();
    on = vi.fn();
    close = vi.fn();
  },
  Worker: class {
    constructor(
      name: string,
      process: (job: { name: string }) => Promise<unknown>,
      opts?: Record<string, unknown>,
    ) {
      harness.processors.set(name, process);
      if (opts) harness.workerOpts.set(name, opts);
    }
    on = vi.fn();
    close = vi.fn();
  },
}));
vi.mock('ioredis', () => ({
  default: class {
    disconnect = vi.fn();
  },
}));
vi.mock('./share-links.ts', () => ({ clearExpiredGuestNames: vi.fn() }));
vi.mock('./media/office.ts', async (original) => ({
  ...(await original<typeof import('./media/office.ts')>()),
  officeConverterInstalled: vi.fn(),
}));
vi.mock('./media/process.ts', async (original) => ({
  ...(await original<typeof import('./media/process.ts')>()),
  processAsset: vi.fn(),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('schedules anonymisation separately and isolates it from upload purge failures', async () => {
  const pendingUploads = vi.fn().mockResolvedValue([]);
  const laterStepQueries = vi.fn().mockResolvedValue([]);
  const db = {
    // The stuck copies of videos are read with `.limit()` too (decision 0128): none here.
    select: () => ({
      from: () => ({
        where: (...args: unknown[]) =>
          Object.assign(pendingUploads(...args), {
            limit: async () => laterStepQueries(),
            orderBy: () => ({ limit: async () => laterStepQueries() }),
          }),
      }),
    }),
    delete: () => ({ where: vi.fn().mockResolvedValue(undefined) }),
  } as unknown as Database;
  const log = pino({ level: 'silent' });
  const logError = vi.spyOn(log, 'error');
  const workers = await startWorkers('redis://unused', log, {
    db,
    storage: {} as Storage,
    tmpDir: '/unused',
    heic: false,
  });
  try {
    expect(harness.workerOpts.get('maintenance')).toMatchObject({
      lockDuration: 5 * 60 * 1000,
    });
    expect(harness.schedule).toHaveBeenCalledWith(
      'anonymise-guests',
      { every: 3600_000 },
      expect.objectContaining({ name: 'anonymise-guests' }),
    );
    expect(harness.schedule).toHaveBeenCalledWith(
      'purge-uploads',
      { every: 3600_000 },
      expect.objectContaining({ name: 'purge-uploads' }),
    );
    const run = harness.processors.get('maintenance');
    if (!run) throw new Error('Maintenance worker missing');
    vi.mocked(clearExpiredGuestNames).mockRejectedValueOnce(new Error('Anonymisation failed'));
    await expect(run({ name: 'anonymise-guests' })).rejects.toThrow('Anonymisation failed');
    await expect(run({ name: 'purge-uploads' })).resolves.toEqual({
      removed: 0,
      requeued: 0,
      proxies: 0,
      deletions: 0,
    });
    // A failure in purgeUploads still lets requeueStuckProxies and sweepDeletions run, then
    // logs and surfaces the error.
    laterStepQueries.mockClear();
    logError.mockClear();
    pendingUploads.mockRejectedValueOnce(new Error('Purge failed'));
    await expect(run({ name: 'purge-uploads' })).rejects.toThrow('Purge failed');
    expect(laterStepQueries).toHaveBeenCalled();
    expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({ step: 'purge-uploads' }),
      'hourly maintenance step failed',
    );
    vi.mocked(clearExpiredGuestNames).mockResolvedValueOnce(undefined);
    await expect(run({ name: 'anonymise-guests' })).resolves.toBeUndefined();
    expect(clearExpiredGuestNames).toHaveBeenCalledTimes(2);
  } finally {
    await workers.close();
  }
});

it('registers the recurring jobs again, for a Valkey that lost them (#798)', async () => {
  vi.useFakeTimers();
  const deps = { db: {} as Database, storage: {} as Storage, tmpDir: '/unused', heic: false };
  const workers = await startWorkers('redis://unused', pino({ level: 'silent' }), deps);
  try {
    const digests = () => harness.schedule.mock.calls.filter(([id]) => id === 'digest').length;
    const before = digests();
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(digests()).toBe(before + 1);
  } finally {
    await workers.close();
    vi.useRealTimers();
  }
});

it('routes Office documents to the office queue, read only by workers with LibreOffice', async () => {
  const deps = { db: {} as Database, storage: {} as Storage, tmpDir: '/unused', heic: false };
  const log = pino({ level: 'silent' });
  const depsOf = (call: number) => vi.mocked(processAsset).mock.calls[call]?.[0];
  const start = async (env: string | undefined, installed: boolean) => {
    harness.processors.clear();
    vi.mocked(processAsset).mockClear();
    vi.stubEnv('OFFICE_PREVIEWS', env);
    vi.mocked(officeConverterInstalled).mockResolvedValue(installed);
    const workers = await startWorkers('redis://unused', log, deps);
    await harness.processors.get('media')?.({
      name: 'process',
      data: { assetId: 'a1' },
      attemptsStarted: 1,
      attemptsMade: 0,
      stalledCounter: 0,
    } as never);
    return workers;
  };

  // Off everywhere: the media worker reads the document itself (grids, icon) and nothing
  // ever waits on the office queue.
  let workers = await start(undefined, true);
  // A first attempt: an asset found gone has nothing of this job to clean.
  expect(vi.mocked(processAsset)).toHaveBeenLastCalledWith(
    expect.anything(),
    'a1',
    undefined,
    false,
  );
  expect(depsOf(0)?.enqueueOffice).toBeUndefined();
  expect(harness.processors.has('office')).toBe(false);
  await workers.close();

  // `all` with OFFICE_PREVIEWS=true but no LibreOffice: it queues, and never converts.
  workers = await start('true', false);
  expect(harness.processors.has('office')).toBe(false);
  await depsOf(0)?.enqueueOffice?.('a1');
  expect(harness.add).toHaveBeenCalledWith(
    'office',
    'convert',
    { assetId: 'a1' },
    expect.objectContaining({ jobId: 'office-a1' }),
  );
  await workers.close();

  // The -office worker reads the queue and converts there, without queueing again.
  workers = await start('true', true);
  const convert = harness.processors.get('office');
  if (!convert) throw new Error('Office worker missing');
  // A retry: the pass cleans what an earlier attempt may have written if the file is gone.
  const job = { name: 'convert', data: { assetId: 'a1' }, attemptsStarted: 2, attemptsMade: 1 };
  await convert({ ...job, stalledCounter: 0 } as never);
  expect(vi.mocked(processAsset)).toHaveBeenLastCalledWith(
    expect.not.objectContaining({ enqueueOffice: expect.anything() }),
    'a1',
    undefined,
    true,
  );
  await workers.close();
});

it('reads only the office queue with WORKER_QUEUES=office, and schedules nothing', async () => {
  const deps = { db: {} as Database, storage: {} as Storage, tmpDir: '/unused', heic: false };
  harness.processors.clear();
  harness.schedule.mockClear();
  vi.stubEnv('OFFICE_PREVIEWS', 'true');
  vi.mocked(officeConverterInstalled).mockResolvedValue(true);
  const log = pino({ level: 'silent' });
  const workers = await startWorkers('redis://unused', log, { ...deps, officeOnly: true });
  expect([...harness.processors.keys()]).toEqual(['office']);
  expect(harness.schedule).not.toHaveBeenCalled();
  await workers.close();
});

it('isolates daily maintenance step failures and names failed steps in aggregate errors', async () => {
  let deleteCalls = 0;
  let failOn = new Set([1]);
  const db = {
    select: () => ({
      from: () => ({
        where: () => ({ limit: () => ({}) }),
      }),
    }),
    delete: () => ({
      where: async () => {
        deleteCalls += 1;
        if (failOn.has(deleteCalls)) throw new Error(`Step ${deleteCalls} failed`);
        return { count: 0 };
      },
    }),
    execute: vi.fn().mockResolvedValue([]),
  } as unknown as Database;
  const log = pino({ level: 'silent' });
  const logError = vi.spyOn(log, 'error');
  const workers = await startWorkers('redis://unused', log, {
    db,
    storage: {} as Storage,
    tmpDir: '/unused',
    heic: false,
  });
  try {
    const run = harness.processors.get('maintenance');
    if (!run) throw new Error('Maintenance worker missing');
    // One failing step still runs the remaining steps and rethrows that error.
    await expect(run({ name: 'purge-notifications' })).rejects.toThrow('Step 1 failed');
    expect(deleteCalls).toBe(5);
    expect(db.execute).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({ step: 'purge-notifications' }),
      'daily maintenance step failed',
    );
    // Two or more failing steps name each failed step in the AggregateError message.
    deleteCalls = 0;
    failOn = new Set([1, 4]);
    logError.mockClear();
    vi.mocked(db.execute).mockClear();
    await expect(run({ name: 'purge-notifications' })).rejects.toThrow(
      'daily maintenance failed: purge-notifications, purge-sessions',
    );
    expect(deleteCalls).toBe(5);
    expect(db.execute).toHaveBeenCalledTimes(1);
  } finally {
    await workers.close();
  }
});
