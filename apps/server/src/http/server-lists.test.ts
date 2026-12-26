import { fileURLToPath } from 'node:url';
import { addElement, CURRENT_SCHEMA_VERSION, createBoardDoc, UNSORTED } from '@inkadra/doc-schema';
import { and, eq, sql } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createAuth } from '../auth.ts';
import { loadConfig } from '../config.ts';
import { createDatabase, runMigrations } from '../db/client.ts';
import {
  asset,
  assetRendition,
  assetVariant,
  board,
  boardAsset,
  boardDoc,
  boardGrant,
  comment,
  crewMember,
  elementReview,
  notification,
  notificationPreference,
  project,
  projectMember,
  shareGuest,
  sharePick,
  shootingDay,
  user,
} from '../db/schema.ts';
import { memoryMailer } from '../mailer.ts';
import { sendDigests, unreadCount } from '../notifications.ts';
import { writeBoardIndex } from '../search/index-doc.ts';
import { testDeps } from '../test-deps.ts';
import { createApp } from './app.ts';

const url = process.env.DATABASE_URL;
const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

describe.skipIf(!url)('server list queries and cached views (needs DATABASE_URL)', () => {
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_RATE_LIMITS: 'off',
    PUBLIC_URL: 'http://localhost:3000',
    DATABASE_URL: url ?? 'postgres://unused',
    AUTH_SECRET: 'test-secret-test-secret-test-secret-0123',
    REGISTRATION: 'open',
  });
  const log = pino({ level: 'silent' });
  const mailer = memoryMailer();
  const { db, sql: client } = createDatabase(config.DATABASE_URL, 6);
  let app: Awaited<ReturnType<typeof createApp>>;
  let owner: { id: string; cookie: string };
  let editor: { id: string; cookie: string };
  let viewer: { id: string; cookie: string };
  let outsider: { id: string; cookie: string };

  async function signUp(email: string, name: string) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      headers: { origin: config.PUBLIC_URL },
      payload: { email, password: 'correct-horse-battery', name },
    });
    expect(res.statusCode).toBe(200);
    const raw = res.headers['set-cookie'];
    const cookie = (Array.isArray(raw) ? raw : [String(raw)])
      .map((c) => c.split(';')[0])
      .join('; ');
    const me = await app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie } });
    return { id: me.json().id as string, cookie };
  }

  async function saveBoardDoc(boardId: string, doc: Y.Doc, indexed = true) {
    const state = Buffer.from(Y.encodeStateAsUpdate(doc));
    const now = new Date();
    await db
      .insert(boardDoc)
      .values({
        boardId,
        state,
        schemaVersion: CURRENT_SCHEMA_VERSION,
        size: state.byteLength,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: boardDoc.boardId,
        set: {
          state,
          schemaVersion: CURRENT_SCHEMA_VERSION,
          size: state.byteLength,
          updatedAt: now,
          indexedAt: null,
        },
      });
    if (indexed) await db.transaction((tx) => writeBoardIndex(tx, boardId, doc));
    doc.destroy();
  }

  const baseEl = () => ({ createdBy: owner.id, createdAt: 1 });

  async function makeProject(cookie: string, name: string) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: { cookie, origin: config.PUBLIC_URL },
      payload: { name },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; rootBoardId: string };
  }

  async function makeBoard(
    cookie: string,
    projectId: string,
    parentBoardId: string,
    title: string,
    kind: 'board' | 'storyboard' = 'board',
  ) {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/boards`,
      headers: { cookie, origin: config.PUBLIC_URL },
      payload: { parentBoardId, title, kind },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; title: string };
  }

  beforeAll(async () => {
    await runMigrations(config.DATABASE_URL, migrationsFolder);
    await db.execute(sql`truncate table "user", project, instance_setting, verification cascade`);
    const deps = testDeps(db, log);
    const auth = createAuth(config, db, { mailer, log });
    app = await createApp({ config, db, auth, log, ...deps, mailer });
    await app.ready();
    owner = await signUp('owner@lists.test', 'Owner');
    editor = await signUp('editor@lists.test', 'Editor');
    viewer = await signUp('viewer@lists.test', 'Viewer');
    outsider = await signUp('outsider@lists.test', 'Outsider');
    await db.update(user).set({ emailVerified: true });
    await db.update(user).set({ role: 'admin' }).where(eq(user.id, owner.id));
  });

  afterAll(async () => {
    await app.close();
    await client.end();
  });

  it('calendar feed produces identical events from indexed tasks and from stale documents', async () => {
    const p = await makeProject(owner.cookie, 'Calendar Film');
    const b1 = await makeBoard(owner.cookie, p.id, p.rootBoardId, 'Indexed Board');
    const b2 = await makeBoard(owner.cookie, p.id, p.rootBoardId, 'Stale Board');
    const dueInWindow = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    const dueTooFar = new Date(Date.now() + 450 * 86_400_000).toISOString().slice(0, 10);

    const doc1 = createBoardDoc(b1.id);
    addElement(doc1, {
      ...baseEl(),
      id: 'todo_indexed_1',
      type: 'todo',
      x: 0,
      y: 0,
      w: 240,
      z: 'a0',
      parent: null,
      title: 'Checklist',
      items: [
        {
          id: 'item_0001',
          text: 'Book generator',
          done: false,
          assigneeId: owner.id,
          dueDate: dueInWindow,
        },
        {
          id: 'item_0002',
          text: 'Done item',
          done: true,
          assigneeId: owner.id,
          dueDate: dueInWindow,
        },
        {
          id: 'item_0003',
          text: 'Other user',
          done: false,
          assigneeId: editor.id,
          dueDate: dueInWindow,
        },
        { id: 'item_0004', text: 'Too far', done: false, assigneeId: owner.id, dueDate: dueTooFar },
      ],
    });
    await saveBoardDoc(b1.id, doc1, true);

    const doc2 = createBoardDoc(b2.id);
    addElement(doc2, {
      ...baseEl(),
      id: 'todo_stale_1',
      type: 'todo',
      x: 0,
      y: 0,
      w: 240,
      z: 'a0',
      parent: null,
      title: 'Stale Checklist',
      items: [
        {
          id: 'item_s001',
          text: 'Confirm call sheet',
          done: false,
          assigneeId: owner.id,
          dueDate: dueInWindow,
        },
      ],
    });
    await saveBoardDoc(b2.id, doc2, false);

    const feed = await app.inject({
      method: 'POST',
      url: '/api/v1/me/calendar-feed',
      headers: { cookie: owner.cookie, origin: config.PUBLIC_URL },
    });
    expect(feed.statusCode).toBe(200);
    const calPath = new URL(feed.json().url as string).pathname;

    const fromIndexed = await app.inject({ method: 'GET', url: calPath });
    expect(fromIndexed.statusCode).toBe(200);
    const etag = fromIndexed.headers.etag as string;
    expect(fromIndexed.body).toContain('Book generator');
    expect(fromIndexed.body).toContain('Confirm call sheet');
    expect(fromIndexed.body).not.toContain('Done item');
    expect(fromIndexed.body).not.toContain('Other user');
    expect(fromIndexed.body).not.toContain('Too far');

    const cached = await app.inject({
      method: 'GET',
      url: calPath,
      headers: { 'if-none-match': etag },
    });
    expect(cached.statusCode).toBe(304);

    // Force b1 to be stale and verify the emitted calendar body stays identical.
    await db
      .update(boardDoc)
      .set({ indexedAt: null, updatedAt: sql`${boardDoc.updatedAt}` })
      .where(eq(boardDoc.boardId, b1.id));
    const fromStale = await app.inject({ method: 'GET', url: calPath });
    expect(fromStale.statusCode).toBe(200);
    expect(fromStale.body).toBe(fromIndexed.body);
  });

  it('search pins bucket order, limit short-circuiting, exact tags and prefix tags', async () => {
    const p = await makeProject(owner.cookie, 'Solstice Project');
    const b1 = await makeBoard(owner.cookie, p.id, p.rootBoardId, 'Solstice Board One');
    const b2 = await makeBoard(owner.cookie, p.id, p.rootBoardId, 'Solstice Board Two');
    const prod = await db
      .insert(board)
      .values({
        projectId: p.id,
        parentBoardId: p.rootBoardId,
        kind: 'production',
        title: 'Production',
        position: 'a9',
        createdBy: owner.id,
      })
      .returning();
    await db.insert(crewMember).values({
      projectId: p.id,
      name: 'Solstice Gaffer',
      role: 'Gaffer',
      department: 'Lighting',
      phone: '',
      email: '',
      pickup: '',
      notes: '',
      position: 1,
    });
    await db.insert(shootingDay).values({
      projectId: p.id,
      boardId: prod[0]!.id,
      date: '2026-12-30',
      callTime: '07:00',
      location: 'Solstice Warehouse',
      notes: '',
      blocks: [],
    });

    const doc = createBoardDoc(b1.id);
    addElement(doc, {
      ...baseEl(),
      id: 'note_tag_exact',
      type: 'note',
      x: 0,
      y: 0,
      w: 200,
      z: 'a0',
      parent: null,
      tags: ['anamorphic', 'cobalt'],
    });
    addElement(doc, {
      ...baseEl(),
      id: 'note_text_hit',
      type: 'note',
      x: 220,
      y: 0,
      w: 200,
      z: 'a1',
      parent: null,
      tags: ['cobaltblue'],
    });
    await saveBoardDoc(b1.id, doc, true);
    await db
      .update(boardDoc)
      .set({ updatedAt: sql`${boardDoc.updatedAt}` })
      .where(eq(boardDoc.boardId, b1.id));

    // Bucket priority with tight limit: project + 2 boards fill limit=3 before crew/days/elements.
    const limited = await app.inject({
      method: 'GET',
      url: `/api/v1/search?q=Solstice&projectId=${p.id}&limit=3`,
      headers: { cookie: owner.cookie },
    });
    expect(limited.statusCode).toBe(200);
    expect(
      limited.json().items.map((h: { kind: string; title: string }) => [h.kind, h.title]),
    ).toEqual([
      ['project', 'Solstice Project'],
      ['board', 'Solstice Board One'],
      ['board', 'Solstice Board Two'],
    ]);

    // Exact tag hit ranks ahead of prefix-only tag hit, and prefix finds both.
    const exact = await app.inject({
      method: 'GET',
      url: `/api/v1/search?q=cobalt&projectId=${p.id}`,
      headers: { cookie: owner.cookie },
    });
    expect(exact.statusCode).toBe(200);
    expect(exact.json().items.map((h: { elementId: string }) => h.elementId)).toEqual([
      'note_tag_exact',
      'note_text_hit',
    ]);

    const prefix = await app.inject({
      method: 'GET',
      url: `/api/v1/search?q=anam&projectId=${p.id}`,
      headers: { cookie: owner.cookie },
    });
    expect(prefix.statusCode).toBe(200);
    expect(prefix.json().items.map((h: { elementId: string }) => h.elementId)).toEqual([
      'note_tag_exact',
    ]);
    expect(b2.id).toBeTruthy();
  });

  it('share-links list and invitations list batch creator/role checks with exact statuses', async () => {
    const p = await makeProject(owner.cookie, 'Sharing Batch Project');
    const b = await makeBoard(owner.cookie, p.id, p.rootBoardId, 'Client Board');
    await db.insert(projectMember).values([
      { projectId: p.id, userId: editor.id, role: 'editor', position: 'a0' },
      { projectId: p.id, userId: viewer.id, role: 'viewer', position: 'a1' },
    ]);

    const l1 = await app.inject({
      method: 'POST',
      url: `/api/v1/boards/${b.id}/share-links`,
      headers: { cookie: owner.cookie, origin: config.PUBLIC_URL },
      payload: { role: 'guest_view', label: 'Owner Active' },
    });
    const l2 = await app.inject({
      method: 'POST',
      url: `/api/v1/boards/${b.id}/share-links`,
      headers: { cookie: editor.cookie, origin: config.PUBLIC_URL },
      payload: { role: 'guest_comment', label: 'Editor Soon Demoted' },
    });
    const l3 = await app.inject({
      method: 'POST',
      url: `/api/v1/boards/${b.id}/share-links`,
      headers: { cookie: owner.cookie, origin: config.PUBLIC_URL },
      payload: { role: 'guest_view', label: 'Revoked Link' },
    });
    expect(l1.statusCode).toBe(201);
    expect(l2.statusCode).toBe(201);
    expect(l3.statusCode).toBe(201);
    const id1 = l1.json().id as string;
    const id2 = l2.json().id as string;
    const id3 = l3.json().id as string;

    await db.insert(shareGuest).values([
      {
        shareLinkId: id1,
        name: 'G1',
        tokenHash: 'hash-g1',
        authenticatedAt: new Date(),
        sessionExpiresAt: new Date(Date.now() + 86_400_000),
      },
      {
        shareLinkId: id1,
        name: 'G2',
        tokenHash: 'hash-g2',
        authenticatedAt: new Date(),
        sessionExpiresAt: new Date(Date.now() + 86_400_000),
      },
    ]);
    await app.inject({
      method: 'DELETE',
      url: `/api/v1/share-links/${id3}`,
      headers: { cookie: owner.cookie, origin: config.PUBLIC_URL },
    });

    // Create two invitations (project + board) by editor, then demote editor to viewer.
    const invProj = await app.inject({
      method: 'POST',
      url: '/api/v1/invitations',
      headers: { cookie: editor.cookie, origin: config.PUBLIC_URL },
      payload: { kind: 'link', projectId: p.id, role: 'editor' },
    });
    const invOwner = await app.inject({
      method: 'POST',
      url: '/api/v1/invitations',
      headers: { cookie: owner.cookie, origin: config.PUBLIC_URL },
      payload: { kind: 'link', boardId: b.id, role: 'viewer' },
    });
    expect(invProj.statusCode).toBe(201);
    expect(invOwner.statusCode).toBe(201);

    // Demote editor directly in DB so their existing share link & invitation become suspended/invalid.
    await db
      .update(projectMember)
      .set({ role: 'viewer' })
      .where(and(eq(projectMember.projectId, p.id), eq(projectMember.userId, editor.id)));

    const listLinks = await app.inject({
      method: 'GET',
      url: `/api/v1/boards/${b.id}/share-links`,
      headers: { cookie: owner.cookie },
    });
    expect(listLinks.statusCode).toBe(200);
    const byId = new Map(
      (listLinks.json().items as Array<Record<string, unknown>>).map((i) => [i.id, i]),
    );
    expect(byId.get(id1)).toMatchObject({
      status: 'active',
      boardTitle: 'Client Board',
      guestCount: 2,
    });
    expect(byId.get(id1)?.url).toBeTruthy();
    expect(byId.get(id2)).toMatchObject({ status: 'suspended', url: null, guestCount: 0 });
    expect(byId.get(id3)).toMatchObject({ status: 'revoked', url: null, guestCount: 0 });

    const listInv = await app.inject({
      method: 'GET',
      url: `/api/v1/invitations?projectId=${p.id}`,
      headers: { cookie: owner.cookie },
    });
    expect(listInv.statusCode).toBe(200);
    const invById = new Map(
      (listInv.json().items as Array<Record<string, unknown>>).map((i) => [i.id, i]),
    );
    expect(invById.get(invProj.json().invitation.id)?.url).toBeNull();
    expect(invById.get(invOwner.json().invitation.id)?.url).toBeTruthy();
  });

  it('storage files and instance storage compute exact totals and visibility', async () => {
    const pOpen = await makeProject(owner.cookie, 'Storage Open');
    const pHidden = await makeProject(outsider.cookie, 'Storage Hidden');
    const [a1] = await db
      .insert(asset)
      .values({
        projectId: pOpen.id,
        boardId: pOpen.rootBoardId,
        kind: 'image',
        mime: 'image/jpeg',
        filename: 'hero.jpg',
        size: 1000,
        storageKey: 'orig/hero',
        status: 'ready',
        createdBy: owner.id,
      })
      .returning();
    const [a2] = await db
      .insert(asset)
      .values({
        projectId: pHidden.id,
        boardId: pHidden.rootBoardId,
        kind: 'video',
        mime: 'video/mp4',
        filename: 'secret.mp4',
        size: 5000,
        storageKey: 'orig/secret',
        status: 'ready',
        createdBy: owner.id,
      })
      .returning();
    await db.insert(boardAsset).values([
      { boardId: pOpen.rootBoardId, assetId: a1!.id },
      { boardId: pHidden.rootBoardId, assetId: a2!.id },
    ]);
    await db.insert(assetVariant).values([
      {
        assetId: a1!.id,
        size: '256',
        width: 256,
        height: 144,
        storageKey: 'v/1',
        mime: 'image/webp',
        bytes: 200,
      },
      {
        assetId: a1!.id,
        size: '512',
        width: 512,
        height: 288,
        storageKey: 'v/2',
        mime: 'image/webp',
        bytes: 300,
      },
      {
        assetId: a2!.id,
        size: '512',
        width: 512,
        height: 288,
        storageKey: 'v/3',
        mime: 'image/webp',
        bytes: 400,
      },
    ]);
    await db.insert(assetRendition).values({
      assetId: a2!.id,
      name: '720',
      status: 'ready',
      width: 1280,
      height: 720,
      bytes: 700,
      storageKey: 'hls/a2/720',
      recipe: 'v1',
    });

    const files = await app.inject({
      method: 'GET',
      url: '/api/v1/me/storage/files',
      headers: { cookie: owner.cookie },
    });
    expect(files.statusCode).toBe(200);
    expect(files.json()).toMatchObject({
      hiddenCount: 1,
      hiddenBytes: 5400,
      totalBytes: 6900,
    });
    expect(files.json().items).toHaveLength(1);
    expect(files.json().items[0]).toMatchObject({
      id: a1!.id,
      filename: 'hero.jpg',
      bytes: 1500,
      thumbnailUrl: `/api/v1/assets/${a1!.id}/variants/256`,
    });

    const inst = await app.inject({
      method: 'GET',
      url: '/api/v1/instance/storage',
      headers: { cookie: owner.cookie },
    });
    expect(inst.statusCode).toBe(200);
    expect(inst.json().originalBytes).toBe(6000);
    // 200 + 300 + 400 variants + 700 rendition = 1600
    expect(inst.json().derivedBytes).toBe(1600);
  });

  it('crew characters returns storyboards first, skips empty indexed boards, reads stale ones', async () => {
    const p = await makeProject(owner.cookie, 'Characters Project');
    const emptyBoard = await makeBoard(owner.cookie, p.id, p.rootBoardId, 'Empty Board', 'board');
    const sb = await makeBoard(owner.cookie, p.id, p.rootBoardId, 'Main Storyboard', 'storyboard');
    const stale = await makeBoard(owner.cookie, p.id, p.rootBoardId, 'Stale Board', 'board');

    await saveBoardDoc(emptyBoard.id, createBoardDoc(emptyBoard.id), true);

    const sbDoc = createBoardDoc(sb.id);
    addElement(sbDoc, {
      ...baseEl(),
      id: 'char_b_01',
      type: 'character',
      x: 0,
      y: 0,
      w: 200,
      z: 'a0',
      parent: null,
      name: 'Beatrice',
      actor: 'Actor B',
      contact: 'b@example.test',
    });
    addElement(sbDoc, {
      ...baseEl(),
      id: 'char_a_01',
      type: 'character',
      x: 220,
      y: 0,
      w: 200,
      z: 'a1',
      parent: null,
      name: 'Anna',
      actor: 'Actor A',
      contact: 'a@example.test',
    });
    await saveBoardDoc(sb.id, sbDoc, true);

    const staleDoc = createBoardDoc(stale.id);
    addElement(staleDoc, {
      ...baseEl(),
      id: 'char_s_01',
      type: 'character',
      x: 0,
      y: 0,
      w: 200,
      z: 'a0',
      parent: null,
      name: 'Sam',
    });
    await saveBoardDoc(stale.id, staleDoc, false);

    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${p.id}/crew/characters`,
      headers: { cookie: owner.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toEqual([
      {
        boardId: sb.id,
        elementId: 'char_a_01',
        name: 'Anna',
        actor: 'Actor A',
        contact: 'a@example.test',
      },
      {
        boardId: sb.id,
        elementId: 'char_b_01',
        name: 'Beatrice',
        actor: 'Actor B',
        contact: 'b@example.test',
      },
      { boardId: stale.id, elementId: 'char_s_01', name: 'Sam', actor: '', contact: '' },
    ]);
  });

  it('me/unsorted skips empty indexed boards, reads indexed and stale trays, respects roles', async () => {
    const p = await makeProject(owner.cookie, 'Unsorted Project');
    const bEmpty = await makeBoard(owner.cookie, p.id, p.rootBoardId, 'Empty Tray');
    const bIndexed = await makeBoard(owner.cookie, p.id, p.rootBoardId, 'Indexed Tray');
    const bStale = await makeBoard(owner.cookie, p.id, p.rootBoardId, 'Stale Tray');
    await db.insert(projectMember).values({
      projectId: p.id,
      userId: viewer.id,
      role: 'viewer',
      position: 'a9',
    });

    await saveBoardDoc(bEmpty.id, createBoardDoc(bEmpty.id), true);

    const docIdx = createBoardDoc(bIndexed.id);
    addElement(docIdx, {
      ...baseEl(),
      id: 'unsorted_1',
      type: 'note',
      x: 0,
      y: 0,
      w: 200,
      z: 'a0',
      parent: UNSORTED,
    });
    addElement(docIdx, {
      ...baseEl(),
      id: 'unsorted_2',
      type: 'note',
      x: 0,
      y: 0,
      w: 200,
      z: 'a1',
      parent: UNSORTED,
    });
    await saveBoardDoc(bIndexed.id, docIdx, true);

    const docStale = createBoardDoc(bStale.id);
    addElement(docStale, {
      ...baseEl(),
      id: 'unsorted_3',
      type: 'note',
      x: 0,
      y: 0,
      w: 200,
      z: 'a0',
      parent: UNSORTED,
    });
    await saveBoardDoc(bStale.id, docStale, false);

    const resOwner = await app.inject({
      method: 'GET',
      url: '/api/v1/me/unsorted',
      headers: { cookie: owner.cookie },
    });
    expect(resOwner.statusCode).toBe(200);
    expect(resOwner.json()).toEqual({
      items: [
        {
          boardId: bIndexed.id,
          projectId: p.id,
          boardTitle: 'Indexed Tray',
          projectName: 'Unsorted Project',
          count: 2,
          assetIds: [],
        },
        {
          boardId: bStale.id,
          projectId: p.id,
          boardTitle: 'Stale Tray',
          projectName: 'Unsorted Project',
          count: 1,
          assetIds: [],
        },
      ],
      total: 3,
    });

    const resViewer = await app.inject({
      method: 'GET',
      url: '/api/v1/me/unsorted',
      headers: { cookie: viewer.cookie },
    });
    expect(resViewer.statusCode).toBe(200);
    expect(resViewer.json()).toEqual({ items: [], total: 0 });
  });

  it('guest board snapshot returns 304 when unchanged and invalidates on visible updates', async () => {
    const p = await makeProject(owner.cookie, 'Guest Snapshot Project');
    const b = await makeBoard(owner.cookie, p.id, p.rootBoardId, 'Guest Board');
    const doc = createBoardDoc(b.id);
    addElement(doc, {
      ...baseEl(),
      id: 'guest_note_1',
      type: 'note',
      x: 0,
      y: 0,
      w: 200,
      z: 'a0',
      parent: null,
    });
    await saveBoardDoc(b.id, doc, true);

    const linkRes = await app.inject({
      method: 'POST',
      url: `/api/v1/boards/${b.id}/share-links`,
      headers: { cookie: owner.cookie, origin: config.PUBLIC_URL },
      payload: { role: 'guest_comment', proofing: true },
    });
    const linkId = linkRes.json().id as string;
    const token = (linkRes.json().url as string).split('/s/')[1]!;
    const sess = await app.inject({
      method: 'POST',
      url: `/api/v1/guest/links/${linkId}/session`,
      headers: { origin: config.PUBLIC_URL },
      payload: { token, name: 'Client' },
    });
    const rawCookie = sess.headers['set-cookie'];
    const guestCookie = (Array.isArray(rawCookie) ? rawCookie[0]! : String(rawCookie)).split(
      ';',
    )[0]!;
    const guestId = sess.json().guest.id as string;

    const first = await app.inject({
      method: 'GET',
      url: `/api/v1/guest/links/${linkId}/boards/${b.id}`,
      headers: { cookie: guestCookie },
    });
    expect(first.statusCode).toBe(200);
    const etag1 = first.headers.etag as string;
    expect(first.json().version).toBe(etag1.replaceAll('"', ''));

    const notMod = await app.inject({
      method: 'GET',
      url: `/api/v1/guest/links/${linkId}/boards/${b.id}`,
      headers: { cookie: guestCookie, 'if-none-match': etag1 },
    });
    expect(notMod.statusCode).toBe(304);

    // Pick change invalidates the ETag.
    await db.insert(sharePick).values({
      guestId,
      shareLinkId: linkId,
      boardId: b.id,
      elementId: 'guest_note_1',
      pick: 'picked',
      stars: 5,
    });
    const afterPick = await app.inject({
      method: 'GET',
      url: `/api/v1/guest/links/${linkId}/boards/${b.id}`,
      headers: { cookie: guestCookie, 'if-none-match': etag1 },
    });
    expect(afterPick.statusCode).toBe(200);
    expect(afterPick.json().picks).toHaveLength(1);
    const etag2 = afterPick.headers.etag as string;
    expect(etag2).not.toBe(etag1);

    // Review withdrawal and comment change also invalidate.
    await db.insert(elementReview).values({
      projectId: p.id,
      boardId: b.id,
      elementId: 'guest_note_1',
      shareLinkId: linkId,
      changedByGuest: guestId,
      status: 'none',
    });
    const afterRev = await app.inject({
      method: 'GET',
      url: `/api/v1/guest/links/${linkId}/boards/${b.id}`,
      headers: { cookie: guestCookie, 'if-none-match': etag2 },
    });
    expect(afterRev.statusCode).toBe(200);
    const etag3 = afterRev.headers.etag as string;
    await db.insert(comment).values({
      projectId: p.id,
      boardId: b.id,
      elementId: 'guest_note_1',
      authorId: owner.id,
      body: 'Client visible note',
      visibility: 'everyone',
    });
    const afterCmt = await app.inject({
      method: 'GET',
      url: `/api/v1/guest/links/${linkId}/boards/${b.id}`,
      headers: { cookie: guestCookie, 'if-none-match': etag3 },
    });
    expect(afterCmt.statusCode).toBe(200);
    expect(afterCmt.json().commentCounts).toEqual([
      { elementId: 'guest_note_1', open: 1, resolved: 0 },
    ]);
  });

  it('guest board snapshot invalidates ETag when video rendition progress or metadata changes', async () => {
    const p = await makeProject(owner.cookie, 'Guest Rendition ETag Project');
    const b = await makeBoard(owner.cookie, p.id, p.rootBoardId, 'Guest Video Board');
    const [video] = await db
      .insert(asset)
      .values({
        projectId: p.id,
        boardId: b.id,
        kind: 'video',
        mime: 'video/mp4',
        filename: 'clip.mp4',
        size: 5000,
        status: 'ready',
        storageKey: `orig/${p.id}/clip.mp4`,
        createdBy: owner.id,
      })
      .returning();
    await db.insert(boardAsset).values({ boardId: b.id, assetId: video!.id });
    const [rendition] = await db
      .insert(assetRendition)
      .values({
        assetId: video!.id,
        name: '720',
        width: 1280,
        height: 720,
        bitrate: 2500,
        status: 'processing',
        progress: 5,
        storageKey: `rend/${video!.id}/720p`,
        playlist: 'index.m3u8',
        recipe: 'v1',
        bytes: 0,
      })
      .returning();

    const doc = createBoardDoc(b.id);
    addElement(doc, {
      ...baseEl(),
      id: 'guest_vid_1',
      type: 'file',
      assetId: video!.id,
      x: 0,
      y: 0,
      w: 320,
      h: 180,
      z: 'a0',
      parent: null,
    });
    await saveBoardDoc(b.id, doc, true);

    const linkRes = await app.inject({
      method: 'POST',
      url: `/api/v1/boards/${b.id}/share-links`,
      headers: { cookie: owner.cookie, origin: config.PUBLIC_URL },
      payload: { role: 'guest_view' },
    });
    const linkId = linkRes.json().id as string;
    const token = (linkRes.json().url as string).split('/s/')[1]!;
    const sess = await app.inject({
      method: 'POST',
      url: `/api/v1/guest/links/${linkId}/session`,
      headers: { origin: config.PUBLIC_URL },
      payload: { token, name: 'Reviewer' },
    });
    const rawCookie = sess.headers['set-cookie'];
    const guestCookie = (Array.isArray(rawCookie) ? rawCookie[0]! : String(rawCookie)).split(
      ';',
    )[0]!;

    const first = await app.inject({
      method: 'GET',
      url: `/api/v1/guest/links/${linkId}/boards/${b.id}`,
      headers: { cookie: guestCookie },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().assets[0]?.playback?.renditions[0]?.progress).toBe(5);
    const etag1 = first.headers.etag as string;

    await db
      .update(assetRendition)
      .set({ progress: 80 })
      .where(
        and(
          eq(assetRendition.assetId, rendition!.assetId),
          eq(assetRendition.name, rendition!.name),
        ),
      );

    const afterProgress = await app.inject({
      method: 'GET',
      url: `/api/v1/guest/links/${linkId}/boards/${b.id}`,
      headers: { cookie: guestCookie, 'if-none-match': etag1 },
    });
    expect(afterProgress.statusCode).toBe(200);
    expect(afterProgress.headers.etag).not.toBe(etag1);
    expect(afterProgress.json().assets[0]?.playback?.renditions[0]?.progress).toBe(80);
  });

  it('guest board snapshot invalidates ETag when an asset becomes shown or hidden after indexing', async () => {
    const p = await makeProject(owner.cookie, 'Guest Shown ETag Project');
    const b = await makeBoard(owner.cookie, p.id, p.rootBoardId, 'Parent Board');
    const sub = await makeBoard(owner.cookie, p.id, b.id, 'Sub Board');
    const [img] = await db
      .insert(asset)
      .values({
        projectId: p.id,
        boardId: null,
        kind: 'image',
        mime: 'image/png',
        filename: 'still.png',
        size: 1234,
        status: 'ready',
        storageKey: `orig/${p.id}/still.png`,
        createdBy: owner.id,
      })
      .returning();
    // Used as cover of sub-board (so already in coverIds / allAssetIds) before b indexes it.
    await db.update(board).set({ coverAssetId: img!.id }).where(eq(board.id, sub.id));

    const parentDoc = createBoardDoc(b.id);
    addElement(parentDoc, {
      ...baseEl(),
      id: 'sub_link_card',
      type: 'board',
      boardId: sub.id,
      x: 0,
      y: 0,
      w: 200,
      h: 120,
      z: 'a0',
      parent: null,
    });
    addElement(parentDoc, {
      ...baseEl(),
      id: 'img_card_1',
      type: 'image',
      assetId: img!.id,
      x: 240,
      y: 0,
      w: 200,
      h: 120,
      z: 'a1',
      parent: null,
    });
    await saveBoardDoc(b.id, parentDoc, false);
    const subDoc = createBoardDoc(sub.id);
    await saveBoardDoc(sub.id, subDoc, false);
    // Mark filesIndexed = true on both boards without recording (b, img) in board_asset yet.
    const t0 = new Date(Date.now() - 10_000);
    await db
      .update(boardDoc)
      .set({ filesIndexed: true, indexedAt: t0 })
      .where(eq(boardDoc.boardId, b.id));
    await db
      .update(boardDoc)
      .set({ filesIndexed: true, indexedAt: t0 })
      .where(eq(boardDoc.boardId, sub.id));

    const linkRes = await app.inject({
      method: 'POST',
      url: `/api/v1/boards/${b.id}/share-links`,
      headers: { cookie: owner.cookie, origin: config.PUBLIC_URL },
      payload: { role: 'guest_view', includeSubBoards: true },
    });
    const linkId = linkRes.json().id as string;
    const token = (linkRes.json().url as string).split('/s/')[1]!;
    const sess = await app.inject({
      method: 'POST',
      url: `/api/v1/guest/links/${linkId}/session`,
      headers: { origin: config.PUBLIC_URL },
      payload: { token, name: 'Client' },
    });
    const rawCookie = sess.headers['set-cookie'];
    const guestCookie = (Array.isArray(rawCookie) ? rawCookie[0]! : String(rawCookie)).split(
      ';',
    )[0]!;

    expect(
      sess
        .json()
        .boards.map((x: { id: string }) => x.id)
        .sort(),
    ).toEqual([b.id, sub.id].sort());
    const beforeIndex = await app.inject({
      method: 'GET',
      url: `/api/v1/guest/links/${linkId}/boards/${b.id}`,
      headers: { cookie: guestCookie },
    });
    expect(beforeIndex.statusCode).toBe(200);
    expect(beforeIndex.json().assets).toEqual([]);
    const etagBefore = beforeIndex.headers.etag as string;

    // Indexing opens img on board b (same board_doc.updated_at, new indexed_at + board_asset row).
    await db.insert(boardAsset).values({ boardId: b.id, assetId: img!.id });
    await db.execute(
      sql`update board_doc set indexed_at = ${new Date(Date.now() - 5_000).toISOString()}::timestamptz where board_id = ${b.id}`,
    );

    const afterShown = await app.inject({
      method: 'GET',
      url: `/api/v1/guest/links/${linkId}/boards/${b.id}`,
      headers: { cookie: guestCookie, 'if-none-match': etagBefore },
    });
    expect(afterShown.statusCode).toBe(200);
    expect(afterShown.headers.etag).not.toBe(etagBefore);
    expect(afterShown.json().assets.map((a: { id: string }) => a.id)).toEqual([img!.id]);
    const etagShown = afterShown.headers.etag as string;

    // Reverse: removing (b, img) from board_asset hides it again and must also invalidate ETag.
    await db
      .delete(boardAsset)
      .where(and(eq(boardAsset.boardId, b.id), eq(boardAsset.assetId, img!.id)));
    await db.execute(sql`update board_doc set indexed_at = now() where board_id = ${b.id}`);

    const afterHidden = await app.inject({
      method: 'GET',
      url: `/api/v1/guest/links/${linkId}/boards/${b.id}`,
      headers: { cookie: guestCookie, 'if-none-match': etagShown },
    });
    expect(afterHidden.statusCode).toBe(200);
    expect(afterHidden.headers.etag).not.toBe(etagShown);
    expect(afterHidden.json().assets).toEqual([]);
  });

  it('guest board snapshot changes ETag whenever the response body changes across mutations', async () => {
    const p = await makeProject(owner.cookie, 'Guest ETag Invariant Project');
    const b = await makeBoard(owner.cookie, p.id, p.rootBoardId, 'Invariant Board');
    const [video] = await db
      .insert(asset)
      .values({
        projectId: p.id,
        boardId: b.id,
        kind: 'video',
        mime: 'video/mp4',
        filename: 'reel.mp4',
        size: 4000,
        status: 'ready',
        storageKey: `orig/${p.id}/reel.mp4`,
        createdBy: owner.id,
      })
      .returning();
    await db.insert(boardAsset).values({ boardId: b.id, assetId: video!.id });
    await db.insert(assetRendition).values({
      assetId: video!.id,
      name: '720',
      width: 1280,
      height: 720,
      bitrate: 2000,
      status: 'processing',
      progress: 10,
      storageKey: `rend/${video!.id}/720p`,
      playlist: 'index.m3u8',
      recipe: 'v1',
      bytes: 0,
    });
    const doc = createBoardDoc(b.id);
    addElement(doc, {
      ...baseEl(),
      id: 'inv_vid_1',
      type: 'file',
      assetId: video!.id,
      x: 0,
      y: 0,
      w: 320,
      h: 180,
      z: 'a0',
      parent: null,
    });
    await saveBoardDoc(b.id, doc, true);

    const linkRes = await app.inject({
      method: 'POST',
      url: `/api/v1/boards/${b.id}/share-links`,
      headers: { cookie: owner.cookie, origin: config.PUBLIC_URL },
      payload: { role: 'guest_comment', proofing: true },
    });
    const linkId = linkRes.json().id as string;
    const token = (linkRes.json().url as string).split('/s/')[1]!;
    const sess = await app.inject({
      method: 'POST',
      url: `/api/v1/guest/links/${linkId}/session`,
      headers: { origin: config.PUBLIC_URL },
      payload: { token, name: 'Inspector' },
    });
    const rawCookie = sess.headers['set-cookie'];
    const guestCookie = (Array.isArray(rawCookie) ? rawCookie[0]! : String(rawCookie)).split(
      ';',
    )[0]!;
    const guestId = sess.json().guest.id as string;

    const stableBody = (json: Record<string, unknown>) => {
      const { version: _v, generatedAt: _g, ...rest } = json;
      return JSON.stringify(rest);
    };
    const fetchState = async (prevEtag?: string) => {
      const conditional = prevEtag
        ? await app.inject({
            method: 'GET',
            url: `/api/v1/guest/links/${linkId}/boards/${b.id}`,
            headers: { cookie: guestCookie, 'if-none-match': prevEtag },
          })
        : null;
      const full = await app.inject({
        method: 'GET',
        url: `/api/v1/guest/links/${linkId}/boards/${b.id}`,
        headers: { cookie: guestCookie },
      });
      expect(full.statusCode).toBe(200);
      return {
        conditionalStatus: conditional?.statusCode ?? null,
        etag: full.headers.etag as string,
        body: stableBody(full.json()),
      };
    };

    let prev = await fetchState();
    const steps: Array<{ name: string; mutate: () => Promise<void> }> = [
      { name: 'no-op', mutate: async () => {} },
      {
        name: 'rendition progress',
        mutate: async () => {
          await db
            .update(assetRendition)
            .set({ progress: 55 })
            .where(and(eq(assetRendition.assetId, video!.id), eq(assetRendition.name, '720')));
        },
      },
      {
        name: 'rendition ready with playlist and bitrate',
        mutate: async () => {
          await db
            .update(assetRendition)
            .set({ status: 'ready', progress: 100, bitrate: 3200, playlist: 'v2.m3u8', bytes: 999 })
            .where(and(eq(assetRendition.assetId, video!.id), eq(assetRendition.name, '720')));
        },
      },
      {
        name: 'asset variant added',
        mutate: async () => {
          await db.insert(assetVariant).values({
            assetId: video!.id,
            size: '512',
            width: 512,
            height: 288,
            storageKey: `var/${video!.id}/512.webp`,
            bytes: 400,
          });
        },
      },
      {
        name: 'pick set',
        mutate: async () => {
          await db.insert(sharePick).values({
            guestId,
            shareLinkId: linkId,
            boardId: b.id,
            elementId: 'inv_vid_1',
            pick: 'picked',
            stars: 4,
          });
        },
      },
      {
        name: 'review set',
        mutate: async () => {
          await db.insert(elementReview).values({
            projectId: p.id,
            boardId: b.id,
            elementId: 'inv_vid_1',
            shareLinkId: linkId,
            changedByGuest: guestId,
            status: 'approved',
            note: 'Looks great',
          });
        },
      },
      {
        name: 'comment added',
        mutate: async () => {
          await db.insert(comment).values({
            projectId: p.id,
            boardId: b.id,
            elementId: 'inv_vid_1',
            authorId: owner.id,
            body: 'First comment',
            visibility: 'everyone',
          });
        },
      },
      {
        name: 'board title renamed',
        mutate: async () => {
          await db
            .update(board)
            .set({ title: 'Renamed Invariant Board', updatedAt: new Date() })
            .where(eq(board.id, b.id));
        },
      },
    ];

    for (const step of steps) {
      await step.mutate();
      const next = await fetchState(prev.etag);
      const bodyChanged = next.body !== prev.body;
      const etagChanged = next.etag !== prev.etag;
      if (bodyChanged) {
        expect(etagChanged, `ETag must change when body changes (${step.name})`).toBe(true);
        expect(next.conditionalStatus, `Conditional GET must return 200 (${step.name})`).toBe(200);
      } else if (step.name === 'no-op') {
        expect(etagChanged).toBe(false);
        expect(next.conditionalStatus).toBe(304);
      }
      prev = next;
    }
  });

  it('batches board-less project notification checks and skips daily digests not yet due', async () => {
    const pMember = await makeProject(owner.cookie, 'Notif Member Project');
    const pGrant = await makeProject(owner.cookie, 'Notif Grant Project');
    const pClosed = await makeProject(owner.cookie, 'Notif Closed Project');
    const grantBoard = await makeBoard(owner.cookie, pGrant.id, pGrant.rootBoardId, 'Granted Sub');

    await db.insert(projectMember).values({
      projectId: pMember.id,
      userId: outsider.id,
      role: 'viewer',
      position: 'a0',
    });
    await db.insert(boardGrant).values({
      boardId: grantBoard.id,
      userId: outsider.id,
      role: 'viewer',
      grantedBy: owner.id,
    });
    await db.insert(notification).values([
      {
        userId: outsider.id,
        type: 'invitation_accepted',
        actorId: owner.id,
        projectId: pMember.id,
        boardId: null,
      },
      {
        userId: outsider.id,
        type: 'invitation_accepted',
        actorId: owner.id,
        projectId: pGrant.id,
        boardId: null,
      },
      {
        userId: outsider.id,
        type: 'invitation_accepted',
        actorId: owner.id,
        projectId: pClosed.id,
        boardId: null,
      },
      {
        userId: outsider.id,
        type: 'access_expiring',
        actorId: owner.id,
        projectId: pClosed.id,
        boardId: null,
        subjectUserId: outsider.id,
      },
    ]);

    // Visible: pMember (project member), pGrant (board grant), and own subjectUserId row; pClosed hidden.
    expect(await unreadCount(db, outsider.id)).toBe(3);

    // Daily digest: recent lastDigestAt is skipped; older lastDigestAt is sent.
    const now = new Date();
    const oneHourAgo = new Date(+now - 3_600_000);
    const twoDaysAgo = new Date(+now - 48 * 3_600_000);
    await db
      .insert(notificationPreference)
      .values({ userId: outsider.id, email: 'daily', lastDigestAt: oneHourAgo })
      .onConflictDoUpdate({
        target: notificationPreference.userId,
        set: { email: 'daily', lastDigestAt: oneHourAgo },
      });

    const sentBefore = mailer.sent.length;
    const skipped = await sendDigests(
      { db, mailer, log, publicUrl: config.PUBLIC_URL, instanceName: config.INSTANCE_NAME },
      now,
    );
    expect(skipped).toEqual({ sent: 0, failed: 0 });
    expect(mailer.sent.length).toBe(sentBefore);

    await db
      .update(notificationPreference)
      .set({ lastDigestAt: twoDaysAgo })
      .where(eq(notificationPreference.userId, outsider.id));
    const delivered = await sendDigests(
      { db, mailer, log, publicUrl: config.PUBLIC_URL, instanceName: config.INSTANCE_NAME },
      now,
    );
    expect(delivered).toEqual({ sent: 1, failed: 0 });
    expect(mailer.sent.length).toBe(sentBefore + 1);
    // Clean up project rows we created if needed
    expect(
      await db.select({ id: project.id }).from(project).where(eq(project.id, pMember.id)),
    ).toHaveLength(1);
  });
});
