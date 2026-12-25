import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  addElement,
  createBoardDoc,
  type Element,
  newElementId,
  roots,
  setAnimaticAudio,
} from '@inkadra/doc-schema';
import { eq, inArray, sql } from 'drizzle-orm';
import pino from 'pino';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createAuth } from '../auth.ts';
import { loadConfig } from '../config.ts';
import { createDatabase, runMigrations } from '../db/client.ts';
import {
  asset,
  assetVariant,
  board,
  boardAsset,
  boardAssetApproval,
  boardDoc,
  boardElementIndex,
  boardGrant,
  boardVersion,
  projectExportSettings,
  shareGuest,
  shareLink,
  sharePick,
} from '../db/schema.ts';
import { approvePlacements } from '../file-placements.ts';
import { backfillIndex, docAssetIds, writeBoardIndex } from '../search/index-doc.ts';
import { testDeps } from '../test-deps.ts';
import { createApp } from './app.ts';

const base = () => ({
  id: newElementId(),
  x: 0,
  y: 0,
  w: 240,
  z: 'a0',
  parent: null,
  createdBy: null,
  createdAt: 0,
});
const image = (assetId: string): Element => ({ ...base(), type: 'image', assetId });

describe('files a board document shows (decision 0148)', () => {
  it('lists cards, references, stills, pictures in notes and the animatic sound', () => {
    const id = () => randomUUID();
    const ids = Array.from({ length: 8 }, id);
    const doc = createBoardDoc(randomUUID());
    addElement(doc, image(ids[0] as string));
    addElement(doc, {
      ...base(),
      type: 'character',
      name: 'Marta',
      assetId: ids[1],
      references: [ids[2] as string, 'not-a-file'],
    });
    addElement(doc, {
      ...base(),
      type: 'frame',
      source: { kind: 'uploaded-video', assetId: ids[3] as string, timeSeconds: 2 },
    });
    addElement(doc, { ...base(), type: 'link', url: 'https://example.com', imageAssetId: ids[4] });
    const note = addElement(doc, { ...base(), type: 'note' });
    const picture = new Y.XmlElement('noteImage');
    picture.setAttribute('assetId', ids[5] as string);
    (note.get('body') as Y.XmlFragment).insert(0, [picture]);
    setAnimaticAudio(doc, { assetId: ids[6] as string, volume: 1 });
    addElement(doc, { ...base(), type: 'file', assetId: (ids[7] as string).toUpperCase() });
    expect([...docAssetIds(doc)].sort()).toEqual([...ids].sort());
  });
});

const url = process.env.DATABASE_URL;
const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

describe.skipIf(!url)('file access by board (needs DATABASE_URL)', () => {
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
  const people: Record<string, { cookie: string; id: string }> = {};
  const files: Record<string, string> = {};
  const boards: Record<string, string> = {};
  const docs: Record<string, Y.Doc> = {};
  let projectId = '';
  let storage: ReturnType<typeof testDeps>['storage'];

  const send = (method: 'PATCH' | 'POST', path: string, as: string, payload: object) =>
    app.inject({
      method,
      url: `/api/v1${path}`,
      headers: { cookie: people[as]?.cookie ?? '', origin: config.PUBLIC_URL },
      payload,
    });
  const take = (name: string, from: string) => {
    const elements = roots(docs[from] as Y.Doc).elements;
    for (const [key, map] of elements) if (map.get('assetId') === files[name]) elements.delete(key);
  };
  const uploadBoard = async (name: string) =>
    (
      await db
        .select({ boardId: asset.boardId })
        .from(asset)
        .where(eq(asset.id, files[name] as string))
    )[0]?.boardId;

  const request = (path: string, as: string, headers: Record<string, string> = {}) =>
    app.inject({
      method: 'GET',
      url: `/api/v1${path}`,
      headers: { cookie: people[as]?.cookie ?? '', origin: config.PUBLIC_URL, ...headers },
    });
  /** Metadata: the lowest role, viewer, reads it. */
  const read = async (as: string, name: string) =>
    (await request(`/assets/${files[name]}`, as)).statusCode;
  /** A download of the original, answered 304 from the tag once it is allowed. */
  const download = async (as: string, name: string) =>
    (
      await request(`/assets/${files[name]}/file?download=1`, as, {
        'if-none-match': `"${files[name]}"`,
      })
    ).statusCode;

  async function file(name: string, over: Partial<typeof asset.$inferInsert> = {}) {
    const [row] = await db
      .insert(asset)
      .values({
        projectId: over.projectId ?? '',
        kind: 'image',
        mime: 'image/png',
        filename: `${name}.png`,
        size: 100,
        status: 'ready',
        storageKey: `originals/${randomUUID()}`,
        createdBy: people.owner?.id ?? null,
        ...over,
      })
      .returning();
    files[name] = row?.id as string;
  }

  async function index(name: string) {
    const boardId = boards[name] as string;
    const doc = docs[name] as Y.Doc;
    const state = Y.encodeStateAsUpdate(doc);
    await db
      .insert(boardDoc)
      .values({ boardId, state, schemaVersion: 2, size: state.byteLength })
      .onConflictDoUpdate({ target: boardDoc.boardId, set: { state } });
    // Placed by the owner, who may download every file of the project (decision 0150).
    await approvePlacements(db, boardId, [
      { actors: [people.owner?.id as string], ids: [...docAssetIds(doc)] },
    ]);
    await db.transaction((tx) => writeBoardIndex(tx, boardId, doc));
  }

  beforeAll(async () => {
    await runMigrations(config.DATABASE_URL, migrationsFolder);
    await db.execute(sql`truncate table "user", project, instance_setting cascade`);
    const deps = testDeps(db, log);
    storage = deps.storage;
    // Exports are queued, never run here.
    deps.jobs.runTransfer = async () => {};
    app = await createApp({ config, db, auth: createAuth(config, db), log, ...deps });
    for (const name of ['owner', 'editor', 'granted']) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/sign-up/email',
        headers: { origin: config.PUBLIC_URL },
        payload: { email: `${name}@example.com`, password: 'correct-horse-battery', name },
      });
      people[name] = {
        cookie: String(res.headers['set-cookie']).split(';')[0] ?? '',
        id: res.json().user.id,
      };
    }
    const owner = { cookie: people.owner?.cookie ?? '', origin: config.PUBLIC_URL };
    const project = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        headers: owner,
        payload: { name: 'Per board' },
      })
    ).json();
    await app.inject({
      method: 'PUT',
      url: `/api/v1/projects/${project.id}/members/${people.editor?.id}`,
      headers: owner,
      payload: { role: 'editor' },
    });
    for (const title of ['A', 'B', 'Trashed', 'TrashedB', 'CoverHolder']) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${project.id}/boards`,
        headers: owner,
        payload: { parentBoardId: project.rootBoardId, title },
      });
      boards[title] = res.json().id;
      docs[title] = createBoardDoc(res.json().id);
    }
    // A project editor lowered to viewer on B; someone who only has a grant on A.
    await db.insert(boardGrant).values([
      { boardId: boards.B as string, userId: people.editor?.id as string, role: 'viewer' },
      { boardId: boards.A as string, userId: people.granted?.id as string, role: 'editor' },
      { boardId: boards.TrashedB as string, userId: people.editor?.id as string, role: 'viewer' },
      {
        boardId: boards.CoverHolder as string,
        userId: people.editor?.id as string,
        role: 'viewer',
      },
    ]);
    projectId = project.id as string;
    await file('onA', { projectId });
    await file('onB', { projectId });
    await file('onBoth', { projectId });
    await file('cover', { projectId });
    await file('uploadedToA', { projectId, boardId: boards.A });
    await file('uploadedToAShownOnB', { projectId, boardId: boards.A });
    await file('loose', { projectId });
    await file('logo', { projectId });
    await file('onTrashed', { projectId });
    await file('onTrashedB', { projectId });
    await file('uploadedToAThenRemoved', { projectId, boardId: boards.A });
    await file('video', { projectId, kind: 'video', mime: 'video/mp4' });
    for (const name of ['uploadedToAThenRemoved', 'video'])
      addElement(docs.A as Y.Doc, image(files[name] as string));
    addElement(docs.TrashedB as Y.Doc, image(files.onTrashedB as string));
    for (const name of ['onA', 'onBoth']) addElement(docs.A as Y.Doc, image(files[name] as string));
    for (const name of ['onB', 'onBoth', 'uploadedToAShownOnB'])
      addElement(docs.B as Y.Doc, image(files[name] as string));
    addElement(docs.Trashed as Y.Doc, image(files.onTrashed as string));
    for (const name of ['A', 'B', 'Trashed', 'TrashedB']) await index(name);
    await db
      .update(board)
      .set({ coverAssetId: files.cover })
      .where(eq(board.id, boards.A as string));
    await db
      .update(board)
      .set({ deletedAt: new Date() })
      .where(inArray(board.id, [boards.Trashed as string, boards.TrashedB as string]));
    await db.insert(projectExportSettings).values({ projectId, logoAssetId: files.logo });
  });

  afterAll(async () => {
    await app?.close();
    await client.end();
  });

  it('refuses the originals of a board where a project editor is only a viewer', async () => {
    expect(await read('editor', 'onB')).toBe(200);
    expect(await download('editor', 'onB')).toBe(403);
    expect(await download('editor', 'uploadedToAShownOnB')).toBe(403);
    // Still an editor where the file is shown elsewhere too, and for the files of A.
    expect(await download('editor', 'onBoth')).toBe(304);
    expect(await download('editor', 'onA')).toBe(304);
  });

  it('hides the files of other boards from someone with a grant on one board', async () => {
    for (const name of ['onB', 'uploadedToAShownOnB', 'loose', 'onTrashed']) {
      expect(await read('granted', name)).toBe(404);
      expect(await download('granted', name)).toBe(404);
    }
    // What A shows, its cover, a file uploaded to A no board shows yet, and the project logo.
    for (const name of ['onA', 'onBoth', 'cover', 'uploadedToA', 'logo'])
      expect(await download('granted', name)).toBe(304);
  });

  it('keeps project members on files no live board shows, and the owner everywhere', async () => {
    expect(await download('editor', 'loose')).toBe(304);
    expect(await download('editor', 'onTrashed')).toBe(304);
    for (const name of Object.keys(files)) expect(await download('owner', name)).toBe(304);
  });

  it('follows the document: a file taken off a board is no longer opened through it', async () => {
    const elements = roots(docs.A as Y.Doc).elements;
    for (const [key, map] of elements)
      if (map.get('assetId') === files.onBoth) elements.delete(key);
    await index('A');
    expect(await download('editor', 'onBoth')).toBe(403);
    expect(await read('granted', 'onBoth')).toBe(404);
  });

  it('drops the upload board once a board shows the file, so a removal does not reopen it', async () => {
    // Shown on B by the index: A no longer decides, even when B lets it go.
    expect(await uploadBoard('uploadedToAShownOnB')).toBeNull();
    take('uploadedToAShownOnB', 'B');
    await index('B');
    expect(await read('granted', 'uploadedToAShownOnB')).toBe(404);
    expect(await uploadBoard('uploadedToAThenRemoved')).toBeNull();
    expect(await download('granted', 'uploadedToAThenRemoved')).toBe(304);
    take('uploadedToAThenRemoved', 'A');
    await index('A');
    // Shown by no board: the project role.
    expect(await read('granted', 'uploadedToAThenRemoved')).toBe(404);
    expect(await download('editor', 'uploadedToAThenRemoved')).toBe(304);
    // Still waiting for a board: the upload board.
    expect(await uploadBoard('uploadedToA')).toBe(boards.A);
  });

  it('keeps a lower grant on a board in the trash', async () => {
    expect(await read('editor', 'onTrashedB')).toBe(200);
    expect(await download('editor', 'onTrashedB')).toBe(403);
    expect(await read('granted', 'onTrashedB')).toBe(404);
    expect(await download('owner', 'onTrashedB')).toBe(304);
  });

  it('keeps the rule before 0148 for a project whose documents are not all indexed', async () => {
    const pending = (value: boolean) =>
      db
        .update(boardDoc)
        .set({ filesIndexed: !value })
        .where(eq(boardDoc.boardId, boards.B as string));
    await pending(true);
    try {
      expect(await read('granted', 'onB')).toBe(200);
      expect(await download('editor', 'onB')).toBe(304);
    } finally {
      await pending(false);
    }
    expect(await read('granted', 'onB')).toBe(404);
  });

  it('fills board_asset for documents stored before it, in the index backfill', async () => {
    const B = boards.B as string;
    await db.delete(boardAsset).where(eq(boardAsset.boardId, B));
    await db.update(boardDoc).set({ filesIndexed: false }).where(eq(boardDoc.boardId, B));
    await backfillIndex(db);
    const rows = await db.select().from(boardAsset).where(eq(boardAsset.boardId, B));
    expect(rows.map((r) => r.assetId)).toContain(files.onB);
    const [stored] = await db.select().from(boardDoc).where(eq(boardDoc.boardId, B));
    expect(stored?.filesIndexed).toBe(true);
    expect(await read('granted', 'onB')).toBe(404);
  });

  it('never names a file of another project from a document that names its id', async () => {
    const other = (await send('POST', '/projects', 'owner', { name: 'Elsewhere' })).json();
    await file('foreign', {
      projectId: other.id,
      filename: 'secret-name.pdf',
      boardId: other.rootBoardId,
    });
    const card = addElement(docs.A as Y.Doc, {
      ...base(),
      type: 'file',
      assetId: files.foreign as string,
    });
    await index('A');
    const [row] = await db
      .select({ title: boardElementIndex.title, text: boardElementIndex.text })
      .from(boardElementIndex)
      .where(eq(boardElementIndex.elementId, String(card.get('id'))));
    expect(`${row?.title} ${row?.text}`).not.toContain('secret-name');
    expect(await read('granted', 'foreign')).toBe(404);
    // Its upload board is another project's: not touched by this board's index.
    expect(await uploadBoard('foreign')).toBe(other.rootBoardId);
  });

  it('records a file newly shown only once someone who may download it placed it', async () => {
    await file('placed', { projectId });
    const A = boards.A as string;
    const doc = docs.A as Y.Doc;
    addElement(doc, image(files.placed as string));
    const state = Y.encodeStateAsUpdate(doc);
    await db.update(boardDoc).set({ state }).where(eq(boardDoc.boardId, A));
    const indexA = () => db.transaction((tx) => writeBoardIndex(tx, A, doc));
    await indexA();
    expect(await read('granted', 'placed')).toBe(404);
    // Someone with a grant on A only may not download it: nothing to approve (decision 0150).
    const placed = { ids: [files.placed as string] };
    await approvePlacements(db, A, [{ actors: [people.granted?.id as string], ...placed }]);
    await indexA();
    expect(await read('granted', 'placed')).toBe(404);
    await approvePlacements(db, A, [{ actors: [people.editor?.id as string], ...placed }]);
    await indexA();
    expect(await download('granted', 'placed')).toBe(304);
    // Used up once the index recorded it.
    expect(
      await db.select().from(boardAssetApproval).where(eq(boardAssetApproval.boardId, A)),
    ).toEqual([]);
  });

  it('sets a cover or the logo only from a picture the person may download', async () => {
    const cover = (as: string, name: string) =>
      send('PATCH', `/boards/${boards.A}`, as, { coverAssetId: files[name] });
    expect((await cover('granted', 'onB')).statusCode).toBe(400);
    expect((await cover('editor', 'onB')).statusCode).toBe(403);
    expect((await cover('granted', 'video')).statusCode).toBe(400);
    expect((await cover('granted', 'onA')).statusCode).toBe(200);
    const logo = (name: string) =>
      send('PATCH', `/projects/${projectId}/export-settings`, 'editor', {
        logoAssetId: files[name],
      });
    expect((await logo('onB')).statusCode).toBe(403);
  });

  it('lists in Storage only the files the person may open', async () => {
    await file('mineOnA', { projectId, createdBy: people.granted?.id ?? null, size: 300 });
    await file('mineOnB', { projectId, createdBy: people.granted?.id ?? null, size: 500 });
    addElement(docs.A as Y.Doc, image(files.mineOnA as string));
    addElement(docs.B as Y.Doc, image(files.mineOnB as string));
    await index('A');
    await index('B');
    const res = await request('/me/storage/files', 'granted');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.items.map((i: { id: string }) => i.id)).toEqual([files.mineOnA]);
    expect(body).toMatchObject({ hiddenCount: 1, hiddenBytes: 500 });
  });

  it('names in the picks of a link only the pictures its manager may open', async () => {
    const [link] = await db
      .insert(shareLink)
      .values({
        projectId,
        boardId: boards.A as string,
        role: 'guest_approve',
        tokenHash: randomUUID(),
        tokenSealed: 'sealed',
        proofing: true,
      })
      .returning();
    const [guest] = await db
      .insert(shareGuest)
      .values({ shareLinkId: link?.id as string, sessionExpiresAt: new Date(Date.now() + 60_000) })
      .returning();
    await db.insert(sharePick).values(
      ['onA', 'onB'].map((name) => ({
        guestId: guest?.id as string,
        shareLinkId: link?.id as string,
        boardId: boards.A as string,
        elementId: `card-${name}`,
        assetId: files[name] as string,
        pick: 'picked' as const,
      })),
    );
    const res = await request(`/share-links/${link?.id}/picks`, 'granted');
    expect(res.statusCode).toBe(200);
    const items = res.json().items as Array<{
      elementId: string;
      assetId: string | null;
      filename: string | null;
    }>;
    const of = (name: string) => items.find((i) => i.elementId === `card-${name}`);
    expect(of('onA')).toMatchObject({ assetId: files.onA, filename: 'onA.png' });
    expect(of('onB')).toMatchObject({ assetId: null, filename: null });
  });

  it('exports a project only for people who may download the files of every board', async () => {
    const exportAs = (as: string) => send('POST', `/projects/${projectId}/exports`, as, {});
    const refused = await exportAs('editor');
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.message).toMatch(/some boards/);
    expect((await exportAs('owner')).statusCode).toBeLessThan(300);
  });

  it('drops the upload board once a file is a cover or the logo', async () => {
    await file('coverFromA', { projectId, boardId: boards.A });
    const cover = (on: string, id: string | null) =>
      send('PATCH', `/boards/${boards[on]}`, 'owner', { coverAssetId: id });
    expect((await cover('A', files.coverFromA as string)).statusCode).toBe(200);
    expect(await uploadBoard('coverFromA')).toBeNull();
    expect((await cover('A', null)).statusCode).toBe(200);
    // Shown by no board: not given back to A's people.
    expect(await read('granted', 'coverFromA')).toBe(404);
    expect(await download('editor', 'coverFromA')).toBe(304);

    // The cover of a board in the trash where a project editor is only a viewer.
    await file('coverOfTrashed', { projectId, boardId: boards.A });
    expect((await cover('CoverHolder', files.coverOfTrashed as string)).statusCode).toBe(200);
    await db
      .update(board)
      .set({ deletedAt: new Date() })
      .where(eq(board.id, boards.CoverHolder as string));
    expect(await download('editor', 'coverOfTrashed')).toBe(403);
    // Even with an upload board left over (a file from before), the trash restricts first.
    await db
      .update(asset)
      .set({ boardId: boards.A })
      .where(eq(asset.id, files.coverOfTrashed as string));
    expect(await download('editor', 'coverOfTrashed')).toBe(403);
    expect(await read('granted', 'coverOfTrashed')).toBe(404);

    const key = `originals/${randomUUID()}`;
    await storage.write(
      key,
      Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
      ]),
      'application/octet-stream',
    );
    await file('logoFromA', { projectId, boardId: boards.A, storageKey: key, size: 16 });
    const logo = (id: string | null) =>
      send('PATCH', `/projects/${projectId}/export-settings`, 'owner', { logoAssetId: id });
    expect((await logo(files.logoFromA as string)).statusCode).toBe(200);
    expect(await uploadBoard('logoFromA')).toBeNull();
  });

  it('does not keep a project on the old rule for a document that cannot be read, or in the trash', async () => {
    // A board in the trash whose document is not indexed yet does not hold the project back.
    await db
      .update(boardDoc)
      .set({ filesIndexed: false })
      .where(eq(boardDoc.boardId, boards.Trashed as string));
    expect(await read('granted', 'onB')).toBe(404);
    // A live document that cannot be read counts as done, and is tried again by the hourly run.
    const B = boards.B as string;
    const [kept] = await db.select().from(boardDoc).where(eq(boardDoc.boardId, B));
    await db
      .update(boardDoc)
      .set({ state: Buffer.from([0xff, 0xff, 0xff, 0x7f]), filesIndexed: false })
      .where(eq(boardDoc.boardId, B));
    try {
      expect(await read('granted', 'onB')).toBe(200);
      const { failed } = await backfillIndex(db);
      expect(failed.map((f) => f.boardId)).toContain(B);
      const [after] = await db.select().from(boardDoc).where(eq(boardDoc.boardId, B));
      expect(after).toMatchObject({ filesIndexed: true, indexedAt: null });
      expect(await read('granted', 'onB')).toBe(404);
    } finally {
      await db
        .update(boardDoc)
        .set({ state: kept?.state as Buffer })
        .where(eq(boardDoc.boardId, B));
      await backfillIndex(db);
    }
  });

  it('keeps share links on the same board file access rule as members', async () => {
    const A = boards.A as string;
    const keyA = `originals/${randomUUID()}`;
    const keyB = `originals/${randomUUID()}`;
    await storage.write(keyA, Buffer.from('file-on-a'), 'application/pdf');
    await storage.write(keyB, Buffer.from('file-on-b'), 'application/pdf');
    await file('sharedA', {
      projectId,
      kind: 'file',
      mime: 'application/pdf',
      filename: 'a.pdf',
      storageKey: keyA,
      size: 9,
    });
    await file('onlyOnB', {
      projectId,
      kind: 'file',
      mime: 'application/pdf',
      filename: 'b.pdf',
      storageKey: keyB,
      size: 9,
    });
    const docA = docs.A as Y.Doc;
    const docB = docs.B as Y.Doc;
    addElement(docA, { ...base(), type: 'file', assetId: files.sharedA as string });
    addElement(docB, { ...base(), type: 'file', assetId: files.onlyOnB as string });
    await index('A');
    await index('B');
    // Reference B's file in A's document without a placement approval, then index A.
    const ref = addElement(docA, { ...base(), type: 'file', assetId: files.onlyOnB as string });
    const state = Y.encodeStateAsUpdate(docA);
    await db.update(boardDoc).set({ state, updatedAt: new Date() }).where(eq(boardDoc.boardId, A));
    await db.transaction((tx) => writeBoardIndex(tx, A, docA));

    const openLink = async (who: string) => {
      const created = await send('POST', `/boards/${A}/share-links`, who, {
        role: 'guest_view',
        allowDownload: true,
      });
      expect(created.statusCode).toBe(201);
      const link = created.json();
      const token = String(link.url).split('/s/')[1] ?? '';
      const sess = await app.inject({
        method: 'POST',
        url: `/api/v1/guest/links/${link.id}/session`,
        headers: { origin: config.PUBLIC_URL },
        payload: { token, name: 'Guest' },
      });
      expect(sess.statusCode).toBe(200);
      const raw = sess.headers['set-cookie'];
      const cookie = (Array.isArray(raw) ? raw[0] : String(raw))?.split(';')[0] ?? '';
      return { id: link.id as string, cookie };
    };

    try {
      for (const creator of ['granted', 'editor', 'owner']) {
        const g = await openLink(creator);
        const ok = await app.inject({
          method: 'GET',
          url: `/api/v1/guest/links/${g.id}/assets/${files.sharedA}/file`,
          headers: { cookie: g.cookie },
        });
        expect(ok.statusCode).toBe(200);
        const blocked = await app.inject({
          method: 'GET',
          url: `/api/v1/guest/links/${g.id}/assets/${files.onlyOnB}/file`,
          headers: { cookie: g.cookie },
        });
        expect(blocked.statusCode).toBe(404);
      }
      // Once approved for A (even before the next index), a link whose creator may download it serves it.
      await approvePlacements(db, A, [
        { actors: [people.owner?.id as string], ids: [files.onlyOnB as string] },
      ]);
      await db.update(boardDoc).set({ updatedAt: new Date() }).where(eq(boardDoc.boardId, A));
      const gOwner = await openLink('owner');
      const approved = await app.inject({
        method: 'GET',
        url: `/api/v1/guest/links/${gOwner.id}/assets/${files.onlyOnB}/file`,
        headers: { cookie: gOwner.cookie },
      });
      expect(approved.statusCode).toBe(200);
    } finally {
      roots(docA).elements.delete(String(ref.get('id')));
      await db.delete(boardAssetApproval).where(eq(boardAssetApproval.boardId, A));
      await index('A');
    }
  });

  it('applies the creator file access rule to guest version thumbnails', async () => {
    const A = boards.A as string;
    const webp = await sharp({
      create: { width: 32, height: 32, channels: 3, background: { r: 20, g: 120, b: 180 } },
    })
      .webp()
      .toBuffer();
    const vKey = `variants/${randomUUID()}/256.webp`;
    await storage.write(vKey, webp, 'image/webp');
    await file('verOnB', { projectId, storageKey: `originals/${randomUUID()}`, size: webp.length });
    await db.insert(assetVariant).values({
      assetId: files.verOnB as string,
      size: '256',
      width: 32,
      height: 32,
      storageKey: vKey,
      bytes: webp.length,
    });
    const docB = docs.B as Y.Doc;
    addElement(docB, image(files.verOnB as string));
    await index('B');

    const docA = docs.A as Y.Doc;
    const frameId = newElementId();
    addElement(docA, { ...base(), id: frameId, type: 'frame', assetId: files.onA as string });
    await index('A');

    // Named version referencing verOnB on the same frame id.
    const snap = createBoardDoc(A);
    addElement(snap, { ...base(), id: frameId, type: 'frame', assetId: files.verOnB as string });
    const vState = Y.encodeStateAsUpdate(snap);
    const [ver] = await db
      .insert(boardVersion)
      .values({
        boardId: A,
        kind: 'named',
        name: 'v1',
        state: vState,
        schemaVersion: 2,
        size: vState.byteLength,
        elementCount: 1,
        createdBy: people.owner?.id ?? null,
      })
      .returning();

    try {
      for (const creator of ['granted', 'editor']) {
        const created = await send('POST', `/boards/${A}/share-links`, creator, {
          role: 'guest_approve',
        });
        const link = created.json();
        const token = String(link.url).split('/s/')[1] ?? '';
        const sess = await app.inject({
          method: 'POST',
          url: `/api/v1/guest/links/${link.id}/session`,
          headers: { origin: config.PUBLIC_URL },
          payload: { token, name: 'Reviewer' },
        });
        const raw = sess.headers['set-cookie'];
        const cookie = (Array.isArray(raw) ? raw[0] : String(raw))?.split(';')[0] ?? '';

        const list = await app.inject({
          method: 'GET',
          url: `/api/v1/guest/links/${link.id}/boards/${A}/versions`,
          headers: { cookie },
        });
        expect(list.statusCode).toBe(200);
        expect(list.json().assets.map((a: { id: string }) => a.id)).not.toContain(files.verOnB);

        const thumb = await app.inject({
          method: 'GET',
          url: `/api/v1/guest/links/${link.id}/boards/${A}/versions/${ver?.id}/assets/${files.verOnB}/variants/256`,
          headers: { cookie },
        });
        expect(thumb.statusCode).toBe(404);
      }
    } finally {
      roots(docA).elements.delete(frameId);
      await db.delete(boardVersion).where(eq(boardVersion.id, ver?.id as string));
      await index('A');
    }
  });

  it('embeds in a set plan sheet only pictures the caller may open', async () => {
    const A = boards.A as string;
    const webp = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 200, g: 30, b: 30 } },
    })
      .webp()
      .toBuffer();
    const vKey = `variants/${randomUUID()}/2048.webp`;
    await storage.write(vKey, webp, 'image/webp');
    await file('planPicB', {
      projectId,
      mime: 'image/webp',
      storageKey: `originals/${randomUUID()}`,
      size: webp.length,
    });
    await db.insert(assetVariant).values({
      assetId: files.planPicB as string,
      size: '2048',
      width: 64,
      height: 64,
      storageKey: vKey,
      bytes: webp.length,
    });
    addElement(docs.B as Y.Doc, image(files.planPicB as string));
    await index('B');

    const docA = docs.A as Y.Doc;
    const planId = newElementId();
    addElement(docA, {
      ...base(),
      id: planId,
      type: 'plan',
      title: 'Studio',
      background: { assetId: files.planPicB as string, opacity: 1, x: 0, y: 0, w: 64, h: 64 },
    });
    const state = Y.encodeStateAsUpdate(docA);
    await db.update(boardDoc).set({ state, updatedAt: new Date() }).where(eq(boardDoc.boardId, A));
    await db.transaction((tx) => writeBoardIndex(tx, A, docA));

    try {
      const forGranted = await request(`/boards/${A}/plans/${planId}/sheet`, 'granted');
      expect(forGranted.statusCode).toBe(200);
      expect(forGranted.rawPayload.includes(Buffer.from('/Subtype /Image'))).toBe(false);

      const forOwner = await request(`/boards/${A}/plans/${planId}/sheet`, 'owner');
      expect(forOwner.statusCode).toBe(200);
      expect(forOwner.rawPayload.includes(Buffer.from('/Subtype /Image'))).toBe(true);
    } finally {
      roots(docA).elements.delete(planId);
      await index('A');
    }
  });

  it('refuses non-displayable file originals for viewers while keeping PDF and font specimens', async () => {
    const zipKey = `originals/${randomUUID()}`;
    const pdfKey = `originals/${randomUUID()}`;
    const fontKey = `originals/${randomUUID()}`;
    await storage.write(zipKey, Buffer.from('PK\x03\x04zip'), 'application/zip');
    await storage.write(pdfKey, Buffer.from('%PDF-1.7'), 'application/pdf');
    await storage.write(fontKey, Buffer.from('wOF2font'), 'font/woff2');
    await file('zipOnB', {
      projectId,
      kind: 'file',
      mime: 'application/zip',
      filename: 'archive.zip',
      storageKey: zipKey,
      size: 7,
    });
    await file('pdfOnB', {
      projectId,
      kind: 'file',
      mime: 'application/pdf',
      filename: 'script.pdf',
      storageKey: pdfKey,
      size: 8,
    });
    await file('fontOnB', {
      projectId,
      kind: 'file',
      mime: 'font/woff2',
      filename: 'title.woff2',
      storageKey: fontKey,
      size: 8,
    });
    const docB = docs.B as Y.Doc;
    for (const name of ['zipOnB', 'pdfOnB', 'fontOnB'])
      addElement(docB, { ...base(), type: 'file', assetId: files[name] as string });
    await index('B');

    // editor is a viewer on B: cannot fetch non-displayable originals even without ?download=1.
    expect((await request(`/assets/${files.zipOnB}/file`, 'editor')).statusCode).toBe(403);
    expect((await request(`/assets/${files.pdfOnB}/file`, 'editor')).statusCode).toBe(200);
    expect((await request(`/assets/${files.fontOnB}/file`, 'editor')).statusCode).toBe(200);
    // owner can download the archive.
    expect((await request(`/assets/${files.zipOnB}/file`, 'owner')).statusCode).toBe(200);
  });
});
