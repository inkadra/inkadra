import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import {
  addElement,
  boardDocName,
  CURRENT_SCHEMA_VERSION,
  createBoardDoc,
  type Element,
  newElementId,
} from '@inkadra/doc-schema';
import { and, eq, sql } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { createAuth } from './auth.ts';
import { attachCollab, createCollabServer } from './collab.ts';
import { loadConfig } from './config.ts';
import { createDatabase, runMigrations } from './db/client.ts';
import { asset, boardAsset, boardDoc, boardElementIndex, boardGrant } from './db/schema.ts';
import { createApp } from './http/app.ts';
import { writeBoardIndex } from './search/index-doc.ts';
import { testDeps } from './test-deps.ts';
import { directVersionWriter, insertNamedVersion, snapshot } from './versions.ts';

const url = process.env.DATABASE_URL;
const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));

const image = (assetId: string): Element => ({
  id: newElementId(),
  type: 'image',
  assetId,
  x: 0,
  y: 0,
  w: 240,
  z: 'a0',
  parent: null,
  createdBy: null,
  createdAt: 0,
});

/**
 * Decision 0150: a file newly shown on a board opens through it only once someone who may
 * download it placed it there, over the collaboration connection or through the server.
 */
describe.skipIf(!url)('files placed on a board through collab (needs DATABASE_URL)', () => {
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
  const auth = createAuth(config, db);
  const collab = createCollabServer({ db, auth, log, publicUrl: config.PUBLIC_URL });
  const versions = directVersionWriter(collab, db, log);
  let app: Awaited<ReturnType<typeof createApp>>;
  let base = '';
  const people: Record<string, { cookie: string; id: string }> = {};
  const boards: Record<string, string> = {};
  const files: Record<string, string> = {};
  const open: Array<{ close(): void }> = [];

  const download = async (as: string, name: string) =>
    (
      await app.inject({
        method: 'GET',
        url: `/api/v1/assets/${files[name]}/file?download=1`,
        headers: {
          cookie: people[as]?.cookie ?? '',
          origin: config.PUBLIC_URL,
          'if-none-match': `"${files[name]}"`,
        },
      })
    ).statusCode;
  const shownOn = async (board: string, name: string) =>
    (
      await db
        .select()
        .from(boardAsset)
        .where(
          and(
            eq(boardAsset.boardId, boards[board] as string),
            eq(boardAsset.assetId, files[name] as string),
          ),
        )
    ).length > 0;
  /** Waits until the board's index has the card: its store and index ran. */
  const indexed = (elementId: string) =>
    expect
      .poll(
        async () =>
          (
            await db
              .select({ id: boardElementIndex.elementId })
              .from(boardElementIndex)
              .where(eq(boardElementIndex.elementId, elementId))
          ).length,
        { timeout: 15_000, interval: 200 },
      )
      .toBe(1);

  function connect(as: string, board: string) {
    const cookie = people[as]?.cookie ?? '';
    class CookieSocket extends WebSocket {
      constructor(address: string, protocols?: string | string[]) {
        super(address, protocols, { headers: { cookie }, origin: config.PUBLIC_URL });
      }
    }
    const websocketProvider = new HocuspocusProviderWebsocket({
      url: `ws://${base}/collab?schemaVersion=${CURRENT_SCHEMA_VERSION}&strictCards=1`,
      WebSocketPolyfill: CookieSocket,
    });
    const doc = new Y.Doc();
    const provider = new HocuspocusProvider({
      websocketProvider,
      name: boardDocName(boards[board] as string),
      document: doc,
    });
    provider.attach();
    const synced = new Promise<void>((resolve) => provider.on('synced', () => resolve()));
    const conn = {
      doc,
      synced,
      close() {
        provider.destroy();
        websocketProvider.destroy();
      },
    };
    open.push(conn);
    return conn;
  }

  async function file(name: string, uploadedTo: string) {
    const [row] = await db
      .insert(asset)
      .values({
        projectId: files.project as string,
        kind: 'image',
        mime: 'image/png',
        filename: `${name}.png`,
        size: 100,
        status: 'ready',
        storageKey: `originals/${randomUUID()}`,
        createdBy: people.owner?.id ?? null,
        boardId: boards[uploadedTo] as string,
      })
      .returning();
    files[name] = row?.id as string;
  }

  beforeAll(async () => {
    await runMigrations(config.DATABASE_URL, migrationsFolder);
    await db.execute(sql`truncate table "user", project, instance_setting cascade`);
    app = await createApp({ config, db, auth, log, ...testDeps(db, log) });
    attachCollab(app.server, collab);
    await app.listen({ host: '127.0.0.1', port: 0 });
    base = `127.0.0.1:${(app.server.address() as AddressInfo).port}`;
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
        payload: { name: 'Placements' },
      })
    ).json();
    files.project = project.id;
    await app.inject({
      method: 'PUT',
      url: `/api/v1/projects/${project.id}/members/${people.editor?.id}`,
      headers: owner,
      payload: { role: 'editor' },
    });
    for (const title of ['Moodboard', 'Client']) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${project.id}/boards`,
        headers: owner,
        payload: { parentBoardId: project.rootBoardId, title },
      });
      boards[title] = res.json().id;
    }
    // A project editor who only views the moodboard; someone invited to the client board only.
    await db.insert(boardGrant).values([
      { boardId: boards.Moodboard as string, userId: people.editor?.id as string, role: 'viewer' },
      { boardId: boards.Client as string, userId: people.granted?.id as string, role: 'editor' },
    ]);
    const moodboard = createBoardDoc(boards.Moodboard as string);
    for (const name of ['secret', 'shared', 'inVersion', 'inOwnersVersion']) {
      await file(name, 'Moodboard');
      addElement(moodboard, image(files[name] as string));
    }
    const state = Y.encodeStateAsUpdate(moodboard);
    await db.insert(boardDoc).values({
      boardId: boards.Moodboard as string,
      state,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      size: state.byteLength,
    });
    await db.transaction((tx) => writeBoardIndex(tx, boards.Moodboard as string, moodboard));
  });

  afterAll(async () => {
    for (const c of open) c.close();
    await collab.destroy();
    await app?.close();
    await client.end();
  });

  it('starts with the moodboard files out of reach of who may not download them', async () => {
    expect(await shownOn('Moodboard', 'secret')).toBe(true);
    expect(await download('editor', 'secret')).toBe(403);
    expect(await download('granted', 'secret')).toBe(404);
  });

  it('opens no file through a board for a person who placed it there without the right', async () => {
    const editor = connect('editor', 'Client');
    await editor.synced;
    const card = addElement(editor.doc, image(files.secret as string));
    await indexed(card.get('id') as string);
    expect(await shownOn('Client', 'secret')).toBe(false);
    // The card stays on the board; its file opens for nobody through it.
    expect(await download('editor', 'secret')).toBe(403);
    expect(await download('granted', 'secret')).toBe(404);
    editor.close();
  });

  it('opens a file pasted from the moodboard by someone who may download it', async () => {
    const owner = connect('owner', 'Client');
    await owner.synced;
    const card = addElement(owner.doc, image(files.shared as string));
    await indexed(card.get('id') as string);
    expect(await shownOn('Client', 'shared')).toBe(true);
    expect(await download('granted', 'shared')).toBe(304);
    owner.close();
  });

  it('approves what a version brings back only for who may download it', async () => {
    const restore = async (as: string, name: string) => {
      const version = createBoardDoc(boards.Client as string);
      const card = addElement(version, image(files[name] as string));
      const saved = await insertNamedVersion(
        db,
        { boardId: boards.Client as string, name, userId: people[as]?.id as string },
        snapshot(version),
      );
      if (!saved.ok) throw new Error('version not saved');
      const done = await versions.restore({
        boardId: boards.Client as string,
        versionId: saved.versionId,
        userId: people[as]?.id as string,
      });
      expect(done.ok).toBe(true);
      await indexed(card.get('id') as string);
    };
    await restore('editor', 'inVersion');
    expect(await shownOn('Client', 'inVersion')).toBe(false);
    expect(await download('granted', 'inVersion')).toBe(404);
    await restore('owner', 'inOwnersVersion');
    expect(await shownOn('Client', 'inOwnersVersion')).toBe(true);
    expect(await download('granted', 'inOwnersVersion')).toBe(304);
  });
});
