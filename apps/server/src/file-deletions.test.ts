import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { eq, inArray } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDatabase, type Database, runMigrations } from './db/client.ts';
import {
  asset,
  assetRendition,
  assetVariant,
  instanceBackup,
  pendingFileDeletion,
  project,
  projectTransfer,
  user,
} from './db/schema.ts';
import {
  assetIdOf,
  BACKUP_SNAPSHOT_MARGIN_MS,
  DELETION_GRACE_MS,
  recordDeletions,
  removableBefore,
  removeCopies,
  removeDeletedFiles,
  sweepDeletions,
} from './file-deletions.ts';
import { removeFilesLater } from './queues.ts';
import { proxyKey, type Storage } from './storage.ts';
import { freshDatabase, testDeps } from './test-deps.ts';

const url = process.env.DATABASE_URL;
const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));

it('reads the asset of a storage key', () => {
  const id = randomUUID();
  expect(assetIdOf(`originals/${id}`)).toBe(id);
  expect(assetIdOf(`variants/${id}/256.webp`)).toBe(id);
  expect(assetIdOf(`feedback/${id}`)).toBeNull();
  expect(assetIdOf(`originals/${id}.info`)).toBeNull();
});

describe.skipIf(!url)('recorded file removals (needs DATABASE_URL)', () => {
  // Its own database: an import running in another test file would pause the sweep.
  let db: Database;
  let sql: { end: () => Promise<void> };
  const log = pino({ level: 'silent' });
  let storage: Storage;
  const keysIn = async (keys: string[]) =>
    (
      await db
        .select({ key: pendingFileDeletion.key })
        .from(pendingFileDeletion)
        .where(inArray(pendingFileDeletion.key, keys))
    ).map((r) => r.key);
  const write = (key: string) => storage.write(key, Buffer.from('x'), 'text/plain');

  beforeAll(async () => {
    const own = await freshDatabase(url as string, 'file_deletions');
    await runMigrations(own, migrationsFolder);
    ({ db, sql } = createDatabase(own));
    ({ storage } = testDeps(db, log));
  });
  afterAll(() => sql.end());

  it('removes a copy whose record a sweep took, never one a row uses', async () => {
    const [p] = await db.insert(project).values({ name: 'Copies', position: 'a0' }).returning();
    const [row] = await db
      .insert(asset)
      .values({
        projectId: p?.id ?? '',
        kind: 'video',
        mime: 'video/quicktime',
        filename: 'a.mov',
        size: 1,
        storageKey: `originals/${randomUUID()}`,
        status: 'ready',
      })
      .returning();
    const [used, orphan] = [proxyKey(row?.id ?? '', 'used-1'), proxyKey(row?.id ?? '', 'gone-1')];
    await db.insert(assetVariant).values({
      assetId: row?.id ?? '',
      size: 'proxy',
      width: 1,
      height: 1,
      storageKey: used,
      mime: 'video/mp4',
    });
    for (const key of [used, orphan]) await write(key);
    await removeCopies({ db, storage }, [used, orphan]);
    expect(await storage.size(orphan)).toBeNull();
    expect(await storage.size(used)).not.toBeNull();
  });

  it('removes the files when the queue does not answer (#758)', async () => {
    const key = `feedback/${randomUUID()}`;
    await write(key);
    await recordDeletions(db, [key]);
    const started = Date.now();
    await removeFilesLater(
      { db, jobs: { deleteFiles: () => new Promise(() => {}) }, storage },
      [key],
      log,
    );
    expect(Date.now() - started).toBeLessThan(10_000);
    await vi.waitFor(async () => {
      expect(await storage.size(key)).toBeNull();
      expect(await keysIn([key])).toEqual([]);
    });
  });

  it('sweeps removals a day old, keeping the files of assets that exist again (#801)', async () => {
    const [p] = await db.insert(project).values({ name: 'Sweep', position: 'a0' }).returning();
    const live = randomUUID();
    await db.insert(asset).values({
      id: live,
      projectId: p?.id as string,
      kind: 'file',
      mime: 'text/plain',
      filename: 'a.txt',
      size: 1,
      storageKey: `originals/${live}`,
    });
    const gone = `originals/${randomUUID()}`;
    const fresh = `variants/${randomUUID()}/256.webp`;
    const kept = `originals/${live}`;
    for (const key of [gone, fresh, kept]) await write(key);
    await recordDeletions(db, [gone, fresh, kept]);
    const old = new Date(Date.now() - DELETION_GRACE_MS - 60_000);
    await db
      .update(pendingFileDeletion)
      .set({ createdAt: old })
      .where(inArray(pendingFileDeletion.key, [gone, kept]));

    // An import running: its files are recorded before its rows exist, so nothing goes.
    const [u] = await db
      .insert(user)
      .values({ name: 'Sweep', email: `${randomUUID()}@example.com` })
      .returning();
    const [t] = await db
      .insert(projectTransfer)
      .values({ kind: 'import', status: 'running', userId: u?.id as string, projectName: 'In' })
      .returning();
    expect(await sweepDeletions(db, storage)).toBe(0);
    expect(await storage.size(gone)).not.toBeNull();
    await db.delete(projectTransfer).where(eq(projectTransfer.id, t?.id as string));

    expect(await sweepDeletions(db, storage)).toBeGreaterThanOrEqual(1);
    expect(await storage.size(gone)).toBeNull();
    expect(await storage.size(kept)).not.toBeNull();
    expect(await storage.size(fresh)).not.toBeNull();
    expect(await keysIn([gone, fresh, kept])).toEqual([fresh]);
  });

  it('sweeps the video copies a regeneration replaced, never a file still in use', async () => {
    const [p] = await db.insert(project).values({ name: 'Copies', position: 'a0' }).returning();
    const addVideo = async () => {
      const id = randomUUID();
      await db.insert(asset).values({
        id,
        projectId: p?.id as string,
        kind: 'video',
        mime: 'video/mp4',
        filename: 'a.mp4',
        size: 1,
        storageKey: `originals/${id}`,
      });
      return id;
    };
    const id = await addVideo();
    const other = await addVideo();
    const rung = `variants/${id}/rNEW_-1-720.mp4`;
    const single = `variants/${other}/proxy.mp4`;
    await db
      .insert(assetRendition)
      .values({ assetId: id, name: '720', status: 'ready', recipe: 'r', storageKey: rung });
    await db.insert(assetVariant).values({
      assetId: other,
      size: 'proxy',
      width: 1,
      height: 1,
      storageKey: single,
      mime: 'video/mp4',
    });
    const replaced = [`variants/${id}/rOLD_-1-720.mp4`, `variants/${id}/proxy.mp4`];
    // Some of these have no row of their own: a live asset keeps them.
    const kept = [
      rung,
      single,
      `originals/${id}`,
      ...['256.webp', '256-animated.webp', 'waveform.json', 'office-manifest.json'].map(
        (name) => `variants/${id}/${name}`,
      ),
    ];
    for (const key of [...replaced, ...kept]) await write(key);
    await recordDeletions(db, [...replaced, ...kept]);
    await db
      .update(pendingFileDeletion)
      .set({ createdAt: new Date(Date.now() - DELETION_GRACE_MS - 60_000) })
      .where(inArray(pendingFileDeletion.key, [...replaced, ...kept]));
    await sweepDeletions(db, storage, log);
    for (const key of replaced) expect(await storage.size(key), key).toBeNull();
    for (const key of kept) expect(await storage.size(key), key).not.toBeNull();
    expect(await keysIn([...replaced, ...kept])).toEqual([]);
  });

  it('keeps the files a kept backup lists until no kept backup is older (#794)', async () => {
    const day = 24 * 60 * 60 * 1000;
    const [backup] = await db
      .insert(instanceBackup)
      .values({ trigger: 'scheduled', status: 'ready', startedAt: new Date(Date.now() - 2 * day) })
      .returning();
    const before = `feedback/${randomUUID()}`;
    const after = `feedback/${randomUUID()}`;
    for (const key of [before, after]) await write(key);
    await recordDeletions(db, [before, after]);
    // Deleted before the backup: not in it. After: the backup still lists it.
    await db
      .update(pendingFileDeletion)
      .set({ createdAt: new Date(Date.now() - 3 * day) })
      .where(eq(pendingFileDeletion.key, before));
    await db
      .update(pendingFileDeletion)
      .set({ createdAt: new Date(Date.now() - 1.5 * day) })
      .where(eq(pendingFileDeletion.key, after));
    expect(await removeDeletedFiles(db, storage, [after])).toBe(0);
    await sweepDeletions(db, storage, log);
    expect(await storage.size(before)).toBeNull();
    expect(await storage.size(after)).not.toBeNull();
    expect(await keysIn([before, after])).toEqual([after]);

    await db.delete(instanceBackup).where(eq(instanceBackup.id, backup?.id as string));
    await sweepDeletions(db, storage, log);
    expect(await storage.size(after)).toBeNull();
  });

  it('holds files for a running backup too, and an hour before a backup started (#794)', async () => {
    const day = 24 * 60 * 60 * 1000;
    const started = Date.now() - 2 * day;
    const [running] = await db
      .insert(instanceBackup)
      .values({ trigger: 'manual', status: 'running', startedAt: new Date(started) })
      .returning();
    try {
      const key = `feedback/${randomUUID()}`;
      await write(key);
      expect(await removeDeletedFiles(db, storage, [key])).toBe(0);
      expect(await storage.size(key)).not.toBeNull();
      // Recorded half an hour before the backup started: its transaction may have committed
      // after the snapshot, so the file is kept; two hours before, it goes.
      expect(+(await removableBefore(db))).toBe(started - BACKUP_SNAPSHOT_MARGIN_MS);
      await recordDeletions(db, [key]);
      await db
        .update(pendingFileDeletion)
        .set({ createdAt: new Date(started - 30 * 60_000) })
        .where(eq(pendingFileDeletion.key, key));
      await sweepDeletions(db, storage, log);
      expect(await storage.size(key)).not.toBeNull();
      await db
        .update(pendingFileDeletion)
        .set({ createdAt: new Date(started - 2 * 3_600_000) })
        .where(eq(pendingFileDeletion.key, key));
      await sweepDeletions(db, storage, log);
      expect(await storage.size(key)).toBeNull();
    } finally {
      await db.delete(instanceBackup).where(eq(instanceBackup.id, running?.id as string));
    }
  });

  it('keeps going when a chunk fails and ignores an import that stopped answering', async () => {
    const [u] = await db
      .insert(user)
      .values({ name: 'Stale', email: `${randomUUID()}@example.com` })
      .returning();
    const stale = new Date(Date.now() - 60 * 60 * 1000);
    const [t] = await db
      .insert(projectTransfer)
      .values({
        kind: 'import',
        status: 'running',
        userId: u?.id as string,
        projectName: 'Dead',
        updatedAt: stale,
      })
      .returning();
    const key = `feedback/${randomUUID()}`;
    await write(key);
    await recordDeletions(db, [key]);
    await db
      .update(pendingFileDeletion)
      .set({ createdAt: new Date(Date.now() - DELETION_GRACE_MS - 60_000) })
      .where(eq(pendingFileDeletion.key, key));
    const broken: Storage = {
      ...storage,
      remove: () => Promise.reject(new Error('bucket down')),
    };
    await expect(sweepDeletions(db, broken, log)).resolves.toBe(0);
    expect(await keysIn([key])).toEqual([key]);
    await sweepDeletions(db, storage, log);
    expect(await keysIn([key])).toEqual([]);
    await db.delete(projectTransfer).where(eq(projectTransfer.id, t?.id as string));
  });
});
