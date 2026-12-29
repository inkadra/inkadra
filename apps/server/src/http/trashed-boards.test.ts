import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { Board, ShootingDayInput, TrashedBoard } from '@inkadra/shared';
import { and, eq, inArray, sql } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAuth } from '../auth.ts';
import { loadConfig } from '../config.ts';
import { createDatabase, runMigrations } from '../db/client.ts';
import {
  board,
  boardGrant,
  project,
  projectMember,
  shareLink,
  shootingDay,
  user,
} from '../db/schema.ts';
import { lockProduction } from '../production.ts';
import { DocViews, resolveLink } from '../share-links.ts';
import { testDeps } from '../test-deps.ts';
import { createApp } from './app.ts';

const url = process.env.DATABASE_URL;
describe.skipIf(!url)('boards in the trash (decision 0154, needs DATABASE_URL)', () => {
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_RATE_LIMITS: 'off',
    PUBLIC_URL: 'http://localhost:3000',
    DATABASE_URL: url ?? 'postgres://unused',
    AUTH_SECRET: 'test-secret-test-secret-test-secret-0123',
    REGISTRATION: 'open',
  });
  const log = pino({ level: 'silent' });
  const { db, sql: client } = createDatabase(config.DATABASE_URL, 6);
  const deps = testDeps(db, log);
  let app: Awaited<ReturnType<typeof createApp>>;
  const people: Record<string, { cookie: string; id: string }> = {};
  let projectId = '';
  let root = '';

  const request = (
    as: string,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    payload?: object,
  ) =>
    app.inject({
      method,
      url: `/api/v1${path}`,
      headers: { cookie: people[as]?.cookie ?? '', origin: config.PUBLIC_URL },
      ...(payload ? { payload } : {}),
    });
  const ok = async (sent: ReturnType<typeof request>, status = 200) => {
    const response = await sent;
    expect(response.statusCode, response.body).toBe(status);
    return response.body ? response.json() : undefined;
  };
  const add = async (title: string, parentBoardId = root, kind = 'board'): Promise<string> =>
    (
      await ok(
        request('owner', 'POST', `/projects/${projectId}/boards`, { parentBoardId, title, kind }),
        201,
      )
    ).id;
  const remove = (id: string) => ok(request('owner', 'DELETE', `/boards/${id}`), 204);
  const restore = (id: string, as = 'owner'): Promise<Board> =>
    ok(request(as, 'POST', `/boards/${id}/restore`));
  const trash = async (as = 'owner'): Promise<TrashedBoard[]> =>
    (await ok(request(as, 'GET', `/projects/${projectId}/trashed-boards`))).items;
  const live = async (): Promise<Board[]> =>
    (await ok(request('owner', 'GET', `/projects/${projectId}/boards`))).items;
  /** The live children of a board, in order. */
  const children = async (parent: string) =>
    (await live()).filter((b) => b.parentBoardId === parent).map((b) => b.title);
  const grantsOn = (boardId: string) =>
    db
      .select({ userId: boardGrant.userId, role: boardGrant.role, expiresAt: boardGrant.expiresAt })
      .from(boardGrant)
      .where(eq(boardGrant.boardId, boardId));
  const hours = (n: number) => new Date(Date.now() + n * 3_600_000);
  type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
  /** Sends a request while the project is locked, and changes the data before it goes on. */
  const during = async (
    send: () => ReturnType<typeof request>,
    change: (tx: Tx) => Promise<unknown>,
  ) => {
    const sent = await db.transaction(async (tx) => {
      await lockProduction(tx, projectId);
      const response = send().then((r) => r);
      const waiting = vi.waitFor(async () => {
        const rows = await db.execute(
          sql`select 1 from pg_locks where locktype = 'advisory' and not granted`,
        );
        expect(rows.length).toBeGreaterThan(0);
      });
      await Promise.race([response, waiting]);
      await change(tx);
      return { response };
    });
    return sent.response;
  };
  const day = (date: string): ShootingDayInput => ({
    date,
    callTime: '08:00',
    wrap: null,
    location: '',
    notes: '',
    blocks: [],
  });

  beforeAll(async () => {
    await runMigrations(
      config.DATABASE_URL,
      fileURLToPath(new URL('../../drizzle', import.meta.url)),
    );
    await db.execute(sql`truncate table "user", project, instance_setting cascade`);
    app = await createApp({ config, db, auth: createAuth(config, db), log, ...deps });
    for (const name of ['owner', 'editor', 'commenter', 'viewer', 'guest', 'stranger']) {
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
    const project = await ok(request('owner', 'POST', '/projects', { name: 'Last Train' }), 201);
    projectId = project.id;
    root = project.rootBoardId;
    await db.insert(projectMember).values(
      (['editor', 'commenter', 'viewer'] as const).map((role) => ({
        projectId,
        userId: people[role]?.id as string,
        role,
      })),
    );
  });
  afterAll(async () => {
    await app?.close();
    await client.end();
  });

  it('brings back together what was deleted together, and leaves what went earlier', async () => {
    const top = await add('Locations');
    const kept = await add('Station', top);
    const deeper = await add('Platform', kept);
    const earlier = await add('Harbour', top);
    const under = await add('Pier', earlier);
    await remove(earlier);
    await remove(top);
    // One delete, one time: what the list and the restore tell "together" by.
    const times = await db
      .select({ id: board.id, at: board.deletedAt })
      .from(board)
      .where(inArray(board.id, [top, kept, deeper, earlier, under]));
    const at = new Map(times.map((t) => [t.id, t.at?.getTime()]));
    expect(at.get(kept)).toBe(at.get(top));
    expect(at.get(deeper)).toBe(at.get(top));
    expect(at.get(under)).toBe(at.get(earlier));
    expect(at.get(earlier)).toBeLessThan(at.get(top) as number);

    expect(await trash()).toEqual([
      expect.objectContaining({ id: top, title: 'Locations', kind: 'board', subBoards: 2 }),
      expect.objectContaining({ id: earlier, title: 'Harbour', subBoards: 1 }),
    ]);
    expect(await restore(top)).toMatchObject({ id: top, parentBoardId: root, myRole: 'owner' });
    expect(await children(top)).toEqual(['Station']);
    expect(await children(kept)).toEqual(['Platform']);
    expect((await trash()).map((b) => b.id)).toEqual([earlier]);
    // Its container is back, so it goes back into it.
    expect((await restore(earlier)).parentBoardId).toBe(top);
    expect(await children(earlier)).toEqual(['Pier']);
    expect(await trash()).toEqual([]);
    await remove(top);
    await restore(top);
  });

  it('puts a board back in its place, also when a new one took its position', async () => {
    const top = await add('Order');
    await add('A', top);
    const b = await add('B', top);
    await remove(b);
    await add('New', top);
    await add('Last', top);
    await restore(b);
    expect(await children(top)).toEqual(['A', 'New', 'B', 'Last']);
    const rows = await db
      .select({ position: board.position })
      .from(board)
      .where(eq(board.parentBoardId, top));
    expect(new Set(rows.map((r) => r.position)).size).toBe(4);
  });

  it('goes under the root board when its container is in the trash, with the same access', async () => {
    const container = await add('Private');
    const inner = await add('Inner', container);
    const child = await add('Budget', inner);
    const userId = people.editor?.id as string;
    // The nearest grant wins, and someone from outside has only the grant.
    await db.insert(boardGrant).values([
      { boardId: container, userId, role: 'editor' },
      { boardId: inner, userId, role: 'viewer' },
      { boardId: container, userId: people.guest?.id as string, role: 'commenter' },
    ]);
    // A link made by someone who may no longer edit the board does not work, before and after.
    const [link] = await db
      .insert(shareLink)
      .values({
        projectId,
        boardId: child,
        tokenHash: 'restore-test',
        tokenSealed: 'x',
        role: 'guest_view',
        createdBy: userId,
      })
      .returning();
    const status = async () => link && (await resolveLink(db, new DocViews(), link)).status;
    expect(await status()).toBe('suspended');
    await remove(child);
    await remove(container);

    const back = await restore(child);
    expect(back.parentBoardId).toBe(root);
    expect((await children(root)).at(-1)).toBe('Budget');
    const role = async (as: string) =>
      (await ok(request(as, 'GET', `/boards/${child}`))).myRole as string;
    expect(await role('editor')).toBe('viewer');
    expect(await role('guest')).toBe('commenter');
    expect(await role('commenter')).toBe('commenter');
    expect(await status()).toBe('suspended');
    expect((await trash()).map((b) => b.title)).toEqual(['Private']);
    // Brought back later, the container no longer holds it.
    await restore(container);
    expect(await children(inner)).toEqual([]);
  });

  it('stops a share link while the board is in the trash and starts it again as it was', async () => {
    const id = await add('For the client');
    const [link] = await db
      .insert(shareLink)
      .values({
        projectId,
        boardId: id,
        tokenHash: 'restore-client',
        tokenSealed: 'x',
        role: 'guest_view',
        createdBy: people.owner?.id as string,
      })
      .returning();
    if (!link) throw new Error('no link');
    const status = async () => (await resolveLink(db, new DocViews(), link)).status;
    expect(await status()).toBe('active');
    await remove(id);
    expect(await status()).toBe('suspended');
    await restore(id);
    expect(await status()).toBe('active');
    expect(await db.select().from(shareLink).where(eq(shareLink.id, link.id))).toEqual([link]);
  });

  it('is for project editors who may edit the board', async () => {
    const id = await add('Roles');
    const lowered = await add('Lowered');
    await db.insert(boardGrant).values([
      { boardId: lowered, userId: people.editor?.id as string, role: 'viewer' },
      { boardId: id, userId: people.guest?.id as string, role: 'editor' },
    ]);
    await remove(id);
    await remove(lowered);
    const statuses = async (as: string) => [
      (await request(as, 'GET', `/projects/${projectId}/trashed-boards`)).statusCode,
      (await request(as, 'POST', `/boards/${id}/restore`)).statusCode,
    ];
    expect(await statuses('viewer')).toEqual([403, 403]);
    expect(await statuses('commenter')).toEqual([403, 403]);
    // A grant on the board alone is not the project: as for someone from outside.
    expect(await statuses('guest')).toEqual([404, 404]);
    expect(await statuses('stranger')).toEqual([404, 404]);
    // An editor does not see, nor bring back, a board they may only read.
    const seen = (await trash('editor')).map((b) => b.id);
    expect(seen).toContain(id);
    expect(seen).not.toContain(lowered);
    expect((await request('editor', 'POST', `/boards/${lowered}/restore`)).statusCode).toBe(403);
    expect((await restore(id, 'editor')).myRole).toBe('editor');
    expect(
      await db
        .select()
        .from(board)
        .where(and(eq(board.id, id))),
    ).toMatchObject([{ deletedAt: null }]);
    await restore(lowered);
  });

  it('answers two people restoring at once, and never hides a board under a deleted one', async () => {
    const container = await add('Busy');
    const child = await add('Child', container);
    await remove(child);
    const [mine, theirs] = await Promise.all([restore(child), restore(child, 'editor')]);
    expect(mine.id).toBe(theirs.id);
    expect(mine.position).toBe(theirs.position);
    for (let i = 0; i < 5; i++) {
      await remove(child);
      await Promise.all([restore(child), remove(container)]);
      const [row] = await db.select().from(board).where(eq(board.id, child));
      // Back first, it went with its container; else it is under the root board.
      if (row?.deletedAt === null) expect(row.parentBoardId).toBe(root);
      else expect(row?.parentBoardId).toBe(container);
      await restore(container);
      if (row?.deletedAt === null)
        await db.update(board).set({ parentBoardId: container }).where(eq(board.id, child));
    }
  });

  it('keeps the inherited role when the grant on the board itself has expired', async () => {
    const container = await add('Limited');
    const child = await add('Expired grant', container);
    const editor = people.editor?.id as string;
    const guest = people.guest?.id as string;
    await db.insert(boardGrant).values([
      { boardId: container, userId: editor, role: 'viewer' },
      { boardId: container, userId: guest, role: 'commenter' },
      { boardId: child, userId: editor, role: 'editor', expiresAt: hours(-1) },
      { boardId: child, userId: guest, role: 'editor', expiresAt: hours(-1) },
    ]);
    const [link] = await db
      .insert(shareLink)
      .values({
        projectId,
        boardId: child,
        tokenHash: 'restore-expired-grant',
        tokenSealed: 'x',
        role: 'guest_view',
        createdBy: editor,
      })
      .returning();
    if (!link) throw new Error('no link');
    const roles = async () => [
      (await ok(request('editor', 'GET', `/boards/${child}`))).myRole,
      (await ok(request('guest', 'GET', `/boards/${child}`))).myRole,
      (await resolveLink(db, new DocViews(), link)).status,
    ];
    expect(await roles()).toEqual(['viewer', 'commenter', 'suspended']);
    await remove(container);
    await restore(child);
    expect(await roles()).toEqual(['viewer', 'commenter', 'suspended']);
  });

  it('never gives more than before when a temporary grant hid a longer one', async () => {
    const container = await add('Longer grants');
    const child = await add('Temporary grants', container);
    const [editor, guest, stranger, viewer] = ['editor', 'guest', 'stranger', 'viewer'].map(
      (name) => people[name]?.id as string,
    ) as [string, string, string, string];
    const [soon, later] = [hours(1), hours(2)];
    await db.insert(boardGrant).values([
      { boardId: child, userId: guest, role: 'editor', expiresAt: soon },
      { boardId: container, userId: guest, role: 'viewer' },
      { boardId: child, userId: editor, role: 'viewer', expiresAt: soon },
      { boardId: container, userId: editor, role: 'commenter', expiresAt: later },
      // The one on the board outlasts the other, which never applied.
      { boardId: child, userId: stranger, role: 'editor', expiresAt: later },
      { boardId: container, userId: stranger, role: 'viewer', expiresAt: soon },
      { boardId: child, userId: viewer, role: 'editor' },
      { boardId: container, userId: viewer, role: 'commenter' },
    ]);
    await remove(container);
    // The answer has the role the person has now.
    expect((await restore(child)).myRole).toBe('owner');
    const rows = new Map((await grantsOn(child)).map((g) => [g.userId, g]));
    expect(rows.get(guest)).toMatchObject({ role: 'viewer', expiresAt: null });
    expect(rows.get(editor)).toMatchObject({ role: 'viewer', expiresAt: later });
    expect(rows.get(stranger)).toMatchObject({ role: 'editor', expiresAt: later });
    expect(rows.get(viewer)).toMatchObject({ role: 'editor', expiresAt: null });
  });

  it('answers a restore with the role the person has afterwards', async () => {
    const container = await add('Role after');
    const child = await add('Role after, inside', container);
    const userId = people.editor?.id as string;
    await db.insert(boardGrant).values([
      { boardId: child, userId, role: 'editor', expiresAt: hours(1) },
      { boardId: container, userId, role: 'viewer' },
    ]);
    await remove(container);
    expect((await restore(child, 'editor')).myRole).toBe('viewer');
  });

  it('tells deletes apart by the whole time, in the list as in the restore', async () => {
    const top = await add('Microseconds');
    const child = await add('Earlier by one', top);
    await remove(top);
    await db.execute(sql`update board set deleted_at = date_trunc('milliseconds', deleted_at)
      where id in (${top}, ${child})`);
    await db.execute(sql`update board set deleted_at = deleted_at + interval '1 microsecond'
      where id = ${top}`);
    const rows = (await trash()).filter((b) => [top, child].includes(b.id));
    expect(rows.map((b) => [b.id, b.subBoards])).toEqual([
      [top, 0],
      [child, 0],
    ]);
    await restore(top);
    expect(await children(top)).toEqual([]);
    await restore(child);
  });

  it('gives each delete a time later than every other in the project', async () => {
    const top = await add('Clock');
    const child = await add('Ahead', top);
    await remove(child);
    const ahead = hours(1);
    await db.update(board).set({ deletedAt: ahead }).where(eq(board.id, child));
    await remove(top);
    const [row] = await db.execute<{ later: boolean }>(
      sql`select t.deleted_at > c.deleted_at as later from board t, board c
        where t.id = ${top} and c.id = ${child}`,
    );
    expect(row?.later).toBe(true);
    await restore(top);
    expect(await children(top)).toEqual([]);
    await restore(child);
  });

  it('checks the parent again under the lock when a board is made or moved', async () => {
    const trashNow = (id: string) => (tx: Tx) =>
      tx.update(board).set({ deletedAt: new Date() }).where(eq(board.id, id));
    const container = await add('Going');
    const loose = await add('Loose');
    for (const kind of ['board', 'production']) {
      const made = await during(
        () =>
          request('owner', 'POST', `/projects/${projectId}/boards`, {
            parentBoardId: container,
            title: 'Too late',
            kind,
          }),
        trashNow(container),
      );
      expect(made.statusCode, made.body).toBe(404);
      await restore(container);
    }
    const moved = await during(
      () => request('owner', 'PATCH', `/boards/${loose}`, { parentBoardId: container }),
      trashNow(container),
    );
    expect(moved.statusCode, moved.body).toBe(404);
    await restore(container);
    // Two moves, each under the other: the second is refused.
    const crossed = await during(
      () => request('owner', 'PATCH', `/boards/${loose}`, { parentBoardId: container }),
      (tx) => tx.update(board).set({ parentBoardId: loose }).where(eq(board.id, container)),
    );
    expect(crossed.statusCode, crossed.body).toBe(400);
    expect(await children(loose)).toEqual(['Going']);
    expect(await children(container)).toEqual([]);
    // Only a new parent takes the lock.
    await db.transaction(async (tx) => {
      await lockProduction(tx, projectId);
      await ok(request('owner', 'PATCH', `/boards/${loose}`, { title: 'Free' }));
    });
  });

  it('goes under the root board when any board above its container is in the trash', async () => {
    const top = await add('Above');
    const container = await add('Between', top);
    const child = await add('Below', container);
    await remove(child);
    await db.update(board).set({ deletedAt: new Date() }).where(eq(board.id, top));
    expect((await restore(child)).parentBoardId).toBe(root);
    await restore(top);
  });

  it('lists and restores with boards that hold each other in the data', async () => {
    const one = await add('One');
    const two = await add('Two', one);
    const three = await add('Three', two);
    await remove(three);
    await remove(two);
    await remove(one);
    await db.update(board).set({ parentBoardId: two }).where(eq(board.id, one));
    expect((await trash()).map((b) => b.id)).toEqual(expect.arrayContaining([one, two, three]));
    expect((await restore(three)).parentBoardId).toBe(root);
    expect((await restore(one)).parentBoardId).toBe(root);
    expect((await restore(two)).parentBoardId).toBe(one);
    // Also when they have the same time.
    await remove(one);
    await db.update(board).set({ parentBoardId: two }).where(eq(board.id, one));
    await trash();
    expect((await restore(one)).parentBoardId).toBe(root);
    expect(await children(one)).toEqual(['Two']);
  });

  it('answers a board that is not in the trash as it is, the root board too', async () => {
    expect(await restore(root)).toMatchObject({ id: root, parentBoardId: null });
  });

  it('keeps one Production board, whichever way it comes back, with the days', async () => {
    const storyboard = await add('Act one', root, 'storyboard');
    await ok(request('owner', 'POST', `/boards/${storyboard}/schedule`, day('2026-11-02')), 201);
    await remove(storyboard);
    const production = await add('Production', root, 'production');
    await ok(request('owner', 'POST', `/boards/${production}/schedule`, day('2026-11-03')), 201);
    const days = async () =>
      (
        await db
          .select({ date: shootingDay.date })
          .from(shootingDay)
          .where(eq(shootingDay.boardId, production))
          .orderBy(shootingDay.date)
      ).map((d) => d.date);
    // A storyboard's day from before the Production board joins it when the storyboard is back.
    expect(await days()).toEqual(['2026-11-03']);
    await restore(storyboard);
    expect(await days()).toEqual(['2026-11-02', '2026-11-03']);

    await remove(production);
    await restore(production);
    // Adding it again finds it.
    const again = { parentBoardId: root, title: 'Second', kind: 'production' };
    await ok(request('owner', 'POST', `/projects/${projectId}/boards`, again), 409);
    // Added again from the trash, it leaves it; restoring it then changes nothing.
    await remove(production);
    expect(await add('Second', root, 'production')).toBe(production);
    expect((await trash()).map((b) => b.id)).not.toContain(production);
    expect((await restore(production)).title).toBe('Production');
    await remove(production);
    const both = await Promise.all([
      request('owner', 'POST', `/projects/${projectId}/boards`, again),
      request('editor', 'POST', `/boards/${production}/restore`),
    ]);
    expect(both[1]?.statusCode).toBe(200);
    expect([201, 409]).toContain(both[0]?.statusCode);
    expect((await live()).filter((b) => b.kind === 'production')).toHaveLength(1);
    expect(await days()).toEqual(['2026-11-02', '2026-11-03']);

    // Added again somewhere else, it keeps the roles it had where it was.
    const [from, to] = [await add('From'), await add('To')];
    await ok(request('owner', 'PATCH', `/boards/${production}`, { parentBoardId: from }));
    const userId = people.editor?.id as string;
    await db.insert(boardGrant).values([
      { boardId: from, userId, role: 'viewer' },
      { boardId: production, userId, role: 'editor', expiresAt: hours(-1) },
    ]);
    await remove(production);
    await add('Production', to, 'production');
    expect(await ok(request('editor', 'GET', `/boards/${production}`))).toMatchObject({
      parentBoardId: to,
      myRole: 'viewer',
    });
  });

  it('answers 404 for a board that was never there or went with its project', async () => {
    const missing = '0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a20';
    expect((await request('owner', 'POST', `/boards/${missing}/restore`)).statusCode).toBe(404);
    const other = await ok(request('owner', 'POST', '/projects', { name: 'Gone' }), 201);
    const { id } = await ok(
      request('owner', 'POST', `/projects/${other.id}/boards`, {
        parentBoardId: other.rootBoardId,
        title: 'Lost',
        kind: 'board',
      }),
      201,
    );
    await remove(id);
    await ok(request('owner', 'DELETE', `/projects/${other.id}`), 204);
    expect((await request('owner', 'POST', `/boards/${id}/restore`)).statusCode).toBe(404);
    const list = await request('owner', 'GET', `/projects/${other.id}/trashed-boards`);
    expect(list.statusCode).toBe(404);
  });

  it('is announced by a capability', async () => {
    const { capabilities } = await ok(request('viewer', 'GET', '/instance/version'));
    expect(capabilities).toContain('trashed-boards');
  });

  it('serializes member removal with restore and Production re-add on the project row lock', async () => {
    const container = await add('Lock container');
    const child = await add('Lock child', container);
    const memberId = people.viewer?.id as string;
    await db.insert(boardGrant).values({ boardId: container, userId: memberId, role: 'editor' });
    await remove(container);

    // 1. Restore takes the project row lock after lockProduction: while a transaction holds the
    //    project row lock and deletes the membership and grant, restore waits and copies nothing.
    const waitedRestore = await db.transaction(async (tx) => {
      await tx
        .select({ id: project.id })
        .from(project)
        .where(eq(project.id, projectId))
        .for('update');
      const pending = restore(child);
      const blocked = vi.waitFor(async () => {
        const rows = await db.execute(
          sql`select 1 from pg_locks where locktype in ('tuple', 'transactionid') and not granted`,
        );
        expect(rows.length).toBeGreaterThan(0);
      });
      await Promise.race([pending, blocked]);
      await tx
        .delete(boardGrant)
        .where(and(eq(boardGrant.boardId, container), eq(boardGrant.userId, memberId)));
      return { pending };
    });
    await waitedRestore.pending;
    expect((await grantsOn(child)).map((g) => g.userId)).not.toContain(memberId);
    await restore(container);

    // 2. While a restore transaction holds the project row lock (FOR NO KEY UPDATE) and inserts a
    //    copied grant, member removal waits for the commit and then removes the copied grant as well.
    const waitedRemove = await db.transaction(async (tx) => {
      await lockProduction(tx, projectId);
      await tx
        .select({ id: project.id })
        .from(project)
        .where(eq(project.id, projectId))
        .for('no key update');
      await tx.insert(boardGrant).values({ boardId: child, userId: memberId, role: 'editor' });
      const removal = request('owner', 'DELETE', `/projects/${projectId}/members/${memberId}`);
      const blocked = vi.waitFor(async () => {
        const rows = await db.execute(
          sql`select 1 from pg_locks where locktype in ('tuple', 'transactionid') and not granted`,
        );
        expect(rows.length).toBeGreaterThan(0);
      });
      await Promise.race([removal, blocked]);
      return { removal };
    });
    expect((await waitedRemove.removal).statusCode).toBe(204);
    expect((await grantsOn(child)).map((g) => g.userId)).not.toContain(memberId);

    // Restore viewer membership for remaining tests.
    await db.insert(projectMember).values({ projectId, userId: memberId, role: 'viewer' });

    // 3. Re-adding a trashed Production board also takes the project row lock before copying grants.
    const liveProd = (await live()).find((b) => b.kind === 'production');
    const prodId = liveProd ? liveProd.id : await add('Production', root, 'production');
    const prodBox = await add('Lock prod box');
    const prodDest = await add('Lock prod dest');
    await ok(request('owner', 'PATCH', `/boards/${prodId}`, { parentBoardId: prodBox }));
    await db.insert(boardGrant).values({ boardId: prodBox, userId: memberId, role: 'editor' });
    await remove(prodId);
    const waitedProd = await db.transaction(async (tx) => {
      await tx
        .select({ id: project.id })
        .from(project)
        .where(eq(project.id, projectId))
        .for('update');
      const pending = ok(
        request('owner', 'POST', `/projects/${projectId}/boards`, {
          parentBoardId: prodDest,
          title: 'Production',
          kind: 'production',
        }),
        201,
      );
      const blocked = vi.waitFor(async () => {
        const rows = await db.execute(
          sql`select 1 from pg_locks where locktype in ('tuple', 'transactionid') and not granted`,
        );
        expect(rows.length).toBeGreaterThan(0);
      });
      await Promise.race([pending, blocked]);
      await tx
        .delete(boardGrant)
        .where(and(eq(boardGrant.boardId, prodBox), eq(boardGrant.userId, memberId)));
      return { pending };
    });
    await waitedProd.pending;
    expect((await grantsOn(prodId)).map((g) => g.userId)).not.toContain(memberId);
  });

  it('requires editor role on a trashed Production board when adding Production, and returns the role afterwards', async () => {
    // Ensure the project has a Production board in the trash under a container.
    const liveProd = (await live()).find((b) => b.kind === 'production');
    const prodId = liveProd ? liveProd.id : await add('Production', root, 'production');
    const prodParent = await add('Prod home');
    const otherHome = await add('Other home');
    await ok(request('owner', 'PATCH', `/boards/${prodId}`, { parentBoardId: prodParent }));

    // 1. Project editor lowered to viewer on the trashed Production board gets 403 and nothing changes.
    const editorId = people.editor?.id as string;
    const guestId = people.guest?.id as string;
    await db
      .insert(boardGrant)
      .values({ boardId: prodId, userId: editorId, role: 'viewer' })
      .onConflictDoUpdate({
        target: [boardGrant.boardId, boardGrant.userId],
        set: { role: 'viewer', expiresAt: null },
      });
    await remove(prodId);

    const refusedEditor = await request('editor', 'POST', `/projects/${projectId}/boards`, {
      parentBoardId: otherHome,
      title: 'Production',
      kind: 'production',
    });
    expect(refusedEditor.statusCode).toBe(403);
    const [stillTrashed] = await db.select().from(board).where(eq(board.id, prodId));
    expect(stillTrashed?.deletedAt).not.toBeNull();
    expect(stillTrashed?.parentBoardId).toBe(prodParent);

    // 2. Board-only guest with editor grant on otherHome also gets 403 and nothing changes.
    await db
      .insert(boardGrant)
      .values({ boardId: otherHome, userId: guestId, role: 'editor' })
      .onConflictDoUpdate({
        target: [boardGrant.boardId, boardGrant.userId],
        set: { role: 'editor', expiresAt: null },
      });
    const refusedGuest = await request('guest', 'POST', `/projects/${projectId}/boards`, {
      parentBoardId: otherHome,
      title: 'Production',
      kind: 'production',
    });
    expect(refusedGuest.statusCode).toBe(403);
    const [stillTrashedAfterGuest] = await db.select().from(board).where(eq(board.id, prodId));
    expect(stillTrashedAfterGuest?.deletedAt).not.toBeNull();

    // 3. When editor has a temporary editor grant on the trashed Production board and a permanent
    //    viewer grant on its old container, adding Production under otherHome succeeds and answers
    //    with the lowered role afterwards ('viewer', not otherHome's 'editor').
    await db
      .insert(boardGrant)
      .values([
        { boardId: prodId, userId: editorId, role: 'editor', expiresAt: hours(1) },
        { boardId: prodParent, userId: editorId, role: 'viewer', expiresAt: null },
      ])
      .onConflictDoUpdate({
        target: [boardGrant.boardId, boardGrant.userId],
        set: { role: sql`excluded.role`, expiresAt: sql`excluded.expires_at` },
      });
    const restoredProd = await ok(
      request('editor', 'POST', `/projects/${projectId}/boards`, {
        parentBoardId: otherHome,
        title: 'Production',
        kind: 'production',
      }),
      201,
    );
    expect(restoredProd.id).toBe(prodId);
    expect(restoredProd.parentBoardId).toBe(otherHome);
    expect(restoredProd.myRole).toBe('viewer');
  });

  it('re-checks the caller role inside the transaction after locking on restore', async () => {
    const target = await add('Re-check restore');
    const editorId = people.editor?.id as string;
    await remove(target);

    // Lower editor to viewer on the trashed board while restore waits on lockProduction.
    const refusedGrant = await during(
      () => request('editor', 'POST', `/boards/${target}/restore`),
      (tx) =>
        tx
          .insert(boardGrant)
          .values({ boardId: target, userId: editorId, role: 'viewer' })
          .onConflictDoUpdate({
            target: [boardGrant.boardId, boardGrant.userId],
            set: { role: 'viewer', expiresAt: null },
          }),
    );
    expect(refusedGrant.statusCode).toBe(403);
    const [stillGone] = await db.select().from(board).where(eq(board.id, target));
    expect(stillGone?.deletedAt).not.toBeNull();

    // Clean up grant and test project-role demotion while waiting.
    await db
      .delete(boardGrant)
      .where(and(eq(boardGrant.boardId, target), eq(boardGrant.userId, editorId)));
    const refusedDemoted = await during(
      () => request('editor', 'POST', `/boards/${target}/restore`),
      (tx) =>
        tx
          .update(projectMember)
          .set({ role: 'viewer' })
          .where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, editorId))),
    );
    expect(refusedDemoted.statusCode).toBe(403);
    const [stillGone2] = await db.select().from(board).where(eq(board.id, target));
    expect(stillGone2?.deletedAt).not.toBeNull();

    // Restore editor role for cleanliness.
    await db
      .update(projectMember)
      .set({ role: 'editor' })
      .where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, editorId)));
  });

  it('does not deadlock when restoring a board concurrently with crew or shooting day writes', async () => {
    const liveProd = (await live()).find((b) => b.kind === 'production');
    const prodId = liveProd ? liveProd.id : await add('Production', root, 'production');
    const existingDay = (await ok(
      request('owner', 'POST', `/boards/${prodId}/schedule`, day('2026-11-10')),
      201,
    )) as { id: string; revision: number };

    const waitLockCount = (min: number) =>
      vi.waitFor(
        async () => {
          const rows = await db.execute(
            sql`select 1 from pg_locks where locktype in ('tuple', 'transactionid') and not granted`,
          );
          expect(rows.length).toBeGreaterThanOrEqual(min);
        },
        { timeout: 5_000 },
      );

    // 1. Restore holds the project row lock and pauses on the trashed board row before adoptDays;
    //    POST /crew runs clearingAnswers (locking shooting_day FOR UPDATE) then inserts into
    //    crew_member (taking FOR KEY SHARE on project). With FOR UPDATE on project in restore,
    //    crew blocks on project and restore blocks on shooting_day -> deadlock (503).
    const b1 = await add('Deadlock crew');
    await remove(b1);
    const crewRace = await db.transaction(async (tx) => {
      await tx.select({ id: board.id }).from(board).where(eq(board.id, b1)).for('update');
      const restoring = request('owner', 'POST', `/boards/${b1}/restore`);
      await Promise.race([restoring, waitLockCount(1)]);
      const addingCrew = request('editor', 'POST', `/projects/${projectId}/crew`, {
        name: 'Gaffer',
        role: 'Lighting',
        department: 'Lighting',
        phone: '',
        email: '',
        pickup: '',
        notes: '',
        userId: null,
        character: null,
        onSetContact: false,
        position: 0,
      });
      await Promise.race([addingCrew, waitLockCount(2)]);
      return { restoring, addingCrew };
    });
    const [r1, c1] = await Promise.all([crewRace.restoring, crewRace.addingCrew]);
    expect(r1.statusCode, r1.body).toBe(200);
    expect(c1.statusCode, c1.body).toBe(201);

    // 2. Same interleaving with POST /boards/:prodId/schedule/edit updating an existing day
    //    (locking shooting_day FOR UPDATE) and inserting a new day (FOR KEY SHARE on project).
    const b2 = await add('Deadlock schedule');
    await remove(b2);
    const scheduleRace = await db.transaction(async (tx) => {
      await tx.select({ id: board.id }).from(board).where(eq(board.id, b2)).for('update');
      const restoring = request('owner', 'POST', `/boards/${b2}/restore`);
      await Promise.race([restoring, waitLockCount(1)]);
      const editingSchedule = request('owner', 'POST', `/boards/${prodId}/schedule/edit`, {
        changes: [
          { id: existingDay.id, revision: existingDay.revision, input: day('2026-11-11') },
          { id: randomUUID(), revision: 0, input: day('2026-11-12') },
        ],
      });
      await Promise.race([editingSchedule, waitLockCount(2)]);
      return { restoring, editingSchedule };
    });
    const [r2, s2] = await Promise.all([scheduleRace.restoring, scheduleRace.editingSchedule]);
    expect(r2.statusCode, r2.body).toBe(200);
    expect(s2.statusCode, s2.body).toBe(200);
  });

  it('serializes grants and invitations with restore on the project row lock', async () => {
    const liveBoard = await add('Grant lock board');
    const guestId = people.guest?.id as string;
    const strangerId = people.stranger?.id as string;
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, strangerId));

    // Create a valid board invitation link to accept during a restore lock.
    const linkRes = (await ok(
      request('owner', 'POST', '/invitations', {
        kind: 'link',
        boardId: liveBoard,
        role: 'viewer',
      }),
      201,
    )) as { status: string; invitation: { url: string } };
    const token = linkRes.invitation.url.split('/join/')[1] ?? '';

    const waitLock = () =>
      vi.waitFor(
        async () => {
          const rows = await db.execute(
            sql`select 1 from pg_locks where locktype in ('tuple', 'transactionid') and not granted`,
          );
          expect(rows.length).toBeGreaterThan(0);
        },
        { timeout: 5_000 },
      );

    // Holding the project row FOR NO KEY UPDATE (as restore does) blocks lockGrant,
    // POST /invitations (existing user and new invitation), and acceptInvitation (FOR SHARE).
    const cases: Array<{ label: string; send: () => ReturnType<typeof request>; status: number }> =
      [
        {
          label: 'PUT grant',
          send: () =>
            request('owner', 'PUT', `/boards/${liveBoard}/grants/${guestId}`, { role: 'viewer' }),
          status: 200,
        },
        {
          label: 'POST invitation (new link)',
          send: () =>
            request('owner', 'POST', '/invitations', {
              kind: 'link',
              boardId: liveBoard,
              role: 'commenter',
            }),
          status: 201,
        },
        {
          label: 'POST invitation (existing verified user)',
          send: () =>
            request('owner', 'POST', '/invitations', {
              kind: 'email',
              email: 'stranger@example.com',
              boardId: liveBoard,
              role: 'viewer',
            }),
          status: 200,
        },
        {
          label: 'POST accept invitation',
          send: () => request('commenter', 'POST', `/invitations/by-token/${token}/accept`),
          status: 200,
        },
      ];

    for (const c of cases) {
      let waited = false;
      const pending = await db.transaction(async (tx) => {
        await tx
          .select({ id: project.id })
          .from(project)
          .where(eq(project.id, projectId))
          .for('no key update');
        const req = c.send();
        await Promise.race([
          req,
          waitLock().then(() => {
            waited = true;
          }),
        ]);
        return { req };
      });
      const res = await pending.req;
      expect(waited, `${c.label} should wait for FOR NO KEY UPDATE on project`).toBe(true);
      expect(res.statusCode, `${c.label}: ${res.body}`).toBe(c.status);
    }

    // Conversely, while a transaction holds project FOR SHARE (as lockGrant/invitations do),
    // restore waits for it to commit before reading grants.
    const box = await add('Share lock box');
    const child = await add('Share lock child', box);
    await db
      .insert(boardGrant)
      .values({ boardId: box, userId: guestId, role: 'editor' })
      .onConflictDoUpdate({
        target: [boardGrant.boardId, boardGrant.userId],
        set: { role: 'editor', expiresAt: null },
      });
    await remove(box);
    let restoreWaited = false;
    const waitedRestore = await db.transaction(async (tx) => {
      await tx
        .select({ id: project.id })
        .from(project)
        .where(eq(project.id, projectId))
        .for('share');
      const req = restore(child);
      await Promise.race([
        req,
        waitLock().then(() => {
          restoreWaited = true;
        }),
      ]);
      await tx
        .delete(boardGrant)
        .where(and(eq(boardGrant.boardId, box), eq(boardGrant.userId, guestId)));
      return { req };
    });
    await waitedRestore.req;
    expect(restoreWaited).toBe(true);
    expect((await grantsOn(child)).map((g) => g.userId)).not.toContain(guestId);
    await restore(box);
  });
});
