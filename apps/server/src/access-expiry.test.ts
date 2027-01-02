import { fileURLToPath } from 'node:url';
import { and, eq, sql } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { boardAccess, boardRole, boardRoles, boardRolesForPeople } from './access.ts';
import {
  mergeInvitedRole,
  readExpiry,
  startInlineExpirySweep,
  sweepAccessExpiry,
  widensEnd,
} from './access-expiry.ts';
import { createAuth } from './auth.ts';
import { loadConfig } from './config.ts';
import { createDatabase, runMigrations } from './db/client.ts';
import {
  boardGrant,
  invitation as invitationTable,
  notification,
  project,
  projectMember,
  user,
} from './db/schema.ts';
import { createApp } from './http/app.ts';
import { lockAccount } from './locks.ts';
import { testDeps } from './test-deps.ts';

const url = process.env.DATABASE_URL;
const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));
const DAY = 86_400_000;

describe('readExpiry', () => {
  const now = new Date('2026-12-01T10:00:00Z');
  it('keeps, clears or checks an end date', () => {
    expect(readExpiry(undefined, 'editor', now)).toBeUndefined();
    expect(readExpiry(null, 'editor', now)).toBeNull();
    expect(readExpiry('2026-12-15T10:00:00Z', 'viewer', now)).toEqual(
      new Date('2026-12-15T10:00:00Z'),
    );
    expect(() => readExpiry('2026-11-30T10:00:00Z', 'viewer', now)).toThrow(/future/);
    expect(() => readExpiry('2028-01-01T10:00:00Z', 'viewer', now)).toThrow(/366/);
    expect(() => readExpiry('2026-12-15T10:00:00Z', 'owner', now)).toThrow(/Owners/);
  });
});

describe('mergeInvitedRole and widensEnd', () => {
  const d = (n: number) => new Date(Date.UTC(2026, 11, n));
  it('only raises, keeps permanent roles and never extends an end', () => {
    const viewer = { role: 'viewer' as const, expiresAt: null };
    expect(mergeInvitedRole(null, { role: 'editor', expiresAt: d(5) })).toEqual({
      role: 'editor',
      expiresAt: d(5),
    });
    expect(mergeInvitedRole(viewer, { role: 'editor', expiresAt: d(5) })).toBeNull();
    expect(mergeInvitedRole(viewer, { role: 'editor', expiresAt: null })).toEqual({
      role: 'editor',
      expiresAt: null,
    });
    expect(
      mergeInvitedRole({ role: 'viewer', expiresAt: d(5) }, { role: 'editor', expiresAt: null }),
    ).toEqual({ role: 'editor', expiresAt: d(5) });
    expect(
      mergeInvitedRole({ role: 'viewer', expiresAt: d(9) }, { role: 'editor', expiresAt: d(5) }),
    ).toEqual({ role: 'editor', expiresAt: d(5) });
    expect(
      mergeInvitedRole({ role: 'editor', expiresAt: d(5) }, { role: 'viewer', expiresAt: null }),
    ).toBeNull();
    expect(
      mergeInvitedRole({ role: 'editor', expiresAt: d(5) }, { role: 'owner', expiresAt: null }),
    ).toEqual({ role: 'owner', expiresAt: null });
  });
  it('tells when an end date gives more access', () => {
    expect(widensEnd(null, d(5))).toBe(false);
    expect(widensEnd(undefined, null)).toBe(false);
    expect(widensEnd(d(5), d(3))).toBe(false);
    expect(widensEnd(d(5), d(8))).toBe(true);
    expect(widensEnd(d(5), null)).toBe(true);
  });
});

describe.skipIf(!url)('expiring access and project creation (needs DATABASE_URL)', () => {
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_RATE_LIMITS: 'off',
    PUBLIC_URL: 'http://localhost:3000',
    DATABASE_URL: url ?? 'postgres://unused',
    AUTH_SECRET: 'test-secret-test-secret-test-secret-0041',
    REGISTRATION: 'open',
  });
  const log = pino({ level: 'silent' });
  const { db, sql: client } = createDatabase(config.DATABASE_URL, 6);
  const auth = createAuth(config, db);
  let app: Awaited<ReturnType<typeof createApp>>;
  const notices = { notify: vi.fn(), recheckAccess: vi.fn() };
  const people: Record<string, { cookie: string; id: string }> = {};
  let projectId = '';
  let root = '';
  let child = '';

  async function signUp(name: string) {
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
  const id = (name: string) => people[name]?.id ?? '';
  const call = (name: string, method: string, path: string, payload?: unknown) =>
    app.inject({
      method: method as 'GET',
      url: `/api/v1${path}`,
      headers: { cookie: people[name]?.cookie ?? '', origin: config.PUBLIC_URL },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
  const inDays = (n: number) => new Date(Date.now() + n * DAY).toISOString();

  beforeAll(async () => {
    await runMigrations(config.DATABASE_URL, migrationsFolder);
    await db.execute(sql`truncate table "user", project, instance_setting cascade`);
    app = await createApp({ config, db, auth, log, notices, ...testDeps(db, log) });
    // The first account is the administrator.
    for (const name of ['admin', 'owner', 'anna', 'bruno', 'carla']) await signUp(name);
    // Inviting a verified address gives the role at once, which these tests rely on.
    await db.update(user).set({ emailVerified: true });
    const created = await call('owner', 'POST', '/projects', { name: 'Last Train' });
    expect(created.statusCode).toBe(201);
    projectId = created.json().id;
    root = created.json().rootBoardId;
    const board = await call('owner', 'POST', `/projects/${projectId}/boards`, {
      title: 'Costumes',
      parentBoardId: root,
    });
    child = board.json().id;
  });

  afterEach(() => vi.useRealTimers());

  afterAll(async () => {
    await app?.close();
    await client.end();
  });

  it('sets, keeps and removes the end date of a member; owners only', async () => {
    const until = inDays(10);
    const added = await call('owner', 'PUT', `/projects/${projectId}/members/${id('anna')}`, {
      role: 'editor',
      expiresAt: until,
    });
    expect(added.statusCode).toBe(200);
    expect(added.json().expiresAt).toBe(until);
    // Leaving the field out (older clients) keeps it.
    const kept = await call('owner', 'PUT', `/projects/${projectId}/members/${id('anna')}`, {
      role: 'commenter',
    });
    expect(kept.json().expiresAt).toBe(until);
    // An editor cannot give an end date, even when adding someone.
    await call('owner', 'PUT', `/projects/${projectId}/members/${id('bruno')}`, { role: 'editor' });
    const byEditor = await call('bruno', 'PUT', `/projects/${projectId}/members/${id('carla')}`, {
      role: 'viewer',
      expiresAt: inDays(5),
    });
    expect(byEditor.statusCode).toBe(403);
    const cleared = await call('owner', 'PUT', `/projects/${projectId}/members/${id('anna')}`, {
      role: 'editor',
      expiresAt: null,
    });
    expect(cleared.json().expiresAt).toBeNull();
  });

  it('never lets an owner expire', async () => {
    const res = await call('owner', 'PUT', `/projects/${projectId}/members/${id('anna')}`, {
      role: 'owner',
      expiresAt: inDays(3),
    });
    expect(res.statusCode).toBe(400);
    await call('owner', 'PUT', `/projects/${projectId}/members/${id('anna')}`, {
      role: 'viewer',
      expiresAt: inDays(3),
    });
    // Promoting clears the end date.
    const promoted = await call('owner', 'PUT', `/projects/${projectId}/members/${id('anna')}`, {
      role: 'owner',
    });
    expect(promoted.json()).toMatchObject({ role: 'owner', expiresAt: null });
    // The database refuses an owner with an end date whatever the code path.
    await expect(
      db
        .update(projectMember)
        .set({ expiresAt: new Date(Date.now() + DAY) })
        .where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, id('anna')))),
    ).rejects.toThrow();
    await call('owner', 'PUT', `/projects/${projectId}/members/${id('anna')}`, {
      role: 'editor',
    });
  });

  it('treats an ended membership as gone before any sweep', async () => {
    await call('owner', 'PUT', `/projects/${projectId}/members/${id('carla')}`, {
      role: 'editor',
      expiresAt: inDays(1),
    });
    expect((await boardRole(db, { id: id('carla') }, root))?.role).toBe('editor');
    // The clock passes the end date: the row is still there, the role is not.
    await db
      .update(projectMember)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, id('carla'))));
    expect((await boardRole(db, { id: id('carla') }, root))?.role).toBeNull();
    expect((await call('carla', 'GET', `/projects/${projectId}`)).statusCode).toBe(404);
    const members = (await call('owner', 'GET', `/projects/${projectId}/members`)).json().items;
    expect(members.map((m: { user: { id: string } }) => m.user.id)).not.toContain(id('carla'));
  });

  it('lets an ended grant fall back to the inherited role', async () => {
    await call('owner', 'PUT', `/projects/${projectId}/members/${id('bruno')}`, {
      role: 'viewer',
    });
    const granted = await call('owner', 'PUT', `/boards/${child}/grants/${id('bruno')}`, {
      role: 'editor',
      expiresAt: inDays(4),
    });
    expect(granted.statusCode).toBe(200);
    expect(granted.json()).toMatchObject({ role: 'editor', source: { kind: 'board' } });
    const access = (await call('owner', 'GET', `/boards/${child}/access`)).json();
    const entry = access.items.find((e: { user: { id: string } }) => e.user.id === id('bruno'));
    expect(entry.expiresAt).not.toBeNull();
    // Owner grants take no end date.
    const ownerGrant = await call('owner', 'PUT', `/boards/${child}/grants/${id('bruno')}`, {
      role: 'owner',
      expiresAt: inDays(4),
    });
    expect(ownerGrant.statusCode).toBe(400);
    await db
      .update(boardGrant)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(and(eq(boardGrant.boardId, child), eq(boardGrant.userId, id('bruno'))));
    const after = await boardAccess(db, { id: id('bruno') }, child);
    expect(after).toMatchObject({ role: 'viewer', grantBoardId: null });
  });

  it('warns three days before, removes at the end and notifies once (fake clock)', async () => {
    // Leftovers of the tests above end first.
    await sweepAccessExpiry(db);
    await db.delete(notification);
    await call('owner', 'PUT', `/projects/${projectId}/members/${id('carla')}`, {
      role: 'commenter',
      expiresAt: inDays(5),
    });
    const end = Date.now() + 5 * DAY;
    vi.useFakeTimers({ toFake: ['Date'] });

    vi.setSystemTime(end - 4 * DAY);
    expect(await sweepAccessExpiry(db)).toMatchObject({ warned: 0 });

    vi.setSystemTime(end - 2 * DAY);
    expect(await sweepAccessExpiry(db)).toMatchObject({ warned: 1, expired: 0 });
    // Again, as a second worker or a retry would: nothing new.
    expect(await sweepAccessExpiry(db)).toMatchObject({ warned: 0, expired: 0 });
    const warned = await db.select().from(notification);
    expect(warned.map((n) => [n.type, n.userId]).sort()).toEqual(
      [
        ['access_expiring', id('carla')],
        ['access_expiring', id('owner')],
      ].sort(),
    );

    vi.setSystemTime(end + 60_000);
    const [both] = await Promise.all([sweepAccessExpiry(db), sweepAccessExpiry(db)]).then((r) => [
      r[0].expired + r[1].expired,
    ]);
    expect(both).toBe(1);
    expect(await sweepAccessExpiry(db)).toMatchObject({ expired: 0 });
    vi.useRealTimers();

    const left = await db
      .select()
      .from(projectMember)
      .where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, id('carla'))));
    expect(left).toHaveLength(0);
    const ended = await db
      .select()
      .from(notification)
      .where(eq(notification.type, 'access_expired'));
    expect(ended).toHaveLength(2);
    // The person keeps seeing it after losing access; owners see whose access it was.
    const mine = (await call('carla', 'GET', '/me/notifications')).json().items;
    expect(mine.map((n: { type: string }) => n.type)).toContain('access_expired');
    expect((await call('carla', 'GET', '/me/notifications/unread-count')).json().unread).toBe(2);
    const theirs = (await call('owner', 'GET', '/me/notifications')).json().items;
    expect(theirs.find((n: { type: string }) => n.type === 'access_expired')).toMatchObject({
      subject: { id: id('carla') },
      projectName: 'Last Train',
    });
  });

  it('gives an invitation its end date when accepted', async () => {
    const until = inDays(20);
    const res = await call('owner', 'POST', '/invitations', {
      kind: 'email',
      email: 'carla@example.com',
      projectId,
      role: 'viewer',
      accessExpiresAt: until,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ status: 'added', entry: { expiresAt: until } });
    const link = await call('owner', 'POST', '/invitations', {
      kind: 'link',
      boardId: child,
      role: 'commenter',
      accessExpiresAt: inDays(7),
    });
    expect(link.json().invitation.accessExpiresAt).not.toBeNull();
    const owner = await call('owner', 'POST', '/invitations', {
      kind: 'email',
      email: 'new@example.com',
      projectId,
      role: 'owner',
      accessExpiresAt: until,
    });
    expect(owner.statusCode).toBe(400);
  });

  it('invites an unverified account by link when the instance has no email', async () => {
    await signUp('dora');
    const res = await call('owner', 'POST', '/invitations', {
      kind: 'email',
      email: 'dora@example.com',
      projectId,
      role: 'viewer',
    });
    expect(res.statusCode, res.body).toBe(201);
    const { invitation } = res.json();
    expect(res.json().status).toBe('invited');
    expect(invitation).toMatchObject({ email: 'dora@example.com', emailSent: false });
    expect(invitation.url).toContain('/join/');
    const members = await db
      .select()
      .from(projectMember)
      .where(eq(projectMember.userId, id('dora')));
    expect(members).toEqual([]);
    const pending = (await call('owner', 'GET', `/invitations?projectId=${projectId}`)).json();
    expect(pending.items.map((i: { id: string }) => i.id)).toContain(invitation.id);
    await call('owner', 'DELETE', `/invitations/${invitation.id}`);
  });

  it('lets only the people allowed create or import projects', async () => {
    const off = await call('admin', 'PATCH', '/instance/settings', {
      membersCanCreateProjects: false,
    });
    expect(off.json().membersCanCreateProjects).toBe(false);
    const refused = await call('bruno', 'POST', '/projects', { name: 'Night Shift' });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.details).toEqual({ reason: 'project_creation_disabled' });
    const imported = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/import',
      headers: {
        cookie: people.bruno?.cookie ?? '',
        origin: config.PUBLIC_URL,
        'content-type': 'application/zip',
      },
      payload: Buffer.from('PK'),
    });
    expect(imported.statusCode).toBe(403);
    expect((await call('bruno', 'GET', '/me')).json().canCreateProjects).toBe(false);
    // Members still work in projects they are in.
    expect((await call('bruno', 'GET', `/projects/${projectId}`)).statusCode).toBe(200);
    // Administrators always can.
    expect((await call('admin', 'POST', '/projects', { name: 'Admin' })).statusCode).toBe(201);

    // A per-account override wins over the instance setting, both ways.
    await call('admin', 'PATCH', `/instance/members/${id('bruno')}`, { canCreateProjects: true });
    expect((await call('bruno', 'POST', '/projects', { name: 'Night Shift' })).statusCode).toBe(
      201,
    );
    const members = (await call('admin', 'GET', '/instance/members')).json().items;
    expect(members.find((m: { id: string }) => m.id === id('bruno'))).toMatchObject({
      canCreateProjects: true,
      canCreateProjectsOverride: true,
    });
    await call('admin', 'PATCH', '/instance/settings', { membersCanCreateProjects: true });
    await call('admin', 'PATCH', `/instance/members/${id('carla')}`, { canCreateProjects: false });
    expect((await call('carla', 'POST', '/projects', { name: 'No' })).statusCode).toBe(403);
    await call('admin', 'PATCH', `/instance/members/${id('carla')}`, { canCreateProjects: null });
    expect((await call('carla', 'POST', '/projects', { name: 'Yes' })).statusCode).toBe(201);
    // Non-administrators cannot change the override.
    expect(
      (
        await call('bruno', 'PATCH', `/instance/members/${id('carla')}`, {
          canCreateProjects: true,
        })
      ).statusCode,
    ).toBe(403);
  });

  /** The end date of someone's membership passes, without a sweep. */
  const endMembership = (projectId: string, userId: string) =>
    db
      .update(projectMember)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId)));

  it('hides an ended membership from search, schedules, recent boards and share links', async () => {
    await signUp('dario');
    const made = await call('owner', 'POST', '/projects', { name: 'Expiring Night Unit' });
    const p = made.json() as { id: string; rootBoardId: string };
    await call('owner', 'PUT', `/projects/${p.id}/members/${id('dario')}`, {
      role: 'editor',
      expiresAt: inDays(5),
    });
    const today = new Date().toISOString().slice(0, 10);
    const day = await call('owner', 'POST', `/boards/${p.rootBoardId}/schedule`, {
      date: today,
      callTime: '18:30',
      wrap: null,
      location: 'Platform 9',
      notes: '',
      blocks: [],
    });
    expect(day.statusCode).toBe(201);
    const link = await call('dario', 'POST', `/boards/${p.rootBoardId}/share-links`, {});
    expect(link.statusCode).toBe(201);
    const token = String(link.json().url).split('/').pop() ?? '';
    const sees = async () => ({
      search: (await call('dario', 'GET', '/search?q=Expiring')).json().items.length,
      days: (await call('dario', 'GET', `/me/shooting-days?from=${today}&to=${today}`)).json().items
        .length,
      recent: (await call('dario', 'GET', '/me/recent-boards')).json().items.length,
      link: (await app.inject({ method: 'GET', url: `/api/v1/guest/by-token/${token}` }))
        .statusCode,
    });
    expect(await sees()).toEqual({ search: 1, days: 1, recent: 1, link: 200 });
    await endMembership(p.id, id('dario'));
    const after = await sees();
    expect(after).toMatchObject({ search: 0, days: 0, recent: 0 });
    // The link acts for its creator: it stops with their role.
    expect(after.link).toBe(403);
  });

  it('never replaces a permanent role with a temporary one, nor extends an end', async () => {
    await signUp('elena');
    await db
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.id, id('elena')));
    // Permanent viewer on the board; a temporary editor invitation keeps it as it is.
    await call('owner', 'PUT', `/boards/${child}/grants/${id('elena')}`, { role: 'viewer' });
    const direct = await call('owner', 'POST', '/invitations', {
      kind: 'email',
      email: 'elena@example.com',
      boardId: child,
      role: 'editor',
      accessExpiresAt: inDays(3),
    });
    expect(direct.statusCode).toBe(409);
    const link = await call('owner', 'POST', '/invitations', {
      kind: 'link',
      boardId: child,
      role: 'editor',
      accessExpiresAt: inDays(3),
    });
    const token = String(link.json().invitation.url).split('/').pop();
    const accepted = await call('elena', 'POST', `/invitations/by-token/${token}/accept`);
    expect(accepted.statusCode).toBe(200);
    const [held] = await db
      .select()
      .from(boardGrant)
      .where(and(eq(boardGrant.boardId, child), eq(boardGrant.userId, id('elena'))));
    expect(held).toMatchObject({ role: 'viewer', expiresAt: null });

    // Temporary viewer: a later, permanent editor link raises the role but keeps the end.
    const soon = inDays(2);
    await call('owner', 'PUT', `/boards/${child}/grants/${id('elena')}`, {
      role: 'viewer',
      expiresAt: soon,
    });
    const permanent = await call('owner', 'POST', '/invitations', {
      kind: 'link',
      boardId: child,
      role: 'editor',
    });
    const again = String(permanent.json().invitation.url).split('/').pop();
    await call('elena', 'POST', `/invitations/by-token/${again}/accept`);
    const [raised] = await db
      .select()
      .from(boardGrant)
      .where(and(eq(boardGrant.boardId, child), eq(boardGrant.userId, id('elena'))));
    expect(raised?.role).toBe('editor');
    expect(raised?.expiresAt?.toISOString()).toBe(soon);
  });

  it('lets only project owners remove or extend the end of a grant', async () => {
    // bruno is a project editor; he shares the child board with elena.
    await call('owner', 'PUT', `/projects/${projectId}/members/${id('bruno')}`, {
      role: 'editor',
    });
    await call('owner', 'PUT', `/boards/${child}/grants/${id('elena')}`, {
      role: 'viewer',
      expiresAt: inDays(10),
    });
    const put = (who: string, expiresAt: string | null) =>
      call(who, 'PUT', `/boards/${child}/grants/${id('elena')}`, { role: 'viewer', expiresAt });
    expect((await put('bruno', inDays(5))).statusCode).toBe(200);
    expect((await put('bruno', inDays(8))).statusCode).toBe(403);
    expect((await put('bruno', null)).statusCode).toBe(403);
    expect((await put('owner', inDays(30))).statusCode).toBe(200);
    expect((await put('owner', null)).statusCode).toBe(200);
  });

  it('shows an invitation whose access already ended as expired, and uses nothing', async () => {
    await signUp('fabio');
    const res = await call('owner', 'POST', '/invitations', {
      kind: 'link',
      projectId,
      role: 'viewer',
      accessExpiresAt: inDays(1),
    });
    const inv = res.json().invitation as { id: string; url: string };
    const token = inv.url.split('/').pop();
    await db
      .update(invitationTable)
      .set({ accessExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(invitationTable.id, inv.id));
    const preview = await app.inject({
      method: 'GET',
      url: `/api/v1/invitations/by-token/${token}`,
    });
    expect(preview.json().status).toBe('expired');
    expect((await call('fabio', 'POST', `/invitations/by-token/${token}/accept`)).statusCode).toBe(
      404,
    );
    const [row] = await db.select().from(invitationTable).where(eq(invitationTable.id, inv.id));
    expect(row?.uses).toBe(0);
    const told = await db
      .select()
      .from(notification)
      .where(
        and(eq(notification.type, 'invitation_accepted'), eq(notification.actorId, id('fabio'))),
      );
    expect(told).toHaveLength(0);
  });

  it('ends all project access on membership expiry: undated, dated, trashed grants, pending invitations, leaving other projects untouched and notifying once each', async () => {
    await sweepAccessExpiry(db);
    await db.delete(notification);
    await signUp('owner2');
    await signUp('giulia');
    await db
      .update(user)
      .set({ emailVerified: true })
      .where(sql`${user.id} in (${id('owner2')}, ${id('giulia')})`);

    const projA = (await call('owner', 'POST', '/projects', { name: 'Expiry A' })).json() as {
      id: string;
      rootBoardId: string;
    };
    const projB = (await call('owner', 'POST', '/projects', { name: 'Expiry B' })).json() as {
      id: string;
      rootBoardId: string;
    };
    // Second owner on projA so we verify every owner gets exactly one notification.
    expect(
      (
        await call('owner', 'PUT', `/projects/${projA.id}/members/${id('owner2')}`, {
          role: 'owner',
        })
      ).statusCode,
    ).toBe(200);

    const makeBoard = async (pId: string, parentBoardId: string, title: string) =>
      (
        await call('owner', 'POST', `/projects/${pId}/boards`, {
          title,
          parentBoardId,
        })
      ).json() as { id: string };

    const boardUndated = await makeBoard(projA.id, projA.rootBoardId, 'Undated');
    const boardDatedLater = await makeBoard(projA.id, projA.rootBoardId, 'Dated Later');
    const boardDatedSame = await makeBoard(projA.id, projA.rootBoardId, 'Dated Same');
    const boardTrashed = await makeBoard(projA.id, projA.rootBoardId, 'Trashed');
    const boardOtherProj = await makeBoard(projB.id, projB.rootBoardId, 'Other Project Board');

    // Membership on projA (expiring) and projB (permanent).
    expect(
      (
        await call('owner', 'PUT', `/projects/${projA.id}/members/${id('giulia')}`, {
          role: 'viewer',
          expiresAt: inDays(5),
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await call('owner', 'PUT', `/projects/${projB.id}/members/${id('giulia')}`, {
          role: 'editor',
        })
      ).statusCode,
    ).toBe(200);

    // Grants on projA: undated, dated later, dated at same time, and on a board that will be trashed.
    for (const [bId, expiresAt] of [
      [boardUndated.id, undefined],
      [boardDatedLater.id, inDays(20)],
      [boardDatedSame.id, inDays(5)],
      [boardTrashed.id, undefined],
      [boardOtherProj.id, undefined],
    ] as const) {
      expect(
        (
          await call('owner', 'PUT', `/boards/${bId}/grants/${id('giulia')}`, {
            role: 'editor',
            ...(expiresAt ? { expiresAt } : {}),
          })
        ).statusCode,
      ).toBe(200);
    }

    // Move one granted board to the trash.
    expect((await call('owner', 'DELETE', `/boards/${boardTrashed.id}`)).statusCode).toBe(204);

    // Pending email invitations addressed to giulia (mixed case) on projA and projB, created
    // before the membership end date.
    const future = new Date(Date.now() + 7 * DAY);
    const beforeEnd = new Date(Date.now() - 10_000);
    const [invProjA, invBoardA, invProjB] = await db
      .insert(invitationTable)
      .values([
        {
          kind: 'email',
          tokenHash: 'expiry-test-inv-proj-a',
          email: 'Giulia@Example.com',
          projectId: projA.id,
          role: 'editor',
          invitedBy: id('owner'),
          maxUses: 1,
          expiresAt: future,
          createdAt: beforeEnd,
        },
        {
          kind: 'email',
          tokenHash: 'expiry-test-inv-board-a',
          email: 'giulia@example.com',
          projectId: projA.id,
          boardId: boardUndated.id,
          role: 'editor',
          invitedBy: id('owner'),
          maxUses: 1,
          expiresAt: future,
          createdAt: beforeEnd,
        },
        {
          kind: 'email',
          tokenHash: 'expiry-test-inv-proj-b',
          email: 'giulia@example.com',
          projectId: projB.id,
          role: 'editor',
          invitedBy: id('owner'),
          maxUses: 1,
          expiresAt: future,
          createdAt: beforeEnd,
        },
      ])
      .returning();

    // End projA membership and boardDatedSame grant in the past.
    const past = new Date(Date.now() - 2000);
    await db
      .update(projectMember)
      .set({ expiresAt: past })
      .where(and(eq(projectMember.projectId, projA.id), eq(projectMember.userId, id('giulia'))));
    await db
      .update(boardGrant)
      .set({ expiresAt: past })
      .where(and(eq(boardGrant.boardId, boardDatedSame.id), eq(boardGrant.userId, id('giulia'))));

    // Even BEFORE the sweep runs, the access gap is closed: grants on projA no longer work.
    expect((await boardRole(db, { id: id('giulia') }, boardUndated.id))?.role).toBeNull();
    expect((await boardRole(db, { id: id('giulia') }, boardDatedLater.id))?.role).toBeNull();
    const sharedBefore = (await call('giulia', 'GET', '/shared-boards')).json().items as Array<{
      id: string;
    }>;
    expect(sharedBefore.map((b) => b.id)).not.toContain(boardUndated.id);
    // projB is unaffected.
    expect((await boardRole(db, { id: id('giulia') }, boardOtherProj.id))?.role).toBe('editor');

    // Run two sweeps at once: idempotent, total expired = 1, one notification per recipient.
    const [r1, r2] = await Promise.all([sweepAccessExpiry(db), sweepAccessExpiry(db)]);
    expect(r1.expired + r2.expired).toBe(1);

    // All projA grants (undated, dated, trashed) are gone; projB grant and membership stay.
    const remainingGrants = await db
      .select()
      .from(boardGrant)
      .where(eq(boardGrant.userId, id('giulia')));
    expect(remainingGrants.map((g) => g.boardId)).toEqual([boardOtherProj.id]);
    const remainingMembers = await db
      .select()
      .from(projectMember)
      .where(eq(projectMember.userId, id('giulia')));
    expect(remainingMembers.map((m) => m.projectId)).toEqual([projB.id]);

    // Pending email invitations on projA are revoked; projB invitation stays unrevoked.
    const invs = await db
      .select()
      .from(invitationTable)
      .where(sql`${invitationTable.id} in (${invProjA?.id}, ${invBoardA?.id}, ${invProjB?.id})`);
    const byId = new Map(invs.map((i) => [i.id, i]));
    expect(byId.get(invProjA!.id)?.revokedAt).not.toBeNull();
    expect(byId.get(invBoardA!.id)?.revokedAt).not.toBeNull();
    expect(byId.get(invProjB!.id)?.revokedAt).toBeNull();

    // Exactly one access_expired notification each for giulia, owner, owner2 — none for boards.
    const notifs = await db
      .select()
      .from(notification)
      .where(
        and(eq(notification.type, 'access_expired'), eq(notification.subjectUserId, id('giulia'))),
      );
    expect(notifs).toHaveLength(3);
    expect(notifs.every((n) => n.projectId === projA.id && n.boardId === null)).toBe(true);
    expect(notifs.map((n) => n.userId).sort()).toEqual(
      [id('giulia'), id('owner'), id('owner2')].sort(),
    );

    // Restoring the trashed board does not give giulia access back.
    expect((await call('owner', 'POST', `/boards/${boardTrashed.id}/restore`)).statusCode).toBe(
      200,
    );
    expect((await boardRole(db, { id: id('giulia') }, boardTrashed.id))?.role).toBeNull();

    // Re-inviting giulia to one board after the end gives and keeps the new access across sweeps.
    expect(
      (
        await call('owner', 'PUT', `/boards/${boardUndated.id}/grants/${id('giulia')}`, {
          role: 'viewer',
        })
      ).statusCode,
    ).toBe(200);
    expect(await sweepAccessExpiry(db)).toMatchObject({ expired: 0 });
    expect((await boardRole(db, { id: id('giulia') }, boardUndated.id))?.role).toBe('viewer');
  });

  it('removes nothing when the end date is extended or removed while the sweep runs', async () => {
    await sweepAccessExpiry(db);
    await db.delete(notification);
    await signUp('hugo');
    await db
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.id, id('hugo')));

    const proj = (await call('owner', 'POST', '/projects', { name: 'Extend Race' })).json() as {
      id: string;
      rootBoardId: string;
    };
    const sub = (
      await call('owner', 'POST', `/projects/${proj.id}/boards`, {
        title: 'Keep Me',
        parentBoardId: proj.rootBoardId,
      })
    ).json() as { id: string };

    expect(
      (
        await call('owner', 'PUT', `/projects/${proj.id}/members/${id('hugo')}`, {
          role: 'viewer',
          expiresAt: inDays(2),
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await call('owner', 'PUT', `/boards/${sub.id}/grants/${id('hugo')}`, {
          role: 'editor',
        })
      ).statusCode,
    ).toBe(200);
    const [inv] = await db
      .insert(invitationTable)
      .values({
        kind: 'email',
        tokenHash: 'expiry-race-inv-hugo',
        email: 'hugo@example.com',
        projectId: proj.id,
        role: 'editor',
        invitedBy: id('owner'),
        maxUses: 1,
        expiresAt: new Date(Date.now() + 7 * DAY),
      })
      .returning();

    // Membership crosses its end date.
    await endMembership(proj.id, id('hugo'));

    // Hold hugo's account lock (simulating an in-flight PUT /members extending the date).
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => {
      locked = r;
    });
    let release!: () => void;
    const holdDone = new Promise<void>((r) => {
      release = r;
    });
    const extender = db.transaction(async (tx) => {
      await lockAccount(tx, id('hugo'));
      locked();
      await holdDone;
      // Extend the end date into the future before committing.
      await tx
        .update(projectMember)
        .set({ expiresAt: new Date(Date.now() + 10 * DAY), expiryWarnedAt: null })
        .where(and(eq(projectMember.projectId, proj.id), eq(projectMember.userId, id('hugo'))));
    });
    await isLocked;

    // Sweep while the extender holds the lock: must skip hugo, remove nothing, and not block.
    try {
      const during = await sweepAccessExpiry(db);
      expect(during.expired).toBe(0);
    } finally {
      release();
      await extender;
    }

    // Sweep again right after the extension committed: still removes nothing.
    const after = await sweepAccessExpiry(db);
    expect(after.expired).toBe(0);

    // Same when the project row itself is locked while the end date is removed (null).
    await endMembership(proj.id, id('hugo'));
    let projLocked!: () => void;
    const isProjLocked = new Promise<void>((r) => {
      projLocked = r;
    });
    let releaseProj!: () => void;
    const holdProj = new Promise<void>((r) => {
      releaseProj = r;
    });
    const remover = db.transaction(async (tx) => {
      await tx
        .select({ id: project.id })
        .from(project)
        .where(eq(project.id, proj.id))
        .for('update');
      projLocked();
      await holdProj;
      await tx
        .update(projectMember)
        .set({ expiresAt: null, expiryWarnedAt: null })
        .where(and(eq(projectMember.projectId, proj.id), eq(projectMember.userId, id('hugo'))));
    });
    await isProjLocked;
    try {
      expect((await sweepAccessExpiry(db)).expired).toBe(0);
    } finally {
      releaseProj();
      await remover;
    }
    expect((await sweepAccessExpiry(db)).expired).toBe(0);

    const [m] = await db
      .select()
      .from(projectMember)
      .where(and(eq(projectMember.projectId, proj.id), eq(projectMember.userId, id('hugo'))));
    expect(m).toBeDefined();
    const [g] = await db
      .select()
      .from(boardGrant)
      .where(and(eq(boardGrant.boardId, sub.id), eq(boardGrant.userId, id('hugo'))));
    expect(g).toBeDefined();
    const [invAfter] = await db
      .select()
      .from(invitationTable)
      .where(eq(invitationTable.id, inv!.id));
    expect(invAfter?.revokedAt).toBeNull();
    const notifs = await db
      .select()
      .from(notification)
      .where(
        and(eq(notification.type, 'access_expired'), eq(notification.subjectUserId, id('hugo'))),
      );
    expect(notifs).toHaveLength(0);
  });

  it('does not let one locked member block sweeping another expired member', async () => {
    await sweepAccessExpiry(db);
    await db.delete(notification);
    await signUp('irene');
    await signUp('luca');
    await db
      .update(user)
      .set({ emailVerified: true })
      .where(sql`${user.id} in (${id('irene')}, ${id('luca')})`);

    const proj = (await call('owner', 'POST', '/projects', { name: 'Skip Locked' })).json() as {
      id: string;
    };
    const proj2 = (await call('owner', 'POST', '/projects', { name: 'Skip Locked 2' })).json() as {
      id: string;
    };
    for (const [pId, who] of [
      [proj.id, 'irene'],
      [proj2.id, 'luca'],
    ] as const) {
      expect(
        (
          await call('owner', 'PUT', `/projects/${pId}/members/${id(who)}`, {
            role: 'viewer',
            expiresAt: inDays(1),
          })
        ).statusCode,
      ).toBe(200);
      await endMembership(pId, id(who));
    }

    let locked!: () => void;
    const isLocked = new Promise<void>((r) => {
      locked = r;
    });
    let release!: () => void;
    const holdDone = new Promise<void>((r) => {
      release = r;
    });
    const blocker = db.transaction(async (tx) => {
      await lockAccount(tx, id('irene'));
      locked();
      await holdDone;
    });
    await isLocked;

    try {
      const res = await sweepAccessExpiry(db);
      expect(res.expired).toBe(1);
      // luca was swept even though irene's account was locked.
      const lucaRows = await db
        .select()
        .from(projectMember)
        .where(and(eq(projectMember.projectId, proj2.id), eq(projectMember.userId, id('luca'))));
      expect(lucaRows).toHaveLength(0);
      const ireneRows = await db
        .select()
        .from(projectMember)
        .where(and(eq(projectMember.projectId, proj.id), eq(projectMember.userId, id('irene'))));
      expect(ireneRows).toHaveLength(1);
    } finally {
      release();
      await blocker;
    }
    // Once released, irene is swept on the next run.
    expect((await sweepAccessExpiry(db)).expired).toBe(1);
  });

  it('keeps standalone board grants and member-retained board grant expiries unchanged', async () => {
    await sweepAccessExpiry(db);
    await db.delete(notification);
    await signUp('marta');
    await db
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.id, id('marta')));

    const proj = (await call('owner', 'POST', '/projects', { name: 'Grant Only' })).json() as {
      id: string;
      rootBoardId: string;
    };
    const sub1 = (
      await call('owner', 'POST', `/projects/${proj.id}/boards`, {
        title: 'Guest Board 1',
        parentBoardId: proj.rootBoardId,
      })
    ).json() as { id: string };
    const sub2 = (
      await call('owner', 'POST', `/projects/${proj.id}/boards`, {
        title: 'Guest Board 2',
        parentBoardId: proj.rootBoardId,
      })
    ).json() as { id: string };

    // marta is never a project member: one dated grant, one undated grant.
    expect(
      (
        await call('owner', 'PUT', `/boards/${sub1.id}/grants/${id('marta')}`, {
          role: 'editor',
          expiresAt: inDays(2),
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await call('owner', 'PUT', `/boards/${sub2.id}/grants/${id('marta')}`, {
          role: 'viewer',
        })
      ).statusCode,
    ).toBe(200);
    await db
      .update(boardGrant)
      .set({ expiresAt: new Date(Date.now() - 2000) })
      .where(and(eq(boardGrant.boardId, sub1.id), eq(boardGrant.userId, id('marta'))));

    expect((await sweepAccessExpiry(db)).expired).toBe(1);
    expect((await boardRole(db, { id: id('marta') }, sub1.id))?.role).toBeNull();
    expect((await boardRole(db, { id: id('marta') }, sub2.id))?.role).toBe('viewer');
    const notifs = await db
      .select()
      .from(notification)
      .where(
        and(eq(notification.type, 'access_expired'), eq(notification.subjectUserId, id('marta'))),
      );
    expect(notifs).toHaveLength(2);
    expect(notifs.every((n) => n.boardId === sub1.id)).toBe(true);
  });

  it('re-granting one board during the gap before the sweep keeps the new grant', async () => {
    await sweepAccessExpiry(db);
    await db.delete(notification);
    await signUp('nico');
    await db
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.id, id('nico')));

    const proj = (await call('owner', 'POST', '/projects', { name: 'Re-grant Gap' })).json() as {
      id: string;
      rootBoardId: string;
    };
    const keepBoard = (
      await call('owner', 'POST', `/projects/${proj.id}/boards`, {
        title: 'Keep Board',
        parentBoardId: proj.rootBoardId,
      })
    ).json() as { id: string };
    const dropBoard = (
      await call('owner', 'POST', `/projects/${proj.id}/boards`, {
        title: 'Drop Board',
        parentBoardId: proj.rootBoardId,
      })
    ).json() as { id: string };

    expect(
      (
        await call('owner', 'PUT', `/projects/${proj.id}/members/${id('nico')}`, {
          role: 'editor',
          expiresAt: inDays(1),
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await call('owner', 'PUT', `/boards/${dropBoard.id}/grants/${id('nico')}`, {
          role: 'viewer',
        })
      ).statusCode,
    ).toBe(200);

    // Membership expires; before the sweep runs, the owner explicitly grants nico one board.
    await endMembership(proj.id, id('nico'));
    const granted = await call('owner', 'PUT', `/boards/${keepBoard.id}/grants/${id('nico')}`, {
      role: 'viewer',
    });
    expect(granted.statusCode).toBe(200);

    // Subsequent sweep keeps the newly granted board, while old grants are gone.
    expect(await sweepAccessExpiry(db)).toMatchObject({ expired: 0 });
    expect((await boardRole(db, { id: id('nico') }, keepBoard.id))?.role).toBe('viewer');
    expect((await boardRole(db, { id: id('nico') }, dropBoard.id))?.role).toBeNull();
    const notifs = await db
      .select()
      .from(notification)
      .where(
        and(eq(notification.type, 'access_expired'), eq(notification.subjectUserId, id('nico'))),
      );
    expect(notifs).toHaveLength(2);
  });

  it('sweeps ended membership before granting access via every re-entry path during the gap', async () => {
    await sweepAccessExpiry(db);
    await db.delete(notification);

    const setupExpired = async (name: string, verified: boolean) => {
      await signUp(name);
      await db
        .update(user)
        .set({ emailVerified: verified })
        .where(eq(user.id, id(name)));
      const p = (await call('owner', 'POST', '/projects', { name: `Gap ${name}` })).json() as {
        id: string;
        rootBoardId: string;
      };
      const oldBoard = (
        await call('owner', 'POST', `/projects/${p.id}/boards`, {
          title: 'Old Editor Board',
          parentBoardId: p.rootBoardId,
        })
      ).json() as { id: string };
      const newBoard = (
        await call('owner', 'POST', `/projects/${p.id}/boards`, {
          title: 'New Board',
          parentBoardId: p.rootBoardId,
        })
      ).json() as { id: string };
      expect(
        (
          await call('owner', 'PUT', `/projects/${p.id}/members/${id(name)}`, {
            role: 'viewer',
            expiresAt: inDays(2),
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await call('owner', 'PUT', `/boards/${oldBoard.id}/grants/${id(name)}`, {
            role: 'editor',
          })
        ).statusCode,
      ).toBe(200);
      return { p, oldBoard, newBoard };
    };

    const endAt = async (pId: string, who: string, msAgo = 5000) => {
      await db
        .update(projectMember)
        .set({ expiresAt: new Date(Date.now() - msAgo) })
        .where(and(eq(projectMember.projectId, pId), eq(projectMember.userId, id(who))));
    };

    // 1. Accept board link during the gap before the sweep.
    {
      const { p, oldBoard, newBoard } = await setupExpired('gap1', true);
      const link = (
        await call('owner', 'POST', '/invitations', {
          kind: 'link',
          boardId: newBoard.id,
          role: 'viewer',
        })
      ).json().invitation as { url: string };
      const token = link.url.split('/').pop();
      await endAt(p.id, 'gap1');

      expect((await call('gap1', 'POST', `/invitations/by-token/${token}/accept`)).statusCode).toBe(
        200,
      );
      expect((await boardRole(db, { id: id('gap1') }, newBoard.id))?.role).toBe('viewer');
      expect((await boardRole(db, { id: id('gap1') }, oldBoard.id))?.role).toBeNull();
      expect(await sweepAccessExpiry(db)).toMatchObject({ expired: 0 });
      expect((await boardRole(db, { id: id('gap1') }, newBoard.id))?.role).toBe('viewer');
    }

    // 2. Accept project link during the gap before the sweep: old editor grant must NOT return.
    {
      const { p, oldBoard } = await setupExpired('gap2', true);
      const link = (
        await call('owner', 'POST', '/invitations', {
          kind: 'link',
          projectId: p.id,
          role: 'viewer',
        })
      ).json().invitation as { url: string };
      const token = link.url.split('/').pop();
      await endAt(p.id, 'gap2');

      expect((await call('gap2', 'POST', `/invitations/by-token/${token}/accept`)).statusCode).toBe(
        200,
      );
      expect((await boardRole(db, { id: id('gap2') }, p.rootBoardId))?.role).toBe('viewer');
      expect((await boardRole(db, { id: id('gap2') }, oldBoard.id))?.role).toBe('viewer');
      const grants = await db
        .select()
        .from(boardGrant)
        .where(and(eq(boardGrant.boardId, oldBoard.id), eq(boardGrant.userId, id('gap2'))));
      expect(grants).toHaveLength(0);
    }

    // 3. Accept project email invitation sent BEFORE the end date during the gap -> 404.
    {
      const { p } = await setupExpired('gap3', false);
      const inv = (
        await call('owner', 'POST', '/invitations', {
          kind: 'email',
          email: 'gap3@example.com',
          projectId: p.id,
          role: 'editor',
        })
      ).json().invitation as { id: string; url: string };
      const token = inv.url.split('/').pop();
      // Backdate invitation before the simulated end date.
      await db
        .update(invitationTable)
        .set({ createdAt: new Date(Date.now() - 15_000) })
        .where(eq(invitationTable.id, inv.id));
      await endAt(p.id, 'gap3', 5000);

      expect((await call('gap3', 'POST', `/invitations/by-token/${token}/accept`)).statusCode).toBe(
        404,
      );
      expect((await boardRole(db, { id: id('gap3') }, p.rootBoardId))?.role).toBeNull();
      // Background sweep finishes removing gap3's ended membership & pre-end invitation.
      expect(await sweepAccessExpiry(db)).toMatchObject({ expired: 1 });
      const [invRow] = await db
        .select()
        .from(invitationTable)
        .where(eq(invitationTable.id, inv.id));
      expect(invRow?.revokedAt).not.toBeNull();
    }

    // 4a. Email invitation (board) sent AFTER the end date, accepted BEFORE sweep.
    {
      const { p, oldBoard, newBoard } = await setupExpired('gap4a', false);
      await endAt(p.id, 'gap4a', 5000);
      const boardInv = (
        await call('owner', 'POST', '/invitations', {
          kind: 'email',
          email: 'gap4a@example.com',
          boardId: newBoard.id,
          role: 'viewer',
        })
      ).json().invitation as { url: string };
      const token = boardInv.url.split('/').pop();

      expect(
        (await call('gap4a', 'POST', `/invitations/by-token/${token}/accept`)).statusCode,
      ).toBe(200);
      expect((await boardRole(db, { id: id('gap4a') }, newBoard.id))?.role).toBe('viewer');
      expect((await boardRole(db, { id: id('gap4a') }, oldBoard.id))?.role).toBeNull();
      expect(await sweepAccessExpiry(db)).toMatchObject({ expired: 0 });
      expect((await boardRole(db, { id: id('gap4a') }, newBoard.id))?.role).toBe('viewer');
    }

    // 4b. Email invitation (project) sent AFTER the end date, accepted BEFORE sweep: old grant gone.
    {
      const { p, oldBoard } = await setupExpired('gap4p', false);
      await endAt(p.id, 'gap4p', 5000);
      const projInv = (
        await call('owner', 'POST', '/invitations', {
          kind: 'email',
          email: 'gap4p@example.com',
          projectId: p.id,
          role: 'viewer',
        })
      ).json().invitation as { url: string };
      const token = projInv.url.split('/').pop();

      expect(
        (await call('gap4p', 'POST', `/invitations/by-token/${token}/accept`)).statusCode,
      ).toBe(200);
      expect((await boardRole(db, { id: id('gap4p') }, p.rootBoardId))?.role).toBe('viewer');
      expect((await boardRole(db, { id: id('gap4p') }, oldBoard.id))?.role).toBe('viewer');
      expect(await sweepAccessExpiry(db)).toMatchObject({ expired: 0 });
    }

    // 4c. Email invitation sent AFTER the end date, accepted AFTER the sweep runs.
    {
      const { p, oldBoard, newBoard } = await setupExpired('gap4b', false);
      await endAt(p.id, 'gap4b', 5000);
      const boardInv = (
        await call('owner', 'POST', '/invitations', {
          kind: 'email',
          email: 'gap4b@example.com',
          boardId: newBoard.id,
          role: 'viewer',
        })
      ).json().invitation as { id: string; url: string };
      const token = boardInv.url.split('/').pop();

      // POST /invitations already swept the expired membership and old grant while keeping the
      // new post-end invitation usable across later sweeps.
      expect(await sweepAccessExpiry(db)).toMatchObject({ expired: 0 });
      const [row] = await db
        .select()
        .from(invitationTable)
        .where(eq(invitationTable.id, boardInv.id));
      expect(row?.revokedAt).toBeNull();

      expect(
        (await call('gap4b', 'POST', `/invitations/by-token/${token}/accept`)).statusCode,
      ).toBe(200);
      expect((await boardRole(db, { id: id('gap4b') }, newBoard.id))?.role).toBe('viewer');
      expect((await boardRole(db, { id: id('gap4b') }, oldBoard.id))?.role).toBeNull();

      // And if a post-end email invitation already exists alongside an unswept expired membership,
      // sweepAccessExpiry sweeps the membership while leaving the post-end invitation unrevoked.
      await db.insert(projectMember).values({
        projectId: p.id,
        userId: id('gap4b'),
        role: 'viewer',
        expiresAt: new Date(Date.now() - 10_000),
      });
      const [postEndInv] = await db
        .insert(invitationTable)
        .values({
          kind: 'email',
          tokenHash: 'expiry-post-end-sweep-keep-hash',
          email: 'gap4b@example.com',
          projectId: p.id,
          boardId: newBoard.id,
          role: 'viewer',
          invitedBy: id('owner'),
          maxUses: 1,
          expiresAt: new Date(Date.now() + 7 * DAY),
          createdAt: new Date(Date.now() - 2000),
        })
        .returning();
      expect(await sweepAccessExpiry(db)).toMatchObject({ expired: 1 });
      const [postEndRow] = await db
        .select()
        .from(invitationTable)
        .where(eq(invitationTable.id, postEndInv!.id));
      expect(postEndRow?.revokedAt).toBeNull();
    }

    // 5a. Direct POST /invitations for a board (verified user) during the gap before sweep.
    {
      const { p, oldBoard, newBoard } = await setupExpired('gap5a', true);
      await endAt(p.id, 'gap5a');
      const res = await call('owner', 'POST', '/invitations', {
        kind: 'email',
        email: 'gap5a@example.com',
        boardId: newBoard.id,
        role: 'viewer',
      });
      expect(res.statusCode).toBe(200);
      expect((await boardRole(db, { id: id('gap5a') }, newBoard.id))?.role).toBe('viewer');
      expect((await boardRole(db, { id: id('gap5a') }, oldBoard.id))?.role).toBeNull();
      expect(await sweepAccessExpiry(db)).toMatchObject({ expired: 0 });
      expect((await boardRole(db, { id: id('gap5a') }, newBoard.id))?.role).toBe('viewer');
    }

    // 5b. Direct POST /invitations for a project (verified user) during the gap: old grant gone.
    {
      const { p, oldBoard } = await setupExpired('gap5b', true);
      await endAt(p.id, 'gap5b');
      const res = await call('owner', 'POST', '/invitations', {
        kind: 'email',
        email: 'gap5b@example.com',
        projectId: p.id,
        role: 'viewer',
      });
      expect(res.statusCode).toBe(200);
      expect((await boardRole(db, { id: id('gap5b') }, p.rootBoardId))?.role).toBe('viewer');
      expect((await boardRole(db, { id: id('gap5b') }, oldBoard.id))?.role).toBe('viewer');
      const grants = await db
        .select()
        .from(boardGrant)
        .where(and(eq(boardGrant.boardId, oldBoard.id), eq(boardGrant.userId, id('gap5b'))));
      expect(grants).toHaveLength(0);
    }

    // 6a. PUT /projects/:id/members/:userId AFTER the end sweeps old hidden grants & pre-end invite.
    {
      const { p, oldBoard } = await setupExpired('gap6a', false);
      const inv = (
        await call('owner', 'POST', '/invitations', {
          kind: 'email',
          email: 'gap6a@example.com',
          projectId: p.id,
          role: 'editor',
        })
      ).json().invitation as { id: string };
      await db
        .update(invitationTable)
        .set({ createdAt: new Date(Date.now() - 15_000) })
        .where(eq(invitationTable.id, inv.id));
      await endAt(p.id, 'gap6a', 5000);

      expect(
        (
          await call('owner', 'PUT', `/projects/${p.id}/members/${id('gap6a')}`, {
            role: 'viewer',
            expiresAt: null,
          })
        ).statusCode,
      ).toBe(200);
      expect((await boardRole(db, { id: id('gap6a') }, oldBoard.id))?.role).toBe('viewer');
      const grants = await db
        .select()
        .from(boardGrant)
        .where(and(eq(boardGrant.boardId, oldBoard.id), eq(boardGrant.userId, id('gap6a'))));
      expect(grants).toHaveLength(0);
      const [invRow] = await db
        .select()
        .from(invitationTable)
        .where(eq(invitationTable.id, inv.id));
      expect(invRow?.revokedAt).not.toBeNull();
    }

    // 6b. PUT /projects/:id/members/:userId BEFORE the end (extension) keeps old board grants.
    {
      const { p, oldBoard } = await setupExpired('gap6b', true);
      expect(
        (
          await call('owner', 'PUT', `/projects/${p.id}/members/${id('gap6b')}`, {
            role: 'viewer',
            expiresAt: inDays(10),
          })
        ).statusCode,
      ).toBe(200);
      expect((await boardRole(db, { id: id('gap6b') }, oldBoard.id))?.role).toBe('editor');
    }
  });

  it('calls onExpired even if the grants phase fails after memberships were removed', async () => {
    await sweepAccessExpiry(db);
    await signUp('olga');
    const proj = (await call('owner', 'POST', '/projects', { name: 'Partial Fail' })).json() as {
      id: string;
    };
    expect(
      (
        await call('owner', 'PUT', `/projects/${proj.id}/members/${id('olga')}`, {
          role: 'viewer',
          expiresAt: inDays(1),
        })
      ).statusCode,
    ).toBe(200);
    await endMembership(proj.id, id('olga'));

    let execCalls = 0;
    const flakyDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'execute') {
          return (...args: Parameters<typeof target.execute>) => {
            execCalls += 1;
            // First execute reads Phase 1 candidates; second reads Phase 2 candidates after olga's
            // membership has already been swept.
            if (execCalls === 2) return Promise.reject(new Error('simulated grants phase failure'));
            return target.execute(...args);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const onExpired = vi.fn();
    await expect(sweepAccessExpiry(flakyDb, new Date(), undefined, onExpired)).rejects.toThrow(
      'simulated grants phase failure',
    );
    expect(onExpired).toHaveBeenCalledTimes(1);
  });

  it('refuses resending a pre-end invitation before the sweep without mailing a dead link, allows post-end resends, and lets new invitations replace unswept pre-end ones', async () => {
    await sweepAccessExpiry(db);
    await db.delete(notification);
    const sentMails: Array<{ to: string; text: string }> = [];
    let onSend: (() => Promise<void>) | undefined;
    const mailApp = await createApp({
      config,
      db,
      auth,
      log,
      notices,
      ...testDeps(db, log),
      mailer: {
        enabled: true,
        async send(msg) {
          if (onSend) await onSend();
          sentMails.push({ to: msg.to, text: msg.text });
        },
      },
    });
    const mailCall = (name: string, method: string, path: string, payload?: unknown) =>
      mailApp.inject({
        method: method as 'GET',
        url: `/api/v1${path}`,
        headers: { cookie: people[name]?.cookie ?? '', origin: config.PUBLIC_URL },
        ...(payload === undefined ? {} : { payload: payload as object }),
      });

    try {
      // 1. Pre-end invitation resent during the <1m window before sweep -> 409, no email sent.
      await signUp('paola');
      const proj = (
        await mailCall('owner', 'POST', '/projects', { name: 'Resend Window' })
      ).json() as {
        id: string;
        rootBoardId: string;
      };
      const sub = (
        await mailCall('owner', 'POST', `/projects/${proj.id}/boards`, {
          title: 'Sub',
          parentBoardId: proj.rootBoardId,
        })
      ).json() as { id: string };
      expect(
        (
          await mailCall('owner', 'PUT', `/projects/${proj.id}/members/${id('paola')}`, {
            role: 'viewer',
            expiresAt: inDays(2),
          })
        ).statusCode,
      ).toBe(200);
      const preEnd = (
        await mailCall('owner', 'POST', '/invitations', {
          kind: 'email',
          email: 'paola@example.com',
          projectId: proj.id,
          role: 'editor',
        })
      ).json().invitation as { id: string };
      // Backdate invitation and lastSentAt before the simulated end date.
      await db
        .update(invitationTable)
        .set({
          createdAt: new Date(Date.now() - 120_000),
          lastSentAt: new Date(Date.now() - 120_000),
        })
        .where(eq(invitationTable.id, preEnd.id));
      await db
        .update(projectMember)
        .set({ expiresAt: new Date(Date.now() - 5000) })
        .where(and(eq(projectMember.projectId, proj.id), eq(projectMember.userId, id('paola'))));

      const mailsBefore = sentMails.length;
      const resentOld = await mailCall('owner', 'POST', `/invitations/${preEnd.id}/resend`);
      expect(resentOld.statusCode).toBe(409);
      expect(sentMails.length).toBe(mailsBefore);
      const [preRow] = await db
        .select()
        .from(invitationTable)
        .where(eq(invitationTable.id, preEnd.id));
      expect(preRow?.revokedAt).not.toBeNull();

      // 2. Creating a new email invitation for an unverified user during the <1m window when an
      // unswept pre-end invitation exists sweeps the old one instead of answering 409.
      await signUp('quinn');
      expect(
        (
          await mailCall('owner', 'PUT', `/projects/${proj.id}/members/${id('quinn')}`, {
            role: 'viewer',
            expiresAt: inDays(2),
          })
        ).statusCode,
      ).toBe(200);
      const quinnOld = (
        await mailCall('owner', 'POST', '/invitations', {
          kind: 'email',
          email: 'quinn@example.com',
          boardId: sub.id,
          role: 'editor',
        })
      ).json().invitation as { id: string };
      await db
        .update(invitationTable)
        .set({ createdAt: new Date(Date.now() - 20_000) })
        .where(eq(invitationTable.id, quinnOld.id));
      await db
        .update(projectMember)
        .set({ expiresAt: new Date(Date.now() - 5000) })
        .where(and(eq(projectMember.projectId, proj.id), eq(projectMember.userId, id('quinn'))));

      const quinnNew = await mailCall('owner', 'POST', '/invitations', {
        kind: 'email',
        email: 'quinn@example.com',
        boardId: sub.id,
        role: 'viewer',
      });
      expect(quinnNew.statusCode).toBe(201);
      const quinnToken = (quinnNew.json().invitation.url as string).split('/').pop();
      expect(
        (await mailCall('quinn', 'POST', `/invitations/by-token/${quinnToken}/accept`)).statusCode,
      ).toBe(200);
      expect((await boardRole(db, { id: id('quinn') }, sub.id))?.role).toBe('viewer');

      // 3. Post-end invitation resent before the sweep succeeds and its resent link works.
      await signUp('rosa');
      expect(
        (
          await mailCall('owner', 'PUT', `/projects/${proj.id}/members/${id('rosa')}`, {
            role: 'viewer',
            expiresAt: inDays(2),
          })
        ).statusCode,
      ).toBe(200);
      await db
        .update(projectMember)
        .set({ expiresAt: new Date(Date.now() - 10_000) })
        .where(and(eq(projectMember.projectId, proj.id), eq(projectMember.userId, id('rosa'))));
      // Insert a post-end invitation directly (simulating one created after expiry, before sweep).
      const [postEnd] = await db
        .insert(invitationTable)
        .values({
          kind: 'email',
          tokenHash: 'expiry-post-end-resend-hash',
          email: 'rosa@example.com',
          projectId: proj.id,
          boardId: sub.id,
          role: 'viewer',
          invitedBy: id('owner'),
          maxUses: 1,
          expiresAt: new Date(Date.now() + 7 * DAY),
          createdAt: new Date(Date.now() - 2000),
          lastSentAt: new Date(Date.now() - 120_000),
        })
        .returning();
      const resentPost = await mailCall('owner', 'POST', `/invitations/${postEnd!.id}/resend`);
      expect(resentPost.statusCode).toBe(200);
      const rosaToken = (resentPost.json().url as string).split('/').pop();
      expect(
        (await mailCall('rosa', 'POST', `/invitations/by-token/${rosaToken}/accept`)).statusCode,
      ).toBe(200);
      expect(await sweepAccessExpiry(db)).toMatchObject({ expired: 0 });
      expect((await boardRole(db, { id: id('rosa') }, sub.id))?.role).toBe('viewer');

      // 4. Membership expires while SMTP send is in flight: rotate refuses to activate dead token.
      await signUp('sara');
      expect(
        (
          await mailCall('owner', 'PUT', `/projects/${proj.id}/members/${id('sara')}`, {
            role: 'viewer',
            expiresAt: inDays(2),
          })
        ).statusCode,
      ).toBe(200);
      const saraInv = (
        await mailCall('owner', 'POST', '/invitations', {
          kind: 'email',
          email: 'sara@example.com',
          projectId: proj.id,
          role: 'editor',
        })
      ).json().invitation as { id: string };
      await db
        .update(invitationTable)
        .set({
          createdAt: new Date(Date.now() - 120_000),
          lastSentAt: new Date(Date.now() - 120_000),
        })
        .where(eq(invitationTable.id, saraInv.id));
      const [beforeRotate] = await db
        .select({ tokenHash: invitationTable.tokenHash })
        .from(invitationTable)
        .where(eq(invitationTable.id, saraInv.id));
      onSend = async () => {
        await db
          .update(projectMember)
          .set({ expiresAt: new Date(Date.now() - 1000) })
          .where(and(eq(projectMember.projectId, proj.id), eq(projectMember.userId, id('sara'))));
      };
      try {
        const midFlight = await mailCall('owner', 'POST', `/invitations/${saraInv.id}/resend`);
        expect(midFlight.statusCode).toBe(409);
      } finally {
        onSend = undefined;
      }
      const [afterRotate] = await db
        .select({ tokenHash: invitationTable.tokenHash })
        .from(invitationTable)
        .where(eq(invitationTable.id, saraInv.id));
      expect(afterRotate?.tokenHash).toBe(beforeRotate?.tokenHash);
    } finally {
      await mailApp.close();
    }
  });

  it('keeps access on immediate recheck when membership expires while acceptInvitation waits for a lock', async () => {
    await sweepAccessExpiry(db);
    await signUp('teo');
    await db
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.id, id('teo')));
    const proj = (await call('owner', 'POST', '/projects', { name: 'Accept Wait' })).json() as {
      id: string;
      rootBoardId: string;
    };
    const oldBoard = (
      await call('owner', 'POST', `/projects/${proj.id}/boards`, {
        title: 'Old Wait Board',
        parentBoardId: proj.rootBoardId,
      })
    ).json() as { id: string };
    const newBoard = (
      await call('owner', 'POST', `/projects/${proj.id}/boards`, {
        title: 'New Wait Board',
        parentBoardId: proj.rootBoardId,
      })
    ).json() as { id: string };
    expect(
      (
        await call('owner', 'PUT', `/projects/${proj.id}/members/${id('teo')}`, {
          role: 'viewer',
          expiresAt: inDays(1),
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await call('owner', 'PUT', `/boards/${oldBoard.id}/grants/${id('teo')}`, {
          role: 'editor',
        })
      ).statusCode,
    ).toBe(200);
    const link = (
      await call('owner', 'POST', '/invitations', {
        kind: 'link',
        boardId: newBoard.id,
        role: 'viewer',
      })
    ).json().invitation as { url: string };
    const token = link.url.split('/').pop();

    // Membership ends in 600 ms. Hold owner's account lock so acceptInvitation's transaction
    // starts BEFORE expiresAt (now() < expiresAt) and acquires its locks AFTER expiresAt.
    const expiresAt = new Date(Date.now() + 600);
    await db
      .update(projectMember)
      .set({ expiresAt })
      .where(and(eq(projectMember.projectId, proj.id), eq(projectMember.userId, id('teo'))));

    let held!: () => void;
    const isHeld = new Promise<void>((r) => {
      held = r;
    });
    let release!: () => void;
    const holdDone = new Promise<void>((r) => {
      release = r;
    });
    const blocker = db.transaction(async (tx) => {
      await lockAccount(tx, id('owner'));
      held();
      await holdDone;
    });
    await isHeld;

    notices.recheckAccess.mockClear();
    const accepting = call('teo', 'POST', `/invitations/by-token/${token}/accept`);
    await vi.waitFor(
      async () => {
        const [w] = await db.execute<{ n: number }>(sql`
          select count(*)::int as n from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`);
        expect(w?.n).toBeGreaterThan(0);
      },
      { timeout: 5000 },
    );
    // Wait until expiresAt has passed before releasing the lock.
    const remaining = expiresAt.getTime() - Date.now();
    if (remaining > 0) await new Promise((r) => setTimeout(r, remaining + 150));
    release();
    await blocker;

    const accepted = await accepting;
    expect(accepted.statusCode).toBe(200);
    expect(notices.recheckAccess).toHaveBeenCalled();

    // Immediate permission recheck must keep teo's new grant and drop the old one.
    expect((await boardRole(db, { id: id('teo') }, newBoard.id))?.role).toBe('viewer');
    expect((await call('teo', 'GET', `/boards/${newBoard.id}`)).statusCode).toBe(200);
    expect((await boardRole(db, { id: id('teo') }, oldBoard.id))?.role).toBeNull();
    expect(await sweepAccessExpiry(db)).toMatchObject({ expired: 0 });
    expect((await boardRole(db, { id: id('teo') }, newBoard.id))?.role).toBe('viewer');
  });

  it('never deadlocks between expiry cleanup and account deletion across two real connections', async () => {
    await sweepAccessExpiry(db);
    const confirmSpy = vi.spyOn(auth, 'confirmPassword').mockResolvedValue('ok');
    const proj = (await call('owner', 'POST', '/projects', { name: 'Deadlock Free' })).json() as {
      id: string;
      rootBoardId: string;
    };
    const sub = (
      await call('owner', 'POST', `/projects/${proj.id}/boards`, {
        title: 'Grant Board',
        parentBoardId: proj.rootBoardId,
      })
    ).json() as { id: string };

    const waitLock = async (done: Promise<unknown>, count = 1) => {
      let settled = false;
      void done.finally(() => {
        settled = true;
      });
      await vi.waitFor(
        async () => {
          if (settled) return;
          const [w] = await db.execute<{ n: number }>(sql`
            select count(*)::int as n from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'`);
          expect(w?.n).toBeGreaterThanOrEqual(count);
        },
        { timeout: 5000 },
      );
    };

    try {
      // 1. Phase 2 (ended dated board grant) vs DELETE /me of the grantee, both orders.
      for (const sweepFirst of [true, false]) {
        const who = `delgrant${sweepFirst ? '1' : '2'}`;
        await signUp(who);
        await db
          .update(user)
          .set({ emailVerified: true })
          .where(eq(user.id, id(who)));
        expect(
          (
            await call('owner', 'PUT', `/boards/${sub.id}/grants/${id(who)}`, {
              role: 'viewer',
              expiresAt: inDays(1),
            })
          ).statusCode,
        ).toBe(200);
        await db
          .update(boardGrant)
          .set({ expiresAt: new Date(Date.now() - 2000) })
          .where(and(eq(boardGrant.boardId, sub.id), eq(boardGrant.userId, id(who))));

        let held!: () => void;
        const isHeld = new Promise<void>((r) => {
          held = r;
        });
        let release!: () => void;
        const holdDone = new Promise<void>((r) => {
          release = r;
        });
        // Gate the first mover right before commit so the second mover reaches the shared lock.
        const gate = db.transaction(async (tx) => {
          await tx.execute(
            sweepFirst
              ? sql`lock table notification in share mode`
              : sql`lock table audit_event in share mode`,
          );
          held();
          await holdDone;
        });
        await isHeld;
        const errors: unknown[] = [];
        const sweepLog = { error: (obj: unknown) => errors.push(obj) };
        let sweepP: Promise<{ warned: number; expired: number }>;
        let delP: ReturnType<typeof call>;
        try {
          if (sweepFirst) {
            sweepP = sweepAccessExpiry(db, new Date(), sweepLog);
            await waitLock(sweepP, 1);
            delP = call(who, 'DELETE', '/me', { password: 'correct-horse-battery' });
            await waitLock(delP, 2);
          } else {
            delP = call(who, 'DELETE', '/me', { password: 'correct-horse-battery' });
            await waitLock(delP, 1);
            sweepP = sweepAccessExpiry(db, new Date(), sweepLog);
            await sweepP;
          }
        } finally {
          release();
          await gate;
        }
        const [swept, deleted] = await Promise.all([sweepP, delP]);
        expect(errors).toEqual([]);
        expect(deleted.statusCode).toBe(204);
        expect(swept.expired).toBe(sweepFirst ? 1 : 0);
      }

      // 2. Phase 1 (sweepEndedMembership) vs DELETE /me of a non-owner editor who both granted a
      // board and sent an email invitation to the expired member (invitation before board_grant).
      // Also covers manual removal (DELETE /projects/:id/members/:userId) with the same lock order.
      for (const mode of ['sweep', 'manual'] as const) {
        const edName = `eddel_${mode}`;
        const memName = `memdel_${mode}`;
        await signUp(edName);
        await signUp(memName);
        await db
          .update(user)
          .set({ emailVerified: true })
          .where(eq(user.id, id(edName)));
        expect(
          (
            await call('owner', 'PUT', `/projects/${proj.id}/members/${id(edName)}`, {
              role: 'editor',
            })
          ).statusCode,
        ).toBe(200);
        expect(
          (
            await call('owner', 'PUT', `/projects/${proj.id}/members/${id(memName)}`, {
              role: 'editor',
              expiresAt: inDays(1),
            })
          ).statusCode,
        ).toBe(200);
        expect(
          (
            await call(edName, 'PUT', `/boards/${sub.id}/grants/${id(memName)}`, {
              role: 'viewer',
            })
          ).statusCode,
        ).toBe(200);
        // Addressed email invitation from edName -> memName (cascade touches this before board_grant).
        await db.insert(invitationTable).values({
          kind: 'email',
          tokenHash: `expiry-deadlock-editor-inv-${mode}`,
          email: `${memName}@example.com`,
          projectId: proj.id,
          role: 'viewer',
          invitedBy: id(edName),
          maxUses: 1,
          expiresAt: new Date(Date.now() + 7 * DAY),
          createdAt: new Date(Date.now() - 10_000),
        });
        // Outgrown link sent by memName (edName's DELETE /me never touches it; lets us pause
        // removeBoardGrants after it deleted board_grant and before revokeAddressedInvitations in
        // the old order, forcing a deterministic deadlock with DELETE /me if orders diverge).
        const [outgrown] = await db
          .insert(invitationTable)
          .values({
            kind: 'link',
            tokenHash: `expiry-deadlock-outgrown-${mode}`,
            projectId: proj.id,
            boardId: sub.id,
            role: 'viewer',
            invitedBy: id(memName),
            expiresAt: new Date(Date.now() + 7 * DAY),
          })
          .returning();
        if (mode === 'sweep') await endMembership(proj.id, id(memName));

        let held!: () => void;
        const isHeld = new Promise<void>((r) => {
          held = r;
        });
        let release!: () => void;
        const holdDone = new Promise<void>((r) => {
          release = r;
        });
        const gate = db.transaction(async (tx) => {
          await tx
            .select({ id: invitationTable.id })
            .from(invitationTable)
            .where(eq(invitationTable.id, outgrown!.id))
            .for('share');
          held();
          await holdDone;
        });
        await isHeld;
        const errors: unknown[] = [];
        let actionP!: Promise<
          { warned: number; expired: number } | Awaited<ReturnType<typeof call>>
        >;
        let delP!: ReturnType<typeof call>;
        try {
          actionP =
            mode === 'sweep'
              ? sweepAccessExpiry(db, new Date(), { error: (obj: unknown) => errors.push(obj) })
              : call('owner', 'DELETE', `/projects/${proj.id}/members/${id(memName)}`);
          await waitLock(actionP, 1);
          delP = call(edName, 'DELETE', '/me', { password: 'correct-horse-battery' });
          await waitLock(delP, 2);
        } finally {
          release();
          await gate;
        }
        const [acted, deleted] = await Promise.all([actionP, delP]);
        expect(errors).toEqual([]);
        expect(deleted.statusCode).toBe(204);
        if (mode === 'sweep') expect((acted as { expired: number }).expired).toBe(1);
        else expect((acted as { statusCode: number }).statusCode).toBe(204);
      }

      // 3. Phase 2 (warnedGrants + endedGrants) vs DELETE /me of a non-owner granter who granted
      // two dated grants (one ended, one in the warning window) to the same person: SKIP LOCKED on
      // board_grant avoids deadlocking with the granter's `granted_by` cascade.
      await signUp('granterdel');
      await signUp('granteedel');
      await db
        .update(user)
        .set({ emailVerified: true })
        .where(sql`${user.id} in (${id('granterdel')}, ${id('granteedel')})`);
      expect(
        (
          await call('owner', 'PUT', `/projects/${proj.id}/members/${id('granterdel')}`, {
            role: 'editor',
          })
        ).statusCode,
      ).toBe(200);
      const subEnd = (
        await call('owner', 'POST', `/projects/${proj.id}/boards`, {
          title: 'Phase2 Ended Grant',
          parentBoardId: proj.rootBoardId,
        })
      ).json() as { id: string };
      const subGate = (
        await call('owner', 'POST', `/projects/${proj.id}/boards`, {
          title: 'Phase2 Gate Grant',
          parentBoardId: proj.rootBoardId,
        })
      ).json() as { id: string };
      const subWarn = (
        await call('owner', 'POST', `/projects/${proj.id}/boards`, {
          title: 'Phase2 Warn Grant',
          parentBoardId: proj.rootBoardId,
        })
      ).json() as { id: string };
      // Insert in heap order: subEnd (ended) -> subGate (undated) -> subWarn (warning window).
      // Holding subGate FOR SHARE pauses DELETE /me of granterdel after it locks subEnd and before
      // it reaches subWarn, while sweepAccessExpiry never touches undated subGate.
      await db.insert(boardGrant).values({
        boardId: subEnd.id,
        userId: id('granteedel'),
        role: 'viewer',
        grantedBy: id('granterdel'),
        expiresAt: new Date(Date.now() - 2000),
      });
      await db.insert(boardGrant).values({
        boardId: subGate.id,
        userId: id('granteedel'),
        role: 'viewer',
        grantedBy: id('granterdel'),
        expiresAt: null,
      });
      await db.insert(boardGrant).values({
        boardId: subWarn.id,
        userId: id('granteedel'),
        role: 'viewer',
        grantedBy: id('granterdel'),
        expiresAt: new Date(Date.now() + DAY),
      });

      let gHeld!: () => void;
      const isGHeld = new Promise<void>((r) => {
        gHeld = r;
      });
      let gRelease!: () => void;
      const gHoldDone = new Promise<void>((r) => {
        gRelease = r;
      });
      const gGate = db.transaction(async (tx) => {
        await tx
          .select({ boardId: boardGrant.boardId })
          .from(boardGrant)
          .where(and(eq(boardGrant.boardId, subGate.id), eq(boardGrant.userId, id('granteedel'))))
          .for('share');
        gHeld();
        await gHoldDone;
      });
      await isGHeld;
      const gErrors: unknown[] = [];
      let gDelP!: ReturnType<typeof call>;
      let gSweepP!: Promise<{ warned: number; expired: number }>;
      try {
        gDelP = call('granterdel', 'DELETE', '/me', { password: 'correct-horse-battery' });
        await waitLock(gDelP, 1);
        gSweepP = sweepAccessExpiry(db, new Date(), { error: (obj: unknown) => gErrors.push(obj) });
        await waitLock(gSweepP, 2);
      } finally {
        gRelease();
        await gGate;
      }
      const [gDel, gSweep] = await Promise.all([gDelP, gSweepP]);
      expect(gErrors).toEqual([]);
      expect(gDel.statusCode).toBe(204);
      expect(gSweep.warned).toBe(1);
      // The locked ended grant skipped during DELETE /me is collected on the next run.
      expect((await sweepAccessExpiry(db)).expired).toBe(1);

      // 4. Reversed FK creation order (as after a pg_dump restore, where alphabetical table order
      // creates board_grant_granted_by_user_id_fk before invitation_invited_by_user_id_fk): pause
      // cleanup after locking ed's invitation and before touching board_grant, while DELETE /me of
      // ed runs. Without explicit invitation-then-board_grant clearing before DELETE FROM "user",
      // this deadlocks with 503.
      await db.execute(sql`
        alter table invitation drop constraint invitation_invited_by_user_id_fk;
        alter table board_grant drop constraint board_grant_granted_by_user_id_fk;
        alter table board_grant add constraint board_grant_granted_by_user_id_fk
          foreign key (granted_by) references "user"(id) on delete set null;
        alter table invitation add constraint invitation_invited_by_user_id_fk
          foreign key (invited_by) references "user"(id) on delete set null;
      `);
      try {
        for (const mode of ['sweep', 'manual'] as const) {
          const edName = `pgdump_ed_${mode}`;
          const memName = `pgdump_mem_${mode}`;
          await signUp(edName);
          await signUp(memName);
          await db
            .update(user)
            .set({ emailVerified: true })
            .where(eq(user.id, id(edName)));
          expect(
            (
              await call('owner', 'PUT', `/projects/${proj.id}/members/${id(edName)}`, {
                role: 'editor',
              })
            ).statusCode,
          ).toBe(200);
          expect(
            (
              await call('owner', 'PUT', `/projects/${proj.id}/members/${id(memName)}`, {
                role: 'viewer',
                expiresAt: inDays(1),
              })
            ).statusCode,
          ).toBe(200);
          expect(
            (
              await call(edName, 'PUT', `/boards/${sub.id}/grants/${id(memName)}`, {
                role: 'viewer',
              })
            ).statusCode,
          ).toBe(200);
          // Insert edName's invitation first, then owner's invitation (untouched by edName's
          // DELETE /me) as the gate so cleanup locks edName's invitation and pauses before
          // removeBoardGrants.
          await db.insert(invitationTable).values({
            kind: 'email',
            tokenHash: `expiry-pgdump-ed-inv-${mode}`,
            email: `${memName}@example.com`,
            projectId: proj.id,
            role: 'viewer',
            invitedBy: id(edName),
            maxUses: 1,
            expiresAt: new Date(Date.now() + 7 * DAY),
            createdAt: new Date(Date.now() - 10_000),
          });
          const [ownerInv] = await db
            .insert(invitationTable)
            .values({
              kind: 'email',
              tokenHash: `expiry-pgdump-owner-inv-${mode}`,
              email: `${memName}@example.com`,
              projectId: proj.id,
              boardId: sub.id,
              role: 'viewer',
              invitedBy: id('owner'),
              maxUses: 1,
              expiresAt: new Date(Date.now() + 7 * DAY),
              createdAt: new Date(Date.now() - 10_000),
            })
            .returning();
          if (mode === 'sweep') await endMembership(proj.id, id(memName));

          let revHeld!: () => void;
          const isRevHeld = new Promise<void>((r) => {
            revHeld = r;
          });
          let revRelease!: () => void;
          const revHoldDone = new Promise<void>((r) => {
            revRelease = r;
          });
          const revGate = db.transaction(async (tx) => {
            await tx
              .select({ id: invitationTable.id })
              .from(invitationTable)
              .where(eq(invitationTable.id, ownerInv!.id))
              .for('share');
            revHeld();
            await revHoldDone;
          });
          await isRevHeld;
          const revErrors: unknown[] = [];
          let revActionP!: Promise<
            { warned: number; expired: number } | Awaited<ReturnType<typeof call>>
          >;
          let revDelP!: ReturnType<typeof call>;
          try {
            revActionP =
              mode === 'sweep'
                ? sweepAccessExpiry(db, new Date(), {
                    error: (obj: unknown) => revErrors.push(obj),
                  })
                : call('owner', 'DELETE', `/projects/${proj.id}/members/${id(memName)}`);
            await waitLock(revActionP, 1);
            revDelP = call(edName, 'DELETE', '/me', { password: 'correct-horse-battery' });
            await waitLock(revDelP, 2);
          } finally {
            revRelease();
            await revGate;
          }
          const [revActed, revDeleted] = await Promise.all([revActionP, revDelP]);
          expect(revErrors).toEqual([]);
          expect(revDeleted.statusCode).toBe(204);
          if (mode === 'sweep') expect((revActed as { expired: number }).expired).toBe(1);
          else expect((revActed as { statusCode: number }).statusCode).toBe(204);
        }
      } finally {
        await db.execute(sql`
          alter table invitation drop constraint invitation_invited_by_user_id_fk;
          alter table board_grant drop constraint board_grant_granted_by_user_id_fk;
          alter table invitation add constraint invitation_invited_by_user_id_fk
            foreign key (invited_by) references "user"(id) on delete set null;
          alter table board_grant add constraint board_grant_granted_by_user_id_fk
            foreign key (granted_by) references "user"(id) on delete set null;
        `);
      }
    } finally {
      confirmSpy.mockRestore();
    }
  });

  it('refuses PUT /members when the actor or target membership ends while waiting for locks', async () => {
    await sweepAccessExpiry(db);
    await signUp('datedEd');
    await signUp('otherMem');
    await signUp('datedTarget');
    await db
      .update(user)
      .set({ emailVerified: true })
      .where(sql`${user.id} in (${id('datedEd')}, ${id('otherMem')}, ${id('datedTarget')})`);
    const proj = (await call('owner', 'POST', '/projects', { name: 'Put Lock Wait' })).json() as {
      id: string;
    };

    const runAcrossEnd = async (
      holdUserId: string,
      memberUserId: string,
      send: () => ReturnType<typeof call>,
    ) => {
      const expiresAt = new Date(Date.now() + 600);
      await db
        .update(projectMember)
        .set({ expiresAt })
        .where(and(eq(projectMember.projectId, proj.id), eq(projectMember.userId, memberUserId)));

      let held!: () => void;
      const isHeld = new Promise<void>((r) => {
        held = r;
      });
      let release!: () => void;
      const holdDone = new Promise<void>((r) => {
        release = r;
      });
      const blocker = db.transaction(async (tx) => {
        await lockAccount(tx, holdUserId);
        held();
        await holdDone;
      });
      await isHeld;

      const reqP = send();
      await vi.waitFor(
        async () => {
          const [w] = await db.execute<{ n: number }>(sql`
            select count(*)::int as n from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'`);
          expect(w?.n).toBeGreaterThan(0);
        },
        { timeout: 5000 },
      );
      const remaining = expiresAt.getTime() - Date.now();
      if (remaining > 0) await new Promise((r) => setTimeout(r, remaining + 150));
      release();
      await blocker;
      return reqP;
    };

    // 1. Dated editor PUTting their own role across their end date must be refused (404), never
    // turning their temporary membership into a permanent one.
    expect(
      (
        await call('owner', 'PUT', `/projects/${proj.id}/members/${id('datedEd')}`, {
          role: 'editor',
          expiresAt: inDays(1),
        })
      ).statusCode,
    ).toBe(200);
    const selfRes = await runAcrossEnd(id('datedEd'), id('datedEd'), () =>
      call('datedEd', 'PUT', `/projects/${proj.id}/members/${id('datedEd')}`, {
        role: 'editor',
      }),
    );
    expect(selfRes.statusCode).toBe(404);
    const [selfRow] = await db
      .select()
      .from(projectMember)
      .where(and(eq(projectMember.projectId, proj.id), eq(projectMember.userId, id('datedEd'))));
    expect(selfRow?.expiresAt).not.toBeNull();

    // 2. Dated editor whose own membership ends while waiting cannot add another person.
    await sweepAccessExpiry(db);
    expect(
      (
        await call('owner', 'PUT', `/projects/${proj.id}/members/${id('datedEd')}`, {
          role: 'editor',
          expiresAt: inDays(1),
        })
      ).statusCode,
    ).toBe(200);
    const addOtherRes = await runAcrossEnd(id('datedEd'), id('datedEd'), () =>
      call('datedEd', 'PUT', `/projects/${proj.id}/members/${id('otherMem')}`, {
        role: 'viewer',
      }),
    );
    expect(addOtherRes.statusCode).toBe(404);
    const otherRows = await db
      .select()
      .from(projectMember)
      .where(and(eq(projectMember.projectId, proj.id), eq(projectMember.userId, id('otherMem'))));
    expect(otherRows).toHaveLength(0);

    // 3. Owner changing another person's role without `expiresAt` across the target's end date is
    // refused (409) instead of turning temporary access into a permanent membership.
    await sweepAccessExpiry(db);
    expect(
      (
        await call('owner', 'PUT', `/projects/${proj.id}/members/${id('datedTarget')}`, {
          role: 'viewer',
          expiresAt: inDays(1),
        })
      ).statusCode,
    ).toBe(200);
    const ownerRoleChange = await runAcrossEnd(id('datedTarget'), id('datedTarget'), () =>
      call('owner', 'PUT', `/projects/${proj.id}/members/${id('datedTarget')}`, {
        role: 'commenter',
      }),
    );
    expect(ownerRoleChange.statusCode).toBe(409);
    const [targetRow] = await db
      .select()
      .from(projectMember)
      .where(
        and(eq(projectMember.projectId, proj.id), eq(projectMember.userId, id('datedTarget'))),
      );
    expect(targetRow?.expiresAt).not.toBeNull();

    // 4. Permanent editor changing another person's role across the target's end date is still
    // refused (403), never more permissive than a moment earlier.
    await sweepAccessExpiry(db);
    expect(
      (
        await call('owner', 'PUT', `/projects/${proj.id}/members/${id('otherMem')}`, {
          role: 'editor',
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await call('owner', 'PUT', `/projects/${proj.id}/members/${id('datedTarget')}`, {
          role: 'viewer',
          expiresAt: inDays(1),
        })
      ).statusCode,
    ).toBe(200);
    const editorRoleChange = await runAcrossEnd(id('datedTarget'), id('datedTarget'), () =>
      call('otherMem', 'PUT', `/projects/${proj.id}/members/${id('datedTarget')}`, {
        role: 'viewer',
      }),
    );
    expect(editorRoleChange.statusCode).toBe(403);

    // 5. Leaving a project across one's own end date still answers 204.
    await sweepAccessExpiry(db);
    expect(
      (
        await call('owner', 'PUT', `/projects/${proj.id}/members/${id('datedEd')}`, {
          role: 'viewer',
          expiresAt: inDays(1),
        })
      ).statusCode,
    ).toBe(200);
    const leaveRes = await runAcrossEnd(id('datedEd'), id('datedEd'), () =>
      call('datedEd', 'DELETE', `/projects/${proj.id}/members/${id('datedEd')}`),
    );
    expect(leaveRes.statusCode).toBe(204);
  });

  it('never makes access permanent when the sweep removes it while a role change waits', async () => {
    // The sweep runs as if it were two days from now: the access is still live for the requests.
    const later = new Date(Date.now() + 2 * DAY);
    await sweepAccessExpiry(db, later);
    for (const name of ['sweptTarget', 'sweptEditor']) await signUp(name);
    const proj = (await call('owner', 'POST', '/projects', { name: 'Sweep Race' })).json() as {
      id: string;
      rootBoardId: string;
    };
    const sub = (
      await call('owner', 'POST', `/projects/${proj.id}/boards`, {
        title: 'Shared',
        parentBoardId: proj.rootBoardId,
      })
    ).json() as { id: string };
    const member = `/projects/${proj.id}/members/${id('sweptTarget')}`;
    const grant = `/boards/${sub.id}/grants/${id('sweptTarget')}`;
    expect(
      (
        await call('owner', 'PUT', `/projects/${proj.id}/members/${id('sweptEditor')}`, {
          role: 'editor',
        })
      ).statusCode,
    ).toBe(200);

    const lockWaits = (n: number) =>
      vi.waitFor(
        async () => {
          const [w] = await db.execute<{ n: number }>(sql`
            select count(*)::int as n from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'`);
          expect(w?.n).toBe(n);
        },
        { timeout: 5000 },
      );
    /** Sends a role change while the sweep has removed the access but not committed yet. */
    const changeDuringSweep = async (by: string, path: string, payload: unknown) => {
      const dated = await call('owner', 'PUT', path, { role: 'viewer', expiresAt: inDays(1) });
      expect(dated.statusCode).toBe(200);
      let swept!: ReturnType<typeof sweepAccessExpiry>;
      let change!: ReturnType<typeof call>;
      await db.transaction(async (tx) => {
        // The sweep stops at its notifications, the last thing it writes.
        await tx.execute(sql`lock table notification in exclusive mode`);
        swept = sweepAccessExpiry(db, later);
        await lockWaits(1);
        change = call(by, 'PUT', path, payload);
        // Sent only once something waits for its answer.
        change.then(
          () => {},
          () => {},
        );
        await lockWaits(2);
      });
      expect(await swept).toMatchObject({ expired: 1 });
      return change;
    };
    const held = async () => [
      ...(await db
        .select({ expiresAt: projectMember.expiresAt })
        .from(projectMember)
        .where(
          and(eq(projectMember.projectId, proj.id), eq(projectMember.userId, id('sweptTarget'))),
        )),
      ...(await db
        .select({ expiresAt: boardGrant.expiresAt })
        .from(boardGrant)
        .where(eq(boardGrant.userId, id('sweptTarget')))),
    ];

    for (const [path, ended] of [
      [member, 409],
      [grant, 404],
    ] as const) {
      // Without an end date in the request, the one just passed is not dropped.
      expect((await changeDuringSweep('owner', path, { role: 'commenter' })).statusCode).toBe(
        ended,
      );
      expect(await held()).toEqual([]);
      // Only project owners change a dated access to one without an end.
      expect((await changeDuringSweep('sweptEditor', path, { role: 'viewer' })).statusCode).toBe(
        403,
      );
      expect(await held()).toEqual([]);
      // An end date, or none, asked for by an owner is a new access.
      const end = inDays(5);
      expect(
        (await changeDuringSweep('owner', path, { role: 'commenter', expiresAt: end })).statusCode,
      ).toBe(200);
      expect(await held()).toEqual([{ expiresAt: new Date(end) }]);
      expect((await call('owner', 'DELETE', path)).statusCode).toBe(204);
      expect(
        (await changeDuringSweep('owner', path, { role: 'commenter', expiresAt: null })).statusCode,
      ).toBe(200);
      expect(await held()).toEqual([{ expiresAt: null }]);
      expect((await call('owner', 'DELETE', path)).statusCode).toBe(204);
    }
  });

  it('catches boundary comparisons, liveGrant raw queries, phase-2 guards, lock modes and invitation revocation edge cases', async () => {
    await sweepAccessExpiry(db);
    await db.delete(notification);
    await signUp('mut1');
    await signUp('mut2');
    await db
      .update(user)
      .set({ emailVerified: true })
      .where(sql`${user.id} in (${id('mut1')}, ${id('mut2')})`);

    const proj = (await call('owner', 'POST', '/projects', { name: 'Mutation Guards' })).json() as {
      id: string;
      rootBoardId: string;
    };
    const sub1 = (
      await call('owner', 'POST', `/projects/${proj.id}/boards`, {
        title: 'Mut Sub 1',
        parentBoardId: proj.rootBoardId,
      })
    ).json() as { id: string };
    const sub2 = (
      await call('owner', 'POST', `/projects/${proj.id}/boards`, {
        title: 'Mut Sub 2',
        parentBoardId: proj.rootBoardId,
      })
    ).json() as { id: string };

    // 1. Exact equality boundary: expires_at === now expires, and an addressed email invitation
    // with created_at === expires_at is revoked (catches <= -> < in both places), plus an
    // outgrown invitation sent BY the expired member is revoked, and explicit `now` is recorded.
    expect(
      (
        await call('owner', 'PUT', `/projects/${proj.id}/members/${id('mut1')}`, {
          role: 'editor',
          expiresAt: inDays(1),
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await call('owner', 'PUT', `/boards/${sub1.id}/grants/${id('mut1')}`, {
          role: 'editor',
        })
      ).statusCode,
    ).toBe(200);
    // Outgrown invitation sent BY mut1 while editor.
    const sentByMut1 = (
      await call('mut1', 'POST', '/invitations', {
        kind: 'link',
        boardId: sub1.id,
        role: 'viewer',
      })
    ).json().invitation as { id: string };
    const exactEnd = new Date(Date.now() - 2000);
    await db
      .update(projectMember)
      .set({ expiresAt: exactEnd })
      .where(and(eq(projectMember.projectId, proj.id), eq(projectMember.userId, id('mut1'))));
    // Addressed email invitation created at the exact end timestamp.
    const [exactInv] = await db
      .insert(invitationTable)
      .values({
        kind: 'email',
        tokenHash: 'expiry-exact-cutoff-hash',
        email: 'mut1@example.com',
        projectId: proj.id,
        role: 'viewer',
        invitedBy: id('owner'),
        maxUses: 1,
        expiresAt: new Date(exactEnd.getTime() + 7 * DAY),
        createdAt: exactEnd,
      })
      .returning();

    // 2. Raw-SQL liveGrant callers (boardRoles, boardRolesForPeople, GET /users/search) must hide
    // mut1's undated board_grant BEFORE the sweep runs (catches liveGrant -> live).
    expect((await boardRoles(db, { id: id('mut1') }, [sub1.id])).size).toBe(0);
    expect((await boardRolesForPeople(db, sub1.id, [id('mut1')])).size).toBe(0);
    const found = (await call('owner', 'GET', `/users/search?q=mut1&projectId=${proj.id}`)).json()
      .items as Array<{ id: string }>;
    expect(found.map((u) => u.id)).not.toContain(id('mut1'));

    // 3. DELETE /boards/:id/grants/:userId does NOT sweep unrelated grants (catches lockGrant
    // sweepExpired default mutated to true -> would return 404 instead of 204).
    expect(
      (
        await call('owner', 'PUT', `/boards/${sub2.id}/grants/${id('mut1')}`, {
          role: 'viewer',
        })
      ).statusCode,
    ).toBe(200);
    // Restore expired membership (the PUT grant above swept it) and add both grants to test DELETE.
    await db.insert(projectMember).values({
      projectId: proj.id,
      userId: id('mut1'),
      role: 'editor',
      expiresAt: exactEnd,
    });
    await db
      .insert(boardGrant)
      .values({ boardId: sub1.id, userId: id('mut1'), role: 'editor' })
      .onConflictDoNothing();
    await db
      .insert(invitationTable)
      .values({
        kind: 'email',
        tokenHash: 'expiry-exact-cutoff-hash-2',
        email: 'mut1@example.com',
        projectId: proj.id,
        role: 'viewer',
        invitedBy: id('owner'),
        maxUses: 1,
        expiresAt: new Date(exactEnd.getTime() + 7 * DAY),
        createdAt: exactEnd,
      })
      .onConflictDoNothing();
    expect(
      (await call('owner', 'DELETE', `/boards/${sub2.id}/grants/${id('mut1')}`)).statusCode,
    ).toBe(204);
    // Outgrown invitation from the earlier PUT grant was already revoked; now add a fresh
    // outgrown link so sweepAccessExpiry(db, exactEnd) itself revokes it with exactEnd.
    const [outgrown2] = await db
      .insert(invitationTable)
      .values({
        kind: 'link',
        tokenHash: 'expiry-outgrown-link-hash',
        projectId: proj.id,
        boardId: sub1.id,
        role: 'viewer',
        invitedBy: id('mut1'),
        expiresAt: new Date(exactEnd.getTime() + 7 * DAY),
      })
      .returning();
    const [sentRow1] = await db
      .select({ revokedAt: invitationTable.revokedAt })
      .from(invitationTable)
      .where(eq(invitationTable.id, sentByMut1.id));
    expect(sentRow1?.revokedAt).not.toBeNull();
    const [exactRow1] = await db
      .select({ revokedAt: invitationTable.revokedAt })
      .from(invitationTable)
      .where(eq(invitationTable.id, exactInv!.id));
    expect(exactRow1?.revokedAt).not.toBeNull();

    // Sweep at the exact end timestamp: must match <= (not <), revoke the exact-cutoff addressed
    // invitation and the outgrown link sent by mut1, recording exactEnd as revokedAt.
    expect(await sweepAccessExpiry(db, exactEnd)).toMatchObject({ expired: 1 });
    const [outgrownAfter] = await db
      .select({ revokedAt: invitationTable.revokedAt })
      .from(invitationTable)
      .where(eq(invitationTable.id, outgrown2!.id));
    expect(outgrownAfter?.revokedAt?.getTime()).toBe(exactEnd.getTime());
    const [exactRow2] = await db
      .select({ revokedAt: invitationTable.revokedAt })
      .from(invitationTable)
      .where(eq(invitationTable.tokenHash, 'expiry-exact-cutoff-hash-2'));
    expect(exactRow2?.revokedAt?.getTime()).toBe(exactEnd.getTime());

    // 4. Phase 2 endedMember guard: if an expired project_member was skipped in Phase 1 (locked),
    // releasing the lock before Phase 2 must NOT cause Phase 2 to warn or expire its dated grant.
    await db.delete(notification);
    expect(
      (
        await call('owner', 'PUT', `/projects/${proj.id}/members/${id('mut2')}`, {
          role: 'viewer',
          expiresAt: inDays(1),
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await call('owner', 'PUT', `/boards/${sub1.id}/grants/${id('mut2')}`, {
          role: 'editor',
          expiresAt: inDays(1),
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await call('owner', 'PUT', `/boards/${sub2.id}/grants/${id('mut2')}`, {
          role: 'editor',
          expiresAt: inDays(1),
        })
      ).statusCode,
    ).toBe(200);
    await endMembership(proj.id, id('mut2'));
    // sub1 grant is already expired; sub2 grant is within the 3-day warning window.
    await db
      .update(boardGrant)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(and(eq(boardGrant.boardId, sub1.id), eq(boardGrant.userId, id('mut2'))));

    // Hold mut2's account lock ONLY during Phase 1, release when Phase 2 starts reading candidates.
    let held!: () => void;
    const isHeld = new Promise<void>((r) => {
      held = r;
    });
    let release!: () => void;
    const holdDone = new Promise<void>((r) => {
      release = r;
    });
    const lockPhase1 = db.transaction(async (tx) => {
      await lockAccount(tx, id('mut2'));
      held();
      await holdDone;
    });
    await isHeld;
    let execCount = 0;
    const releaseBeforePhase2Db = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'execute') {
          return async (...args: Parameters<typeof target.execute>) => {
            execCount += 1;
            if (execCount === 2) {
              release();
              await lockPhase1;
            }
            return target.execute(...args);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    try {
      const skipped = await sweepAccessExpiry(releaseBeforePhase2Db);
      expect(skipped).toEqual({ warned: 0, expired: 0 });
    } finally {
      release();
      await lockPhase1;
    }
    // No board-level warning or expiry notification was sent while mut2's membership was unswept.
    const stray = await db
      .select()
      .from(notification)
      .where(eq(notification.subjectUserId, id('mut2')));
    expect(stray).toHaveLength(0);

    // 5. Re-entry paths take FOR NO KEY UPDATE (not FOR SHARE) when the target has a dated
    // membership, so they serialize against a concurrent FOR SHARE lock on the project row.
    let shareHeld!: () => void;
    const isShareHeld = new Promise<void>((r) => {
      shareHeld = r;
    });
    let releaseShare!: () => void;
    const shareDone = new Promise<void>((r) => {
      releaseShare = r;
    });
    const shareHolder = db.transaction(async (tx) => {
      await tx.select({ id: project.id }).from(project).where(eq(project.id, proj.id)).for('share');
      shareHeld();
      await shareDone;
    });
    await isShareHeld;
    let waitedForShare = false;
    const regrant = call('owner', 'PUT', `/boards/${sub1.id}/grants/${id('mut2')}`, {
      role: 'viewer',
    });
    try {
      await Promise.race([
        regrant,
        vi
          .waitFor(
            async () => {
              const rows = await db.execute(
                sql`select 1 from pg_locks where locktype in ('tuple', 'transactionid') and not granted`,
              );
              expect(rows.length).toBeGreaterThan(0);
            },
            { timeout: 3000 },
          )
          .then(() => {
            waitedForShare = true;
          }),
      ]);
    } finally {
      releaseShare();
      await shareHolder;
    }
    expect(waitedForShare).toBe(true);
    expect((await regrant).statusCode).toBe(200);
  });

  it('startInlineExpirySweep calls onExpired when expired access is swept', async () => {
    const proj = (await call('owner', 'POST', '/projects', { name: 'Inline Sweep' })).json() as {
      id: string;
    };
    await signUp('inline-expired');
    await db.insert(projectMember).values({
      projectId: proj.id,
      userId: id('inline-expired'),
      role: 'viewer',
      expiresAt: new Date(Date.now() - 60_000),
    });
    const onExpired = vi.fn();
    const stop = startInlineExpirySweep(db, log, 60_000, onExpired);
    try {
      await vi.waitFor(() => expect(onExpired).toHaveBeenCalledTimes(1), { timeout: 5000 });
    } finally {
      stop();
    }
    await call('owner', 'DELETE', `/projects/${proj.id}`);
  });
});
