import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { addElement, createBoardDoc } from '@inkadra/doc-schema';
import { InstanceBackups } from '@inkadra/shared';
import { generateIdentity, identityToRecipient } from 'age-encryption';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import pino from 'pino';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createAuth } from '../auth.ts';
import {
  archiveToRestore,
  type BackupRemote,
  type BackupRow,
  BUCKET_PREFIX,
  backupCron,
  backupRemote,
  backupsDir,
  COPY_NOT_REMOVED,
  checkBackupDir,
  copyReadable,
  copyWritable,
  MEDIA_BYTES,
  nextBackupAt,
  reapStaleBackups,
  restoreBackup,
  resumeWhenDone,
  runBackup,
  STALE_MS,
  startBackup,
  toBackup,
  verifyBackup,
} from '../backup.ts';
import { loadConfig } from '../config.ts';
import { createDatabase, runMigrations } from '../db/client.ts';
import * as schema from '../db/schema.ts';
import {
  board,
  boardDoc,
  comment,
  feedbackAttachment,
  instanceBackup,
  instanceSetting,
} from '../db/schema.ts';
import { createStorage, localStorage, readAll } from '../storage.ts';
import { freshDatabase, testDeps } from '../test-deps.ts';
import { tempDir } from '../test-tmpdir.ts';
import { readZip, streamOf, writeZip } from '../transfers/zip.ts';
import { createApp } from './app.ts';

const migrations = fileURLToPath(new URL('../../drizzle', import.meta.url));
const url = process.env.DATABASE_URL;

/** An empty instance of its own that keeps one backup; `run` writes one to `remote`. */
async function smallInstance(name: string) {
  const databaseUrl = await freshDatabase(url as string, name);
  await runMigrations(databaseUrl, migrations);
  const connect = () => {
    const client = postgres(databaseUrl, { max: 2, onnotice: () => {} });
    return { client, db: drizzle(client, { schema, casing: 'snake_case' }) };
  };
  let { client, db } = connect();
  await client`insert into project (name, position) values ('Last Train', 'a0')`;
  await db.insert(instanceSetting).values({ key: 'backup', value: { retention: 1 } });
  const root = tempDir(`${name}-`);
  const storage = localStorage(join(root, 'files'));
  const log = pino({ level: 'silent' });
  const backupDir = join(root, 'backups');
  return {
    get db() {
      return db;
    },
    restart: async () => {
      await client.end({ timeout: 1 });
      ({ client, db } = connect());
    },
    close: () => client.end({ timeout: 1 }),
    databaseUrl,
    root,
    storage,
    log,
    backupDir,
    run: async (remote: BackupRemote | null) => {
      const row = await startBackup(db, 'manual', null);
      const done = await runBackup(
        { db, storage, backupDir, migrationsFolder: migrations, remote, databaseUrl, log },
        row?.id as string,
      );
      expect(done).toMatchObject({ status: 'ready', verifyComplete: true });
      return done as NonNullable<typeof done>;
    },
    read: async (id: string) =>
      (await db.select().from(instanceBackup).where(eq(instanceBackup.id, id)))[0],
  };
}

/** Restores `fileName` on a server that has only the bucket, into an empty database. */
async function restoresFrom(
  at: Awaited<ReturnType<typeof smallInstance>>,
  remote: BackupRemote,
  fileName: string,
  database: string,
) {
  const archive = await archiveToRestore(
    fileName,
    join(tempDir('other-server-'), 'backups'),
    remote,
    at.log,
  );
  expect(archive.downloaded).toBe(true);
  const target = await freshDatabase(url as string, database);
  await restoreBackup({
    file: archive.path,
    databaseUrl: target,
    migrationsFolder: migrations,
    storage: at.storage,
    tmpDir: join(at.root, 'tmp'),
    log: at.log,
  });
  const restored = postgres(target, { max: 1, onnotice: () => {} });
  try {
    expect([...(await restored`select name from project`)]).toEqual([{ name: 'Last Train' }]);
  } finally {
    await restored.end({ timeout: 1 });
  }
}

/** `remote` with every upload failing, as when its quota is full: deletions still work. */
const noUploads = (remote: BackupRemote): BackupRemote => ({
  ...remote,
  storage: {
    ...remote.storage,
    writeStream: async (_key, body) => {
      body.destroy();
      throw new Error('507 Insufficient Storage');
    },
  },
});

/**
 * The last copy in a bucket outlives its retention while no newer one lands there, whatever
 * happens meanwhile, and goes with the next upload.
 */
async function lastCopyKept(name: string, first: BackupRemote, second: BackupRemote) {
  const at = await smallInstance(name);
  const inBucket = (remote: BackupRemote, row: { fileName: string | null }) =>
    remote.storage.size(`${remote.prefix}${row.fileName}`);
  const local = async () => (await readdir(at.backupDir)).filter((n) => n.endsWith('.zip'));
  const keptOnPurpose = async (row: BackupRow) => {
    const now = await at.read(row.id);
    expect(now?.removedAt).not.toBeNull();
    expect(now?.failure).toBeNull();
  };
  try {
    const last = await at.run(first);
    // Uploads fail night after night: the archives here rotate as ever, the copy stays.
    for (let night = 0; night < 3; night += 1) {
      const row = await at.run(noUploads(first));
      expect(row.copiedToBucket).toBe(false);
      expect(await local()).toEqual([row.fileName]);
      expect(await inBucket(first, last)).toBe(last.size);
      await keptOnPurpose(last);
    }
    // Its row stays too, however old: without it nothing would remove the copy later.
    await at.db
      .update(instanceBackup)
      .set({ startedAt: new Date(Date.now() - 200 * 86_400_000) })
      .where(eq(instanceBackup.id, last.id));
    // After a restart (nothing in memory) with no bucket, then with another one that works.
    await at.restart();
    await at.run(null);
    const other = await at.run(second);
    expect(await inBucket(second, other)).toBe(other.size);
    expect(await inBucket(first, last)).toBe(last.size);
    await keptOnPurpose(last);
    // Back to the first, still failing: a newer copy elsewhere does not stand in for it.
    await at.run(noUploads(first));
    expect(await inBucket(first, last)).toBe(last.size);
    await keptOnPurpose(last);
    await restoresFrom(at, first, last.fileName as string, `${name}_restore`);

    // A new upload lands: back to the normal rotation there, and only there.
    const next = await at.run(first);
    expect(await inBucket(first, last)).toBeNull();
    expect(await inBucket(first, next)).toBe(next.size);
    expect(await inBucket(second, other)).toBe(other.size);
    await keptOnPurpose(other);
    const again = await at.run(first);
    expect(await inBucket(first, next)).toBeNull();
    await first.storage.remove([`${first.prefix}${again.fileName}`]);
    await second.storage.remove([`${second.prefix}${other.fileName}`]);
  } finally {
    await at.close();
  }
}

/**
 * Backup, verification, copy, retention and restore over two buckets: a copy retention could not
 * remove is said and tried again, only in the bucket it went to.
 */
async function backupChain(name: string, first: BackupRemote, second: BackupRemote) {
  const at = await smallInstance(name);
  const inBucket = (remote: BackupRemote, row: { fileName: string | null }) =>
    remote.storage.size(`${remote.prefix}${row.fileName}`);
  try {
    const one = await at.run(first);
    expect(one.copiedToBucket).toBe(true);
    expect(await inBucket(first, one)).toBe(one.size);

    // The bucket refuses: the archive here goes, the copy stays and the history says so.
    const refusing = {
      ...first.storage,
      remove: () => Promise.reject(new Error('503 Slow Down')),
    };
    const two = await at.run({ ...first, storage: refusing });
    expect(existsSync(join(at.backupDir, one.fileName as string))).toBe(false);
    expect(await inBucket(first, one)).toBe(one.size);
    const left = await at.read(one.id);
    expect(left?.removedAt).not.toBeNull();
    expect(toBackup(left as NonNullable<typeof left>)).toMatchObject({
      status: 'ready',
      fileName: null,
      failure: COPY_NOT_REMOVED,
    });

    // Another bucket now: nothing is asked of it about copies it never had. The newest copy in
    // the first is the last one there: kept on purpose, so no failure.
    const asked: string[] = [];
    const watched = {
      ...second.storage,
      remove: async (keys: string[]) => {
        asked.push(...keys);
        await second.storage.remove(keys);
      },
    };
    const three = await at.run({ ...second, storage: watched });
    expect(asked).toEqual([]);
    for (const row of [one, two]) expect(await inBucket(first, row)).toBe(row.size);
    expect(await at.read(one.id)).toMatchObject({ failure: COPY_NOT_REMOVED });
    expect((await at.read(two.id))?.removedAt).not.toBeNull();
    expect((await at.read(two.id))?.failure).toBeNull();

    // Back to the first bucket, which answers again: its older copies go, the other's last stays.
    const four = await at.run(first);
    for (const row of [one, two]) {
      expect(await inBucket(first, row)).toBeNull();
      const gone = await at.read(row.id);
      expect(gone?.failure).toBeNull();
      expect(gone?.removedAt).not.toBeNull();
    }
    expect(await inBucket(second, three)).toBe(three.size);
    expect((await at.read(three.id))?.failure).toBeNull();

    // The copy that was kept restores on a server that has only the bucket.
    await restoresFrom(at, first, four.fileName as string, `${name}_restore`);
    await first.storage.remove([`${first.prefix}${four.fileName}`]);
    await second.storage.remove([`${second.prefix}${three.fileName}`]);
  } finally {
    await at.close();
  }
}

describe('COPY streams of postgres.js', () => {
  it('resume their socket once they end, even when they ended full', async () => {
    // Like postgres.js: read() resumes the socket; data arrives faster than it is read.
    let resumes = 0;
    const source = new Readable({
      highWaterMark: 16,
      read() {
        resumes += 1;
      },
    });
    expect(source.push(Buffer.alloc(64))).toBe(false); // full: the socket is paused
    source.push(null); // CopyDone arrived in the same chunk
    resumeWhenDone(source);
    const before = resumes;
    for await (const _ of source);
    await new Promise((r) => setImmediate(r));
    expect(resumes).toBeGreaterThan(before);
  });
});

describe('backup folder (#899)', () => {
  it('refuses a folder that cannot be written, naming it', async () => {
    const root = tempDir('backup-dir-');
    await checkBackupDir(join(root, 'backups'));
    expect(existsSync(join(root, 'backups'))).toBe(true);
    // A file where the folder should be: no system lets a folder be made under it.
    writeFileSync(join(root, 'taken'), '');
    await expect(checkBackupDir(join(root, 'taken', 'backups'))).rejects.toThrow(
      /backup folder .*taken.* cannot be written.*BACKUP_DIR/,
    );
  });
});

it('tells destinations apart by endpoint, bucket and prefix, without the keys', () => {
  const destination = (env: Record<string, string>) =>
    backupRemote(
      loadConfig({
        PUBLIC_URL: 'http://localhost:3000',
        DATABASE_URL: 'postgres://unused',
        AUTH_SECRET: 'test-secret-test-secret-test-secret-0123',
        BACKUP_S3_ENDPOINT: 'https://one.example.com',
        BACKUP_S3_BUCKET: 'archives',
        BACKUP_S3_ACCESS_KEY_ID: 'key-id',
        BACKUP_S3_SECRET_ACCESS_KEY: 'key-secret',
        ...env,
      }),
    )?.destination;
  const base = destination({});
  expect(base).toBe('one.example.com s3://archives/backups/');
  expect(destination({ BACKUP_S3_ACCESS_KEY_ID: 'rotated' })).toBe(base);
  for (const other of [
    { BACKUP_S3_ENDPOINT: 'https://two.example.com' },
    { BACKUP_S3_BUCKET: 'others' },
    { BACKUP_S3_PREFIX: 'elsewhere/' },
  ] as Array<Record<string, string>>)
    expect(destination(other)).not.toBe(base);
});

describe('backup schedule', () => {
  it('turns the time into a daily cron pattern and the next start', () => {
    const settings = { enabled: true, time: '03:15', retention: 7 };
    expect(backupCron(settings)).toBe('15 3 * * *');
    const from = new Date(2026, 9, 30, 4, 0);
    expect(nextBackupAt(settings, from)).toEqual(new Date(2026, 9, 31, 3, 15));
    expect(nextBackupAt(settings, new Date(2026, 9, 30, 1, 0))).toEqual(
      new Date(2026, 9, 30, 3, 15),
    );
    expect(nextBackupAt({ ...settings, enabled: false }, from)).toBeNull();
  });
});

describe.skipIf(!url)('instance backups (needs DATABASE_URL)', () => {
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_RATE_LIMITS: 'off',
    PUBLIC_URL: 'http://localhost:3000',
    DATABASE_URL: url ?? 'postgres://unused',
    AUTH_SECRET: 'test-secret-test-secret-test-secret-0123',
    REGISTRATION: 'open',
  });
  const log = pino({ level: 'silent' });
  const { db, sql: client } = createDatabase(config.DATABASE_URL, 4);
  let app: Awaited<ReturnType<typeof createApp>>;
  let deps: ReturnType<typeof testDeps>;
  const people: Record<string, { cookie: string; id: string }> = {};
  let rootBoardId = '';

  const request = (
    as: string | null,
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    payload?: unknown,
  ) =>
    app.inject({
      method,
      url: `/api/v1${path}`,
      headers: as ? { cookie: people[as]?.cookie ?? '', origin: config.PUBLIC_URL } : {},
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
  const backupDeps = () => ({
    db,
    storage: deps.storage,
    backupDir: backupsDir(deps.root),
    migrationsFolder: migrations,
    remote: null,
    databaseUrl: config.DATABASE_URL,
    log,
  });

  beforeAll(async () => {
    await runMigrations(config.DATABASE_URL, migrations);
    await db.execute(
      sql`truncate table "user", project, instance_setting, instance_backup, feedback_report cascade`,
    );
    deps = testDeps(db, log);
    app = await createApp({
      config: { ...config, DATA_DIR: deps.root },
      db,
      auth: createAuth(config, db),
      log,
      ...deps,
    });
    for (const name of ['admin', 'member']) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/auth/sign-up/email',
        headers: { origin: config.PUBLIC_URL },
        payload: { email: `${name}@example.com`, password: 'correct-horse-battery', name },
      });
      people[name] = {
        id: response.json().user.id,
        cookie: String(response.headers['set-cookie']).split(';')[0] ?? '',
      };
    }
    const project = await request('admin', 'POST', '/projects', { name: 'Last Train' });
    rootBoardId = project.json().rootBoardId;
    const doc = createBoardDoc(rootBoardId);
    addElement(doc, {
      id: 'note-000001',
      type: 'note',
      x: 0,
      y: 0,
      w: 200,
      z: 'a0',
      parent: null,
      createdAt: 1,
      createdBy: null,
    });
    const state = Y.encodeStateAsUpdate(doc);
    await db
      .insert(boardDoc)
      .values({ boardId: rootBoardId, state, schemaVersion: 4, size: state.byteLength });
    // Rows written after the rows they point to, then the parents rewritten, so a plain
    // COPY in storage order would put children first and fail on restore.
    const projectId = project.json().id as string;
    const [child] = await db
      .insert(board)
      .values({ projectId, parentBoardId: rootBoardId, title: 'Scene 1', position: 'a1' })
      .returning();
    const [thread] = await db
      .insert(comment)
      .values({ projectId, boardId: child?.id as string, body: 'Where is the train?' })
      .returning();
    await db.insert(comment).values({
      projectId,
      boardId: child?.id as string,
      threadId: thread?.id,
      body: 'Platform 4',
    });
    await db.update(board).set({ title: 'Last Train' }).where(eq(board.id, rootBoardId));
    await db
      .update(comment)
      .set({ editedAt: new Date() })
      .where(eq(comment.id, thread?.id as string));
  });
  afterAll(async () => {
    await app?.close();
    // Kept backups hold back file removals (#794): leave none to the next test files.
    await db.execute(sql`truncate table instance_backup`);
    await client.end({ timeout: 1 });
  });

  it('is for administrators only', async () => {
    expect((await request('member', 'GET', '/instance/backups')).statusCode).toBe(403);
    expect((await request('member', 'POST', '/instance/backups')).statusCode).toBe(403);
    expect((await request(null, 'GET', '/instance/backups')).statusCode).toBe(401);
  });

  it('reads and saves the settings, with defaults first', async () => {
    const first = InstanceBackups.parse(
      (await request('admin', 'GET', '/instance/backups')).json(),
    );
    expect(first.settings).toEqual({
      enabled: true,
      time: '03:00',
      retention: 7,
      includeMedia: false,
    });
    expect(first.bucket).toBe(false);
    const saved = await request('admin', 'PATCH', '/instance/backups/settings', {
      time: '02:30',
      retention: 3,
    });
    expect(saved.json()).toEqual({
      enabled: true,
      time: '02:30',
      retention: 3,
      includeMedia: false,
    });
    expect(
      (await request('admin', 'PATCH', '/instance/backups/settings', { time: '25:00' })).statusCode,
    ).toBe(400);
  });

  it('backs up now and lists the result', async () => {
    const started = await request('admin', 'POST', '/instance/backups');
    expect(started.statusCode).toBe(202);
    await deps.jobs.idle();
    const list = InstanceBackups.parse((await request('admin', 'GET', '/instance/backups')).json());
    const [latest] = list.items;
    expect(latest).toMatchObject({ trigger: 'manual', status: 'ready', copiedToBucket: false });
    expect(latest?.size).toBeGreaterThan(0);
    expect(existsSync(join(backupsDir(deps.root), latest?.fileName ?? ''))).toBe(true);
    // Read back and checked against storage before it counts (#794).
    expect(latest?.verification).toMatchObject({ missingFiles: 0 });
    const audit = (await request('admin', 'GET', '/instance/audit?action=backup.started')).json();
    expect(audit.items[0]).toMatchObject({
      action: 'backup.started',
      actor: { id: people.admin?.id, name: 'admin' },
      targetId: latest?.id,
    });
  });

  it('finds an archive that does not read back as written, and files storage lacks (#794)', async () => {
    const row = await startBackup(db, 'manual', null);
    const done = await runBackup(backupDeps(), row?.id as string);
    const file = join(backupsDir(deps.root), done?.fileName ?? '');
    const zip = await readZip(file, {
      entries: 10_000,
      totalBytes: Number.MAX_SAFE_INTEGER,
      compressionRatio: 10_000,
    });
    const manifest = JSON.parse((await zip.buffer('manifest.json', 1 << 26)).toString('utf8'));
    const tampered = join(deps.root, `tampered-${randomUUID()}.zip`);
    const out = writeZip(tampered);
    for (const name of zip.names())
      if (name === 'manifest.json') {
        manifest.tables[0].rows += 1;
        await out.addJson(name, manifest);
      } else await out.addBuffer(name, await zip.buffer(name, Number.MAX_SAFE_INTEGER));
    await out.close();
    zip.close();
    await expect(verifyBackup(tampered, deps.storage)).rejects.toThrow('does not read back');

    const absent = {
      ...deps.storage,
      size: async () => null,
    };
    const checked = await verifyBackup(file, absent);
    expect(checked.missing.count).toBe(checked.files);
  });

  it('samples long file lists, counts storage errors apart and stops in time as incomplete (#794)', async () => {
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    await db.insert(feedbackAttachment).values(
      ids.map((id) => ({
        id,
        owner: 'test',
        kind: 'file' as const,
        name: 'a.txt',
        mime: 'text/plain',
        bytes: 1,
        expiresAt: new Date(Date.now() + 86_400_000),
      })),
    );
    for (const id of ids)
      await deps.storage.write(`feedback/${id}`, Buffer.from('x'), 'text/plain');
    try {
      const row = await startBackup(db, 'manual', null);
      const done = await runBackup(backupDeps(), row?.id as string);
      expect(done).toMatchObject({ status: 'ready', verifyComplete: true, unverifiedFiles: 0 });
      expect(done?.checkedFiles).toBe(done?.fileCount);
      const file = join(backupsDir(deps.root), done?.fileName ?? '');

      // Above the sample size, an even sample is looked up.
      const sampled = await verifyBackup(file, deps.storage, { sample: 1 });
      expect(sampled.files).toBeGreaterThanOrEqual(3);
      expect(sampled).toMatchObject({ checked: 1, complete: true });

      // An error is tried once more, then counted as unverified, never as missing.
      let calls = 0;
      const failing = {
        ...deps.storage,
        size: async () => {
          calls += 1;
          throw new Error('503 Slow Down');
        },
      };
      const erred = await verifyBackup(file, failing);
      expect(erred).toMatchObject({ checked: 0, unverified: erred.files, missing: { count: 0 } });
      expect(calls).toBe(2 * erred.files);
      let first = true;
      const flaky = {
        ...deps.storage,
        size: async (key: string) => {
          if (first) {
            first = false;
            throw new Error('timeout');
          }
          return deps.storage.size(key);
        },
      };
      expect(await verifyBackup(file, flaky)).toMatchObject({ unverified: 0, complete: true });

      // A storage that never answers: past the budget the backup is kept, unchecked, and the
      // next one can start.
      const hanging = { ...deps.storage, size: () => new Promise<number | null>(() => {}) };
      const slow = await startBackup(db, 'manual', null);
      const kept = await runBackup(
        { ...backupDeps(), storage: hanging, verifyBudgetMs: 300 },
        slow?.id as string,
      );
      expect(kept).toMatchObject({ status: 'ready', verifyComplete: false });
      expect(toBackup(kept as NonNullable<typeof kept>).verification).toMatchObject({
        complete: false,
      });
      const next = await startBackup(db, 'manual', null);
      expect(next).not.toBeNull();
      await runBackup(backupDeps(), next?.id as string);
    } finally {
      await db.delete(feedbackAttachment).where(inArray(feedbackAttachment.id, ids));
    }
  });

  it('starts a backup even when its audit record fails (#806)', async () => {
    await db.execute(sql`alter table audit_event rename to audit_event_off`);
    try {
      const started = await request('admin', 'POST', '/instance/backups');
      expect(started.statusCode).toBe(202);
      await deps.jobs.idle();
      const [latest] = InstanceBackups.parse(
        (await request('admin', 'GET', '/instance/backups')).json(),
      ).items;
      expect(latest).toMatchObject({ id: started.json().id, status: 'ready' });
    } finally {
      await db.execute(sql`alter table audit_event_off rename to audit_event`);
    }
  });

  it('runs one backup at a time', async () => {
    const running = await startBackup(db, 'manual', null);
    expect(running).not.toBeNull();
    expect(await startBackup(db, 'scheduled', null)).toBeNull();
    expect((await request('admin', 'POST', '/instance/backups')).statusCode).toBe(409);
    await runBackup(backupDeps(), running?.id as string);
  });

  it('needs a signed-in administrator, never a personal token', async () => {
    const created = await request('admin', 'POST', '/me/tokens', { name: 'scripts' });
    expect(created.statusCode).toBe(201);
    const bearer = { authorization: `Bearer ${created.json().token}`, origin: config.PUBLIC_URL };
    for (const [method, path] of [
      ['GET', '/instance/backups'],
      ['POST', '/instance/backups'],
      ['PATCH', '/instance/backups/settings'],
    ] as const) {
      const res = await app.inject({
        method,
        url: `/api/v1${path}`,
        headers: bearer,
        ...(method === 'PATCH' ? { payload: { retention: 3 } } : {}),
      });
      expect(res.statusCode, `${method} ${path}`).toBe(403);
    }
    expect((await request('admin', 'GET', '/instance/backups')).statusCode).toBe(200);
  });

  it('fails a backup whose COPY breaks off, instead of leaving it running', async () => {
    const fresh = await freshDatabase(config.DATABASE_URL, 'copy_fail');
    await runMigrations(fresh, migrations);
    const admin = postgres(fresh, { max: 1, onnotice: () => {} });
    await admin`create table zz_large as select g as id, repeat('x', 200) as pad
      from generate_series(1, 300000) g`;
    const client = postgres(fresh, { max: 2, onnotice: () => {} });
    const other = drizzle(client, { schema, casing: 'snake_case' });
    // The COPY of the large table is cancelled half-way, as a failing statement would be.
    let running = true;
    const killer = (async () => {
      while (running) {
        await admin`select pg_cancel_backend(pid) from pg_stat_activity
          where query ilike 'copy%zz_large%' and pid <> pg_backend_pid()`;
        await new Promise((r) => setTimeout(r, 5));
      }
    })();
    try {
      const row = await startBackup(other, 'manual', null);
      const done = await runBackup(
        { ...backupDeps(), db: other, databaseUrl: fresh },
        row?.id as string,
      );
      expect(done).toMatchObject({ status: 'failed' });
      const left = (await readdir(backupsDir(deps.root))).filter((f) => f.endsWith('.partial'));
      expect(left).toEqual([]);
    } finally {
      running = false;
      await killer;
      await admin.end({ timeout: 1 });
      await client.end({ timeout: 1 });
    }
  }, 60_000);

  it('rejects a COPY cancelled right as it starts without an unhandled error', async () => {
    const copy = postgres(config.DATABASE_URL, { max: 1, onnotice: () => {} });
    const unhandled: unknown[] = [];
    const onUncaught = (err: unknown) => unhandled.push(err);
    process.on('uncaughtException', onUncaught);
    process.on('unhandledRejection', onUncaught);
    try {
      await copy.unsafe(`
        create temp table zz_copy_in (x int);
        create function pg_temp.zz_cancel() returns trigger language plpgsql as
          'begin perform pg_cancel_backend(pg_backend_pid()); return null; end';
        create trigger zz_cancel before insert on zz_copy_in
          for each statement execute function pg_temp.zz_cancel();
      `);
      for (let i = 0; i < 50; i += 1) {
        // Cancelling in the first row or in a BEFORE STATEMENT trigger sends ErrorResponse
        // (57014) right after CopyOutResponse or CopyInResponse, so postgres.js may destroy the
        // stream on nextTick before await resumes. The 57014 assertion holds whichever way the
        // race goes: either guardCopyStream rejects before await, or consuming the stream does.
        const out = async () => {
          const stream = await copyReadable(
            copy.unsafe(
              'copy (select pg_cancel_backend(pg_backend_pid()), g from generate_series(1, 10) g) to stdout',
            ),
          );
          for await (const _ of stream);
        };
        await expect(out()).rejects.toMatchObject({ code: '57014' });

        const into = async () => {
          const sink = await copyWritable(copy.unsafe('copy zz_copy_in from stdin'));
          await pipeline(Readable.from(['1\n']), sink);
        };
        await expect(into()).rejects.toMatchObject({ code: '57014' });
      }
      expect(unhandled).toEqual([]);
    } finally {
      process.off('uncaughtException', onUncaught);
      process.off('unhandledRejection', onUncaught);
      await copy.end({ timeout: 1 });
    }
  }, 60_000);

  it('finishes a backup whose large tables fill the COPY streams', async () => {
    const fresh = await freshDatabase(config.DATABASE_URL, 'large_tables');
    await runMigrations(fresh, migrations);
    const admin = postgres(fresh, { max: 1, onnotice: () => {} });
    await admin`create table zz_large as select g as id, repeat('x', 200) as pad
      from generate_series(1, 300000) g`;
    await admin`create table zz_after (id int)`;
    await admin`insert into zz_after values (1)`;
    await admin.end();
    const client = postgres(fresh, { max: 2, onnotice: () => {} });
    const other = drizzle(client, { schema, casing: 'snake_case' });
    try {
      const row = await startBackup(other, 'manual', null);
      const done = await runBackup(
        { ...backupDeps(), db: other, databaseUrl: fresh, stallMs: 20_000 },
        row?.id as string,
      );
      expect(done).toMatchObject({ status: 'ready', failure: null });
    } finally {
      await client.end({ timeout: 1 });
    }
  }, 60_000);

  it('backs up replies to replies parents first, and refuses boards in a cycle', async () => {
    const fresh = await freshDatabase(config.DATABASE_URL, 'orders');
    await runMigrations(fresh, migrations);
    const admin = postgres(fresh, { max: 1, onnotice: () => {} });
    const [p] = await admin`insert into project (name, position) values ('Last Train', 'a0')
      returning id`;
    const [root] = await admin`insert into board (project_id, title, position)
      values (${p?.id}, 'Last Train', 'a0') returning id`;
    // Ids chosen so that the reply to a reply sorts before the reply it answers.
    const start = '00000000-0000-4000-8000-00000000000a';
    const reply = 'ffffffff-ffff-4fff-8fff-fffffffffff1';
    const nested = '11111111-1111-4111-8111-111111111111';
    await admin`insert into comment (id, project_id, board_id, body) values
      (${start}, ${p?.id}, ${root?.id}, 'Which platform?')`;
    await admin`insert into comment (id, project_id, board_id, thread_id, body) values
      (${reply}, ${p?.id}, ${root?.id}, ${start}, 'Four')`;
    await admin`insert into comment (id, project_id, board_id, thread_id, body) values
      (${nested}, ${p?.id}, ${root?.id}, ${reply}, 'Sure?')`;
    const client = postgres(fresh, { max: 2, onnotice: () => {} });
    const other = drizzle(client, { schema, casing: 'snake_case' });
    const run = async () => {
      const row = await startBackup(other, 'manual', null);
      return runBackup({ ...backupDeps(), db: other, databaseUrl: fresh }, row?.id as string);
    };
    try {
      const done = await run();
      expect(done).toMatchObject({ status: 'ready' });
      // It restores: every comment comes after the one it answers.
      const target = await freshDatabase(config.DATABASE_URL, 'orders_restore');
      const report = await restoreBackup({
        file: join(backupsDir(deps.root), done?.fileName as string),
        databaseUrl: target,
        migrationsFolder: migrations,
        storage: deps.storage,
        tmpDir: join(deps.root, 'tmp'),
        log,
      });
      expect(report.rows).toBeGreaterThan(0);

      // Two boards that are each other's parent: no root reaches them.
      const [a] = await admin`insert into board (project_id, parent_board_id, title, position)
        values (${p?.id}, ${root?.id}, 'A', 'a1') returning id`;
      const [b] = await admin`insert into board (project_id, parent_board_id, title, position)
        values (${p?.id}, ${a?.id}, 'B', 'a2') returning id`;
      await admin`update board set parent_board_id = ${b?.id} where id = ${a?.id}`;
      expect(await run()).toMatchObject({ status: 'failed', failure: 'inconsistent' });
    } finally {
      await admin.end({ timeout: 1 });
      await client.end({ timeout: 1 });
    }
  }, 60_000);

  it('leaves the playable copies of videos and the collab epoch out, as they are made again', async () => {
    const fresh = await freshDatabase(config.DATABASE_URL, 'proxies');
    await runMigrations(fresh, migrations);
    const admin = postgres(fresh, { max: 1, onnotice: () => {} });
    const [p] = await admin`insert into project (name, position) values ('Rushes', 'a0')
      returning id`;
    const [a] = await admin`insert into asset (project_id, kind, mime, filename, size,
      storage_key, status, proxy_status, proxy_progress)
      values (${p?.id}, 'video', 'video/quicktime', 'A001.mov', 10, 'originals/x', 'ready',
        'ready', 100) returning id`;
    await admin`insert into asset_variant (asset_id, size, width, height, storage_key) values
      (${a?.id}, '256', 256, 144, ${`variants/${a?.id}/256.webp`}),
      (${a?.id}, 'proxy', 1920, 1080, ${`variants/${a?.id}/proxy.mp4`})`;
    // The running collab process's fencing token: a restored instance takes a new one (F-24).
    await admin`insert into collab_epoch (id, epoch) values (1, 7)`;
    const client = postgres(fresh, { max: 2, onnotice: () => {} });
    const other = drizzle(client, { schema, casing: 'snake_case' });
    const target = await freshDatabase(config.DATABASE_URL, 'proxies_restore');
    const restored = postgres(target, { max: 1, onnotice: () => {} });
    try {
      const row = await startBackup(other, 'manual', null);
      const done = await runBackup(
        { ...backupDeps(), db: other, databaseUrl: fresh },
        row?.id as string,
      );
      expect(done).toMatchObject({ status: 'ready', fileCount: 2 });
      const report = await restoreBackup({
        file: join(backupsDir(deps.root), done?.fileName as string),
        databaseUrl: target,
        migrationsFolder: migrations,
        storage: deps.storage,
        tmpDir: join(deps.root, 'tmp'),
        log,
      });
      expect(report.files.listed).toBe(2);
      const sizes = await restored`select size from asset_variant`;
      expect(sizes.map((v) => v.size)).toEqual(['256']);
      const [back] = await restored`select proxy_status, proxy_progress from asset`;
      expect(back).toEqual({ proxy_status: 'skipped', proxy_progress: null });
      expect(await restored`select epoch from collab_epoch`).toHaveLength(0);
      // The storage totals are built once from the restored files, with the triggers on again.
      const totals = await restored`select user_id, bytes::int, pending_bytes::int
        from storage_total`;
      expect([...totals]).toEqual([{ user_id: null, bytes: 10, pending_bytes: 0 }]);
      const [on] = await restored`select count(*)::int as n from pg_trigger
        where tgname like '%storage_total%' and tgenabled = 'O'`;
      expect(on?.n).toBe(10);
    } finally {
      await admin.end({ timeout: 1 });
      await client.end({ timeout: 1 });
      await restored.end({ timeout: 1 });
    }
  }, 60_000);

  it('puts the files in the archive when asked, verifies them and restores them (#899)', async () => {
    const fresh = await freshDatabase(config.DATABASE_URL, 'media');
    await runMigrations(fresh, migrations);
    const admin = postgres(fresh, { max: 1, onnotice: () => {} });
    const files = localStorage(join(tempDir('media-files-'), 'files'));
    // Another folder than DATA_DIR/backups: BACKUP_DIR.
    const backupDir = join(tempDir('media-backups-'), 'elsewhere');
    await checkBackupDir(backupDir);
    const original = Buffer.from('frame 1 of a long take'.repeat(1000));
    const thumb = Buffer.from('a small picture');
    const [p] = await admin`insert into project (name, position) values ('Rushes', 'a0')
      returning id`;
    const [a] = await admin`insert into asset (project_id, kind, mime, filename, size,
      storage_key, status, animated) values (${p?.id}, 'image', 'image/gif', 'loop.gif',
      ${original.length}, 'originals/still', 'ready', true) returning id`;
    // Moving thumbnails stop at 1024 px and have no rows.
    for (const [size, height] of [
      ['256', 144],
      ['2048', 1152],
    ] as const)
      await admin`insert into asset_variant (asset_id, size, width, height, storage_key, bytes)
        values (${a?.id}, ${size}, ${Number(size)}, ${height},
          ${`variants/${a?.id}/${size}.webp`}, ${thumb.length})`;
    const moving = Buffer.from('a small moving picture');
    await files.write('originals/still', original, 'image/png');
    await files.write(`variants/${a?.id}/256.webp`, thumb, 'image/webp');
    await files.write(`variants/${a?.id}/2048.webp`, thumb, 'image/webp');
    await files.write(`variants/${a?.id}/256-animated.webp`, moving, 'image/webp');
    await admin`insert into instance_setting (key, value)
      values ('backup', ${admin.json({ includeMedia: true })})`;
    const client = postgres(fresh, { max: 2, onnotice: () => {} });
    const other = drizzle(client, { schema, casing: 'snake_case' });
    const target = await freshDatabase(config.DATABASE_URL, 'media_restore');
    try {
      const row = await startBackup(other, 'manual', null);
      const done = await runBackup(
        { ...backupDeps(), db: other, databaseUrl: fresh, storage: files, backupDir },
        row?.id as string,
      );
      expect(done).toMatchObject({ status: 'ready', mediaCount: 4, verifyComplete: true });
      const mediaBytes = original.length + 2 * thumb.length + moving.length;
      expect(done?.mediaBytes).toBe(mediaBytes);
      expect(toBackup(done as NonNullable<typeof done>).media).toEqual({
        count: 4,
        bytes: mediaBytes,
      });
      const file = join(backupDir, done?.fileName as string);

      // Verification reads every file back: a file whose bytes changed fails it.
      const source = await readZip(file, {
        entries: 10_000,
        totalBytes: Number.MAX_SAFE_INTEGER,
        compressionRatio: 10_000,
      });
      const tampered = join(backupDir, 'tampered.zip');
      try {
        const writer = writeZip(tampered);
        for (const name of source.names()) {
          const data = await source.buffer(name, 1024 ** 3);
          await writer.addBuffer(
            name,
            name === 'media/originals/still' ? Buffer.alloc(data.length, 1) : data,
          );
        }
        await writer.close();
      } finally {
        source.close();
      }
      await expect(verifyBackup(tampered, files)).rejects.toThrow(
        /originals\/still does not read back/,
      );

      // A new server with empty storage: the restore puts the files back.
      const empty = localStorage(join(tempDir('media-empty-'), 'files'));
      const report = await restoreBackup({
        file,
        databaseUrl: target,
        migrationsFolder: migrations,
        storage: empty,
        tmpDir: join(deps.root, 'tmp'),
        log,
      });
      expect(report.files).toMatchObject({ listed: 4, restored: 4, failed: 0, missing: 0 });
      expect(await readAll(await empty.read('originals/still'))).toEqual(original);
      expect(await readAll(await empty.read(`variants/${a?.id}/256-animated.webp`))).toEqual(
        moving,
      );
      expect(await readAll(await empty.read(`variants/${a?.id}/256.webp`))).toEqual(thumb);

      // A damaged archive is read back whole first: it never touches the database.
      const untouched = await freshDatabase(config.DATABASE_URL, 'media_damaged');
      await expect(
        restoreBackup({
          file: tampered,
          databaseUrl: untouched,
          migrationsFolder: migrations,
          storage: localStorage(join(tempDir('media-none-'), 'files')),
          tmpDir: join(deps.root, 'tmp'),
          log,
        }),
      ).rejects.toThrow(/originals\/still does not read back/);
      const check = postgres(untouched, { max: 1, onnotice: () => {} });
      try {
        const [tables] = await check`select count(*)::int as n from information_schema.tables
          where table_schema = 'public'`;
        expect(tables?.n).toBe(0);
      } finally {
        await check.end({ timeout: 1 });
      }

      // A file removed between its lookup and its read is left out as missing, a file rewritten
      // meanwhile goes in as read: the backup is kept and verified either way.
      let looked = false;
      const changing = {
        ...files,
        size: async (key: string) => {
          if (key !== 'originals/still') return files.size(key);
          if (looked) return null;
          looked = true;
          return original.length;
        },
        read: async (key: string) =>
          key === 'originals/still'
            ? files.read('originals/gone')
            : key.startsWith('variants/')
              ? streamOf(Buffer.from('a rewritten picture'))
              : files.read(key),
      };
      const again = await startBackup(other, 'manual', null);
      const partial = await runBackup(
        { ...backupDeps(), db: other, databaseUrl: fresh, storage: changing, backupDir },
        again?.id as string,
      );
      expect(partial).toMatchObject({
        status: 'ready',
        mediaCount: 3,
        verifyComplete: true,
        missingFiles: 1,
      });
      expect(partial?.mediaBytes).toBe(3 * 'a rewritten picture'.length);

      // More files than a restore can read: refused before anything is written. Every file of
      // the archive counts, the moving thumbnail too.
      const limited = async (mediaFilesMax: number) => {
        const next = await startBackup(other, 'manual', null);
        return runBackup(
          {
            ...backupDeps(),
            db: other,
            databaseUrl: fresh,
            storage: files,
            backupDir,
            mediaFilesMax,
          },
          next?.id as string,
        );
      };
      expect(await limited(3)).toMatchObject({ status: 'failed', failure: 'internal' });
      expect(await limited(4)).toMatchObject({ status: 'ready', mediaCount: 4 });
      const [estimate] = await admin.unsafe(MEDIA_BYTES);
      expect(estimate).toEqual({
        files: 4,
        n: String(original.length + 2 * thumb.length + 512 * 1024),
      });
      expect((await readdir(backupDir)).filter((n) => n.endsWith('.partial'))).toEqual([]);
    } finally {
      await admin.end({ timeout: 1 });
      await client.end({ timeout: 1 });
    }
  }, 60_000);

  it('keeps a live but quiet backup when another worker starts', async () => {
    const fresh = await freshDatabase(config.DATABASE_URL, 'quiet');
    await runMigrations(fresh, migrations);
    const locker = postgres(fresh, { max: 1, onnotice: () => {} });
    await locker`create table zz_locked (id int)`;
    const client = postgres(fresh, { max: 3, onnotice: () => {} });
    const other = drizzle(client, { schema, casing: 'snake_case' });
    const reserved = await locker.reserve();
    await reserved`begin`;
    await reserved`lock table zz_locked in access exclusive mode`;
    try {
      const row = await startBackup(other, 'manual', null);
      // No data moves while the COPY waits; the process is alive all the same.
      const running = runBackup(
        { ...backupDeps(), db: other, databaseUrl: fresh, stallMs: 30_000, heartbeatMs: 100 },
        row?.id as string,
      );
      await new Promise((r) => setTimeout(r, 1500));
      // A worker starting now reaps rows silent for longer than a second: not this one.
      expect(await reapStaleBackups(other, 1000)).toBe(0);
      await reserved`rollback`;
      expect(await running).toMatchObject({ status: 'ready', failure: null });
    } finally {
      reserved.release();
      await locker.end({ timeout: 1 });
      await client.end({ timeout: 1 });
    }
  }, 60_000);

  it('keeps the archive when the copy to the bucket fails, as not copied', async () => {
    const failing = {
      ...deps.storage,
      async writeStream() {
        throw new Error('bucket down');
      },
    };
    const row = await startBackup(db, 'manual', null);
    const done = await runBackup(
      {
        ...backupDeps(),
        remote: { storage: failing, prefix: BUCKET_PREFIX, label: 'test', destination: 'test' },
      },
      row?.id as string,
    );
    expect(done).toMatchObject({ status: 'ready', copiedToBucket: false });
    expect(existsSync(join(backupsDir(deps.root), done?.fileName as string))).toBe(true);
  });

  it('never turns a backup marked over by someone else into ready', async () => {
    const row = await startBackup(db, 'manual', null);
    const id = row?.id as string;
    // While the archive is copied, another process decides this backup is over.
    const meanwhile = {
      ...deps.storage,
      async writeStream() {
        await db
          .update(instanceBackup)
          .set({ status: 'failed', failure: 'interrupted', finishedAt: new Date() })
          .where(eq(instanceBackup.id, id));
      },
    };
    expect(
      await runBackup(
        {
          ...backupDeps(),
          storage: meanwhile,
          remote: { storage: meanwhile, prefix: BUCKET_PREFIX, label: 'test', destination: 'test' },
        },
        id,
      ),
    ).toBeNull();
    const [after] = await db.select().from(instanceBackup).where(eq(instanceBackup.id, id));
    expect(after).toMatchObject({ status: 'failed', failure: 'interrupted' });
    // No row points to the archive it wrote: it is removed rather than left outside retention.
    expect(readdirSync(backupsDir(deps.root)).filter((n) => n.includes(id.slice(0, 8)))).toEqual(
      [],
    );
  });

  it('leaves a backup to the run that still beats for it, and takes over a silent one (#810)', async () => {
    const row = await startBackup(db, 'manual', null);
    const id = row?.id as string;
    // Beaten by a run without a run id (an older version still running): skipped too.
    await db
      .update(instanceBackup)
      .set({ heartbeatAt: sql`now() + interval '1 second'` })
      .where(eq(instanceBackup.id, id));
    expect(await runBackup(backupDeps(), id)).toBeNull();
    // Claimed by a live run elsewhere: a job delivered again skips it.
    await db
      .update(instanceBackup)
      .set({ runId: randomUUID(), heartbeatAt: new Date() })
      .where(eq(instanceBackup.id, id));
    expect(await runBackup(backupDeps(), id)).toBeNull();
    expect(
      (await db.select().from(instanceBackup).where(eq(instanceBackup.id, id)))[0],
    ).toMatchObject({
      status: 'running',
    });
    // That run went quiet a few minutes ago: its worker died, this one finishes the backup.
    await db
      .update(instanceBackup)
      .set({ heartbeatAt: new Date(Date.now() - 5 * 60 * 1000) })
      .where(eq(instanceBackup.id, id));
    expect(await runBackup(backupDeps(), id)).toMatchObject({ status: 'ready' });
  });

  it('fails a backup that stops moving as stalled, with its reason', async () => {
    const fresh = await freshDatabase(config.DATABASE_URL, 'stalled');
    await runMigrations(fresh, migrations);
    const locker = postgres(fresh, { max: 1, onnotice: () => {} });
    await locker`create table zz_locked (id int)`;
    const client = postgres(fresh, { max: 2, onnotice: () => {} });
    const other = drizzle(client, { schema, casing: 'snake_case' });
    // Another session holds the table: the COPY waits and no data ever moves.
    const reserved = await locker.reserve();
    await reserved`begin`;
    await reserved`lock table zz_locked in access exclusive mode`;
    try {
      const row = await startBackup(other, 'manual', null);
      const done = await runBackup(
        { ...backupDeps(), db: other, databaseUrl: fresh, stallMs: 400 },
        row?.id as string,
      );
      expect(done).toMatchObject({ status: 'failed', failure: 'stalled' });
      const left = (await readdir(backupsDir(deps.root))).filter((f) => f.endsWith('.partial'));
      expect(left).toEqual([]);
    } finally {
      await reserved`rollback`;
      reserved.release();
      await locker.end({ timeout: 1 });
      await client.end({ timeout: 1 });
    }
  }, 60_000);

  it('never works on a backup that is no longer running (a job run again)', async () => {
    const row = await startBackup(db, 'manual', null);
    await db
      .update(instanceBackup)
      .set({ status: 'failed', failure: 'interrupted', finishedAt: new Date() })
      .where(eq(instanceBackup.id, row?.id as string));
    const before = (await readdir(backupsDir(deps.root))).length;
    expect(await runBackup(backupDeps(), row?.id as string)).toBeNull();
    const [after] = await db
      .select()
      .from(instanceBackup)
      .where(eq(instanceBackup.id, row?.id as string));
    expect(after).toMatchObject({ status: 'failed', failure: 'interrupted', fileName: null });
    expect((await readdir(backupsDir(deps.root))).length).toBe(before);
  });

  it('lists a backup left running by a dead process as interrupted', async () => {
    const stuck = await startBackup(db, 'manual', null);
    await db
      .update(instanceBackup)
      .set({ heartbeatAt: new Date(Date.now() - STALE_MS - 1000) })
      .where(eq(instanceBackup.id, stuck?.id as string));
    const list = InstanceBackups.parse((await request('admin', 'GET', '/instance/backups')).json());
    expect(list.items.find((b) => b.id === stuck?.id)).toMatchObject({
      status: 'failed',
      failure: 'interrupted',
    });
  });

  it('lets the next backup run when a running one stopped beating', async () => {
    const stuck = await startBackup(db, 'manual', null);
    await db
      .update(instanceBackup)
      .set({ heartbeatAt: new Date(Date.now() - STALE_MS - 1000) })
      .where(eq(instanceBackup.id, stuck?.id as string));
    const next = await startBackup(db, 'scheduled', null);
    expect(next).not.toBeNull();
    const [old] = await db
      .select()
      .from(instanceBackup)
      .where(eq(instanceBackup.id, stuck?.id as string));
    expect(old).toMatchObject({ status: 'failed', failure: 'interrupted' });
    await runBackup(backupDeps(), next?.id as string);
  });

  it('keeps only the configured number of backups', async () => {
    await request('admin', 'PATCH', '/instance/backups/settings', { retention: 1 });
    const row = await startBackup(db, 'manual', null);
    const done = await runBackup(backupDeps(), row?.id as string);
    expect(done?.status).toBe('ready');
    const rows = await db.select().from(instanceBackup);
    const kept = rows.filter((r) => r.status === 'ready' && r.removedAt === null);
    expect(kept.map((r) => r.id)).toEqual([row?.id]);
    for (const r of rows.filter((r) => r.removedAt !== null))
      expect(existsSync(join(backupsDir(deps.root), r.fileName ?? ''))).toBe(false);
  });

  it('copies, retains, retries and restores over a change of bucket', async () => {
    const bucket = (name: string): BackupRemote => ({
      storage: localStorage(join(tempDir('bucket-'), name)),
      prefix: BUCKET_PREFIX,
      label: name,
      destination: name,
    });
    await backupChain('chain', bucket('first'), bucket('second'));
  }, 60_000);

  it('keeps the last copy in a bucket until a newer one lands there', async () => {
    const bucket = (name: string): BackupRemote => ({
      storage: localStorage(join(tempDir('bucket-'), name)),
      prefix: BUCKET_PREFIX,
      label: name,
      destination: name,
    });
    await lastCopyKept('last_copy', bucket('first'), bucket('second'));
  }, 60_000);

  it('keeps the last copy of an earlier version too, once found in the bucket', async () => {
    const at = await smallInstance('last_legacy');
    try {
      const storage = localStorage(join(tempDir('bucket-'), 'files'));
      const remote = { storage, prefix: BUCKET_PREFIX, label: 'test', destination: 'test' };
      const days = [1, 2, 3];
      await at.db.insert(instanceBackup).values(
        days.map((day) => ({
          trigger: 'scheduled' as const,
          status: 'ready' as const,
          fileName: `day-${day}.zip`,
          copiedToBucket: true,
          startedAt: new Date(Date.now() - day * 86_400_000),
        })),
      );
      const key = (day: number) => `${BUCKET_PREFIX}day-${day}.zip`;
      for (const day of days)
        await storage.write(key(day), Buffer.from('x'.repeat(day)), 'application/zip');
      const sizes = () => Promise.all(days.map((day) => storage.size(key(day))));
      // The bucket cannot even say what it has: nothing goes.
      const silent = { ...storage, size: () => Promise.reject(new Error('timeout')) };
      await at.run(noUploads({ ...remote, storage: silent }));
      expect(await sizes()).toEqual([1, 2, 3]);
      await at.run(noUploads(remote));
      expect(await sizes()).toEqual([1, null, null]);
      expect(
        (await at.db.select().from(instanceBackup)).map((r) => r.failure).filter(Boolean),
      ).toEqual([]);
      await at.run(remote);
      expect(await sizes()).toEqual([null, null, null]);
    } finally {
      await at.close();
    }
  });

  it('removes a copy of unknown bucket only where it finds it', async () => {
    const at = await smallInstance('unknown_bucket');
    try {
      // Written before destinations were recorded: one copy is in this bucket, one is not.
      const storage = localStorage(join(tempDir('bucket-'), 'files'));
      const old = await at.db
        .insert(instanceBackup)
        .values(
          ['here', 'elsewhere', 'elsewhere-older'].map((name, i) => ({
            trigger: 'scheduled' as const,
            status: 'ready' as const,
            fileName: `${name}.zip`,
            copiedToBucket: true,
            // Old enough for its row to go, if its copy were not left.
            startedAt: new Date(Date.now() - (name === 'here' ? 1 : 200 + i) * 86_400_000),
          })),
        )
        .returning();
      await storage.write(`${BUCKET_PREFIX}here.zip.age`, Buffer.from('x'), 'application/zip');
      await at.run({ storage, prefix: BUCKET_PREFIX, label: 'test', destination: 'test' });
      expect(await storage.size(`${BUCKET_PREFIX}here.zip.age`)).toBeNull();
      expect(await at.read(old[0]?.id as string)).toMatchObject({ failure: null });
      // The newest of those not found may be the last one in an earlier bucket: kept.
      expect(await at.read(old[1]?.id as string)).toMatchObject({ failure: null });
      expect(await at.read(old[2]?.id as string)).toMatchObject({ failure: COPY_NOT_REMOVED });
    } finally {
      await at.close();
    }
  });

  it('tries again the copy of a backup marked over while it was copied', async () => {
    const at = await smallInstance('marked_over');
    try {
      const storage = localStorage(join(tempDir('bucket-'), 'files'));
      const remote = { storage, prefix: BUCKET_PREFIX, label: 'test', destination: 'test' };
      const row = await startBackup(at.db, 'manual', null);
      const id = row?.id as string;
      const meanwhile = {
        ...storage,
        async writeStream(...args: Parameters<typeof storage.writeStream>) {
          await storage.writeStream(...args);
          await at.db
            .update(instanceBackup)
            .set({ status: 'failed', failure: 'interrupted' })
            .where(eq(instanceBackup.id, id));
        },
        remove: () => Promise.reject(new Error('503 Slow Down')),
      };
      await runBackup(
        {
          db: at.db,
          storage: at.storage,
          backupDir: at.backupDir,
          migrationsFolder: migrations,
          remote: { ...remote, storage: meanwhile },
          databaseUrl: at.databaseUrl,
          log: at.log,
        },
        id,
      );
      const key = `${BUCKET_PREFIX}${(await at.read(id))?.fileName}`;
      expect(await storage.size(key)).toBeGreaterThan(0);
      await at.run(remote);
      expect(await storage.size(key)).toBeNull();
      expect(await at.read(id)).toMatchObject({ status: 'failed', failure: 'interrupted' });
    } finally {
      await at.close();
    }
  });

  it('never overwrites a takeover run or orphans its archive', async () => {
    const at = await smallInstance('takeover_race');
    try {
      const storage = localStorage(join(tempDir('bucket-'), 'files'));
      const remote: BackupRemote = {
        storage,
        prefix: BUCKET_PREFIX,
        label: 'test',
        destination: 'test',
      };
      // Keep 2 backups so a follow-up run does not evict Run 2's archive while retrying orphans.
      await at.db
        .update(instanceSetting)
        .set({ value: { retention: 2 } })
        .where(eq(instanceSetting.key, 'backup'));
      const row = await startBackup(at.db, 'manual', null);
      const id = row?.id as string;

      let releaseRun1!: () => void;
      const run1Paused = new Promise<void>((resolve) => {
        releaseRun1 = resolve;
      });
      let signalEntered!: () => void;
      const enteredBucket = new Promise<void>((resolve) => {
        signalEntered = resolve;
      });
      let run1Key = '';
      // Bucket refuses Run 1's immediate cleanup so the orphan fallback is exercised too.
      const slowAndRefusing = {
        ...storage,
        async writeStream(key: string, body: Readable, contentType: string) {
          run1Key = key;
          signalEntered();
          await run1Paused;
          return storage.writeStream(key, body, contentType);
        },
        remove: () => Promise.reject(new Error('503 Slow Down')),
      };

      const run1 = runBackup(
        {
          db: at.db,
          storage: at.storage,
          backupDir: at.backupDir,
          migrationsFolder: migrations,
          remote: { ...remote, storage: slowAndRefusing },
          databaseUrl: at.databaseUrl,
          log: at.log,
        },
        id,
      );
      await enteredBucket;

      // Heartbeat goes stale past TAKEOVER_MS, so Run 2 takes over and finishes first.
      await at.db
        .update(instanceBackup)
        .set({ heartbeatAt: new Date(Date.now() - 120_000) })
        .where(eq(instanceBackup.id, id));
      await new Promise((r) => setTimeout(r, 1100));
      const run2 = await runBackup(
        {
          db: at.db,
          storage: at.storage,
          backupDir: at.backupDir,
          migrationsFolder: migrations,
          remote,
          databaseUrl: at.databaseUrl,
          log: at.log,
        },
        id,
      );
      expect(run2).toMatchObject({ status: 'ready', copiedToBucket: true, removedAt: null });
      const run2File = run2?.fileName as string;

      releaseRun1();
      expect(await run1).toBeNull();

      // Run 2's row and archive on disk + in bucket stay intact; Run 1's local file is gone.
      const after = await at.read(id);
      expect(after).toMatchObject({ status: 'ready', fileName: run2File, removedAt: null });
      const filesOnDisk = await readdir(at.backupDir);
      expect(filesOnDisk).toEqual([run2File]);
      expect(await storage.size(`${BUCKET_PREFIX}${run2File}`)).toBeGreaterThan(0);
      expect(await storage.size(run1Key)).toBeGreaterThan(0);

      // Next backup's retention cleans up Run 1's orphaned bucket copy without touching Run 2.
      await at.run(remote);
      expect(await storage.size(run1Key)).toBeNull();
      expect(await storage.size(`${BUCKET_PREFIX}${run2File}`)).toBeGreaterThan(0);
      expect(await at.read(id)).toMatchObject({
        status: 'ready',
        fileName: run2File,
        removedAt: null,
      });
    } finally {
      await at.close();
    }
  }, 60_000);

  it('keeps listing an archive it cannot remove, and goes on with the others', async () => {
    const at = await smallInstance('stuck_archive');
    try {
      const first = await at.run(null);
      const [stuck] = await at.db
        .insert(instanceBackup)
        .values({
          trigger: 'scheduled',
          status: 'ready',
          fileName: 'stuck.zip',
          startedAt: new Date(Date.now() - 1000),
        })
        .returning();
      // A folder cannot be removed as a file: it stands for a disk that refuses.
      await mkdir(join(at.backupDir, 'stuck.zip'));
      await at.run(null);
      expect((await at.read(stuck?.id as string))?.removedAt).toBeNull();
      expect((await at.read(first.id))?.removedAt).not.toBeNull();
      expect(existsSync(join(at.backupDir, first.fileName as string))).toBe(false);
    } finally {
      await at.close();
    }
  });

  it('restores into an empty database with the same data, and refuses a used one', async () => {
    const [row] = await db
      .select()
      .from(instanceBackup)
      .where(and(eq(instanceBackup.status, 'ready'), isNull(instanceBackup.removedAt)));
    const file = join(backupsDir(deps.root), row?.fileName as string);
    const restore = (databaseUrl: string) =>
      restoreBackup({
        file,
        databaseUrl,
        migrationsFolder: migrations,
        storage: deps.storage,
        tmpDir: join(deps.root, 'tmp'),
        log,
      });
    await expect(restore(config.DATABASE_URL)).rejects.toThrow(/not empty/);

    // A freshly started database with no users (only startup rows like videoEncoder) is also
    // refused before anything is written instead of failing mid-COPY with a duplicate key error.
    const started = await freshDatabase(config.DATABASE_URL, 'restore_started');
    await runMigrations(started, migrations);
    const { db: startedDb, sql: startedSql } = createDatabase(started, 1);
    try {
      await startedDb.insert(instanceSetting).values({
        key: 'videoEncoder',
        value: { backend: 'software', label: 'Software (libx264)' },
      });
      await expect(restore(started)).rejects.toThrow(/not empty/);
      const [people] = await startedSql<{ n: number }[]>`select count(*)::int as n from "user"`;
      expect(people?.n).toBe(0);
      const settings = await startedDb.select().from(instanceSetting);
      expect(settings.map((s) => s.key)).toEqual(['videoEncoder']);
    } finally {
      await startedSql.end({ timeout: 1 });
    }

    const fresh = await freshDatabase(config.DATABASE_URL, 'restore');
    const report = await restore(fresh);
    expect(report.rows).toBeGreaterThan(0);
    expect(report.files).toMatchObject({ missing: 0 });
    const { db: restored, sql: restoredClient } = createDatabase(fresh, 1);
    try {
      const count = async (d: typeof db, table: string) =>
        (await d.execute<{ n: number }>(sql.raw(`select count(*)::int as n from "${table}"`)))[0]
          ?.n;
      for (const table of [
        'user',
        'account',
        'project',
        'project_member',
        'board',
        'board_doc',
        'comment',
        'instance_setting',
      ])
        expect(await count(restored, table), table).toBe(await count(db, table));
      const [a] = await db.select().from(boardDoc).where(eq(boardDoc.boardId, rootBoardId));
      const [b] = await restored.select().from(boardDoc).where(eq(boardDoc.boardId, rootBoardId));
      expect(b?.state).toEqual(a?.state);
      // Bookkeeping of backups is not carried over: the restored instance starts clean.
      expect(await count(restored, 'instance_backup')).toBe(0);
      // The search index is rebuilt from the documents by the startup backfill.
      expect(await count(restored, 'board_element_index')).toBe(0);
      const [indexed] = await restored.select().from(boardDoc);
      expect(indexed?.indexedAt).toBeNull();
    } finally {
      await restoredClient.end({ timeout: 1 });
    }
  });

  it('fails a restore whose archive lacks a table entry, rolling back with no COPY left open', async () => {
    const [row] = await db
      .select()
      .from(instanceBackup)
      .where(and(eq(instanceBackup.status, 'ready'), isNull(instanceBackup.removedAt)));
    const file = join(backupsDir(deps.root), row?.fileName as string);
    // The same archive without the entry of its last table: the manifest still lists it, so the
    // restore opens the COPY FROM for that table, then fails to open the entry.
    const source = await readZip(file, {
      entries: 10_000,
      totalBytes: Number.MAX_SAFE_INTEGER,
      compressionRatio: 10_000,
    });
    const broken = join(deps.root, 'tmp', 'missing-entry.zip');
    try {
      const manifest = JSON.parse(
        (await source.buffer('manifest.json', 64 * 1024 * 1024)).toString(),
      );
      const dropped = manifest.tables.at(-1).entry as string;
      await mkdir(join(deps.root, 'tmp'), { recursive: true });
      const writer = writeZip(broken);
      for (const name of source.names())
        if (name !== dropped) await writer.addBuffer(name, await source.buffer(name, 1024 ** 3));
      await writer.close();
    } finally {
      source.close();
    }

    const fresh = await freshDatabase(config.DATABASE_URL, 'restore_missing');
    // Before the fix the open COPY made the ROLLBACK hang or fail with COPY_IN_PROGRESS. Read
    // back first, the archive would be refused before the load: this checks the load itself.
    await expect(
      restoreBackup({
        file: broken,
        databaseUrl: fresh,
        migrationsFolder: migrations,
        storage: deps.storage,
        tmpDir: join(deps.root, 'tmp'),
        log,
        skipVerify: true,
      }),
    ).rejects.toMatchObject({ reason: 'invalid_archive', message: /Missing entry/ });
    const { sql: after } = createDatabase(fresh, 1);
    try {
      const [people] = await after<{ n: number }[]>`select count(*)::int as n from "user"`;
      expect(people?.n).toBe(0);
    } finally {
      await after.end({ timeout: 1 });
    }
  });
});

// Against RustFS or another S3 server, as the storage tests: S3_TEST_ENDPOINT and friends.
const s3Endpoint = process.env.S3_TEST_ENDPOINT;
describe.skipIf(!url || !s3Endpoint)('backups with files in S3 (needs S3_TEST_ENDPOINT)', () => {
  it('copies the archive to backups/ in the bucket and removes it with retention', async () => {
    const config = loadConfig({
      PUBLIC_URL: 'http://localhost:3000',
      DATABASE_URL: url as string,
      AUTH_SECRET: 'test-secret-test-secret-test-secret-0123',
      STORAGE_DRIVER: 's3',
      S3_ENDPOINT: s3Endpoint,
      S3_BUCKET: process.env.S3_TEST_BUCKET ?? 'inkadra',
      S3_ACCESS_KEY_ID: process.env.S3_TEST_ACCESS_KEY_ID,
      S3_SECRET_ACCESS_KEY: process.env.S3_TEST_SECRET_ACCESS_KEY,
      S3_FORCE_PATH_STYLE: 'true',
    });
    const { db, sql: client } = createDatabase(config.DATABASE_URL, 2);
    const log = pino({ level: 'silent' });
    try {
      await runMigrations(config.DATABASE_URL, migrations);
      await db.execute(sql`truncate table instance_backup`);
      const storage = createStorage(config);
      const deps = {
        db,
        storage,
        backupDir: backupsDir(testDeps(db, log).root),
        migrationsFolder: migrations,
        remote: { storage, prefix: BUCKET_PREFIX, label: 'test', destination: 'test' },
        databaseUrl: config.DATABASE_URL,
        log,
      };
      const first = await startBackup(db, 'manual', null);
      const done = await runBackup(deps, first?.id as string);
      expect(done).toMatchObject({ status: 'ready', copiedToBucket: true });
      const key = `${BUCKET_PREFIX}${done?.fileName}`;
      expect(await deps.storage.size(key)).toBe(done?.size);

      await db
        .insert(instanceSetting)
        .values({ key: 'backup', value: { retention: 1 } })
        .onConflictDoUpdate({ target: instanceSetting.key, set: { value: { retention: 1 } } });
      const second = await startBackup(db, 'manual', null);
      const next = await runBackup(deps, second?.id as string);
      expect(await deps.storage.size(key)).toBeNull();
      await deps.storage.remove([`${BUCKET_PREFIX}${next?.fileName}`]);
    } finally {
      await db.execute(sql`truncate table instance_backup`);
      await client.end({ timeout: 1 });
    }
  });
  const remote = () =>
    backupRemote(
      loadConfig({
        PUBLIC_URL: 'http://localhost:3000',
        DATABASE_URL: url as string,
        AUTH_SECRET: 'test-secret-test-secret-test-secret-0123',
        BACKUP_S3_ENDPOINT: s3Endpoint,
        BACKUP_S3_BUCKET: process.env.S3_TEST_BUCKET ?? 'inkadra',
        BACKUP_S3_ACCESS_KEY_ID: process.env.S3_TEST_ACCESS_KEY_ID,
        BACKUP_S3_SECRET_ACCESS_KEY: process.env.S3_TEST_SECRET_ACCESS_KEY,
        BACKUP_S3_PREFIX: `tests/${randomUUID()}/`,
        BACKUP_S3_FORCE_PATH_STYLE: 'true',
      }),
    ) as BackupRemote;
  it('copies, retains, retries and restores over a change of destination', async () => {
    await backupChain('chain_s3', remote(), remote());
  }, 60_000);

  it('keeps the last copy in a destination until a newer one lands there', async () => {
    await lastCopyKept('last_copy_s3', remote(), remote());
  }, 60_000);

  it('copies archives to a bucket of their own, encrypted, while files stay on disk (#899)', async () => {
    const identity = await generateIdentity();
    const config = loadConfig({
      PUBLIC_URL: 'http://localhost:3000',
      DATABASE_URL: url as string,
      AUTH_SECRET: 'test-secret-test-secret-test-secret-0123',
      BACKUP_S3_ENDPOINT: s3Endpoint,
      BACKUP_S3_BUCKET: process.env.S3_TEST_BUCKET ?? 'inkadra',
      BACKUP_S3_ACCESS_KEY_ID: process.env.S3_TEST_ACCESS_KEY_ID,
      BACKUP_S3_SECRET_ACCESS_KEY: process.env.S3_TEST_SECRET_ACCESS_KEY,
      BACKUP_S3_PREFIX: `tests/${randomUUID()}/`,
      BACKUP_S3_FORCE_PATH_STYLE: 'true',
      BACKUP_AGE_RECIPIENT: await identityToRecipient(identity),
    });
    const remote = backupRemote(config);
    if (!remote?.storage.list) throw new Error('no backup bucket');
    const { db, sql: client } = createDatabase(config.DATABASE_URL, 2);
    const log = pino({ level: 'silent' });
    try {
      await runMigrations(config.DATABASE_URL, migrations);
      await db.execute(sql`truncate table instance_backup`);
      const root = testDeps(db, log).root;
      const deps = {
        db,
        storage: localStorage(join(root, 'files')),
        backupDir: join(root, 'backups'),
        migrationsFolder: migrations,
        remote,
        databaseUrl: config.DATABASE_URL,
        log,
      };
      const first = await startBackup(db, 'manual', null);
      const done = await runBackup(deps, first?.id as string);
      expect(done).toMatchObject({ status: 'ready', copiedToBucket: true });
      expect((await remote.storage.list(remote.prefix)).map((o) => o.key)).toEqual([
        `${remote.prefix}${done?.fileName}.age`,
      ]);
      // What a restore downloads and decrypts is the archive written here.
      const keyFile = join(root, 'age-key.txt');
      writeFileSync(keyFile, `${identity}\n`);
      const restored = await archiveToRestore(
        `${done?.fileName}.age`,
        join(root, 'restore'),
        remote,
        log,
        keyFile,
      );
      expect(readFileSync(restored.path)).toEqual(
        readFileSync(join(deps.backupDir, done?.fileName as string)),
      );

      await db
        .insert(instanceSetting)
        .values({ key: 'backup', value: { retention: 1 } })
        .onConflictDoUpdate({ target: instanceSetting.key, set: { value: { retention: 1 } } });
      const second = await startBackup(db, 'manual', null);
      const next = await runBackup(deps, second?.id as string);
      expect((await remote.storage.list(remote.prefix)).map((o) => o.key)).toEqual([
        `${remote.prefix}${next?.fileName}.age`,
      ]);
      await remote.storage.remove([`${remote.prefix}${next?.fileName}.age`]);
    } finally {
      await db.execute(sql`truncate table instance_backup`);
      await client.end({ timeout: 1 });
    }
  });
});
