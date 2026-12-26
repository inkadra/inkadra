import { fileURLToPath } from 'node:url';
import { addFrame, addScene } from '@inkadra/canvas-core';
import { addElement, roots } from '@inkadra/doc-schema';
import { MySchedule, RecentBoard, type ShootingDayInput, z } from '@inkadra/shared';
import { eq, sql } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createAuth } from '../auth.ts';
import { loadConfig } from '../config.ts';
import { createDatabase, runMigrations } from '../db/client.ts';
import { asset, board, boardDoc, crewMember } from '../db/schema.ts';
import { writeBoardIndex } from '../search/index-doc.ts';
import { testDeps } from '../test-deps.ts';
import { createApp } from './app.ts';

const RecentBoards = z.object({ items: z.array(RecentBoard), nextCursor: z.null() });

const url = process.env.DATABASE_URL;
describe.skipIf(!url)('home overview: recent boards and shooting days (needs DATABASE_URL)', () => {
  const config = loadConfig({
    NODE_ENV: 'test',
    // Fixture setup creates many accounts on one loopback network. Auth limits have dedicated tests.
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
  const ids = {
    project: '',
    root: '',
    plan: '',
    scene: '',
    secret: '',
    archived: '',
    archivedRoot: '',
  };
  const day = (date: string, location: string): ShootingDayInput => ({
    date,
    callTime: '08:00',
    wrap: null,
    location,
    notes: '',
    blocks: [],
  });
  const request = (
    as: string | null,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    payload?: unknown,
  ) =>
    app.inject({
      method,
      url: `/api/v1${path}`,
      headers: as ? { cookie: people[as]?.cookie ?? '', origin: config.PUBLIC_URL } : {},
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
  const recent = async (as: string, query = '') => {
    const response = await request(as, 'GET', `/me/recent-boards${query}`);
    expect(response.statusCode).toBe(200);
    return RecentBoards.parse(response.json()).items;
  };
  const days = async (as: string, from: string, to: string) => {
    const response = await request(as, 'GET', `/me/shooting-days?from=${from}&to=${to}`);
    expect(response.statusCode).toBe(200);
    return MySchedule.parse(response.json()).items;
  };

  beforeAll(async () => {
    await runMigrations(
      config.DATABASE_URL,
      fileURLToPath(new URL('../../drizzle', import.meta.url)),
    );
    await db.execute(sql`truncate table "user", project, instance_setting cascade`);
    app = await createApp({ config, db, auth: createAuth(config, db), log, ...testDeps(db, log) });
    for (const name of ['owner', 'viewer', 'granted', 'stranger']) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/auth/sign-up/email',
        headers: { origin: config.PUBLIC_URL },
        payload: { email: `${name}@example.com`, password: 'correct-horse-battery', name },
      });
      expect(response.statusCode).toBe(200);
      people[name] = {
        id: response.json().user.id,
        cookie: String(response.headers['set-cookie']).split(';')[0] ?? '',
      };
    }
    const project = (await request('owner', 'POST', '/projects', { name: 'Last run' })).json();
    ids.project = project.id;
    ids.root = project.rootBoardId;
    for (const [key, title] of [
      ['plan', 'Shooting plan'],
      ['secret', 'Casting'],
    ] as const) {
      const child = await request('owner', 'POST', `/projects/${ids.project}/boards`, {
        parentBoardId: ids.root,
        title,
      });
      expect(child.statusCode).toBe(201);
      ids[key] = child.json().id;
    }
    const scene = await request('owner', 'POST', `/projects/${ids.project}/boards`, {
      parentBoardId: ids.plan,
      title: 'Scene 4',
    });
    expect(scene.statusCode).toBe(201);
    ids.scene = scene.json().id;
    const archived = (await request('owner', 'POST', '/projects', { name: 'Old' })).json();
    ids.archived = archived.id;
    ids.archivedRoot = archived.rootBoardId;
    expect(
      (
        await request('owner', 'PUT', `/projects/${ids.project}/members/${people.viewer?.id}`, {
          role: 'viewer',
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await request('owner', 'PUT', `/boards/${ids.plan}/grants/${people.granted?.id}`, {
          role: 'commenter',
        })
      ).statusCode,
    ).toBe(200);
    for (const [boardId, input] of [
      [ids.plan, day('2026-11-02', 'Station')],
      [ids.secret, day('2026-11-02', 'Studio')],
      [ids.scene, day('2026-11-03', 'Platform')],
      [ids.root, day('2026-11-20', 'Harbour')],
      [ids.archivedRoot, day('2026-11-02', 'Archive')],
    ] as const) {
      expect(
        (await request('owner', 'POST', `/boards/${boardId}/schedule`, input)).statusCode,
      ).toBe(201);
    }
    expect(
      (await request('owner', 'PATCH', `/projects/${ids.archived}`, { archived: true })).statusCode,
    ).toBe(200);
  });
  afterAll(async () => {
    await app?.close();
    await client.end({ timeout: 1 });
  });

  it('authorizes previews before reading persisted content and supports private revalidation', async () => {
    expect((await request(null, 'GET', `/boards/${ids.root}/preview`)).statusCode).toBe(401);
    expect((await request('stranger', 'GET', `/boards/${ids.root}/preview`)).statusCode).toBe(404);
    expect((await request('granted', 'GET', `/boards/${ids.root}/preview`)).statusCode).toBe(404);
    const response = await request('owner', 'GET', `/boards/${ids.root}/preview`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      assetIds: [],
      excerpts: [],
      elementCount: 0,
      drawing: [],
      review: { approved: 0, changes: 0, total: 0 },
    });
    expect(response.headers['cache-control']).toBe('private, no-cache');
    expect(response.headers.etag).toBeTruthy();
    const cached = await app.inject({
      method: 'GET',
      url: `/api/v1/boards/${ids.root}/preview`,
      headers: {
        cookie: people.owner?.cookie ?? '',
        'if-none-match': String(response.headers.etag),
      },
    });
    expect(cached.statusCode).toBe(304);
  });

  it('requires a signed-in person and validates the query', async () => {
    expect((await request(null, 'GET', '/me/recent-boards')).statusCode).toBe(401);
    expect(
      (await request(null, 'GET', '/me/shooting-days?from=2026-11-01&to=2026-11-02')).statusCode,
    ).toBe(401);
    for (const query of [
      '',
      '?from=2026-11-02',
      '?from=2026-11-03&to=2026-11-02',
      '?from=2026-11-01&to=2027-01-02',
      '?from=2026-02-30&to=2026-03-01',
    ]) {
      expect((await request('owner', 'GET', `/me/shooting-days${query}`)).statusCode).toBe(400);
    }
    expect((await request('owner', 'GET', '/me/recent-boards?limit=0')).statusCode).toBe(400);
    expect((await request('owner', 'GET', '/me/recent-boards?limit=51')).statusCode).toBe(400);
  });

  it('lists boards by last edit, document edits included, without archived projects', async () => {
    await db.insert(boardDoc).values({
      boardId: ids.secret,
      state: new Uint8Array(),
      schemaVersion: 1,
      size: 0,
      updatedAt: new Date(Date.now() + 60_000),
    });
    const items = await recent('owner');
    // Scene 4 was created last, then Casting, Shooting plan and the root; the document edit wins.
    expect(items.map((b) => b.id)).toEqual([ids.secret, ids.scene, ids.plan, ids.root]);
    expect(items[0]).toMatchObject({ projectName: 'Last run', myRole: 'owner', title: 'Casting' });
    expect(Date.parse(items[0]?.editedAt ?? '')).toBeGreaterThan(Date.now());
    expect((await recent('owner', '?limit=1')).map((b) => b.id)).toEqual([ids.secret]);
    expect((await recent('viewer')).every((b) => b.myRole === 'viewer')).toBe(true);
  });

  it('shows people with a grant only the boards they can open', async () => {
    const items = await recent('granted');
    expect(items.map((b) => [b.id, b.myRole])).toEqual([
      [ids.scene, 'commenter'],
      [ids.plan, 'commenter'],
    ]);
    expect(await recent('stranger')).toEqual([]);
  });

  it('lists shooting days across boards with the board access rule', async () => {
    const all = await days('owner', '2026-11-01', '2026-11-30');
    // Same date and call time: the order falls back to the id.
    expect(
      all
        .slice(0, 2)
        .map((d) => d.location)
        .sort(),
    ).toEqual(['Station', 'Studio']);
    expect(all.slice(2).map((d) => [d.date, d.location])).toEqual([
      ['2026-11-03', 'Platform'],
      ['2026-11-20', 'Harbour'],
    ]);
    expect(all.find((d) => d.location === 'Station')).toMatchObject({
      boardId: ids.plan,
      boardTitle: 'Shooting plan',
      projectName: 'Last run',
      projectId: ids.project,
      revision: 1,
    });
    expect((await days('owner', '2026-11-02', '2026-11-02')).map((d) => d.location).sort()).toEqual(
      ['Station', 'Studio'],
    );
    expect((await days('viewer', '2026-11-01', '2026-11-30')).length).toBe(4);
    expect(await days('stranger', '2026-11-01', '2026-11-30')).toEqual([]);
  });

  it('gives a grant on a sub-board only the days of that board and the boards below it', async () => {
    const granted = await days('granted', '2026-11-01', '2026-11-30');
    // The grant on the shooting plan reaches the scene below it, not its siblings or the root.
    expect(granted.map((d) => [d.boardId, d.location])).toEqual([
      [ids.plan, 'Station'],
      [ids.scene, 'Platform'],
    ]);
    expect((await days('granted', '2026-11-03', '2026-11-03')).map((d) => d.boardId)).toEqual([
      ids.scene,
    ]);
  });

  it('leaves out boards in the trash', async () => {
    expect((await request('owner', 'DELETE', `/boards/${ids.plan}`)).statusCode).toBe(204);
    expect((await recent('owner')).map((b) => b.id)).not.toContain(ids.plan);
    expect(await recent('granted')).toEqual([]);
    expect((await days('owner', '2026-11-01', '2026-11-30')).map((d) => d.location)).toEqual([
      'Studio',
      'Harbour',
    ]);
    expect(await days('granted', '2026-11-01', '2026-11-30')).toEqual([]);
  });
  it('projects saved content, excludes foreign covers and refreshes after document edits', async () => {
    const own = (await request('owner', 'POST', '/projects', { name: 'Preview test' })).json();
    const other = (
      await request('stranger', 'POST', '/projects', { name: 'Other project' })
    ).json();
    const files = await db
      .insert(asset)
      .values([
        {
          projectId: own.id,
          kind: 'image',
          mime: 'image/jpeg',
          filename: 'own.jpg',
          size: 10,
          storageKey: 'own-preview',
          status: 'ready',
        },
        {
          projectId: other.id,
          kind: 'image',
          mime: 'image/jpeg',
          filename: 'foreign.jpg',
          size: 10,
          storageKey: 'foreign-preview',
          status: 'ready',
        },
      ])
      .returning();
    const doc = new Y.Doc();
    const element = new Y.Map<unknown>();
    roots(doc).elements.set('image', element);
    element.set('type', 'image');
    element.set('assetId', files[0]!.id);
    element.set('caption', 'Actual saved caption');
    await db.insert(boardDoc).values({
      boardId: own.rootBoardId,
      state: Buffer.from(Y.encodeStateAsUpdate(doc)),
      schemaVersion: 4,
      size: Y.encodeStateAsUpdate(doc).byteLength,
    });
    // Even an invalid legacy cover reference cannot cross the board's project boundary.
    await db.update(board).set({ coverAssetId: files[1]!.id }).where(eq(board.id, own.rootBoardId));
    const before = await request('owner', 'GET', `/boards/${own.rootBoardId}/preview`);
    expect(before.statusCode).toBe(200);
    expect(before.json()).toMatchObject({
      assetIds: [files[0]!.id],
      excerpts: ['Actual saved caption'],
      elementCount: 1,
    });
    expect(
      (await request('stranger', 'GET', `/boards/${own.rootBoardId}/preview`)).statusCode,
    ).toBe(404);
    element.set('caption', 'Changed saved caption');
    await db
      .update(boardDoc)
      .set({ state: Buffer.from(Y.encodeStateAsUpdate(doc)) })
      .where(eq(boardDoc.boardId, own.rootBoardId));
    const after = await request('owner', 'GET', `/boards/${own.rootBoardId}/preview`);
    expect(after.json().excerpts).toEqual(['Changed saved caption']);
    expect(after.headers.etag).not.toBe(before.headers.etag);
    doc.destroy();
  });
  it('previews a board whose stored document is malformed as an empty one, not a 500', async () => {
    const child = await request('owner', 'POST', `/projects/${ids.project}/boards`, {
      parentBoardId: ids.root,
      title: 'Corrupt',
    });
    expect(child.statusCode).toBe(201);
    const corrupt = Buffer.from([255, 1, 2, 3]);
    await db
      .insert(boardDoc)
      .values({ boardId: child.json().id, state: corrupt, schemaVersion: 4, size: corrupt.length })
      .onConflictDoUpdate({ target: boardDoc.boardId, set: { state: corrupt } });
    const response = await request('owner', 'GET', `/boards/${child.json().id}/preview`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ assetIds: [], excerpts: [], elementCount: 0 });
  });
  it('previews a storyboard card: frames, review progress, days, and the troupe for members only', async () => {
    const film = await request('owner', 'POST', `/projects/${ids.project}/boards`, {
      parentBoardId: ids.root,
      title: 'Film',
      kind: 'storyboard',
    });
    expect(film.statusCode).toBe(201);
    const filmId: string = film.json().id;
    const other = (await request('stranger', 'POST', '/projects', { name: 'Elsewhere' })).json();
    const [own, foreign] = await db
      .insert(asset)
      .values(
        [ids.project, other.id].map((projectId, i) => ({
          projectId,
          kind: 'image' as const,
          mime: 'image/jpeg',
          filename: `frame-${i}.jpg`,
          size: 10,
          storageKey: `frame-preview-${i}`,
          status: 'ready' as const,
        })),
      )
      .returning();
    const doc = new Y.Doc();
    const opts = { userId: null };
    const scene = addScene(doc, { number: '1' }, opts);
    const a = addFrame(doc, scene.id, null, { assetId: own!.id, shot: 'CU', lens: '85mm' }, opts);
    const b = addFrame(doc, scene.id, null, { assetId: foreign!.id }, opts);
    addFrame(doc, scene.id, null, {}, opts);
    const state = Y.encodeStateAsUpdate(doc);
    await db.insert(boardDoc).values({
      boardId: filmId,
      state: Buffer.from(state),
      schemaVersion: 4,
      size: state.byteLength,
    });
    for (const [el, status] of [
      [a.id, 'approved'],
      [b.id, 'changes_requested'],
    ] as const)
      expect(
        (await request('owner', 'PUT', `/boards/${filmId}/elements/${el}/review`, { status }))
          .statusCode,
      ).toBe(200);
    expect(
      (await request('owner', 'POST', `/boards/${filmId}/schedule`, day('2026-11-05', 'Depot')))
        .statusCode,
    ).toBe(201);
    await db.insert(crewMember).values({
      projectId: ids.project,
      name: 'Sara',
      role: 'DoP',
      department: '',
      phone: '',
      email: '',
      pickup: '',
      notes: '',
    });
    expect(
      (
        await request('owner', 'PUT', `/boards/${filmId}/grants/${people.granted?.id}`, {
          role: 'viewer',
        })
      ).statusCode,
    ).toBe(200);
    const owner = (await request('owner', 'GET', `/boards/${filmId}/preview`)).json();
    expect(owner.frames.map((f: { label: string }) => f.label)).toEqual(['1A', '1B', '1C']);
    expect(owner.frames[0]).toMatchObject({ assetId: own!.id, shot: 'CU', lens: '85mm' });
    // A picture of another project never reaches the card.
    expect(owner.frames[1].assetId).toBeUndefined();
    expect(owner.review).toEqual({ approved: 1, changes: 1, total: 3 });
    // Without a Production board, the project's days on live boards (decision 0123): this one
    // and those of the other boards of the project.
    expect(owner.dayCount).toBe(3);
    expect(owner.crewCount).toBe(1);
    // A grant on the board shows what the board shows, not the project's contacts.
    const granted = await request('granted', 'GET', `/boards/${filmId}/preview`);
    expect(granted.statusCode).toBe(200);
    expect(granted.json().review).toEqual(owner.review);
    expect(granted.json().crewCount).toBeUndefined();
    expect(granted.json().dayCount).toBeUndefined();
    expect((await request('stranger', 'GET', `/boards/${filmId}/preview`)).statusCode).toBe(404);
    doc.destroy();
  });
  it('counts unsorted cards of boards the caller can edit, with media of the same project only', async () => {
    expect((await request(null, 'GET', '/me/unsorted')).statusCode).toBe(401);
    const own = (await request('owner', 'POST', '/projects', { name: 'Tray test' })).json();
    expect(
      (
        await request('owner', 'PUT', `/projects/${own.id}/members/${people.viewer?.id}`, {
          role: 'viewer',
        })
      ).statusCode,
    ).toBe(200);
    const other = (await request('stranger', 'POST', '/projects', { name: 'Elsewhere' })).json();
    const files = await db
      .insert(asset)
      .values(
        [own.id, other.id].map((projectId, i) => ({
          projectId,
          kind: 'image' as const,
          mime: 'image/jpeg',
          filename: `tray-${i}.jpg`,
          size: 10,
          storageKey: `tray-${i}`,
          status: 'ready' as const,
        })),
      )
      .returning();
    const doc = new Y.Doc();
    const base = { x: 0, y: 0, w: 200, z: 'a0', createdBy: null, createdAt: 1 };
    for (const [id, parent, assetId] of [
      ['tray-card-a', 'unsorted', files[0]!.id],
      ['tray-card-b', 'unsorted', files[1]!.id],
      ['tray-card-c', null, undefined],
    ] as const)
      addElement(doc, {
        ...base,
        id,
        parent,
        ...(assetId ? { type: 'image', assetId } : { type: 'note' }),
      });
    const state = Y.encodeStateAsUpdate(doc);
    await db.insert(boardDoc).values({
      boardId: own.rootBoardId,
      state: Buffer.from(state),
      schemaVersion: 4,
      size: state.byteLength,
    });
    const expected = {
      boardId: own.rootBoardId,
      projectId: own.id,
      boardTitle: own.name,
      projectName: 'Tray test',
      count: 2,
      assetIds: [files[0]!.id],
    };
    const mine = (await request('owner', 'GET', '/me/unsorted')).json();
    expect(mine.items).toContainEqual(expected);
    // Once indexed, the tray stored with the document answers the same without decoding (#803).
    await db.transaction((tx) => writeBoardIndex(tx, own.rootBoardId, doc));
    doc.destroy();
    const [stored] = await db
      .select({ unsorted: boardDoc.unsorted })
      .from(boardDoc)
      .where(eq(boardDoc.boardId, own.rootBoardId));
    expect(stored?.unsorted).toEqual({ count: 2, assetIds: [files[0]!.id, files[1]!.id] });
    expect((await request('owner', 'GET', '/me/unsorted')).json().items).toContainEqual(expected);
    expect(mine.total).toBeGreaterThanOrEqual(2);
    // A viewer cannot place the cards, and strangers never see the board.
    for (const as of ['viewer', 'stranger']) {
      const body = (await request(as, 'GET', '/me/unsorted')).json();
      expect(body.items.map((i: { boardId: string }) => i.boardId)).not.toContain(own.rootBoardId);
    }
  });
});
