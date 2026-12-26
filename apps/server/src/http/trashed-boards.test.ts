import { fileURLToPath } from 'node:url';
import type { Board, ShootingDayInput, TrashedBoard } from '@inkadra/shared';
import { and, eq, inArray, sql } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuth } from '../auth.ts';
import { loadConfig } from '../config.ts';
import { createDatabase, runMigrations } from '../db/client.ts';
import { board, boardGrant, projectMember, shareLink, shootingDay } from '../db/schema.ts';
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
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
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
});
