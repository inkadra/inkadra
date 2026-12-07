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
import { eq, sql } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createAuth } from '../auth.ts';
import { loadConfig } from '../config.ts';
import { createDatabase, runMigrations } from '../db/client.ts';
import { asset, board, boardDoc, boardGrant, projectExportSettings } from '../db/schema.ts';
import { docAssetIds, writeBoardIndex } from '../search/index-doc.ts';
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
    await db.transaction((tx) => writeBoardIndex(tx, boardId, doc));
  }

  beforeAll(async () => {
    await runMigrations(config.DATABASE_URL, migrationsFolder);
    await db.execute(sql`truncate table "user", project, instance_setting cascade`);
    app = await createApp({ config, db, auth: createAuth(config, db), log, ...testDeps(db, log) });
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
    for (const title of ['A', 'B', 'Trashed']) {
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
    ]);
    const projectId = project.id as string;
    await file('onA', { projectId });
    await file('onB', { projectId });
    await file('onBoth', { projectId });
    await file('cover', { projectId });
    await file('uploadedToA', { projectId, boardId: boards.A });
    await file('uploadedToAShownOnB', { projectId, boardId: boards.A });
    await file('loose', { projectId });
    await file('logo', { projectId });
    await file('onTrashed', { projectId });
    for (const name of ['onA', 'onBoth']) addElement(docs.A as Y.Doc, image(files[name] as string));
    for (const name of ['onB', 'onBoth', 'uploadedToAShownOnB'])
      addElement(docs.B as Y.Doc, image(files[name] as string));
    addElement(docs.Trashed as Y.Doc, image(files.onTrashed as string));
    for (const name of ['A', 'B', 'Trashed']) await index(name);
    await db
      .update(board)
      .set({ coverAssetId: files.cover })
      .where(eq(board.id, boards.A as string));
    await db
      .update(board)
      .set({ deletedAt: new Date() })
      .where(eq(board.id, boards.Trashed as string));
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
});
