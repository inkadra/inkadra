import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planSheetFixtureFull } from '@inkadra/canvas-core/fixtures/plan-sheet';
import { addElement, createBoardDoc } from '@inkadra/doc-schema';
import {
  CAMERA_PACKAGE_LIMIT,
  CAMERA_PACKAGES_MAX,
  LENS_CHECK_LIMIT,
  LENS_CHECKS_MAX,
  PHOTO_EXISTS,
  PHOTO_SCENE_MISSING,
  VIEWFINDER_CAPABILITY,
  type ViewfinderPhoto,
} from '@inkadra/shared';
import { eq, sql } from 'drizzle-orm';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createAuth } from '../auth.ts';
import { loadConfig } from '../config.ts';
import { createDatabase, runMigrations } from '../db/client.ts';
import {
  asset,
  board,
  boardAssetApproval,
  boardDoc,
  boardGrant,
  cameraPackage,
  lensCheck,
  projectExportSettings,
  user,
  viewfinderPhoto,
  viewfinderSettings,
} from '../db/schema.ts';
import { writeBoardIndex } from '../search/index-doc.ts';
import { testDeps } from '../test-deps.ts';
import { tempDir } from '../test-tmpdir.ts';
import { exportProject } from '../transfers/export.ts';
import { importProject } from '../transfers/import.ts';
import { readZip } from '../transfers/zip.ts';
import { createApp } from './app.ts';

const url = process.env.DATABASE_URL;
const PEOPLE = ['owner', 'editor', 'viewer', 'grantee', 'stranger', 'other'] as const;
type Who = (typeof PEOPLE)[number];

const optics = {
  camera: {
    id: 'arri-alexa-35',
    name: 'ALEXA 35',
    mode: { name: '4.6K 16:9', width: 27.99, height: 15.75 },
  },
  squeeze: 1,
  reducer: 1,
  frameLine: 2.39,
};
const pack = {
  name: 'Main unit',
  settings: {
    ...optics,
    lenses: [{ name: 'Signature Prime', focal: 35 }],
    zooms: [{ name: '', min: 18, max: 35 }],
    guides: ['thirds' as const],
  },
};
const settings = {
  ...optics,
  focal: 35,
  angleOfView: { horizontal: 43.6, vertical: 19.1 },
  heading: 120,
  tilt: -4,
  phoneModel: 'Pixel 9',
  lensChecked: false,
  swept: false,
};
/** Unlike any other number in the answers, so finding one of them anywhere is a leak. */
const location = { lat: 45.467891, lon: 9.187654, accuracy: 7.654321 };
const LEAK = /45\.467891|9\.187654|7\.654321/;

describe.skipIf(!url)('the viewfinder (decision 0158)', () => {
  const env = {
    NODE_ENV: 'test',
    AUTH_RATE_LIMITS: 'off',
    PUBLIC_URL: 'http://localhost:3000',
    DATABASE_URL: url ?? 'postgres://unused',
    AUTH_SECRET: 'test-secret-test-secret-test-secret-0123',
    REGISTRATION: 'open',
  };
  const config = loadConfig({ ...env, VIEWFINDER: 'true' });
  const log = pino({ level: 'silent' });
  const { db, sql: client } = createDatabase(config.DATABASE_URL, 4);
  const deps = testDeps(db, log);
  let app: Awaited<ReturnType<typeof createApp>>;
  let off: Awaited<ReturnType<typeof createApp>>;
  const people = {} as Record<Who, { id: string; cookie: string }>;
  let projectId = '';
  let rootBoardId = '';
  let storyboard = '';
  let other = '';
  let elsewhere = '';

  const call = (
    who: Who | { cookie: string } | null,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    payload?: unknown,
    headers: Record<string, string> = {},
    on = app,
  ) =>
    on.inject({
      method,
      url: `/api/v1${path}`,
      headers: {
        ...(who ? { cookie: typeof who === 'string' ? people[who].cookie : who.cookie } : {}),
        origin: config.PUBLIC_URL,
        ...headers,
      },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
  const photos = () => `/projects/${projectId}/photos`;
  const packages = () => `/projects/${projectId}/camera-packages`;
  const setting = () => `/projects/${projectId}/viewfinder`;

  async function upload(who: Who, fields: Partial<typeof asset.$inferInsert> = {}) {
    const storageKey = `originals/${randomUUID()}`;
    await deps.storage.write(storageKey, Buffer.from('0123456789'), 'image/jpeg');
    const [row] = await db
      .insert(asset)
      .values({
        projectId,
        kind: 'image',
        mime: 'image/jpeg',
        filename: 'street.jpg',
        size: 10,
        storageKey,
        status: 'ready',
        createdBy: people[who].id,
        ...fields,
      })
      .returning();
    return row?.id as string;
  }
  async function shoot(over: Record<string, unknown> = {}, who: Who = 'editor') {
    const res = await call(who, 'POST', photos(), {
      assetId: await upload(who),
      scene: null,
      settings,
      note: '',
      takenAt: '2027-01-02T10:00:00.000Z',
      location: null,
      ...over,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as ViewfinderPhoto;
  }
  const setLocation = async (on: boolean, eraseLocations?: boolean) => {
    const { revision } = (await call('owner', 'GET', setting())).json();
    const res = await call('owner', 'PUT', setting(), { location: on, revision, eraseLocations });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ location: on, revision: revision + 1 });
  };
  const fileThere = async (id: string) =>
    (await db.select({ id: asset.id }).from(asset).where(eq(asset.id, id))).length === 1;
  async function saveDoc(boardId: string, doc: Y.Doc) {
    const state = Y.encodeStateAsUpdate(doc);
    await db
      .insert(boardDoc)
      .values({ boardId, state, schemaVersion: 3, size: state.byteLength, filesIndexed: false })
      .onConflictDoUpdate({
        target: boardDoc.boardId,
        set: { state, size: state.byteLength, filesIndexed: false },
      });
    await db.transaction((tx) => writeBoardIndex(tx, boardId, doc));
  }
  async function newBoard(title: string) {
    const res = await call('owner', 'POST', `/projects/${projectId}/boards`, {
      parentBoardId: rootBoardId,
      title,
    });
    expect(res.statusCode).toBe(201);
    return res.json().id as string;
  }

  beforeAll(async () => {
    await runMigrations(
      config.DATABASE_URL,
      fileURLToPath(new URL('../../drizzle', import.meta.url)),
    );
    await db.execute(sql`truncate table "user", project, instance_setting cascade`);
    const auth = createAuth(config, db);
    app = await createApp({ config, db, auth, log, ...deps });
    off = await createApp({ config: loadConfig(env), db, auth, log, ...deps });
    for (const name of PEOPLE) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/sign-up/email',
        headers: { origin: config.PUBLIC_URL },
        payload: { email: `${name}@example.com`, password: 'correct-horse-battery', name },
      });
      people[name] = {
        id: res.json().user.id,
        cookie: String(res.headers['set-cookie']).split(';')[0] ?? '',
      };
    }
    const project = await call('owner', 'POST', '/projects', { name: 'Harbour' });
    projectId = project.json().id;
    rootBoardId = project.json().rootBoardId;
    for (const role of ['editor', 'viewer'] as const)
      await call('owner', 'PUT', `/projects/${projectId}/members/${people[role].id}`, { role });
    storyboard = await newBoard('Act one');
    other = await newBoard('Act two');
    await db.insert(boardGrant).values({
      boardId: storyboard,
      userId: people.grantee.id,
      role: 'editor',
      grantedBy: people.owner.id,
    });
    elsewhere = (await call('owner', 'POST', '/projects', { name: 'Other' })).json().rootBoardId;
  });
  afterAll(async () => {
    await app?.close();
    await off?.close();
    await client.end({ timeout: 1 });
  });

  describe('the switch', () => {
    it('is off by default: no capability, and routes that do not exist', async () => {
      const version = (server: typeof app) =>
        call('owner', 'GET', '/instance/version', undefined, {}, server);
      expect((await version(off)).json().capabilities).not.toContain(VIEWFINDER_CAPABILITY);
      expect((await version(app)).json().capabilities).toContain(VIEWFINDER_CAPABILITY);
      const photo = await shoot();
      for (const [method, path, body] of [
        ['GET', packages(), undefined],
        ['POST', packages(), pack],
        ['GET', photos(), undefined],
        ['POST', photos(), {}],
        ['PATCH', `/photos/${photo.id}`, { revision: 1 }],
        ['DELETE', `/photos/${photo.id}`, { revision: 1 }],
        ['GET', setting(), undefined],
        ['PUT', setting(), { location: true, revision: 0 }],
        ['GET', '/lens-checks?model=Pixel%209', undefined],
      ] as const)
        expect((await call('owner', method, path, body, {}, off)).statusCode, path).toBe(404);
      expect(await db.select().from(viewfinderSettings)).toEqual([]);
    });
  });

  describe('who reads and writes', () => {
    it('lets members read and editors write; a grant on one board gives nothing', async () => {
      const photo = await shoot();
      const made = await call('editor', 'POST', packages(), pack);
      expect(made.statusCode).toBe(201);
      for (const path of [photos(), packages(), setting()]) {
        expect((await call('viewer', 'GET', path)).statusCode, path).toBe(200);
        for (const who of ['grantee', 'stranger'] as const)
          expect((await call(who, 'GET', path)).statusCode, `${who} ${path}`).toBe(404);
        expect((await call(null, 'GET', path)).statusCode).toBe(401);
      }
      const writes = [
        ['POST', packages(), pack],
        ['PATCH', `/camera-packages/${made.json().id}`, { name: 'B', revision: 1 }],
        ['DELETE', `/camera-packages/${made.json().id}`, { revision: 1 }],
        ['POST', photos(), {}],
        ['PATCH', `/photos/${photo.id}`, { note: 'Mine', revision: 1 }],
        ['DELETE', `/photos/${photo.id}`, { revision: 1 }],
        ['PUT', setting(), { location: true, revision: 0 }],
      ] as const;
      for (const [method, path, body] of writes) {
        expect((await call('viewer', method, path, body)).statusCode, path).toBe(403);
        for (const who of ['grantee', 'stranger'] as const) {
          const refused = await call(who, method, path, body);
          expect(refused.statusCode, `${who} ${method} ${path}`).toBe(404);
        }
      }
      // Whether the project keeps positions is the owners' choice.
      const on = { location: true, revision: 0 };
      expect((await call('editor', 'PUT', setting(), on)).statusCode).toBe(403);
    });
  });

  describe('camera packages', () => {
    it('creates once for a retried key, checks revisions and deletes', async () => {
      const key = { 'idempotency-key': randomUUID() };
      const first = await call('editor', 'POST', packages(), pack, key);
      const again = await call('editor', 'POST', packages(), pack, key);
      expect([first.statusCode, again.statusCode]).toEqual([201, 201]);
      expect(again.json()).toEqual(first.json());
      expect(first.json()).toMatchObject({ ...pack, createdBy: people.editor.id, revision: 1 });
      const path = `/camera-packages/${first.json().id}`;
      const renamed = await call('editor', 'PATCH', path, { name: 'Second unit', revision: 1 });
      expect(renamed.json()).toMatchObject({
        name: 'Second unit',
        settings: pack.settings,
        revision: 2,
      });
      const stale = await call('editor', 'PATCH', path, { name: 'Old', revision: 1 });
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error.details.current.name).toBe('Second unit');
      expect((await call('editor', 'DELETE', path, { revision: 1 })).statusCode).toBe(409);
      expect((await call('editor', 'DELETE', path, { revision: 2 })).statusCode).toBe(204);
      expect((await call('editor', 'DELETE', path, { revision: 2 })).statusCode).toBe(404);
      expect((await call('editor', 'POST', packages(), pack, key)).statusCode).toBe(404);
    });
    it('stops at fifty a project, two at once included', async () => {
      await db.delete(cameraPackage);
      await db
        .insert(cameraPackage)
        .values(Array.from({ length: CAMERA_PACKAGES_MAX - 1 }, () => ({ ...pack, projectId })));
      const both = await Promise.all(
        ['editor', 'owner'].map((who) => call(who as Who, 'POST', packages(), pack)),
      );
      expect(both.map((res) => res.statusCode).sort()).toEqual([201, 409]);
      const refused = both.find((res) => res.statusCode === 409);
      expect(refused?.json().error.details.reason).toBe(CAMERA_PACKAGE_LIMIT);
    });
  });

  describe('photos', () => {
    it('makes a photo once of a file its sender uploaded to the project', async () => {
      const assetId = await upload('editor');
      const body = {
        assetId,
        scene: { boardId: storyboard, elementId: 'scene-0001' },
        settings,
        note: 'Morning light',
        takenAt: '2027-01-02T10:00:00.000Z',
        location: null,
      };
      const key = { 'idempotency-key': randomUUID() };
      const first = await call('editor', 'POST', photos(), body, key);
      expect(first.statusCode).toBe(201);
      expect(first.json()).toMatchObject({ ...body, kind: 'image', createdBy: people.editor.id });
      expect((await call('editor', 'POST', photos(), body, key)).json()).toEqual(first.json());
      const twice = await call('editor', 'POST', photos(), body);
      expect(twice.statusCode).toBe(409);
      expect(twice.json().error.details).toEqual({
        reason: PHOTO_EXISTS,
        photoId: first.json().id,
      });
      const clip = await shoot({
        assetId: await upload('editor', { kind: 'video', mime: 'video/mp4' }),
      });
      expect(clip.kind).toBe('video');
    });
    it('refuses files that cannot be a photo, and scenes of other projects', async () => {
      const [foreign] = await db
        .select({ projectId: board.projectId })
        .from(board)
        .where(eq(board.id, elsewhere));
      for (const [why, assetId] of Object.entries({
        'uploaded by someone else': await upload('owner'),
        'kept for a board': await upload('editor', { boardId: storyboard }),
        'of another project': await upload('editor', { projectId: foreign?.projectId }),
        'not a picture': await upload('editor', { kind: 'file', mime: 'application/pdf' }),
        'still arriving': await upload('editor', { status: 'pending' }),
        unknown: randomUUID(),
      })) {
        const res = await call('editor', 'POST', photos(), {
          assetId,
          scene: null,
          settings,
          note: '',
          takenAt: '2027-01-02T10:00:00.000Z',
          location: null,
        });
        expect(res.statusCode, why).toBe(400);
      }
      const photo = await shoot();
      for (const boardId of [elsewhere, randomUUID()]) {
        const moved = await call('editor', 'PATCH', `/photos/${photo.id}`, {
          scene: { boardId, elementId: 'scene-0001' },
          revision: 1,
        });
        expect(moved.statusCode).toBe(400);
        expect(moved.json().error.details.reason).toBe(PHOTO_SCENE_MISSING);
      }
    });
    it('lists newest first by pages, and by scene', async () => {
      await db.delete(viewfinderPhoto);
      const scene = { boardId: storyboard, elementId: 'scene-list' };
      const made: string[] = [];
      for (const hour of ['08', '10', '09', '10'])
        made.push(
          (
            await shoot({
              takenAt: `2027-01-02T${hour}:00:00.000Z`,
              scene: hour === '10' ? scene : null,
            })
          ).id,
        );
      const seen: ViewfinderPhoto[] = [];
      let cursor = '';
      do {
        const page = (await call('viewer', 'GET', `${photos()}?limit=1${cursor}`)).json();
        seen.push(...page.items);
        cursor = page.nextCursor ? `&cursor=${encodeURIComponent(page.nextCursor)}` : '';
      } while (cursor);
      expect(seen.map((p) => p.id).sort()).toEqual([...made].sort());
      expect(seen.map((p) => p.takenAt.slice(11, 13))).toEqual(['10', '10', '09', '08']);
      const ofScene = await call(
        'viewer',
        'GET',
        `${photos()}?boardId=${scene.boardId}&elementId=${scene.elementId}`,
      );
      expect(ofScene.json().items).toHaveLength(2);
      expect((await call('viewer', 'GET', `${photos()}?elementId=scene-list`)).statusCode).toBe(
        400,
      );
    });
    it('changes the note and the scene apart, checking the revision', async () => {
      const scene = { boardId: storyboard, elementId: 'scene-0001' };
      const photo = await shoot({ scene, note: 'Before' });
      const path = `/photos/${photo.id}`;
      const noted = await call('editor', 'PATCH', path, { note: 'After', revision: 1 });
      expect(noted.json()).toMatchObject({ note: 'After', scene, revision: 2 });
      const freed = await call('editor', 'PATCH', path, { scene: null, revision: 2 });
      expect(freed.json()).toMatchObject({ note: 'After', scene: null, revision: 3 });
      const stale = await call('editor', 'PATCH', path, { note: 'Late', revision: 1 });
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error.details.current.revision).toBe(3);
    });
    it('stays editable when the board of its scene is gone', async () => {
      const gone = await newBoard('Short-lived');
      const scene = { boardId: gone, elementId: 'scene-0001' };
      const photo = await shoot({ scene });
      await db.delete(board).where(eq(board.id, gone));
      const path = `/photos/${photo.id}`;
      const same = await call('editor', 'PATCH', path, { note: 'Kept', scene, revision: 1 });
      expect(same.json()).toMatchObject({ note: 'Kept', scene, revision: 2 });
      // An old revision says so first, whatever else is wrong with the request.
      const other = { boardId: randomUUID(), elementId: 'scene-0001' };
      const stale = await call('editor', 'PATCH', path, { scene: other, revision: 1 });
      expect(stale.statusCode).toBe(409);
    });
    it('follows a scene to another storyboard, a photo sent later too', async () => {
      const scene = { boardId: storyboard, elementId: 'scene-move' };
      const before = await shoot({ scene });
      const moved = await call('owner', 'POST', `/boards/${storyboard}/element-data/move`, {
        toBoardId: other,
        elementIds: [scene.elementId],
      });
      expect(moved.statusCode, moved.body).toBe(200);
      const [row] = await db
        .select()
        .from(viewfinderPhoto)
        .where(eq(viewfinderPhoto.id, before.id));
      expect(row).toMatchObject({ scene: { ...scene, boardId: other }, revision: 2 });
      expect((await shoot({ scene })).scene).toEqual({ ...scene, boardId: other });
      // Moving back lifts it: the scene is where the photo says again.
      await call('owner', 'POST', `/boards/${other}/element-data/move`, {
        toBoardId: storyboard,
        elementIds: [scene.elementId],
      });
      expect((await shoot({ scene })).scene).toEqual(scene);
    });
    it('deletes the file with the photo, unless something may show it', async () => {
      const alone = await shoot();
      const path = `/photos/${alone.id}`;
      expect((await call('editor', 'DELETE', path, { revision: 9 })).statusCode).toBe(409);
      expect(await fileThere(alone.assetId)).toBe(true);
      expect((await call('editor', 'DELETE', path, { revision: 1 })).statusCode).toBe(204);
      expect(await fileThere(alone.assetId)).toBe(false);

      const inFrame = await shoot();
      const doc = createBoardDoc(storyboard);
      addElement(doc, {
        id: 'image-0001',
        type: 'image',
        assetId: inFrame.assetId,
        x: 0,
        y: 0,
        w: 100,
        z: 'a0',
        parent: null,
        createdBy: null,
        createdAt: 1,
      });
      await saveDoc(storyboard, doc);
      const logo = await shoot();
      await db.insert(projectExportSettings).values({ projectId, logoAssetId: logo.assetId });
      // A card just added: approved on its board, in no stored document yet (0150).
      const justPlaced = await shoot();
      await db.insert(boardAssetApproval).values({
        boardId: storyboard,
        assetId: justPlaced.assetId,
        approvedBy: people.editor.id,
      });
      for (const photo of [inFrame, logo, justPlaced]) {
        const gone = await call('editor', 'DELETE', `/photos/${photo.id}`, { revision: 1 });
        expect(gone.statusCode).toBe(204);
        expect(await fileThere(photo.assetId)).toBe(true);
      }
    });
    it('survives its file being the export logo, once replaced', async () => {
      const photo = await shoot();
      await db
        .insert(projectExportSettings)
        .values({ projectId, logoAssetId: photo.assetId })
        .onConflictDoUpdate({
          target: projectExportSettings.projectId,
          set: { logoAssetId: photo.assetId },
        });
      const res = await call('editor', 'PATCH', `/projects/${projectId}/export-settings`, {
        logoAssetId: null,
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(await fileThere(photo.assetId)).toBe(true);
    });
  });

  describe('where a photo was taken', () => {
    const storedPosition = async (id: string) =>
      (
        await db
          .select({
            lat: viewfinderPhoto.lat,
            lon: viewfinderPhoto.lon,
            accuracy: viewfinderPhoto.accuracy,
          })
          .from(viewfinderPhoto)
          .where(eq(viewfinderPhoto.id, id))
      )[0];
    const nowhere = { lat: null, lon: null, accuracy: null };

    it('is dropped while the project does not keep it, the photo saved', async () => {
      await db.delete(viewfinderSettings);
      expect((await call('viewer', 'GET', setting())).json()).toEqual({
        location: false,
        revision: 0,
      });
      const never = await shoot({ location });
      expect(never.location).toBeNull();
      expect(await storedPosition(never.id)).toEqual(nowhere);
      await setLocation(false);
      expect(await storedPosition((await shoot({ location })).id)).toEqual(nowhere);
      // A late offline change is saved, without its position.
      const late = { note: 'Late', location, revision: 1 };
      const saved = await call('editor', 'PATCH', `/photos/${never.id}`, late);
      expect(saved.json()).toMatchObject({ note: 'Late', location: null, revision: 2 });
      expect(await storedPosition(never.id)).toEqual(nowhere);
    });
    it('can be added and removed later, while the project keeps it', async () => {
      await setLocation(true);
      const path = `/photos/${(await shoot()).id}`;
      const added = await call('editor', 'PATCH', path, { location, revision: 1 });
      expect(added.json().location).toEqual(location);
      const noted = await call('editor', 'PATCH', path, { note: 'x', revision: 2 });
      expect(noted.json().location).toEqual(location);
      const removed = await call('editor', 'PATCH', path, { location: null, revision: 3 });
      expect(removed.json().location).toBeNull();
    });
    it('is switched with a revision, so two owners never undo each other', async () => {
      const { revision } = (await call('owner', 'GET', setting())).json();
      const old = { location: true, revision: revision - 1 };
      const stale = await call('owner', 'PUT', setting(), old);
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error.details.current.revision).toBe(revision);
    });
    it('is in no log when the database refuses the photo', async () => {
      await setLocation(true);
      const photo = await shoot();
      const lines: string[] = [];
      const loud = await createApp({
        config,
        db,
        auth: createAuth(config, db),
        log: pino({ level: 'trace' }, { write: (line: string) => lines.push(line) }),
        ...deps,
      });
      await db.execute(sql`create function viewfinder_test_refuse() returns trigger
        language plpgsql as 'begin raise exception ''refused''; end'`);
      await db.execute(sql`create trigger viewfinder_test_refuse before insert or update
        on viewfinder_photo for each row execute function viewfinder_test_refuse()`);
      try {
        const body = {
          assetId: await upload('editor'),
          scene: null,
          settings,
          note: '',
          takenAt: '2027-01-02T10:00:00.000Z',
          location,
        };
        const made = await call('editor', 'POST', photos(), body, {}, loud);
        const change = { location, revision: 1 };
        const path = `/photos/${photo.id}`;
        const changed = await call('editor', 'PATCH', path, change, {}, loud);
        expect([made.statusCode, changed.statusCode]).toEqual([500, 500]);
      } finally {
        await db.execute(sql`drop function viewfinder_test_refuse cascade`);
        await loud.close();
      }
      expect(lines.join('')).toContain('refused');
      expect(lines.join('')).not.toMatch(LEAK);
    });
    it('is hidden while off, and erased only when asked', async () => {
      await setLocation(true);
      const photo = await shoot({ location });
      expect(photo.location).toEqual(location);
      const read = async () =>
        ((await call('viewer', 'GET', photos())).json().items as ViewfinderPhoto[]).find(
          (p) => p.id === photo.id,
        )?.location;
      expect(await read()).toEqual(location);
      await setLocation(false);
      expect(await read()).toBeNull();
      const edited = await call('editor', 'PATCH', `/photos/${photo.id}`, {
        note: 'x',
        revision: 1,
      });
      expect(edited.body).not.toMatch(LEAK);
      expect(await storedPosition(photo.id)).toEqual(location);
      await setLocation(true);
      expect(await read()).toEqual(location);
      const both = { location: true, revision: 1, eraseLocations: true };
      expect((await call('owner', 'PUT', setting(), both)).statusCode).toBe(400);
      await setLocation(false, true);
      expect(await storedPosition(photo.id)).toEqual(nowhere);
    });

    /** A board that shows a photo with a known position, its set plan and a share link. */
    describe('beyond the project members', () => {
      let photo: ViewfinderPhoto;
      let boardId = '';
      let planId = '';
      let guest: { id: string; cookie: string };
      let token = '';
      let linkAnswer = '';

      beforeAll(async () => {
        await setLocation(true);
        boardId = await newBoard('Location');
        const fixture = planSheetFixtureFull();
        planId = fixture.planIds[0];
        photo = await shoot({ location, scene: { boardId, elementId: 'scene-0001' } });
        addElement(fixture.doc, {
          id: 'image-0001',
          type: 'image',
          assetId: photo.assetId,
          x: 0,
          y: 0,
          w: 100,
          z: 'zz',
          parent: null,
          createdBy: null,
          createdAt: 1,
        });
        await saveDoc(boardId, fixture.doc);
        await db.insert(boardGrant).values({
          boardId,
          userId: people.grantee.id,
          role: 'editor',
          grantedBy: people.owner.id,
        });
        const link = await call('owner', 'POST', `/boards/${boardId}/share-links`, {});
        linkAnswer = link.body;
        token = (link.json().url as string).split('/s/')[1] as string;
        const session = await call(null, 'POST', `/guest/links/${link.json().id}/session`, {
          token,
        });
        guest = {
          id: link.json().id,
          cookie: String(session.headers['set-cookie']).split(';')[0] ?? '',
        };
        // The member sees it: the checks below would find it.
        expect((await call('viewer', 'GET', photos())).body).toMatch(LEAK);
      });

      it('is in no answer to a guest', async () => {
        const at = `/guest/links/${guest.id}`;
        const seen = await call(guest, 'GET', `${at}/boards/${boardId}`);
        expect(seen.statusCode).toBe(200);
        expect(seen.body).toContain(photo.assetId);
        for (const path of [`${at}/session`, `${at}/boards/${boardId}`])
          expect((await call(guest, 'GET', path)).body).not.toMatch(LEAK);
        for (const path of [photos(), setting(), `${at}/photos`, `${at}/boards/${boardId}/photos`])
          expect((await call(guest, 'GET', path)).statusCode, path).toBeGreaterThanOrEqual(401);
      });
      it('is in no answer about a share link', async () => {
        const preview = await call(null, 'GET', `/guest/by-token/${token}`);
        expect(preview.statusCode).toBe(200);
        const list = await call('owner', 'GET', `/boards/${boardId}/share-links`);
        expect(list.statusCode).toBe(200);
        for (const body of [linkAnswer, preview.body, list.body]) expect(body).not.toMatch(LEAK);
      });
      it('is in no answer to someone with a grant on the board only', async () => {
        const file = await call('grantee', 'GET', `/assets/${photo.assetId}`);
        expect(file.statusCode).toBe(200);
        expect(file.body).not.toMatch(LEAK);
        const seen = await call('grantee', 'GET', `/boards/${boardId}`);
        expect(seen.statusCode).toBe(200);
        expect(seen.body).not.toMatch(LEAK);
        for (const path of [photos(), setting()])
          expect((await call('grantee', 'GET', path)).statusCode).toBe(404);
        const edit = { note: 'x', revision: 1 };
        expect((await call('grantee', 'PATCH', `/photos/${photo.id}`, edit)).statusCode).toBe(404);
      });
      it('is in no PDF the server makes', async () => {
        for (const res of [
          await call('viewer', 'GET', `/boards/${boardId}/plans/${planId}/sheet`),
          await call(
            guest,
            'GET',
            `/guest/links/${guest.id}/boards/${boardId}/plans/${planId}/sheet`,
          ),
        ]) {
          expect(res.statusCode).toBe(200);
          const pdf = await getDocument({ data: new Uint8Array(res.rawPayload) }).promise;
          let text = JSON.stringify(await pdf.getMetadata());
          for (let n = 1; n <= pdf.numPages; n++)
            text += JSON.stringify(await (await pdf.getPage(n)).getTextContent());
          expect(text).toContain('Setup 1');
          expect(text).not.toMatch(LEAK);
        }
      });
      it('is in no project export, which keeps the rest and imports it with location off', async () => {
        await db.delete(cameraPackage);
        expect((await call('editor', 'POST', packages(), pack)).statusCode).toBe(201);
        const gone = await newBoard('Dropped');
        const lost = await shoot({ location, scene: { boardId: gone, elementId: 'scene-0001' } });
        await db.update(board).set({ deletedAt: new Date() }).where(eq(board.id, gone));
        const missing = await shoot({ location, note: 'No file' });
        const [file] = await db.select().from(asset).where(eq(asset.id, missing.assetId));
        await deps.storage.remove([file?.storageKey as string]);

        const path = join(tempDir('inkadra-viewfinder-'), 'project.zip');
        await exportProject({ db, storage: deps.storage }, projectId, path);
        const zip = await readZip(path, {
          entries: 10_000,
          totalBytes: 100_000_000,
          compressionRatio: 200,
        });
        const names = ['viewfinder.json', 'assets.json', 'project.json', 'boards.json'];
        for (const name of names) {
          const text = (await zip.buffer(name, 10_000_000)).toString('utf8');
          expect(text, name).not.toMatch(LEAK);
          expect(text, name).not.toMatch(/"(lat|lon|accuracy|location)"/);
          // Nor the id of a board that is not in the archive.
          if (name === 'viewfinder.json') expect(text).not.toContain(gone);
        }
        await zip.close();

        const { projectId: copy } = await importProject(
          { db, storage: deps.storage, jobs: deps.jobs, uploadMaxSize: 0, importMaxSize: 0 },
          path,
          people.stranger.id,
        );
        const read = async (what: string) =>
          (await call('stranger', 'GET', `/projects/${copy}/${what}`)).json();
        expect(await read('viewfinder')).toEqual({ location: false, revision: 0 });
        expect((await read('camera-packages')).items).toMatchObject([
          { ...pack, createdBy: people.stranger.id, importedAuthor: 'editor' },
        ]);
        const imported = (await read('photos?limit=200')).items as ViewfinderPhoto[];
        const original = (await call('owner', 'GET', `${photos()}?limit=200`)).json()
          .items as ViewfinderPhoto[];
        expect(imported).toHaveLength(original.length - 1);
        expect(imported.every((p) => p.location === null)).toBe(true);
        expect(imported.every((p) => p.importedAuthor === 'editor')).toBe(true);
        expect(imported.some((p) => p.note === 'No file')).toBe(false);
        // The scene follows its board; one on a board that was in the trash is dropped.
        const [copied] = await db
          .select({ id: board.id })
          .from(board)
          .where(sql`${board.projectId} = ${copy} and ${board.title} = 'Location'`);
        expect(imported.filter((p) => p.scene?.boardId === copied?.id)).toHaveLength(1);
        const titles = await db.select().from(board).where(eq(board.projectId, copy));
        const ids = new Set(titles.map((b) => b.id));
        for (const p of imported) if (p.scene) expect(ids.has(p.scene.boardId)).toBe(true);
        expect(original.find((p) => p.id === lost.id)?.scene?.boardId).toBe(gone);
      });
    });
  });

  describe('lens checks', () => {
    // Some phones have a slash in the name of their model.
    const model = 'SM-S928B/DS';
    const path = `/lens-checks?model=${encodeURIComponent(model)}`;
    const check = (who: Who, fieldOfView: number, at = path) =>
      call(who, 'PUT', at, { camera: 'wide', fieldOfView, error: 0.01 });
    const shared = async (who: Who) => (await call(who, 'GET', path)).json().shared;

    it('keeps one value a person and gives others the median of three who agree', async () => {
      await check('owner', 60);
      const own = await check('owner', 70);
      expect(own.json()).toMatchObject({ own: [{ camera: 'wide', fieldOfView: 70 }], shared: [] });
      await check('editor', 70.5);
      // The third one does not count their own, or they could work out the other two.
      expect((await check('viewer', 71)).json().shared).toEqual([]);
      const seen = await call('stranger', 'GET', path);
      expect(seen.json()).toEqual({ own: [], shared: [{ camera: 'wide', fieldOfView: 70.5 }] });
      expect((await call('stranger', 'GET', '/lens-checks?model=Pixel%208')).json()).toEqual({
        own: [],
        shared: [],
      });
      expect((await call(null, 'GET', path)).statusCode).toBe(401);
    });
    it('offers nothing when people do not agree', async () => {
      await check('grantee', 80);
      expect(await shared('stranger')).toEqual([]);
      const mine = `${path}&camera=wide`;
      expect((await call('grantee', 'DELETE', mine)).statusCode).toBe(204);
      expect((await call('grantee', 'GET', path)).json().own).toEqual([]);
      expect(await shared('stranger')).toHaveLength(1);
    });
    it('leaves out deactivated people', async () => {
      const set = (deactivatedAt: Date | null) =>
        db.update(user).set({ deactivatedAt }).where(eq(user.id, people.viewer.id));
      await set(new Date());
      expect(await shared('stranger')).toEqual([]);
      await set(null);
      expect(await shared('stranger')).toHaveLength(1);
    });
    it('stops at fifty a person, still changing the ones there', async () => {
      await db.insert(lensCheck).values(
        Array.from({ length: LENS_CHECKS_MAX }, (_, n) => ({
          phoneModel: `Phone ${n}`,
          camera: 'wide',
          userId: people.stranger.id,
          fieldOfView: 70,
          error: 0.01,
        })),
      );
      const refused = await check('stranger', 70);
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.details.reason).toBe(LENS_CHECK_LIMIT);
      const again = await check('stranger', 71, '/lens-checks?model=Phone%203');
      expect(again.json().own[0].fieldOfView).toBe(71);
    });
    it('takes ten checks a minute', async () => {
      const sent: number[] = [];
      for (let n = 0; n < 11; n++) sent.push((await check('other', 70)).statusCode);
      expect(sent).toEqual([...Array(10).fill(200), 429]);
    });
    it('goes with the account', async () => {
      await db.delete(user).where(eq(user.id, people.viewer.id));
      await db.delete(user).where(eq(user.id, people.other.id));
      expect(await shared('stranger')).toEqual([]);
    });
  });
});
