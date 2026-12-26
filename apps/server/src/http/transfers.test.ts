import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { addElement, CURRENT_SCHEMA_VERSION, createBoardDoc, roots } from '@inkadra/doc-schema';
import {
  IDEMPOTENT_IMPORT_CAPABILITY,
  ProjectArchiveManifest,
  ProjectTransfer,
  ProjectTransfers,
  TRANSFER_CANCEL_CAPABILITY,
} from '@inkadra/shared';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import pino from 'pino';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createAuth } from '../auth.ts';
import { loadConfig } from '../config.ts';
import { createDatabase, type Database, runMigrations } from '../db/client.ts';
import {
  asset,
  board,
  boardDoc,
  boardVersion,
  comment,
  creationRequest,
  elementReview,
  elementReviewEvent,
  notification,
  project,
  projectExportSettings,
  projectMember,
  projectTransfer,
  shareGuest,
  shareLink,
  sharePick,
  shootingDay,
} from '../db/schema.ts';
import { writeBoardIndex } from '../search/index-doc.ts';
import { readAll } from '../storage.ts';
import { freshDatabase, testDeps } from '../test-deps.ts';
import { tempDir } from '../test-tmpdir.ts';
import { exportProject, readableElements } from '../transfers/export.ts';
import { importProject } from '../transfers/import.ts';
import { runTransfer, transferFile, transfersDir } from '../transfers/service.ts';
import { readZip, writeZip } from '../transfers/zip.ts';
import { createApp } from './app.ts';

const migrations = fileURLToPath(new URL('../../drizzle', import.meta.url));
const url = process.env.DATABASE_URL;

type App = Awaited<ReturnType<typeof createApp>>;
interface Instance {
  app: App;
  db: Database;
  deps: ReturnType<typeof testDeps>;
  close(): Promise<void>;
}

async function instance(databaseUrl: string, env: Record<string, string> = {}): Promise<Instance> {
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_RATE_LIMITS: 'off',
    PUBLIC_URL: 'http://localhost:3000',
    DATABASE_URL: databaseUrl,
    AUTH_SECRET: 'test-secret-test-secret-test-secret-0123',
    REGISTRATION: 'open',
    ...env,
  });
  await runMigrations(databaseUrl, migrations);
  const { db, sql: client } = createDatabase(databaseUrl, 4);
  await db.execute(sql`truncate table "user", project, instance_setting, project_transfer cascade`);
  const log = pino({ level: 'silent' });
  const deps = testDeps(db, log);
  const app = await createApp({
    config: { ...config, DATA_DIR: deps.root },
    db,
    auth: createAuth(config, db),
    log,
    ...deps,
  });
  return {
    app,
    db,
    deps,
    async close() {
      await app.close();
      await client.end({ timeout: 1 });
    },
  };
}

async function signUp(app: App, name: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-up/email',
    headers: { origin: 'http://localhost:3000' },
    payload: { email: `${name}@example.com`, password: 'correct-horse-battery', name },
  });
  expect(response.statusCode).toBe(200);
  return {
    id: response.json().user.id as string,
    cookie: String(response.headers['set-cookie']).split(';')[0] ?? '',
  };
}

const call = (
  app: App,
  who: { cookie: string } | null,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  payload?: unknown,
  headers: Record<string, string> = {},
) =>
  app.inject({
    method,
    url: `/api/v1${path}`,
    headers: {
      ...(who ? { cookie: who.cookie, origin: 'http://localhost:3000' } : {}),
      ...headers,
    },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });

async function storeDoc(db: Database, boardId: string, doc: Y.Doc) {
  const state = Y.encodeStateAsUpdate(doc);
  await db
    .insert(boardDoc)
    .values({ boardId, state, schemaVersion: CURRENT_SCHEMA_VERSION, size: state.byteLength })
    .onConflictDoUpdate({ target: boardDoc.boardId, set: { state, size: state.byteLength } });
  await writeBoardIndex(db, boardId, doc);
}

/** Elements without the ids an import rewrites, to compare two instances. */
function comparable(state: Uint8Array) {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return readableElements(doc).map(
    ({ assetId, boardId, createdBy, imageAssetId, source, ...rest }) => ({
      ...rest,
      source:
        source && typeof source === 'object' && 'kind' in source && source.kind === 'uploaded-video'
          ? { ...source, assetId: '<remapped>' }
          : source,
      hasAsset: assetId !== undefined,
      hasBoard: boardId !== undefined,
    }),
  );
}

describe.skipIf(!url)('project export and import (needs DATABASE_URL)', () => {
  let source: Instance;
  let target: Instance;
  const people: Record<string, { id: string; cookie: string }> = {};
  let projectId = '';
  let rootId = '';
  let childId = '';
  let png: Buffer;
  let videoId: string;
  let archive: Buffer;
  /** Secrets of the client's share link, which no archive may carry. */
  const linkSecrets: string[] = [];

  beforeAll(async () => {
    source = await instance(url as string);
    target = await instance(await freshDatabase(url as string, 'import'), {
      IMPORT_MAX_SIZE: '1MB',
    });
    for (const name of ['owner', 'editor', 'viewer']) people[name] = await signUp(source.app, name);
    const created = await call(source.app, people.owner ?? null, 'POST', '/projects', {
      name: 'Last Train',
      type: 'short_film',
    });
    expect(created.statusCode).toBe(201);
    projectId = created.json().id;
    rootId = created.json().rootBoardId;
    await source.db
      .update(project)
      .set({ iconShape: 'star', iconColor: 'yellow', iconEmoji: '🚂' })
      .where(eq(project.id, projectId));
    for (const role of ['editor', 'viewer'])
      await call(
        source.app,
        people.owner ?? null,
        'PUT',
        `/projects/${projectId}/members/${people[role]?.id}`,
        {
          role,
        },
      );
    const child = await call(
      source.app,
      people.owner ?? null,
      'POST',
      `/projects/${projectId}/boards`,
      {
        parentBoardId: rootId,
        title: 'Platform 9',
      },
    );
    childId = child.json().id;
    // The optional views that are on travel with the board (decision 0121).
    expect(
      (
        await call(source.app, people.owner ?? null, 'PATCH', `/boards/${rootId}`, {
          views: ['review'],
        })
      ).statusCode,
    ).toBe(200);

    png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#335577' } })
      .png()
      .toBuffer();
    const [file] = await source.db
      .insert(asset)
      .values({
        projectId,
        kind: 'image',
        mime: 'image/png',
        filename: 'station.png',
        size: png.length,
        sha256: createHash('sha256').update(png).digest('hex'),
        storageKey: 'pending',
        status: 'ready',
        createdBy: people.owner?.id,
      })
      .returning();
    const assetId = file?.id as string;
    await source.db
      .update(asset)
      .set({ storageKey: `originals/${assetId}` })
      .where(eq(asset.id, assetId));
    await source.deps.storage.write(`originals/${assetId}`, png, 'image/png');
    const video = Buffer.from('synthetic video original');
    const [footage] = await source.db
      .insert(asset)
      .values({
        projectId,
        kind: 'video',
        mime: 'video/mp4',
        filename: 'last-train.mp4',
        size: video.length,
        storageKey: 'pending',
        status: 'ready',
        createdBy: null,
      })
      .returning();
    videoId = footage!.id;
    await source.db
      .update(asset)
      .set({ storageKey: `originals/${videoId}` })
      .where(eq(asset.id, videoId));
    await source.deps.storage.write(`originals/${videoId}`, video, 'video/mp4');
    // Export settings with the station picture as the logo (decision 0039).
    await source.db.insert(projectExportSettings).values({
      projectId,
      preferences: { framesPerPage: 6, paper: 'letter', audience: 'team' },
      logoAssetId: assetId,
      updatedBy: people.owner?.id,
    });

    const base = { x: 0, y: 0, w: 240, z: 'a0', parent: null, createdAt: 1 };
    const root = createBoardDoc(rootId);
    addElement(root, {
      ...base,
      id: 'note-000001',
      type: 'note',
      createdBy: people.editor?.id ?? null,
      tags: ['night'],
    });
    addElement(root, {
      ...base,
      id: 'image-00001',
      z: 'a1',
      type: 'image',
      assetId,
      caption: 'Arrival',
      source: { kind: 'uploaded-video', assetId: videoId, timeSeconds: 1.125 },
      createdBy: people.owner?.id ?? null,
    });
    addElement(root, {
      ...base,
      id: 'board-00001',
      z: 'a2',
      type: 'board',
      boardId: childId,
      createdBy: people.owner?.id ?? null,
    });
    const note = roots(root).elements.get('note-000001')?.get('body') as Y.XmlFragment;
    const paragraph = new Y.XmlElement('paragraph');
    paragraph.insert(0, [new Y.XmlText('The last train leaves at midnight.')]);
    note.insert(0, [paragraph]);
    await storeDoc(source.db, rootId, root);
    const childDoc = createBoardDoc(childId);
    addElement(childDoc, {
      ...base,
      id: 'todo-000001',
      type: 'todo',
      title: 'Props',
      items: [{ id: 'item-000001', text: 'Lantern', done: false }],
      createdBy: people.owner?.id ?? null,
    });
    await storeDoc(source.db, childId, childDoc);

    const [thread] = await source.db
      .insert(comment)
      .values({
        projectId,
        boardId: rootId,
        elementId: 'image-00001',
        authorId: people.editor?.id,
        body: `Lovely light @{${people.owner?.id}}`,
        mentions: [people.owner?.id as string],
      })
      .returning();
    await source.db.insert(comment).values({
      projectId,
      boardId: rootId,
      elementId: 'image-00001',
      threadId: thread?.id,
      authorId: people.owner?.id,
      body: `Thanks @{${people.editor?.id}}`,
      mentions: [people.editor?.id as string],
    });
    // Deleted: it keeps its place in the thread, never its words.
    await source.db.insert(comment).values({
      projectId,
      boardId: rootId,
      elementId: 'image-00001',
      threadId: thread?.id,
      authorId: people.viewer?.id,
      body: 'Something to take back',
      deletedAt: new Date(),
    });
    await source.db.insert(elementReview).values({
      boardId: rootId,
      projectId,
      elementId: 'image-00001',
      status: 'approved',
      changedBy: people.owner?.id,
    });
    // A client reviewed and proofed through a share link (decision 0086).
    const [link] = await source.db
      .insert(shareLink)
      .values({
        projectId,
        boardId: rootId,
        role: 'guest_approve',
        label: 'Fondazione Cinema Costa',
        tokenHash: 'link-token-hash-0001',
        tokenSealed: 'link-token-sealed-0001',
        passwordHash: 'link-password-hash-0001',
        proofing: true,
        createdBy: people.owner?.id,
      })
      .returning();
    const [guest] = await source.db
      .insert(shareGuest)
      .values({
        shareLinkId: link?.id as string,
        name: 'Elena Marino',
        tokenHash: 'guest-session-hash-0001',
        sessionExpiresAt: new Date(Date.now() + 86_400_000),
      })
      .returning();
    linkSecrets.push(
      link?.id as string,
      guest?.id as string,
      'link-token-hash-0001',
      'link-token-sealed-0001',
      'link-password-hash-0001',
      'guest-session-hash-0001',
    );
    const guestSource = { shareLinkId: link?.id as string };
    await source.db.insert(elementReview).values({
      ...guestSource,
      boardId: rootId,
      projectId,
      elementId: 'image-00001',
      status: 'changes_requested',
      note: 'Warmer, please',
      changedByGuest: guest?.id,
      changedAt: new Date(Date.now() + 60_000),
    });
    await source.db.insert(elementReviewEvent).values({
      ...guestSource,
      boardId: rootId,
      elementId: 'image-00001',
      previous: 'none',
      status: 'changes_requested',
      note: 'Warmer, please',
      guestId: guest?.id,
    });
    await source.db.insert(sharePick).values({
      ...guestSource,
      guestId: guest?.id as string,
      boardId: rootId,
      elementId: 'image-00001',
      assetId,
      pick: 'picked',
      stars: 4,
    });
    const day = await call(
      source.app,
      people.owner ?? null,
      'POST',
      `/boards/${childId}/schedule`,
      {
        date: '2026-11-02',
        callTime: '07:30',
        wrap: null,
        location: 'Old station',
        notes: '',
        blocks: [],
      },
    );
    expect(day.statusCode).toBe(201);
    const state = Y.encodeStateAsUpdate(root);
    await source.db.insert(boardVersion).values({
      boardId: rootId,
      kind: 'named',
      name: 'Before the rain',
      state,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      size: state.byteLength,
      elementCount: 3,
      createdBy: people.owner?.id,
    });
  });

  afterAll(async () => {
    await source?.close();
    await target?.close();
  });

  it('lets owners and editors export, not viewers or strangers', async () => {
    expect(
      (await call(source.app, people.viewer ?? null, 'POST', `/projects/${projectId}/exports`))
        .statusCode,
    ).toBe(403);
    expect(
      (await call(source.app, null, 'POST', `/projects/${projectId}/exports`)).statusCode,
    ).toBe(401);
    const editor = await call(
      source.app,
      people.editor ?? null,
      'POST',
      `/projects/${projectId}/exports`,
    );
    expect(editor.statusCode).toBe(202);
    await source.deps.jobs.idle();
    // Another person's export is not theirs to see or download.
    const id = editor.json().id;
    expect(
      (await call(source.app, people.owner ?? null, 'GET', `/transfers/${id}`)).statusCode,
    ).toBe(404);
    expect(
      (await call(source.app, people.owner ?? null, 'GET', `/transfers/${id}/download`)).statusCode,
    ).toBe(404);
  });

  it('admits one export per project atomically and never exposes another editor transfer', async () => {
    const original = source.deps.jobs.runTransfer;
    source.deps.jobs.runTransfer = async () => {};
    try {
      const responses = await Promise.all(
        Array.from({ length: 6 }, () =>
          call(source.app, people.owner ?? null, 'POST', `/projects/${projectId}/exports`),
        ),
      );
      expect(responses.map((r) => r.statusCode)).toEqual(Array(6).fill(202));
      const id = responses[0]!.json().id;
      expect(new Set(responses.map((r) => r.json().id)).size).toBe(1);
      const other = await call(
        source.app,
        people.editor ?? null,
        'POST',
        `/projects/${projectId}/exports`,
      );
      expect(other.statusCode).toBe(409);
      expect(other.body).not.toContain(id);
      await source.db.delete(projectTransfer).where(eq(projectTransfer.id, id));
    } finally {
      source.deps.jobs.runTransfer = original;
    }
  });

  it('exports the project as a documented archive', async () => {
    const started = await call(
      source.app,
      people.owner ?? null,
      'POST',
      `/projects/${projectId}/exports`,
    );
    expect(started.statusCode).toBe(202);
    expect(started.headers.location).toBe(`/api/v1/transfers/${started.json().id}`);
    expect(ProjectTransfer.parse(started.json())).toMatchObject({
      kind: 'export',
      projectName: 'Last Train',
    });
    await source.deps.jobs.idle();
    const list = ProjectTransfers.parse(
      (await call(source.app, people.owner ?? null, 'GET', '/transfers')).json(),
    );
    const done = list.items.find((t) => t.id === started.json().id);
    expect(done).toMatchObject({ status: 'ready', progress: 1, failure: null });
    expect(done?.summary).toMatchObject({ boards: 2, elements: 4, files: 2, comments: 3 });
    expect(done?.expiresAt).not.toBeNull();

    const download = await call(
      source.app,
      people.owner ?? null,
      'GET',
      `/transfers/${done?.id}/download`,
    );
    expect(download.statusCode).toBe(200);
    expect(download.headers['content-type']).toBe('application/zip');
    expect(String(download.headers['content-disposition'])).toContain('Last Train');
    archive = download.rawPayload;

    const path = join(tempDir('inkadra-export-'), 'a.zip');
    await writeFile(path, archive);
    const zip = await readZip(path, { entries: 100, totalBytes: 1e9, compressionRatio: 1e6 });
    const manifest = await zip.json('manifest.json', ProjectArchiveManifest, 1e6);
    expect(manifest).toMatchObject({
      format: 'inkadra-project',
      formatVersion: 2,
      counts: { boards: 2, assets: 2, versions: 1 },
    });
    const readable = JSON.parse(
      (await zip.buffer(`boards/${rootId}/elements.json`, 1e6)).toString(),
    );
    expect(readable.elements.find((e: { id: string }) => e.id === 'note-000001').text).toContain(
      'midnight',
    );
    expect(zip.has('schedule.json') && zip.has('reviews.json') && zip.has('comments.json')).toBe(
      true,
    );
    expect(await zip.buffer(`files/${(await source.db.select().from(asset))[0]?.id}`, 1e6)).toEqual(
      png,
    );
    expect(zip.names().some((n) => n.startsWith('variants'))).toBe(false);
    // Names only: an archive never carries email addresses.
    const peopleJson = (await zip.buffer('people.json', 1e6)).toString();
    expect(
      JSON.parse(peopleJson)
        .map((p: { name: string }) => p.name)
        .sort(),
    ).toEqual(['editor', 'owner', 'viewer']);
    expect(peopleJson).not.toContain('@example.com');
    const archived = JSON.parse((await zip.buffer('comments.json', 1e6)).toString());
    expect(archived.find((c: { deletedAt: string | null }) => c.deletedAt).body).toBe('');
    // Guest decisions and proofing by name; nothing of the link or the guest's session.
    const guests = JSON.parse((await zip.buffer('guests.json', 1e6)).toString());
    expect(guests).toMatchObject({
      links: [{ boardId: rootId, label: 'Fondazione Cinema Costa', role: 'guest_approve' }],
      guests: [{ name: 'Elena Marino' }],
      reviews: [{ elementId: 'image-00001', status: 'changes_requested', note: 'Warmer, please' }],
      history: [{ previous: 'none', status: 'changes_requested' }],
      picks: [{ elementId: 'image-00001', pick: 'picked', stars: 4 }],
    });
    for (const name of zip.names().filter((n) => n.endsWith('.json'))) {
      const text = (await zip.buffer(name, 1e7)).toString();
      for (const secret of linkSecrets) expect(text, name).not.toContain(secret);
      expect(text, name).not.toContain('@example.com');
    }
    zip.close();

    const notes = await source.db
      .select()
      .from(notification)
      .where(eq(notification.type, 'export_ready'));
    expect(notes.map((n) => n.userId)).toContain(people.owner?.id);
    expect(notes.every((n) => n.emailedAt !== null)).toBe(true);
  });

  it('imports the archive on a fresh instance with the same boards, elements and files', async () => {
    // The owner has an account here with the same email: it is still never matched.
    const importer = await signUp(target.app, 'owner');
    const started = await call(target.app, importer, 'POST', '/projects/import', archive, {
      'content-type': 'application/zip',
    });
    expect(started.statusCode).toBe(202);
    await target.deps.jobs.idle();
    const done = ProjectTransfer.parse(
      (await call(target.app, importer, 'GET', `/transfers/${started.json().id}`)).json(),
    );
    expect(done).toMatchObject({ status: 'ready', kind: 'import', projectName: 'Last Train' });
    expect(done.summary).toMatchObject({
      boards: 2,
      elements: 4,
      files: 2,
      comments: 3,
      skippedFiles: 0,
      remappedPeople: 3,
    });
    const newProject = done.projectId as string;
    expect(newProject).not.toBe(projectId);

    const project = await call(target.app, importer, 'GET', `/projects/${newProject}`);
    expect(project.json()).toMatchObject({
      name: 'Last Train',
      type: 'short_film',
      myRole: 'owner',
      icon: { shape: 'star', color: 'yellow', emoji: '🚂' },
    });

    const boardsA = await source.db
      .select()
      .from(board)
      .where(eq(board.projectId, projectId))
      .orderBy(asc(board.createdAt));
    const boardsB = await target.db
      .select()
      .from(board)
      .where(eq(board.projectId, newProject))
      .orderBy(asc(board.createdAt));
    expect(boardsB.map((b) => [b.title, b.kind, b.parentBoardId === null])).toEqual(
      boardsA.map((b) => [b.title, b.kind, b.parentBoardId === null]),
    );
    expect(boardsB.map((b) => b.views)).toEqual(boardsA.map((b) => b.views));
    expect(boardsB.find((b) => b.parentBoardId === null)?.views).toEqual(['review']);
    const rootB = boardsB.find((b) => b.parentBoardId === null)?.id as string;
    const childB = boardsB.find((b) => b.parentBoardId !== null)?.id as string;
    expect(boardsB.find((b) => b.id === childB)?.parentBoardId).toBe(rootB);

    for (const [a, b] of [
      [rootId, rootB],
      [childId, childB],
    ] as const) {
      const [docA] = await source.db.select().from(boardDoc).where(eq(boardDoc.boardId, a));
      const [docB] = await target.db.select().from(boardDoc).where(eq(boardDoc.boardId, b));
      expect(comparable(docB?.state as Uint8Array)).toEqual(comparable(docA?.state as Uint8Array));
    }
    const [docB] = await target.db.select().from(boardDoc).where(eq(boardDoc.boardId, rootB));
    const doc = new Y.Doc();
    Y.applyUpdate(doc, docB?.state as Uint8Array);
    const elements = roots(doc).elements;
    expect(roots(doc).meta.get('boardId')).toBe(rootB);
    expect(elements.get('board-00001')?.get('boardId')).toBe(childB);
    const importedFiles = await target.db
      .select()
      .from(asset)
      .where(eq(asset.projectId, newProject));
    const fileB = importedFiles.find((f) => f.filename === 'station.png');
    const videoB = importedFiles.find((f) => f.filename === 'last-train.mp4');
    expect(videoB?.id).toBeTruthy();
    expect(videoB?.id).not.toBe(videoId);
    // Files without an author in the archive count for the importer too (decision 0081).
    expect(importedFiles.every((f) => f.createdBy === importer.id)).toBe(true);
    expect(elements.get('image-00001')?.get('source')).toEqual({
      kind: 'uploaded-video',
      assetId: videoB?.id,
      timeSeconds: 1.125,
    });
    expect(elements.get('image-00001')?.get('assetId')).toBe(fileB?.id);
    expect(elements.get('image-00001')?.get('createdBy')).toBe(importer.id);
    expect(elements.get('note-000001')?.get('createdBy')).toBe(importer.id);
    expect(fileB).toMatchObject({
      filename: 'station.png',
      mime: 'image/png',
      size: png.length,
      status: 'ready',
    });
    expect(await readAll(await target.deps.storage.read(fileB?.storageKey as string))).toEqual(png);
    const [settings] = await target.db
      .select()
      .from(projectExportSettings)
      .where(eq(projectExportSettings.projectId, newProject));
    expect(settings).toMatchObject({ logoAssetId: fileB?.id, updatedBy: importer.id });
    expect(settings?.preferences).toMatchObject({
      framesPerPage: 6,
      paper: 'letter',
      audience: 'team',
      format: 'pdf',
    });
    // Thumbnails are made again on this instance.
    expect(await target.deps.storage.size(`variants/${fileB?.id}/256.webp`)).not.toBeNull();

    const comments = await target.db
      .select()
      .from(comment)
      .where(eq(comment.projectId, newProject))
      .orderBy(asc(comment.createdAt));
    expect(comments.map((c) => c.body)).toEqual(['Lovely light @owner', 'Thanks @editor', '']);
    expect(comments.every((c) => c.mentions.length === 0)).toBe(true);
    expect(comments.map((c) => c.importedAuthor)).toEqual(['editor', 'owner', 'viewer']);
    expect(comments.every((c) => c.authorId === importer.id)).toBe(true);
    expect(comments[1]?.threadId).toBe(comments[0]?.id);
    const listed = await call(target.app, importer, 'GET', `/boards/${rootB}/comments`);
    expect(JSON.stringify(listed.json())).toContain('"kind":"imported","name":"editor"');
    const [review] = await target.db
      .select()
      .from(elementReview)
      .where(and(eq(elementReview.boardId, rootB), isNull(elementReview.shareLinkId)));
    expect(review).toMatchObject({
      elementId: 'image-00001',
      status: 'approved',
      changedBy: importer.id,
      importedAuthor: 'owner',
    });
    const [day] = await target.db
      .select()
      .from(shootingDay)
      .where(eq(shootingDay.projectId, newProject));
    expect(day).toMatchObject({ boardId: childB, location: 'Old station', callTime: '07:30' });
    const [version] = await target.db
      .select()
      .from(boardVersion)
      .where(eq(boardVersion.boardId, rootB));
    expect(version).toMatchObject({
      kind: 'named',
      name: 'Before the rain',
      createdBy: importer.id,
      importedAuthor: 'owner',
    });
  });

  it('keeps guest decisions and proofing on a revoked link nobody can open', async () => {
    const importer = await signUp(target.app, 'proofer');
    const path = join(tempDir('inkadra-guests-'), 'a.zip');
    await writeFile(path, archive);
    const { projectId: imported } = await importProject(importDeps(), path, importer.id);
    const [rootB] = await target.db
      .select()
      .from(board)
      .where(and(eq(board.projectId, imported), isNull(board.parentBoardId)));
    const links = await call(target.app, importer, 'GET', `/boards/${rootB?.id}/share-links`);
    const [link] = links.json().items;
    expect(link).toMatchObject({
      label: 'Fondazione Cinema Costa',
      role: 'guest_approve',
      proofing: true,
      status: 'revoked',
      url: null,
      hasPassword: false,
      guestCount: 1,
    });
    // No session, no known token: nobody can act as the guest or open the link.
    const [guest] = await target.db
      .select()
      .from(shareGuest)
      .where(eq(shareGuest.shareLinkId, link.id));
    expect(guest).toMatchObject({ name: 'Elena Marino', tokenHash: null });
    expect(guest?.sessionExpiresAt.getTime()).toBeLessThanOrEqual(Date.now());
    const [stored] = await target.db.select().from(shareLink).where(eq(shareLink.id, link.id));
    expect(linkSecrets).not.toContain(stored?.tokenHash);
    expect(stored?.tokenSealed).toBe('');
    const reopen = await target.app.inject({
      method: 'PATCH',
      url: `/api/v1/share-links/${link.id}`,
      headers: { cookie: importer.cookie, origin: 'http://localhost:3000' },
      payload: { label: 'again' },
    });
    expect(reopen.statusCode).toBe(409);
    // Opening a session on the imported link fails whatever token is tried.
    const session = await target.app.inject({
      method: 'POST',
      url: `/api/v1/guest/links/${link.id}/session`,
      headers: { origin: 'http://localhost:3000' },
      payload: { token: 'x'.repeat(43) },
    });
    expect([401, 403, 404]).toContain(session.statusCode);
    // The team sees the client's decision, by name, with its history and the proofing.
    const reviews = await call(target.app, importer, 'GET', `/boards/${rootB?.id}/reviews`);
    expect(reviews.json().items).toEqual([
      expect.objectContaining({
        elementId: 'image-00001',
        status: 'changes_requested',
        note: 'Warmer, please',
        changedBy: expect.objectContaining({
          kind: 'guest',
          name: 'Elena Marino',
          shareLinkLabel: 'Fondazione Cinema Costa',
        }),
      }),
    ]);
    const history = await call(
      target.app,
      importer,
      'GET',
      `/boards/${rootB?.id}/elements/image-00001/review/history`,
    );
    expect(history.json().items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: 'changes_requested',
          changedBy: expect.objectContaining({ kind: 'guest', name: 'Elena Marino' }),
        }),
      ]),
    );
    const picks = await call(target.app, importer, 'GET', `/share-links/${link.id}/picks`);
    const [file] = await target.db
      .select()
      .from(asset)
      .where(and(eq(asset.projectId, imported), eq(asset.filename, 'station.png')));
    expect(picks.json()).toMatchObject({
      guests: [{ name: 'Elena Marino' }],
      items: [
        {
          elementId: 'image-00001',
          assetId: file?.id,
          filename: 'station.png',
          picked: 1,
          starsAverage: 4,
        },
      ],
    });

    // An archive from before guests.json imports as before, without links.
    const zip = await readZip(path, { entries: 100, totalBytes: 1e9, compressionRatio: 1e6 });
    const older = join(tempDir('inkadra-older-'), 'a.zip');
    const out = writeZip(older);
    for (const name of zip.names())
      if (name !== 'guests.json') await out.addBuffer(name, await zip.buffer(name, 1e7));
    await out.close();
    zip.close();
    const { projectId: plain } = await importProject(importDeps(), older, importer.id);
    expect(await target.db.select().from(shareLink).where(eq(shareLink.projectId, plain))).toEqual(
      [],
    );
    const [team] = await target.db
      .select()
      .from(elementReview)
      .innerJoin(board, eq(board.id, elementReview.boardId))
      .where(eq(board.projectId, plain));
    expect(team?.element_review).toMatchObject({ status: 'approved', importedAuthor: 'owner' });
  });

  it('imports into the same instance as a second, separate project', async () => {
    const started = await call(
      source.app,
      people.editor ?? null,
      'POST',
      '/projects/import',
      archive,
      {
        'content-type': 'application/zip',
      },
    );
    expect(started.statusCode).toBe(202);
    await source.deps.jobs.idle();
    const done = (
      await call(source.app, people.editor ?? null, 'GET', `/transfers/${started.json().id}`)
    ).json();
    expect(done).toMatchObject({ status: 'ready' });
    expect(done.summary.remappedPeople).toBe(3);
    expect(done.projectId).not.toBe(projectId);
    const files = await source.db.select().from(asset).where(eq(asset.projectId, done.projectId));
    expect(files).toHaveLength(2);
  });

  it('refuses archives it cannot trust', async () => {
    const importer = await signUp(target.app, 'second');
    const send = async (body: Buffer, type = 'application/zip') => {
      const res = await call(target.app, importer, 'POST', '/projects/import', body, {
        'content-type': type,
      });
      if (res.statusCode !== 202) return res.statusCode;
      await target.deps.jobs.idle();
      return (await call(target.app, importer, 'GET', `/transfers/${res.json().id}`)).json()
        .failure;
    };
    const zipOf = async (entries: Record<string, unknown>) => {
      const path = join(tempDir('inkadra-bad-'), 'x.zip');
      const zip = writeZip(path);
      for (const [name, value] of Object.entries(entries))
        await zip.addBuffer(name, Buffer.isBuffer(value) ? value : JSON.stringify(value));
      await zip.close();
      const { readFile } = await import('node:fs/promises');
      return readFile(path);
    };
    expect(await send(Buffer.from('not a zip'))).toBe('invalid_archive');
    expect(await send(Buffer.from('x'), 'text/plain')).toBe(415);
    expect(await send(Buffer.alloc(2 * 1024 * 1024))).toBe(413);
    const manifest = {
      format: 'inkadra-project',
      formatVersion: 1,
      appVersion: 'test',
      exportedAt: new Date().toISOString(),
      docSchemaVersion: CURRENT_SCHEMA_VERSION,
      counts: { boards: 0, assets: 0, comments: 0, versions: 0 },
    };
    expect(await send(await zipOf({ 'manifest.json': { ...manifest, formatVersion: 3 } }))).toBe(
      'unsupported_version',
    );
    expect(
      await send(await zipOf({ 'manifest.json': { ...manifest, docSchemaVersion: 99 } })),
    ).toBe('too_new');
    expect(await send(await zipOf({ 'manifest.json': { format: 'something-else' } }))).toBe(
      'invalid_archive',
    );
    // Valid manifest, a project.json that does not match the schema.
    expect(
      await send(await zipOf({ 'manifest.json': manifest, 'project.json': { name: '' } })),
    ).toBe('invalid_archive');
    // One import at a time per person, checked before the archive is received.
    const [active] = await target.db
      .insert(projectTransfer)
      .values({ kind: 'import', status: 'running', userId: importer.id, projectName: '' })
      .returning();
    expect(await send(await zipOf({ 'manifest.json': manifest }))).toBe(409);
    await target.db.delete(projectTransfer).where(eq(projectTransfer.id, active?.id as string));
    const noLength = await target.app.inject({
      method: 'POST',
      url: '/api/v1/projects/import',
      headers: {
        cookie: importer.cookie,
        origin: 'http://localhost:3000',
        'content-type': 'application/zip',
      },
      payload: Readable.from([Buffer.from('x')]),
    });
    expect(noLength.statusCode).toBe(411);
    // Nothing was created by the refused imports, and no archive is left behind.
    const projects = await call(target.app, importer, 'GET', '/projects');
    expect(projects.json().items).toHaveLength(0);
  });

  it('stops a running transfer and removes a finished one with its archive', async () => {
    const [running] = await source.db
      .insert(projectTransfer)
      .values({
        kind: 'export',
        status: 'running',
        userId: people.owner?.id as string,
        projectId,
        projectName: 'Last Train',
      })
      .returning();
    const runningId = running?.id as string;
    expect(
      (await call(source.app, people.owner ?? null, 'GET', `/transfers/${runningId}/download`))
        .statusCode,
    ).toBe(409);
    expect(
      (await call(source.app, people.owner ?? null, 'DELETE', `/transfers/${runningId}`))
        .statusCode,
    ).toBe(204);
    expect(
      (await call(source.app, people.owner ?? null, 'GET', `/transfers/${runningId}`)).json(),
    ).toMatchObject({ status: 'failed', failure: 'cancelled' });

    const list = (await call(source.app, people.owner ?? null, 'GET', '/transfers')).json();
    expect(list.nextCursor).toBeNull();
    const id = list.items.find((t: { status: string }) => t.status === 'ready').id;
    expect(
      (await call(source.app, people.owner ?? null, 'DELETE', `/transfers/${id}`)).statusCode,
    ).toBe(204);
    expect(
      (await call(source.app, people.owner ?? null, 'GET', `/transfers/${id}/download`)).statusCode,
    ).toBe(404);
  });

  describe('POST /transfers/{id}/cancel (decision 0125)', () => {
    const owner = () => people.owner ?? null;
    const exists = (id: string) =>
      stat(transferFile(source.deps.root, id)).then(
        () => true,
        () => false,
      );
    const read = async (id: string) =>
      (await source.db.select().from(projectTransfer).where(eq(projectTransfer.id, id)))[0];
    const exportRow = async (status: 'queued' | 'running' = 'queued') =>
      (
        await source.db
          .insert(projectTransfer)
          .values({
            kind: 'export',
            status,
            userId: people.owner?.id as string,
            projectId,
            projectName: 'Last Train',
          })
          .returning()
      )[0]?.id as string;
    /** Runs the worker in this process with `db` and `storage` swapped for the test. */
    const work = (id: string, swap: { db?: Database; storage?: Instance['deps']['storage'] }) =>
      runTransfer(
        {
          db: swap.db ?? source.db,
          storage: swap.storage ?? source.deps.storage,
          jobs: source.deps.jobs,
          dataDir: source.deps.root,
          uploadMaxSize: 0,
          importMaxSize: 1024 ** 3,
          log: pino({ level: 'silent' }),
        },
        id,
      );
    /** A database whose `ready` update runs `hook` around it: the worker finishing meanwhile. */
    const racing = (hook: (commit: () => Promise<unknown>) => Promise<unknown>) => {
      const db = Object.create(source.db) as Database;
      const update = source.db.update.bind(source.db);
      db.update = ((table: typeof projectTransfer) => {
        const builder = update(table);
        const set = builder.set.bind(builder);
        builder.set = ((values: Parameters<typeof set>[0]) => {
          const query = set(values);
          if (values.status !== 'ready') return query;
          const returning = query.returning.bind(query);
          query.returning = ((...cols: Parameters<typeof returning>) =>
            hook(async () => await returning(...cols))) as typeof returning;
          return query;
        }) as typeof set;
        return builder;
      }) as unknown as Database['update'];
      return db;
    };

    it('cancels a queued export, which the worker then never runs', async () => {
      const id = await exportRow();
      const res = await call(source.app, owner(), 'POST', `/transfers/${id}/cancel`);
      expect(res.statusCode).toBe(200);
      expect(ProjectTransfer.parse(res.json())).toMatchObject({
        id,
        status: 'failed',
        failure: 'cancelled',
      });
      expect(res.json().finishedAt).not.toBeNull();
      await work(id, {});
      expect(await read(id)).toMatchObject({ status: 'failed', failure: 'cancelled' });
      expect(await exists(id)).toBe(false);
    });

    it('cancels a queued import and removes its uploaded archive at once', async () => {
      const importer = await signUp(source.app, 'cancel-importer');
      const [row] = await source.db
        .insert(projectTransfer)
        .values({ kind: 'import', userId: importer.id, projectName: '' })
        .returning();
      const id = row?.id as string;
      await mkdir(transfersDir(source.deps.root), { recursive: true });
      await writeFile(transferFile(source.deps.root, id), 'zip');
      const res = await call(source.app, importer, 'POST', `/transfers/${id}/cancel`);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ status: 'failed', failure: 'cancelled' });
      expect(await exists(id)).toBe(false);
    });

    it('stops a running export at its next step and removes the archive', async () => {
      const id = await exportRow();
      let answer = 0;
      const storage = {
        ...source.deps.storage,
        async read(...args: Parameters<typeof source.deps.storage.read>) {
          if (!answer)
            answer = (await call(source.app, owner(), 'POST', `/transfers/${id}/cancel`))
              .statusCode;
          return source.deps.storage.read(...args);
        },
      };
      await work(id, { storage });
      expect(answer).toBe(200);
      expect(await read(id)).toMatchObject({ status: 'failed', failure: 'cancelled' });
      expect(await exists(id)).toBe(false);
    });

    it('wins over a worker finishing after it: the archive is removed, the cancel stays', async () => {
      const id = await exportRow();
      let answer = 0;
      const db = racing(async (commit) => {
        answer = (await call(source.app, owner(), 'POST', `/transfers/${id}/cancel`)).statusCode;
        return commit();
      });
      await work(id, { db });
      expect(answer).toBe(200);
      expect(await read(id)).toMatchObject({ status: 'failed', failure: 'cancelled' });
      expect(await exists(id)).toBe(false);
    });

    it('answers 409 with the ready export, which stays downloadable', async () => {
      const id = await exportRow();
      let conflict: { error: { code: string; details: unknown } } | undefined;
      const db = racing(async (commit) => {
        const rows = await commit();
        const res = await call(source.app, owner(), 'POST', `/transfers/${id}/cancel`);
        expect(res.statusCode).toBe(409);
        conflict = res.json();
        return rows;
      });
      await work(id, { db });
      expect(conflict?.error.code).toBe('conflict');
      expect(ProjectTransfer.parse(conflict?.error.details)).toMatchObject({
        id,
        status: 'ready',
        failure: null,
      });
      // Asked again once ready: the same answer, nothing removed.
      const again = await call(source.app, owner(), 'POST', `/transfers/${id}/cancel`);
      expect(again.statusCode).toBe(409);
      expect(again.json().error.details).toMatchObject({ status: 'ready' });
      const download = await call(source.app, owner(), 'GET', `/transfers/${id}/download`);
      expect(download.statusCode).toBe(200);
    });

    it('leaves a running export to its live run, and takes over one whose worker stopped (#810)', async () => {
      const id = await exportRow('running');
      // Delivered again while the first run still beats: the row stays with that run.
      await work(id, {});
      expect(await read(id)).toMatchObject({ status: 'running', runId: null });
      // Quiet for minutes: the worker died, the job delivered again takes it over.
      await source.db
        .update(projectTransfer)
        .set({ updatedAt: new Date(Date.now() - 10 * 60 * 1000) })
        .where(eq(projectTransfer.id, id));
      await work(id, {});
      expect(await read(id)).toMatchObject({ status: 'ready' });
      expect(await exists(id)).toBe(true);
    });

    it('an import whose row was taken over creates no project (#810)', async () => {
      const archive = await exportRow();
      await work(archive, {});
      const importer = await signUp(source.app, 'fenced-importer');
      const [row] = await source.db
        .insert(projectTransfer)
        .values({ kind: 'import', userId: importer.id, projectName: '' })
        .returning();
      const id = row?.id as string;
      await copyFile(transferFile(source.deps.root, archive), transferFile(source.deps.root, id));
      const other = randomUUID();
      // Another worker claims the row while this run reads the archive.
      const db = Object.create(source.db) as Database;
      db.transaction = (async (...args: Parameters<Database['transaction']>) => {
        await source.db
          .update(projectTransfer)
          .set({ runId: other })
          .where(eq(projectTransfer.id, id));
        return source.db.transaction(...args);
      }) as Database['transaction'];
      await work(id, { db });
      expect(await read(id)).toMatchObject({ status: 'running', runId: other });
      expect(
        await source.db.select().from(projectMember).where(eq(projectMember.userId, importer.id)),
      ).toEqual([]);
    });

    it('a run whose row was taken over never finishes it nor touches its archive (#810)', async () => {
      const id = await exportRow();
      const other = randomUUID();
      let taken = false;
      const storage = {
        ...source.deps.storage,
        async read(...args: Parameters<typeof source.deps.storage.read>) {
          // Another worker claims the row while this run is still writing.
          if (!taken)
            await source.db
              .update(projectTransfer)
              .set({ runId: other })
              .where(eq(projectTransfer.id, id));
          taken = true;
          return source.deps.storage.read(...args);
        },
      };
      await work(id, { storage });
      expect(taken).toBe(true);
      expect(await read(id)).toMatchObject({ status: 'running', runId: other });
      expect(await exists(id)).toBe(false);
      expect(
        (await readdir(transfersDir(source.deps.root))).filter((n) => n.startsWith(id)),
      ).toEqual([]);
      // Still running for the other worker: it would hold the one export of the project.
      await source.db.delete(projectTransfer).where(eq(projectTransfer.id, id));
    });

    it('answers a second cancel with 409 and the cancelled transfer', async () => {
      const id = await exportRow('running');
      expect((await call(source.app, owner(), 'POST', `/transfers/${id}/cancel`)).statusCode).toBe(
        200,
      );
      const second = await call(source.app, owner(), 'POST', `/transfers/${id}/cancel`);
      expect(second.statusCode).toBe(409);
      expect(second.json().error.details).toMatchObject({
        id,
        status: 'failed',
        failure: 'cancelled',
      });
      expect(await read(id)).toBeDefined();
    });

    it("refuses someone else's, unknown and unauthenticated cancels", async () => {
      const id = await exportRow();
      const foreign = await call(
        source.app,
        people.editor ?? null,
        'POST',
        `/transfers/${id}/cancel`,
      );
      expect(foreign.statusCode).toBe(404);
      expect(foreign.json().error.code).toBe('not_found');
      const unknown = await call(
        source.app,
        owner(),
        'POST',
        '/transfers/0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2aff/cancel',
      );
      expect(unknown.statusCode).toBe(404);
      expect((await call(source.app, null, 'POST', `/transfers/${id}/cancel`)).statusCode).toBe(
        401,
      );
      expect(await read(id)).toMatchObject({ status: 'queued' });
      await call(source.app, owner(), 'DELETE', `/transfers/${id}`);
    });

    it('is advertised on the instance version', async () => {
      const res = await call(source.app, owner(), 'GET', '/instance/version');
      expect(res.json().capabilities).toContain(TRANSFER_CANCEL_CAPABILITY);
    });
  });

  /** An archive of one root board and one file, built by hand around `file`. */
  async function handmade(file: {
    data: Buffer;
    size?: number;
    sha256?: string | null;
    compress?: boolean;
    withFile?: boolean;
    extraRoot?: string;
    /** A value among the elements that is no card at all. */
    notACard?: boolean;
  }) {
    const ids = {
      root: '0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a20',
      asset: '0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a21',
    };
    const at = new Date().toISOString();
    const doc = createBoardDoc(ids.root);
    if (file.extraRoot) doc.getMap(file.extraRoot).set('done', true);
    if (file.notACard) doc.getMap('elements').set('plain-0001', 'text');
    addElement(doc, {
      id: 'image-00001',
      type: 'image',
      assetId: ids.asset,
      source: { kind: 'uploaded-video', assetId: ids.asset, timeSeconds: 0 },
      x: 0,
      y: 0,
      w: 240,
      z: 'a0',
      parent: null,
      createdAt: 1,
      createdBy: null,
    });
    addElement(doc, {
      id: 'frame-00001',
      type: 'frame',
      assetId: ids.asset,
      source: { kind: 'uploaded-video', assetId: ids.asset, timeSeconds: 0 },
      x: 300,
      y: 0,
      w: 240,
      z: 'a1',
      parent: null,
      createdAt: 1,
      createdBy: null,
    } as never);
    const path = join(tempDir('inkadra-hand-'), 'a.zip');
    const zip = writeZip(path);
    const json = (name: string, value: unknown) => zip.addJson(name, value);
    if (file.withFile !== false)
      await zip.addBuffer(`files/${ids.asset}`, file.data, file.compress ?? false);
    await json('manifest.json', {
      format: 'inkadra-project',
      formatVersion: 1,
      appVersion: 'test',
      exportedAt: at,
      docSchemaVersion: CURRENT_SCHEMA_VERSION,
      counts: { boards: 1, assets: 1, comments: 0, versions: 0 },
    });
    await json('project.json', {
      id: ids.root,
      name: 'Night Shift',
      icon: { shape: 'circle', color: 'blue' },
      type: null,
      shootingStart: null,
      shootingEnd: null,
      archived: false,
      createdAt: at,
    });
    await json('boards.json', [
      {
        id: ids.root,
        parentId: null,
        kind: 'board',
        title: 'Night Shift',
        position: 'a0',
        coverAssetId: null,
        schemaVersion: CURRENT_SCHEMA_VERSION,
        createdBy: null,
        createdAt: at,
        updatedAt: at,
      },
    ]);
    await zip.addBuffer(`boards/${ids.root}/document.yjs`, Buffer.from(Y.encodeStateAsUpdate(doc)));
    await json('assets.json', [
      {
        id: ids.asset,
        kind: 'image',
        mime: 'image/png',
        filename: 'still.png',
        size: file.size ?? file.data.length,
        sha256:
          file.sha256 === undefined
            ? createHash('sha256').update(file.data).digest('hex')
            : file.sha256,
        sourceUrl: null,
        createdBy: null,
        createdAt: at,
      },
    ]);
    await zip.close();
    return path;
  }
  const importDeps = (overrides: Partial<Parameters<typeof importProject>[0]> = {}) => ({
    db: target.db,
    storage: target.deps.storage,
    jobs: target.deps.jobs,
    uploadMaxSize: 0,
    importMaxSize: 1024 ** 3,
    ...overrides,
  });
  const storedOriginals = async () =>
    (await readdir(join(target.deps.root, 'files', 'originals')).catch(() => [])).length;

  it('imports Tiptap position migrations but rejects unrelated roots', async () => {
    const owner = await signUp(target.app, 'tiptap-roots');
    const path = await handmade({
      data: png,
      extraRoot: '__tiptap_position_migrations:item:1244454727:98',
    });
    const result = await importProject(importDeps(), path, owner.id);
    expect(result.summary).toMatchObject({ boards: 1, files: 1 });
    // An archive from before decision 0121 has no views: its board keeps them null.
    const [imported] = await target.db
      .select({ views: board.views })
      .from(board)
      .where(eq(board.projectId, result.projectId));
    expect(imported).toEqual({ views: null });
    const unknown = await handmade({ data: png, extraRoot: 'unexpected' });
    await expect(importProject(importDeps(), unknown, owner.id)).rejects.toThrow(
      'Unknown root type',
    );
  });

  it.skipIf(!process.env.QA_PROJECT_ARCHIVE)(
    'imports the real QA round 3 project archive',
    async () => {
      const owner = await signUp(target.app, 'qa-round-three');
      const result = await importProject(importDeps(), process.env.QA_PROJECT_ARCHIVE!, owner.id);
      expect(result.summary).toMatchObject({ boards: 2, files: 11, comments: 1 });
    },
  );

  it('fails, and keeps no file, when a file entry is truncated', async () => {
    const owner = await signUp(target.app, 'damaged');
    const before = await storedOriginals();
    const data = Buffer.from('frame by frame '.repeat(4096));
    const declared = data.length + 100;
    const path = await handmade({ data, size: declared, sha256: null, compress: true });
    // The central directory promises more bytes than the deflated data holds: the reader
    // fails at the end of the entry, which must fail the import instead of hanging it.
    const bytes = await readFile(path);
    const header = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    bytes.writeUInt32LE(declared, header + 24);
    await writeFile(path, bytes);
    await expect(importProject(importDeps(), path, owner.id)).rejects.toThrow();
    expect(await storedOriginals()).toBe(before);
    const projects = await call(target.app, owner, 'GET', '/projects');
    expect(projects.json().items).toHaveLength(0);
  });

  it('refuses an archive over the storage limit before or at commit, keeping nothing (#850)', async () => {
    const owner = await signUp(target.app, 'over-limit');
    const before = await storedOriginals();
    const path = await handmade({ data: png });
    const full = { reason: 'storage_full' };
    // Over the limit from the start: no file is written.
    const small = { STORAGE_LIMIT: undefined, STORAGE_LIMIT_PER_USER: png.length - 1 };
    await expect(
      importProject(importDeps({ storageEnv: small }), path, owner.id),
    ).rejects.toMatchObject(full);
    expect(await storedOriginals()).toBe(before);
    // The space is taken while the files are written: the commit refuses and removes them.
    const env = { STORAGE_LIMIT: undefined, STORAGE_LIMIT_PER_USER: 1e9 };
    const storage = {
      ...target.deps.storage,
      async writeStream(...args: Parameters<typeof target.deps.storage.writeStream>) {
        await target.deps.storage.writeStream(...args);
        env.STORAGE_LIMIT_PER_USER = 1;
      },
    };
    await expect(
      importProject(importDeps({ storageEnv: env, storage }), path, owner.id),
    ).rejects.toMatchObject(full);
    expect(await storedOriginals()).toBe(before);
    const projects = await call(target.app, owner, 'GET', '/projects');
    expect(projects.json().items).toHaveLength(0);
  });

  it('skips files that are missing or do not match their checksum, and says so', async () => {
    const owner = await signUp(target.app, 'skipper');
    for (const path of [
      await handmade({ data: png, sha256: 'f'.repeat(64) }),
      await handmade({ data: png, withFile: false }),
    ]) {
      const result = await importProject(importDeps(), path, owner.id);
      expect(result.summary).toMatchObject({ files: 0, skippedFiles: 1 });
      const files = await target.db
        .select()
        .from(asset)
        .where(eq(asset.projectId, result.projectId));
      expect(files).toHaveLength(0);
      const [board0] = await target.db
        .select()
        .from(board)
        .where(eq(board.projectId, result.projectId));
      const [stored] = await target.db
        .select()
        .from(boardDoc)
        .where(eq(boardDoc.boardId, board0?.id as string));
      const doc = new Y.Doc();
      Y.applyUpdate(doc, stored?.state as Uint8Array);
      // The image card stays, showing a missing file; the frame loses its optional picture.
      expect(roots(doc).elements.get('image-00001')?.get('assetId')).toMatch(/^[0-9a-f-]{36}$/);
      expect(roots(doc).elements.get('frame-00001')?.has('assetId')).toBe(false);
      expect(roots(doc).elements.get('frame-00001')?.has('source')).toBe(false);
      expect(roots(doc).elements.get('image-00001')?.has('source')).toBe(false);
    }
  });

  it('keeps cards it cannot read as stored, says on which boards, and exports them again', async () => {
    const owner = await signUp(target.app, 'unreadable');
    const first = await importProject(importDeps(), await handmade({ data: png }), owner.id);
    expect(first.summary.unreadableCards).toBeUndefined();
    const rootOf = async (projectId: string) => {
      const [row] = await target.db.select().from(board).where(eq(board.projectId, projectId));
      return row?.id as string;
    };
    const docOf = async (boardId: string) => {
      const [row] = await target.db.select().from(boardDoc).where(eq(boardDoc.boardId, boardId));
      const doc = new Y.Doc();
      Y.applyUpdate(doc, row?.state as Uint8Array);
      return doc;
    };
    const firstBoard = await rootOf(first.projectId);
    const doc = await docOf(firstBoard);
    const { elements } = roots(doc);
    const card = (fields: Record<string, unknown>) => new Y.Map<unknown>(Object.entries(fields));
    // One that lost a field, one of no known type, one with nothing of a card in it.
    elements.get('image-00001')?.delete('x');
    elements.set('unknown-0001', card({ id: 'unknown-0001', type: 'hologram', beam: 7 }));
    elements.set('garbage-0001', card({ type: 'todo', items: 'none', list: 4, createdBy: 9 }));
    await storeDoc(target.db, firstBoard, doc);
    const state = Y.encodeStateAsUpdate(doc);
    await target.db.insert(boardVersion).values({
      boardId: firstBoard,
      kind: 'named',
      name: 'Cut 1',
      state,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      size: state.byteLength,
      elementCount: elements.size,
    });

    // Twice: what an import stored can be exported and imported again.
    let projectId = first.projectId;
    for (let round = 0; round < 2; round++) {
      const path = join(tempDir('inkadra-unreadable-'), 'a.zip');
      await exportProject(importDeps(), projectId, path);
      const next = await importProject(importDeps(), path, owner.id);
      projectId = next.projectId;
      const boardId = await rootOf(projectId);
      expect(next.summary).toMatchObject({
        elements: 1,
        files: 1,
        unreadableCards: [{ boardId, title: 'Night Shift', count: 3 }],
      });
      const [file] = await target.db.select().from(asset).where(eq(asset.projectId, projectId));
      const [version] = await target.db
        .select()
        .from(boardVersion)
        .where(eq(boardVersion.boardId, boardId));
      const saved = new Y.Doc();
      Y.applyUpdate(saved, version?.state as Uint8Array);
      for (const copy of [await docOf(boardId), saved]) {
        const cards = roots(copy).elements;
        expect(cards.get('unknown-0001')?.toJSON()).toEqual({
          id: 'unknown-0001',
          type: 'hologram',
          beam: 7,
        });
        expect(cards.get('garbage-0001')?.get('items')).toBe('none');
        // What it refers to is of the new project, like any card's.
        expect(cards.get('image-00001')?.get('assetId')).toBe(file?.id);
        expect(cards.get('image-00001')?.has('x')).toBe(false);
      }
    }

    // One that rewriting the ids makes readable again is not counted.
    const mended = await docOf(firstBoard);
    for (const id of ['unknown-0001', 'garbage-0001']) roots(mended).elements.delete(id);
    roots(mended).elements.get('image-00001')?.set('x', 0);
    roots(mended).elements.get('image-00001')?.set('rotation', 999);
    await storeDoc(target.db, firstBoard, mended);
    const mendedPath = join(tempDir('inkadra-unreadable-'), 'm.zip');
    await exportProject(importDeps(), first.projectId, mendedPath);
    const clean = await importProject(importDeps(), mendedPath, owner.id);
    expect(clean.summary.elements).toBe(2);
    expect(clean.summary.unreadableCards).toBeUndefined();

    // An entry that is no card at all refuses the archive.
    await expect(
      importProject(importDeps(), await handmade({ data: png, notACard: true }), owner.id),
    ).rejects.toMatchObject({ reason: 'invalid_archive' });

    // The rest of the document is checked as strictly as before.
    const odd = await docOf(firstBoard);
    odd.getMap('unexpected').set('done', true);
    await storeDoc(target.db, firstBoard, odd);
    const path = join(tempDir('inkadra-unreadable-'), 'b.zip');
    await exportProject(importDeps(), first.projectId, path);
    await expect(importProject(importDeps(), path, owner.id)).rejects.toThrow('Unknown root type');
  });

  it('keeps the imported project and its files when thumbnails cannot be queued', async () => {
    const owner = await signUp(target.app, 'queueless');
    const failing = {
      processAsset: async () => {
        throw new Error('queue down');
      },
    };
    const result = await importProject(
      importDeps({ jobs: failing }),
      await handmade({ data: png }),
      owner.id,
    );
    const [file] = await target.db
      .select()
      .from(asset)
      .where(eq(asset.projectId, result.projectId));
    expect(file?.status).toBe('processing');
    expect(await target.deps.storage.size(file?.storageKey as string)).toBe(png.length);
  });

  it('stops an import that is cancelled while it runs, keeping nothing', async () => {
    const owner = await signUp(target.app, 'canceller');
    const before = await storedOriginals();
    const path = await handmade({ data: png });
    const [row] = await target.db
      .insert(projectTransfer)
      .values({ kind: 'import', userId: owner.id, projectName: '' })
      .returning();
    const id = row?.id as string;
    await mkdir(transfersDir(target.deps.root), { recursive: true });
    await copyFile(path, transferFile(target.deps.root, id));
    // The person cancels while the first file is being written.
    const storage = {
      ...target.deps.storage,
      async writeStream(...args: Parameters<typeof target.deps.storage.writeStream>) {
        await target.deps.storage.writeStream(...args);
        expect((await call(target.app, owner, 'DELETE', `/transfers/${id}`)).statusCode).toBe(204);
      },
    };
    await runTransfer(
      {
        db: target.db,
        storage,
        jobs: target.deps.jobs,
        dataDir: target.deps.root,
        uploadMaxSize: 0,
        importMaxSize: 1024 ** 3,
        log: pino({ level: 'silent' }),
      },
      id,
    );
    const [after] = await target.db
      .select()
      .from(projectTransfer)
      .where(eq(projectTransfer.id, id));
    expect(after).toMatchObject({ status: 'failed', failure: 'cancelled', projectId: null });
    expect(await storedOriginals()).toBe(before);
    const projects = await call(target.app, owner, 'GET', '/projects');
    expect(projects.json().items).toHaveLength(0);
  });

  it('refuses the download to an exporter who is no longer an editor', async () => {
    const started = await call(
      source.app,
      people.editor ?? null,
      'POST',
      `/projects/${projectId}/exports`,
    );
    await source.deps.jobs.idle();
    const id = started.json().id;
    await call(
      source.app,
      people.owner ?? null,
      'PUT',
      `/projects/${projectId}/members/${people.editor?.id}`,
      {
        role: 'viewer',
      },
    );
    expect(
      (await call(source.app, people.editor ?? null, 'GET', `/transfers/${id}/download`))
        .statusCode,
    ).toBe(403);
    await call(
      source.app,
      people.owner ?? null,
      'PUT',
      `/projects/${projectId}/members/${people.editor?.id}`,
      {
        role: 'editor',
      },
    );
  });

  it('refuses an archive the disk has no room for before receiving it', async () => {
    const roomy = await instance(await freshDatabase(url as string, 'import_space'), {
      IMPORT_MAX_SIZE: '0',
    });
    try {
      const who = await signUp(roomy.app, 'big-importer');
      const response = await call(roomy.app, who, 'POST', '/projects/import', archive, {
        'content-type': 'application/zip',
        'content-length': String(2 ** 52),
      });
      expect(response.statusCode).toBe(413);
      expect(response.json().error.code).toBe('payload_too_large');
      expect(await readdir(transfersDir(roomy.deps.root))).toEqual([]);
    } finally {
      await roomy.close();
    }
  });

  describe('Idempotency-Key on POST /projects/import (decision 0127)', () => {
    let importer: { id: string; cookie: string };
    const zip = { 'content-type': 'application/zip' };
    const post = (key: string | null, body: Buffer = archive, who = importer) =>
      call(source.app, who, 'POST', '/projects/import', body, {
        ...zip,
        ...(key === null ? {} : { 'idempotency-key': key }),
      });
    const lookup = (key: string, who = importer) =>
      call(source.app, who, 'GET', `/transfers/import-requests/${encodeURIComponent(key)}`);
    const imports = async () =>
      (
        await source.db
          .select({ id: projectTransfer.id })
          .from(projectTransfer)
          .where(and(eq(projectTransfer.userId, importer.id), eq(projectTransfer.kind, 'import')))
      ).length;
    const ownedProjects = async () =>
      (await call(source.app, importer, 'GET', '/projects')).json().items.length;

    beforeAll(async () => {
      importer = await signUp(source.app, 'retrying-importer');
    });

    it('answers a retry with the first import as it is now, whatever its status, starting nothing', async () => {
      const key = 'a/key?with#odd%chars';
      const first = await post(key);
      expect(first.statusCode).toBe(202);
      const id = first.json().id;
      await source.deps.jobs.idle();
      const before = { transfers: await imports(), projects: await ownedProjects() };
      expect(before.projects).toBe(1);

      const ready = await post(key);
      expect(ready.statusCode).toBe(202);
      expect(ready.headers.location).toBe(`/api/v1/transfers/${id}`);
      expect(ProjectTransfer.parse(ready.json())).toMatchObject({ id, status: 'ready' });
      expect(ready.json().projectId).not.toBeNull();
      expect((await lookup(key)).json()).toMatchObject({ id, status: 'ready' });

      for (const state of [
        { status: 'queued', failure: null },
        { status: 'running', failure: null },
        { status: 'failed', failure: 'invalid_archive' },
        { status: 'failed', failure: 'cancelled' },
      ] as const) {
        await source.db.update(projectTransfer).set(state).where(eq(projectTransfer.id, id));
        // Queued or running: the import itself, not the one-import-at-a-time 409.
        const again = await post(key);
        expect(again.statusCode).toBe(202);
        expect(again.json()).toMatchObject({ id, ...state });
        expect((await lookup(key)).json()).toMatchObject({ id, ...state });
      }
      await source.deps.jobs.idle();
      expect({ transfers: await imports(), projects: await ownedProjects() }).toEqual(before);
    });

    it('refuses the same key with another Content-Length and a malformed key', async () => {
      const key = randomUUID();
      expect((await post(key)).statusCode).toBe(202);
      await source.deps.jobs.idle();
      const changed = await post(key, Buffer.concat([archive, Buffer.from('x')]));
      expect(changed.statusCode).toBe(409);
      expect(changed.json().error.code).toBe('conflict');
      expect((await post('k'.repeat(129))).statusCode).toBe(400);
    });

    it('answers 404 once the import of the key was removed, and starts nothing', async () => {
      const key = randomUUID();
      const first = await post(key);
      await source.deps.jobs.idle();
      const removed = await call(source.app, importer, 'DELETE', `/transfers/${first.json().id}`);
      expect(removed.statusCode).toBe(204);
      const count = await imports();
      const retry = await post(key);
      expect(retry.statusCode).toBe(404);
      expect(retry.json().error.code).toBe('not_found');
      expect((await lookup(key)).statusCode).toBe(404);
      expect(await imports()).toBe(count);
    });

    it("looks up only the caller's own, unexpired key", async () => {
      const key = randomUUID();
      const first = await post(key);
      await source.deps.jobs.idle();
      const own = await lookup(key);
      expect(own.statusCode).toBe(200);
      expect(ProjectTransfer.parse(own.json()).id).toBe(first.json().id);
      const stranger = await signUp(source.app, 'key-stranger');
      expect((await lookup(key, stranger)).statusCode).toBe(404);
      expect((await lookup(randomUUID())).statusCode).toBe(404);
      expect(
        (await call(source.app, null, 'GET', `/transfers/import-requests/${key}`)).statusCode,
      ).toBe(401);
      // Seven days later the key is forgotten: the lookup says 404 and a POST imports again.
      await source.db
        .update(creationRequest)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(creationRequest.resourceId, first.json().id));
      expect((await lookup(key)).statusCode).toBe(404);
      const fresh = await post(key);
      expect(fresh.statusCode).toBe(202);
      expect(fresh.json().id).not.toBe(first.json().id);
      await source.deps.jobs.idle();
    });

    it('makes one import of two requests with the same key, without a lock while receiving', async () => {
      const key = randomUUID();
      const count = await imports();
      const dir = transfersDir(source.deps.root);
      const partials = async () =>
        (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith('.partial'));
      // The first request stalls halfway through its archive.
      const slow = new PassThrough();
      const stalled = source.app.inject({
        method: 'POST',
        url: '/api/v1/projects/import',
        headers: {
          cookie: importer.cookie,
          origin: 'http://localhost:3000',
          ...zip,
          'content-length': String(archive.length),
          'idempotency-key': key,
        },
        payload: slow,
      });
      slow.write(archive.subarray(0, 1024));
      for (let i = 0; i < 200 && (await partials()).length === 0; i++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      expect(await partials()).toHaveLength(1);
      // Meanwhile neither the lookup nor the retry waits for it: no lock is held while receiving.
      expect((await lookup(key)).statusCode).toBe(404);
      const retry = await post(key);
      expect(retry.statusCode).toBe(202);
      // The stalled request finishes: it finds the key, discards its archive, answers as a retry.
      slow.end(archive.subarray(1024));
      const late = await stalled;
      expect(late.statusCode).toBe(202);
      expect(late.json().id).toBe(retry.json().id);
      expect(await partials()).toHaveLength(0);
      // Every archive left on disk belongs to a transfer: the discarded one is gone.
      const known = new Set(
        (await source.db.select({ id: projectTransfer.id }).from(projectTransfer)).map((r) => r.id),
      );
      expect((await readdir(dir)).filter((f) => !known.has(f.split('.')[0] ?? ''))).toEqual([]);
      await source.deps.jobs.idle();
      expect(await imports()).toBe(count + 1);
    });

    it('imports as before without the header, remembering nothing', async () => {
      const remembered = async () =>
        (
          await source.db
            .select()
            .from(creationRequest)
            .where(eq(creationRequest.userId, importer.id))
        ).length;
      const before = await remembered();
      const plainImport = await post(null);
      expect(plainImport.statusCode).toBe(202);
      await source.deps.jobs.idle();
      expect(await remembered()).toBe(before);
    });

    it('is advertised on the instance version', async () => {
      const res = await call(source.app, importer, 'GET', '/instance/version');
      expect(res.json().capabilities).toContain(IDEMPOTENT_IMPORT_CAPABILITY);
    });
  });
});
