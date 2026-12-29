import { createHmac, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { and, eq, inArray, like, sql } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { claimSetup, createAuth } from '../auth.ts';
import { loadConfig } from '../config.ts';
import { createDatabase, runMigrations } from '../db/client.ts';
import {
  asset,
  assetRendition,
  assetVariant,
  auditEvent,
  board,
  boardGrant,
  instanceSetting,
  invitation as invitationTable,
  personalToken,
  project,
  projectMember,
  session as sessionTable,
  user,
  verification,
} from '../db/schema.ts';
import { lockAccount } from '../locks.ts';
import { memoryMailer } from '../mailer.ts';
import { pkceChallenge } from '../secrets.ts';
import { testDeps } from '../test-deps.ts';
import { issueToken } from '../tokens.ts';
import { createApp } from './app.ts';

const url = process.env.DATABASE_URL;
const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));
const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop';
const PASSWORD = 'correct-horse-battery';

/** RFC 6238 code (SHA-1, 30 s, 6 digits) for a base32 secret, as authenticator apps do. */
function totp(base32: string, at = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of base32.replace(/=+$/, '').toUpperCase())
    bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g)?.map((b) => Number.parseInt(b, 2)) ?? []);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const mac = createHmac('sha1', key).update(counter).digest();
  const offset = (mac.at(-1) ?? 0) & 0xf;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

describe.skipIf(!url)('sharing, invitations, tokens and accounts (needs DATABASE_URL)', () => {
  const config = loadConfig({
    NODE_ENV: 'test',
    REDIS_URL: process.env.REDIS_URL,
    PUBLIC_URL: 'http://localhost:3000',
    DATABASE_URL: url ?? 'postgres://unused',
    // Isolate persistent budgets from other suites and earlier CI attempts.
    AUTH_SECRET: randomBytes(32).toString('hex'),
    REGISTRATION: 'invite',
    CLIPPER_EXTENSION_IDS: EXTENSION_ID,
    GOOGLE_CLIENT_ID: 'test-google-client',
    GOOGLE_CLIENT_SECRET: 'test-google-secret',
  });
  const log = pino({ level: 'silent' });
  const { db, sql: client } = createDatabase(config.DATABASE_URL, 4);
  const mailer = memoryMailer();
  let auth: ReturnType<typeof createAuth>;
  let deps: ReturnType<typeof testDeps>;
  let app: Awaited<ReturnType<typeof createApp>>;
  let base = '';
  const notices = { notify: vi.fn(), recheckAccess: vi.fn() };

  type Who = 'owner' | 'editor' | 'viewer' | 'guest' | 'outsider' | 'newbie';
  const as = {} as Record<Who, { cookie: string; id: string; email: string }>;
  let projectId = '';
  let root = '';
  let pre = '';
  let mood = '';

  async function call(
    who: Who | { cookie?: string; bearer?: string } | null,
    method: string,
    path: string,
    payload?: unknown,
    source = '127.0.0.1',
  ) {
    const auth = who === null ? {} : typeof who === 'string' ? { cookie: as[who].cookie } : who;
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        origin: config.PUBLIC_URL,
        'x-forwarded-for': source,
        ...(auth.cookie ? { cookie: auth.cookie } : {}),
        ...('bearer' in auth && auth.bearer ? { authorization: `Bearer ${auth.bearer}` } : {}),
        ...(payload !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    const text = await res.text();
    return {
      status: res.status,
      cookies: res.headers.getSetCookie(),
      readableHeaders: [...res.headers].filter(([name]) => name !== 'set-cookie'),
      body: text ? JSON.parse(text) : null,
    };
  }

  const cookieOf = (cookies: string[], name: string) =>
    cookies.find((c) => c.startsWith(`${name}=`))?.split(';')[0] ?? '';

  async function expectPrivateSession(res: Awaited<ReturnType<typeof call>>) {
    expect(res.status).toBe(200);
    // Check keys and actual values without printing credentials if the regression returns.
    const text = JSON.stringify(res.body);
    expect(/"token"\s*:/.test(text)).toBe(false);
    const tokens = await db.select({ token: sessionTable.token }).from(sessionTable);
    const readable = text + JSON.stringify(res.readableHeaders);
    expect(tokens.some(({ token }) => readable.includes(token))).toBe(false);
  }

  async function expectSessionCookie(res: Awaited<ReturnType<typeof call>>) {
    await expectPrivateSession(res);
    const cookie = cookieOf(res.cookies, 'inkadra.session_token');
    expect(Boolean(cookie.split('=')[1])).toBe(true);
    expect(
      res.cookies.some((c) => c.startsWith('inkadra.session_token=') && /httponly/i.test(c)),
    ).toBe(true);
    expect((await call({ cookie }, 'GET', '/api/v1/me')).status).toBe(200);
    await expectPrivateSession(await call({ cookie }, 'GET', '/api/auth/get-session'));
    return cookie;
  }

  async function signUp(who: Who, invitationCookie = '') {
    const email = `${who}@example.com`;
    // Independent people on separate source networks; keep production limits enabled.
    const source = `192.0.${['owner', 'editor', 'viewer', 'guest', 'outsider', 'newbie'].indexOf(who)}.1`;
    const res = await call(
      { cookie: invitationCookie },
      'POST',
      '/api/auth/sign-up/email',
      { email, password: PASSWORD, name: who[0]?.toUpperCase() + who.slice(1) },
      source,
    );
    if (res.status === 200)
      as[who] = {
        cookie: cookieOf(res.cookies, 'inkadra.session_token'),
        id: res.body.user.id,
        email,
      };
    return res;
  }

  async function claim(invitationUrl: string) {
    const token = invitationUrl.split('/join/')[1];
    const res = await call(null, 'POST', `/api/v1/invitations/by-token/${token}/claim`);
    return { ...res, cookie: cookieOf(res.cookies, 'inkadra.invitation'), token };
  }

  beforeAll(async () => {
    await runMigrations(config.DATABASE_URL, migrationsFolder);
    await db.execute(sql`truncate table "user", project, instance_setting, verification cascade`);
    auth = createAuth(config, db, {
      mailer,
      onSessionRevoked: () => notices.recheckAccess(),
    });
    await auth.readySecurity();
    // Revocation must be observed on the next request, including with the old cookies.
    expect(auth.options).not.toHaveProperty('session.cookieCache.enabled', true);
    expect(auth.options).not.toHaveProperty('secondaryStorage');
    deps = testDeps(db, log);
    app = await createApp({ config, db, auth, log, mailer, notices, ...deps });
    await app.listen({ host: '127.0.0.1', port: 0 });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    expect((await signUp('owner')).status).toBe(200);
  });

  afterAll(async () => {
    await app?.close();
    auth?.closeSecurity();
    await client.end();
  });

  it('keeps the current session token out of get-session, including refreshes', async () => {
    const current = await call('owner', 'GET', '/api/auth/get-session');
    await expectPrivateSession(current);
    expect(current.body.user.id).toBe(as.owner.id);
    expect(current.body.session.id).toBeTypeOf('string');
    await db
      .update(sessionTable)
      .set({ expiresAt: new Date(Date.now() + 28 * 86_400_000) })
      .where(eq(sessionTable.userId, as.owner.id));
    await expectSessionCookie(await call('owner', 'GET', '/api/auth/get-session'));
    expect((await call(null, 'GET', '/api/auth/get-session')).body).toBeNull();
    // No additional session fields are configured, so this endpoint rejects every update.
    const update = await call('owner', 'POST', '/api/auth/update-session', {});
    expect(update.status).toBe(400);
    expect(/"token"\s*:/.test(JSON.stringify(update.body))).toBe(false);
  });

  it('keeps social sign-in JSON private and preserves OAuth redirects', async () => {
    const context = await auth.$context;
    await context.internalAdapter.updateUser(as.owner.id, { emailVerified: true });
    const provider = context.socialProviders.find((p) => p.id === 'google');
    if (!provider) throw new Error('Missing test provider');
    // Only the external identity provider is stubbed; Better Auth and HTTP are real.
    const options = provider.options;
    provider.options = { ...options, verifyIdToken: async () => true };
    const info = vi.spyOn(provider, 'getUserInfo').mockResolvedValue({
      user: { email: as.owner.email, name: 'Owner', emailVerified: true },
      data: { sub: 'test-google-owner' },
    });
    const exchange = vi.spyOn(provider, 'validateAuthorizationCode').mockResolvedValue({});
    try {
      const signedIn = await expectSessionCookie(
        await call(null, 'POST', '/api/auth/sign-in/social', {
          provider: 'google',
          idToken: { token: 'test-provider-id-token' },
        }),
      );
      expect((await call({ cookie: signedIn }, 'POST', '/api/auth/sign-out', {})).status).toBe(200);
      const start = await call(null, 'POST', '/api/auth/sign-in/social', {
        provider: 'google',
        callbackURL: '/',
        disableRedirect: true,
      });
      await expectPrivateSession(start);
      const state = new URL(start.body.url).searchParams.get('state') ?? '';
      const callback = await fetch(
        `${base}/api/auth/callback/google?code=test&state=${encodeURIComponent(state)}`,
        {
          redirect: 'manual',
          headers: { cookie: start.cookies.map((c) => c.split(';')[0]).join('; ') },
        },
      );
      expect(callback.status).toBe(302);
      expect(callback.headers.get('location')).toBe('/');
      const cookie = cookieOf(callback.headers.getSetCookie(), 'inkadra.session_token');
      expect((await call({ cookie }, 'GET', '/api/v1/me')).status).toBe(200);
      const internal = await auth.api.getSession({ headers: new Headers({ cookie }) });
      expect(typeof internal?.session.token).toBe('string');
      expect((await call({ cookie }, 'POST', '/api/auth/sign-out', {})).status).toBe(200);
    } finally {
      provider.options = options;
      info.mockRestore();
      exchange.mockRestore();
    }
  });

  it('lets new people sign up only through an invitation', async () => {
    const closed = await signUp('editor');
    expect(closed.status).toBe(403);
    expect(closed.body.code).toBe('REGISTRATION_CLOSED');
    const existing = await call(null, 'POST', '/api/auth/sign-up/email', {
      email: as.owner.email,
      password: PASSWORD,
      name: 'Probe',
    });
    expect(existing.status).toBe(closed.status);
    expect(existing.body.code).toBe(closed.body.code);

    // Only administrators invite to the instance alone. An instance link works once and for
    // two days unless the request asks otherwise.
    const link = await call('owner', 'POST', '/api/v1/invitations', { kind: 'link' });
    expect(link.status).toBe(201);
    const { invitation } = link.body;
    expect(invitation).toMatchObject({ kind: 'link', projectId: null, maxUses: 1 });
    const days = (new Date(invitation.expiresAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(1.9);
    expect(days).toBeLessThanOrEqual(2);
    const token = invitation.url.split('/join/')[1];
    const preview = await call(null, 'GET', `/api/v1/invitations/by-token/${token}`);
    expect(preview.body).toMatchObject({ status: 'valid', invitedBy: 'Owner', role: null });
    const longer = await call('owner', 'POST', '/api/v1/invitations', {
      kind: 'link',
      expiresInDays: 7,
    });
    expect(
      (new Date(longer.body.invitation.expiresAt).getTime() - Date.now()) / 86_400_000,
    ).toBeGreaterThan(6.9);
    expect(
      (await call('owner', 'DELETE', `/api/v1/invitations/${longer.body.invitation.id}`)).status,
    ).toBe(204);

    const claimed = await claim(invitation.url);
    expect(claimed.status).toBe(204);
    await expectSessionCookie(await signUp('editor', claimed.cookie));
    // Used up: the same claim cookie creates no second account.
    const again = await signUp('viewer', claimed.cookie);
    expect(again.status).toBe(403);
    expect(again.body.code).toBe('REGISTRATION_CLOSED');
    for (const who of ['viewer', 'guest', 'outsider'] as const) {
      const next = await call('owner', 'POST', '/api/v1/invitations', { kind: 'link' });
      await expectSessionCookie(await signUp(who, (await claim(next.body.invitation.url)).cookie));
    }
  });

  it('never lets parallel sign-ups exceed the uses of an instance link', async () => {
    const link = await call('owner', 'POST', '/api/v1/invitations', { kind: 'link' });
    const { cookie } = await claim(link.body.invitation.url);
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        call(
          { cookie },
          'POST',
          '/api/auth/sign-up/email',
          { email: `racer${i}@example.com`, password: PASSWORD, name: `Racer ${i}` },
          `198.18.${i}.1`,
        ),
      ),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    const [row] = await db
      .select({ uses: invitationTable.uses })
      .from(invitationTable)
      .where(eq(invitationTable.id, link.body.invitation.id));
    expect(row?.uses).toBe(1);
    const created = await db
      .select({ email: user.email })
      .from(user)
      .where(like(user.email, 'racer%'));
    expect(created).toHaveLength(1);
    await db.delete(user).where(like(user.email, 'racer%'));
  });

  it('makes no administrator once accounts exist, even without the setup row', async () => {
    await db.delete(instanceSetting).where(eq(instanceSetting.key, 'setup'));
    const link = await call('owner', 'POST', '/api/v1/invitations', { kind: 'link' });
    const { cookie } = await claim(link.body.invitation.url);
    const res = await call(
      { cookie },
      'POST',
      '/api/auth/sign-up/email',
      { email: 'late@example.com', password: PASSWORD, name: 'Late' },
      '198.18.9.1',
    );
    expect(res.status).toBe(200);
    const [late] = await db.select().from(user).where(eq(user.email, 'late@example.com'));
    expect(late?.role).toBe('member');
    await db.delete(user).where(eq(user.email, 'late@example.com'));
    // A claim left stale is not taken over while accounts exist.
    await db
      .insert(instanceSetting)
      .values({ key: 'setup', value: {}, updatedAt: new Date(Date.now() - 120_000) });
    expect(await claimSetup(db)).toBe(false);
    await db.delete(instanceSetting).where(eq(instanceSetting.key, 'setup'));
    expect(await claimSetup(db)).toBe(false);
  });

  it('sets up a project with nested boards', async () => {
    const p = await call('owner', 'POST', '/api/v1/projects', { name: 'Ultima corsa' });
    projectId = p.body.id;
    root = p.body.rootBoardId;
    const a = await call('owner', 'POST', `/api/v1/projects/${projectId}/boards`, {
      parentBoardId: root,
      title: 'Pre-produzione',
    });
    pre = a.body.id;
    const b = await call('owner', 'POST', `/api/v1/projects/${projectId}/boards`, {
      parentBoardId: pre,
      title: 'Moodboard',
    });
    mood = b.body.id;
    for (const [who, role] of [
      ['editor', 'editor'],
      ['viewer', 'viewer'],
    ] as const)
      expect(
        (
          await call('owner', 'PUT', `/api/v1/projects/${projectId}/members/${as[who].id}`, {
            role,
          })
        ).status,
      ).toBe(200);
  });

  it('stores a board icon for editors and clears it, but not for viewers', async () => {
    const icon = { shape: 'star', color: 'orange', emoji: null };
    const set = await call('editor', 'PATCH', `/api/v1/boards/${mood}`, { icon });
    expect(set.status).toBe(200);
    expect(set.body.icon).toEqual(icon);
    expect((await call('viewer', 'PATCH', `/api/v1/boards/${mood}`, { icon: null })).status).toBe(
      403,
    );
    const bad = await call('editor', 'PATCH', `/api/v1/boards/${mood}`, {
      icon: { shape: 'blob', color: 'orange' },
    });
    expect(bad.status).toBe(400);
    const cleared = await call('editor', 'PATCH', `/api/v1/boards/${mood}`, { icon: null });
    expect(cleared.body.icon).toBeNull();
  });

  it('lets editors add people but keeps role changes for owners', async () => {
    const members = `/api/v1/projects/${projectId}/members`;
    expect(
      (await call('editor', 'PUT', `${members}/${as.outsider.id}`, { role: 'owner' })).status,
    ).toBe(403);
    expect(
      (await call('editor', 'PUT', `${members}/${as.outsider.id}`, { role: 'viewer' })).status,
    ).toBe(200);
    expect(
      (await call('editor', 'PUT', `${members}/${as.outsider.id}`, { role: 'editor' })).status,
    ).toBe(403);
    expect(
      (await call('viewer', 'PUT', `${members}/${as.guest.id}`, { role: 'viewer' })).status,
    ).toBe(403);
    expect((await call('owner', 'DELETE', `${members}/${as.outsider.id}`)).status).toBe(204);
  });

  it('shares one board and what is inside it', async () => {
    const granted = await call('editor', 'PUT', `/api/v1/boards/${pre}/grants/${as.guest.id}`, {
      role: 'editor',
    });
    expect(granted.status).toBe(200);
    expect(granted.body).toMatchObject({
      role: 'editor',
      source: { kind: 'board', boardId: pre, boardTitle: 'Pre-produzione' },
      projectRole: null,
    });

    expect((await call('guest', 'GET', '/api/v1/projects')).body.items).toEqual([]);
    const shared = await call('guest', 'GET', '/api/v1/shared-boards');
    expect(shared.body.items.map((b: { id: string }) => b.id)).toEqual([pre]);
    const boards = await call('guest', 'GET', `/api/v1/projects/${projectId}/boards`);
    expect(boards.body.items.map((b: { id: string; myRole: string }) => [b.id, b.myRole])).toEqual(
      expect.arrayContaining([
        [pre, 'editor'],
        [mood, 'editor'],
      ]),
    );
    expect(boards.body.items).toHaveLength(2);
    const detail = await call('guest', 'GET', `/api/v1/boards/${mood}`);
    expect(detail.body.breadcrumb).toEqual([{ id: pre, title: 'Pre-produzione' }]);
    expect((await call('guest', 'GET', `/api/v1/boards/${root}`)).status).toBe(404);
    expect((await call('guest', 'GET', `/api/v1/projects/${projectId}`)).status).toBe(404);
    // AppLayout requests boards even on /p/:id. Its network responses must not disclose
    // whether an inaccessible project exists.
    for (const suffix of ['', '/boards']) {
      const foreign = await call('outsider', 'GET', `/api/v1/projects/${projectId}${suffix}`);
      const missing = await call(
        'outsider',
        'GET',
        `/api/v1/projects/00000000-0000-4000-8000-000000000000${suffix}`,
      );
      expect(foreign.status).toBe(404);
      expect(missing.status).toBe(foreign.status);
      expect(missing.body).toEqual(foreign.body);
    }
    const child = (parentBoardId: string) =>
      call('guest', 'POST', `/api/v1/projects/${projectId}/boards`, {
        parentBoardId,
        title: 'Costumi',
      });
    expect((await child(mood)).status).toBe(201);
    expect((await child(root)).status).toBe(404);

    const access = await call('viewer', 'GET', `/api/v1/boards/${mood}/access`);
    expect(access.body.canManage).toBe(false);
    const byName = Object.fromEntries(
      access.body.items.map(
        (e: { user: { id: string }; role: string; source: { kind: string } }) => [
          e.user.id,
          [e.role, e.source.kind],
        ],
      ),
    );
    expect(byName).toEqual({
      [as.owner.id]: ['owner', 'project'],
      [as.editor.id]: ['editor', 'project'],
      [as.viewer.id]: ['viewer', 'project'],
      [as.guest.id]: ['editor', 'board'],
    });
    // Addresses only for the people who share.
    expect(access.body.items.every((e: { user: { email: null } }) => e.user.email === null)).toBe(
      true,
    );
    const managed = await call('editor', 'GET', `/api/v1/boards/${mood}/access`);
    expect(managed.body.items.map((e: { user: { email: string } }) => e.user.email)).toContain(
      as.viewer.email,
    );
  });

  it('keeps grants within the role of the person sharing', async () => {
    const grant = (who: Who, board: string, userId: string, role: string) =>
      call(who, 'PUT', `/api/v1/boards/${board}/grants/${userId}`, { role });
    expect((await grant('editor', pre, as.guest.id, 'owner')).status).toBe(403);
    expect((await grant('editor', pre, as.owner.id, 'viewer')).status).toBe(403);
    expect((await grant('owner', root, as.guest.id, 'viewer')).status).toBe(400);
    expect((await grant('viewer', pre, as.outsider.id, 'viewer')).status).toBe(403);
  });

  it('lets a grant lower the inherited role', async () => {
    expect(
      (
        await call('owner', 'PUT', `/api/v1/boards/${pre}/grants/${as.editor.id}`, {
          role: 'viewer',
        })
      ).status,
    ).toBe(200);
    expect((await call('editor', 'GET', `/api/v1/boards/${mood}`)).body.myRole).toBe('viewer');
    expect((await call('editor', 'PATCH', `/api/v1/boards/${mood}`, { title: 'X' })).status).toBe(
      403,
    );
    expect(
      (await call('owner', 'DELETE', `/api/v1/boards/${pre}/grants/${as.editor.id}`)).status,
    ).toBe(204);
    expect((await call('editor', 'GET', `/api/v1/boards/${mood}`)).body.myRole).toBe('editor');
  });

  it('serializes concurrent invitations to the same email and scope', async () => {
    const invite = () =>
      call('editor', 'POST', '/api/v1/invitations', {
        kind: 'email',
        email: 'concurrent@example.com',
        projectId,
        role: 'viewer',
      });
    const results = await Promise.all([invite(), invite()]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const created = results.find((r) => r.status === 201)!;
    await call('editor', 'DELETE', `/api/v1/invitations/${created.body.invitation.id}`);
  });

  it('invites by email and adds the person when they sign up', async () => {
    mailer.sent.length = 0;
    const invite = (who: Who, body: Record<string, unknown>) =>
      call(who, 'POST', '/api/v1/invitations', { kind: 'email', ...body });
    expect(
      (await invite('viewer', { email: 'newbie@example.com', projectId, role: 'viewer' })).status,
    ).toBe(403);
    expect(
      (await invite('editor', { email: 'newbie@example.com', projectId, role: 'owner' })).status,
    ).toBe(403);

    const created = await invite('editor', {
      email: 'Newbie@Example.com',
      projectId,
      role: 'commenter',
    });
    expect(created.status).toBe(201);
    const duplicate = await invite('editor', {
      email: 'NEWBIE@example.com',
      projectId,
      role: 'commenter',
    });
    expect(duplicate.status).toBe(409);
    const { invitation } = created.body;
    expect(invitation).toMatchObject({ email: 'newbie@example.com', emailSent: true, maxUses: 1 });
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]?.text).toContain(invitation.url);

    // Email invitations keep no copy of their link.
    const listed = await call('editor', 'GET', `/api/v1/invitations?projectId=${projectId}`);
    expect(listed.body.items.map((i: { id: string; url: string | null }) => [i.id, i.url])).toEqual(
      [[invitation.id, null]],
    );

    // Sending it again makes a new link; the old one stops working. At most once a minute.
    const again = `/api/v1/invitations/${invitation.id}/resend`;
    const early = await call('editor', 'POST', again);
    expect(early.status).toBe(429);
    const wait = Number(early.readableHeaders.find(([name]) => name === 'retry-after')?.[1]);
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(60);
    await db
      .update(invitationTable)
      .set({ lastSentAt: new Date(Date.now() - 120_000) })
      .where(eq(invitationTable.id, invitation.id));
    // A failed send answers 503 and keeps the earlier link working.
    vi.spyOn(mailer, 'send').mockRejectedValueOnce(new Error('SMTP down'));
    const failed = await call('editor', 'POST', again);
    expect(failed.status).toBe(503);
    expect(failed.body.error.code).toBe('unavailable');
    const oldToken = invitation.url.split('/join/')[1];
    expect((await call(null, 'GET', `/api/v1/invitations/by-token/${oldToken}`)).status).toBe(200);
    const resent = await call('editor', 'POST', again);
    expect(resent.status).toBe(200);
    expect(resent.body.url).not.toBe(invitation.url);
    expect((await claim(invitation.url)).status).toBe(404);

    const claimed = await claim(resent.body.url);
    // The link is for that address: no other account can accept it or sign up with it.
    const intruder = await call({ cookie: claimed.cookie }, 'POST', '/api/auth/sign-up/email', {
      email: 'intruder@example.com',
      password: PASSWORD,
      name: 'Intruder',
    });
    expect(intruder.status).toBe(403);
    expect(intruder.body.code).toBe('INVITATION_EMAIL_MISMATCH');
    const forwarded = `/api/v1/invitations/by-token/${claimed.token}/accept`;
    expect((await call('outsider', 'POST', forwarded)).status).toBe(403);

    expect((await signUp('newbie', claimed.cookie)).status).toBe(200);
    const projects = await call('newbie', 'GET', '/api/v1/projects');
    expect(
      projects.body.items.map((p: { id: string; myRole: string }) => [p.id, p.myRole]),
    ).toEqual([[projectId, 'commenter']]);
    const used = await call(null, 'GET', `/api/v1/invitations/by-token/${claimed.token}`);
    expect(used.body.status).toBe('used');
    // Back on the link after signing up elsewhere (Google, OIDC): it leads to the project,
    // without counting another use; other accounts still cannot use it.
    const back = await call('newbie', 'POST', forwarded);
    expect(back.status).toBe(200);
    expect(back.body).toEqual({ projectId, boardId: null });
    const [row] = await db
      .select({ uses: invitationTable.uses })
      .from(invitationTable)
      .where(eq(invitationTable.id, invitation.id));
    expect(row?.uses).toBe(1);
    expect((await call('outsider', 'POST', forwarded)).status).toBe(404);
  });

  it('gives the role straight away only to accounts with a verified address', async () => {
    const invite = { kind: 'email', email: as.outsider.email, boardId: mood, role: 'viewer' };
    // Signed up with a password and never verified: an invitation like for anyone else.
    const pending = await call('editor', 'POST', '/api/v1/invitations', invite);
    expect(pending.status).toBe(201);
    expect(pending.body).toMatchObject({
      status: 'invited',
      invitation: { kind: 'email', email: as.outsider.email, boardId: mood, role: 'viewer' },
    });
    expect((await call('outsider', 'GET', '/api/v1/shared-boards')).body.items).toEqual([]);
    const listed = await call('editor', 'GET', `/api/v1/invitations?boardId=${mood}`);
    expect(listed.body.items.map((i: { id: string }) => i.id)).toContain(
      pending.body.invitation.id,
    );
    // Accepting the email invitation proves the address and gives the role.
    const token = pending.body.invitation.url.split('/join/')[1];
    const accepted = await call('outsider', 'POST', `/api/v1/invitations/by-token/${token}/accept`);
    expect(accepted.status).toBe(200);
    const [me] = await db.select().from(user).where(eq(user.id, as.outsider.id));
    expect(me?.emailVerified).toBe(true);
    expect(
      (await call('outsider', 'GET', '/api/v1/shared-boards')).body.items.map(
        (b: { id: string }) => b.id,
      ),
    ).toEqual([mood]);

    // Now verified, the next invitation gives the role at once.
    const res = await call('editor', 'POST', '/api/v1/invitations', invite);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'added', entry: { role: 'viewer' } });
    const shared = await call('outsider', 'GET', '/api/v1/shared-boards');
    expect(shared.body.items.map((b: { id: string }) => b.id)).toEqual([mood]);
  });

  it('accepts a link with an account and stops a revoked link', async () => {
    const link = await call('owner', 'POST', '/api/v1/invitations', {
      kind: 'link',
      projectId,
      role: 'viewer',
    });
    const token = link.body.invitation.url.split('/join/')[1];
    const accepted = await call('outsider', 'POST', `/api/v1/invitations/by-token/${token}/accept`);
    expect(accepted.body).toEqual({ projectId, boardId: null });
    expect((await call('outsider', 'GET', `/api/v1/projects/${projectId}`)).body.myRole).toBe(
      'viewer',
    );

    expect(
      (await call('editor', 'DELETE', `/api/v1/invitations/${link.body.invitation.id}`)).status,
    ).toBe(204);
    expect((await call(null, 'POST', `/api/v1/invitations/by-token/${token}/claim`)).status).toBe(
      404,
    );
  });

  it('stops invitations once the inviter no longer has the role they give', async () => {
    const made = await call('owner', 'POST', '/api/v1/projects', { name: 'Sopralluogo' });
    const p = made.body.id as string;
    const sub = await call('owner', 'POST', `/api/v1/projects/${p}/boards`, {
      parentBoardId: made.body.rootBoardId,
      title: 'Location',
    });
    const member = `/api/v1/projects/${p}/members/${as.guest.id}`;
    const setRole = async (role: string) =>
      expect((await call('owner', 'PUT', member, { role })).status).toBe(200);
    const invite = async (body: object) => {
      const res = await call('guest', 'POST', '/api/v1/invitations', { projectId: p, ...body });
      expect(res.status).toBe(201);
      return res.body.invitation as { id: string; url: string };
    };
    const token = (i: { url: string }) => i.url.split('/join/')[1];
    const status = async (i: { url: string }) =>
      (await call(null, 'GET', `/api/v1/invitations/by-token/${token(i)}`)).body.status;
    const accept = async (i: { url: string }, who: Who = 'outsider') =>
      (await call(who, 'POST', `/api/v1/invitations/by-token/${token(i)}/accept`)).status;
    const unrevoke = (i: { id: string }) =>
      db.update(invitationTable).set({ revokedAt: null }).where(eq(invitationTable.id, i.id));
    const revokedAt = async (i: { id: string }) =>
      (
        await db
          .select({ at: invitationTable.revokedAt })
          .from(invitationTable)
          .where(eq(invitationTable.id, i.id))
      )[0]?.at ?? null;

    // Removed from the project: their link gives nothing, not even to themselves.
    await setRole('editor');
    const removed = await invite({ kind: 'link', role: 'editor' });
    expect(await status(removed)).toBe('valid');
    expect((await call('owner', 'DELETE', member)).status).toBe(204);
    expect(await status(removed)).toBe('revoked');
    // Revoked with the removal, and refused at acceptance even without that.
    expect(await revokedAt(removed)).not.toBeNull();
    await unrevoke(removed);
    expect(await status(removed)).toBe('revoked');
    expect(await accept(removed, 'guest')).toBe(404);
    expect(
      (await call(null, 'POST', `/api/v1/invitations/by-token/${token(removed)}/claim`)).status,
    ).toBe(404);

    // Demoted below the role a link gives; one that gives less keeps working.
    await setRole('editor');
    const demoted = await invite({ kind: 'link', role: 'editor' });
    const lesser = await invite({ kind: 'link', role: 'viewer' });
    await setRole('viewer');
    expect(await status(demoted)).toBe('revoked');
    expect(await revokedAt(demoted)).not.toBeNull();
    expect(await revokedAt(lesser)).toBeNull();
    await unrevoke(demoted);
    expect(await accept(demoted)).toBe(404);
    expect(await status(lesser)).toBe('valid');

    // An owner's email invitation, once they are no longer owner.
    await setRole('owner');
    const email = await invite({ kind: 'email', email: 'producer@example.com', role: 'owner' });
    expect(await status(email)).toBe('valid');
    await setRole('editor');
    expect(await status(email)).toBe('revoked');
    expect(await revokedAt(email)).not.toBeNull();

    // A board grant taken away.
    await setRole('viewer');
    const grant = `/api/v1/boards/${sub.body.id}/grants/${as.guest.id}`;
    expect((await call('owner', 'PUT', grant, { role: 'editor' })).status).toBe(200);
    const onBoard = await invite({ kind: 'link', boardId: sub.body.id, role: 'editor' });
    expect(await status(onBoard)).toBe('valid');
    expect((await call('owner', 'DELETE', grant)).status).toBe(204);
    expect(await status(onBoard)).toBe('revoked');
    expect(await revokedAt(onBoard)).not.toBeNull();

    // A deactivated inviter (decision 0025): unusable while deactivated, usable again after.
    expect(await status(lesser)).toBe('valid');
    const issued = await claim(lesser.url);
    await db.update(user).set({ deactivatedAt: new Date() }).where(eq(user.id, as.guest.id));
    expect(await status(lesser)).toBe('revoked');
    expect(await accept(lesser)).toBe(404);
    // A sign-up cookie issued before the deactivation opens no account either.
    const late = await call(
      { cookie: issued.cookie },
      'POST',
      '/api/auth/sign-up/email',
      { email: 'cookie@example.com', password: PASSWORD, name: 'Cookie' },
      '198.18.11.1',
    );
    expect(late.status).toBe(403);
    expect(await db.select().from(user).where(eq(user.email, 'cookie@example.com'))).toEqual([]);
    await db.update(user).set({ deactivatedAt: null }).where(eq(user.id, as.guest.id));
    expect(await status(lesser)).toBe('valid');
    expect(await accept(lesser)).toBe(200);
    await call('owner', 'DELETE', `/api/v1/projects/${p}`);
  });

  it('keeps the invitations of a deactivated member when their access is changed', async () => {
    const made = await call('owner', 'POST', '/api/v1/projects', { name: 'Pausa' });
    const p = made.body.id as string;
    const member = `/api/v1/projects/${p}/members/${as.guest.id}`;
    expect((await call('owner', 'PUT', member, { role: 'editor' })).status).toBe(200);
    const link = await call('guest', 'POST', '/api/v1/invitations', {
      kind: 'link',
      projectId: p,
      role: 'editor',
    });
    await db.update(user).set({ deactivatedAt: new Date() }).where(eq(user.id, as.guest.id));
    try {
      // Still an editor: a change that keeps the role must not end what they could still give.
      expect((await call('owner', 'PUT', member, { role: 'editor' })).status).toBe(200);
      const [row] = await db
        .select({ revokedAt: invitationTable.revokedAt })
        .from(invitationTable)
        .where(eq(invitationTable.id, link.body.invitation.id));
      expect(row?.revokedAt).toBeNull();
    } finally {
      await db.update(user).set({ deactivatedAt: null }).where(eq(user.id, as.guest.id));
    }
    const token = link.body.invitation.url.split('/join/')[1];
    expect((await call(null, 'GET', `/api/v1/invitations/by-token/${token}`)).body.status).toBe(
      'valid',
    );
    await call('owner', 'DELETE', `/api/v1/projects/${p}`);
  });

  it('shows, resends and replaces invitations by what their inviter can still give', async () => {
    const made = await call('owner', 'POST', '/api/v1/projects', { name: 'Doppiaggio' });
    const p = made.body.id as string;
    expect(
      (
        await call('owner', 'PUT', `/api/v1/projects/${p}/members/${as.guest.id}`, {
          role: 'editor',
        })
      ).status,
    ).toBe(200);
    const link = await call('guest', 'POST', '/api/v1/invitations', {
      kind: 'link',
      projectId: p,
      role: 'viewer',
    });
    const mail = await call('guest', 'POST', '/api/v1/invitations', {
      kind: 'email',
      email: 'voice@example.com',
      projectId: p,
      role: 'viewer',
    });
    expect(mail.status).toBe(201);
    const again = { kind: 'email', email: 'voice@example.com', projectId: p, role: 'viewer' };
    const revokedAt = async (id: string) =>
      (
        await db
          .select({ at: invitationTable.revokedAt })
          .from(invitationTable)
          .where(eq(invitationTable.id, id))
      )[0]?.at ?? null;
    const listed = async () =>
      (await call('owner', 'GET', `/api/v1/invitations?projectId=${p}`)).body.items as Array<{
        id: string;
        url: string | null;
      }>;
    expect((await listed()).find((i) => i.id === link.body.invitation.id)?.url).toBeTruthy();
    await db.update(user).set({ deactivatedAt: new Date() }).where(eq(user.id, as.guest.id));
    try {
      // Suspended: no link to copy, no email with a token that would not work.
      expect((await listed()).find((i) => i.id === link.body.invitation.id)?.url).toBeNull();
      const resend = await call(
        'owner',
        'POST',
        `/api/v1/invitations/${mail.body.invitation.id}/resend`,
      );
      expect(resend.status).toBe(409);
      // Suspended, not orphaned: it still blocks a new one and stays as it was.
      expect((await call('owner', 'POST', '/api/v1/invitations', again)).status).toBe(409);
      expect(await revokedAt(mail.body.invitation.id)).toBeNull();
    } finally {
      await db.update(user).set({ deactivatedAt: null }).where(eq(user.id, as.guest.id));
    }
    expect((await listed()).find((i) => i.id === link.body.invitation.id)?.url).toBeTruthy();
    expect((await call('owner', 'POST', '/api/v1/invitations', again)).status).toBe(409);
    // The same address can be invited again once nobody can give the pending invitation: its
    // inviter lost the role (a membership that ended, say), or their account was deleted.
    await db.execute(
      sql`delete from project_member where project_id = ${p} and user_id = ${as.guest.id}`,
    );
    const replacement = await call('owner', 'POST', '/api/v1/invitations', again);
    expect(replacement.status).toBe(201);
    expect(await revokedAt(mail.body.invitation.id)).not.toBeNull();
    await db
      .update(invitationTable)
      .set({ invitedBy: null })
      .where(eq(invitationTable.id, replacement.body.invitation.id));
    expect((await call('owner', 'POST', '/api/v1/invitations', again)).status).toBe(201);
    expect(await revokedAt(replacement.body.invitation.id)).not.toBeNull();
    await call('owner', 'DELETE', `/api/v1/projects/${p}`);
  });

  it('counts no sign-up on an invitation whose inviter is deactivated meanwhile', async () => {
    const made = await call('owner', 'POST', '/api/v1/projects', { name: 'Provino' });
    const p = made.body.id as string;
    const member = `/api/v1/projects/${p}/members/${as.guest.id}`;
    expect((await call('owner', 'PUT', member, { role: 'editor' })).status).toBe(200);
    const link = await call('guest', 'POST', '/api/v1/invitations', {
      kind: 'link',
      projectId: p,
      role: 'viewer',
    });
    const { cookie } = await claim(link.body.invitation.url);
    // The deactivation holds the inviter's account while the sign-up passes the cookie check.
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = () => {};
    const holding = new Promise<void>((resolve) => {
      held = resolve;
    });
    const deactivation = db.transaction(async (tx) => {
      await lockAccount(tx, as.guest.id);
      await tx.update(user).set({ deactivatedAt: new Date() }).where(eq(user.id, as.guest.id));
      held();
      await released;
    });
    await holding;
    const signUp = call(
      { cookie },
      'POST',
      '/api/auth/sign-up/email',
      { email: 'racer@example.com', password: PASSWORD, name: 'Racer' },
      '198.18.10.1',
    );
    await vi.waitFor(
      async () => {
        const [waiting] = await db.execute<{ n: number }>(
          sql`select count(*)::int as n from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'`,
        );
        expect(waiting?.n).toBeGreaterThan(0);
      },
      { timeout: 10_000 },
    );
    release();
    await deactivation;
    try {
      expect((await signUp).status).toBe(403);
      expect(await db.select().from(user).where(eq(user.email, 'racer@example.com'))).toEqual([]);
      const [row] = await db
        .select({ uses: invitationTable.uses })
        .from(invitationTable)
        .where(eq(invitationTable.id, link.body.invitation.id));
      expect(row?.uses).toBe(0);
    } finally {
      await db.update(user).set({ deactivatedAt: null }).where(eq(user.id, as.guest.id));
      await db.delete(user).where(eq(user.email, 'racer@example.com'));
      await call('owner', 'DELETE', `/api/v1/projects/${p}`);
    }
  });

  it('sends no invitation again once the access it offers has ended', async () => {
    const sent = await call('owner', 'POST', '/api/v1/invitations', {
      kind: 'email',
      email: 'ended@example.com',
      projectId,
      role: 'viewer',
    });
    expect(sent.status).toBe(201);
    const id = sent.body.invitation.id as string;
    const past = new Date(Date.now() - 3_600_000);
    await db
      .update(invitationTable)
      .set({ accessExpiresAt: past, lastSentAt: past })
      .where(eq(invitationTable.id, id));
    const [before] = await db.select().from(invitationTable).where(eq(invitationTable.id, id));
    const mails = mailer.sent.length;
    const resend = await call('owner', 'POST', `/api/v1/invitations/${id}/resend`);
    expect(resend.status).toBe(409);
    expect(mailer.sent.length).toBe(mails);
    const [after] = await db.select().from(invitationTable).where(eq(invitationTable.id, id));
    expect(after?.tokenHash).toBe(before?.tokenHash);
    await call('owner', 'DELETE', `/api/v1/invitations/${id}`);
  });

  it('counts no sign-up on an invitation that expired while it waited for the inviter', async () => {
    const link = await call('owner', 'POST', '/api/v1/invitations', { kind: 'link' });
    const { cookie } = await claim(link.body.invitation.url);
    const expiresAt = new Date(Date.now() + 3_000);
    await db
      .update(invitationTable)
      .set({ expiresAt })
      .where(eq(invitationTable.id, link.body.invitation.id));
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = () => {};
    const holding = new Promise<void>((resolve) => {
      held = resolve;
    });
    const hold = db.transaction(async (tx) => {
      await lockAccount(tx, as.owner.id);
      held();
      await released;
    });
    await holding;
    const signUp = call(
      { cookie },
      'POST',
      '/api/auth/sign-up/email',
      { email: 'waiter@example.com', password: PASSWORD, name: 'Waiter' },
      '198.18.12.1',
    );
    await vi.waitFor(
      async () => {
        const [waiting] = await db.execute<{ n: number }>(
          sql`select count(*)::int as n from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'`,
        );
        expect(waiting?.n).toBeGreaterThan(0);
      },
      { timeout: 10_000 },
    );
    // Released only once the invitation has expired.
    await new Promise((resolve) => setTimeout(resolve, expiresAt.getTime() - Date.now() + 200));
    release();
    await hold;
    try {
      expect((await signUp).status).toBe(403);
      const [row] = await db
        .select({ uses: invitationTable.uses })
        .from(invitationTable)
        .where(eq(invitationTable.id, link.body.invitation.id));
      expect(row?.uses).toBe(0);
    } finally {
      await db.delete(user).where(eq(user.email, 'waiter@example.com'));
    }
  });

  it('checks the role of the inviter again when the invitation is written', async () => {
    const made = await call('owner', 'POST', '/api/v1/projects', { name: 'Casting' });
    const p = made.body.id as string;
    expect(
      (
        await call('owner', 'PUT', `/api/v1/projects/${p}/members/${as.guest.id}`, {
          role: 'editor',
        })
      ).status,
    ).toBe(200);
    // A demotion that holds the inviter's account while the request passes its first check.
    async function demotedDuring(body: object) {
      let release = () => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let held = () => {};
      const holding = new Promise<void>((resolve) => {
        held = resolve;
      });
      const demotion = db.transaction(async (tx) => {
        await lockAccount(tx, as.guest.id);
        await tx.execute(
          sql`update project_member set role = 'viewer'
            where project_id = ${p} and user_id = ${as.guest.id}`,
        );
        held();
        await released;
      });
      await holding;
      const res = call('guest', 'POST', '/api/v1/invitations', { projectId: p, ...body });
      await vi.waitFor(
        async () => {
          const [waiting] = await db.execute<{ n: number }>(
            sql`select count(*)::int as n from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`,
          );
          expect(waiting?.n).toBeGreaterThan(0);
        },
        { timeout: 10_000 },
      );
      release();
      await demotion;
      const done = await res;
      await db.execute(
        sql`update project_member set role = 'editor'
          where project_id = ${p} and user_id = ${as.guest.id}`,
      );
      return done;
    }
    // Someone with an account would be added straight away.
    const added = await demotedDuring({ kind: 'email', email: as.outsider.email, role: 'viewer' });
    expect(added.status).toBe(403);
    const members = await call('owner', 'GET', `/api/v1/projects/${p}/members`);
    expect(members.body.items.map((m: { user: { id: string } }) => m.user.id)).not.toContain(
      as.outsider.id,
    );
    const link = await demotedDuring({ kind: 'link', role: 'editor' });
    expect(link.status).toBe(403);
    expect(await db.select().from(invitationTable).where(eq(invitationTable.projectId, p))).toEqual(
      [],
    );
    await call('owner', 'DELETE', `/api/v1/projects/${p}`);
  });

  it('caps invitation links at editor; owners are named from the people page', async () => {
    const own = await call('owner', 'POST', '/api/v1/projects', { name: 'Eredità' });
    const legacyProject = own.body.id;
    for (const target of [{ projectId: legacyProject }, { boardId: mood }]) {
      const res = await call('owner', 'POST', '/api/v1/invitations', {
        kind: 'link',
        ...target,
        role: 'owner',
      });
      expect(res.status).toBe(400);
    }

    // A link made with owner before API 0.6.0 stays, and gives editor.
    const link = await call('owner', 'POST', '/api/v1/invitations', {
      kind: 'link',
      projectId: legacyProject,
      role: 'editor',
    });
    await db
      .update(invitationTable)
      .set({ role: 'owner' })
      .where(eq(invitationTable.id, link.body.invitation.id));
    const token = link.body.invitation.url.split('/join/')[1];
    expect((await call(null, 'GET', `/api/v1/invitations/by-token/${token}`)).body.role).toBe(
      'editor',
    );
    const listed = await call('owner', 'GET', `/api/v1/invitations?projectId=${legacyProject}`);
    expect(listed.body.items).toMatchObject([{ id: link.body.invitation.id, role: 'editor' }]);
    await call('outsider', 'POST', `/api/v1/invitations/by-token/${token}/accept`);
    const project = `/api/v1/projects/${legacyProject}`;
    expect((await call('outsider', 'GET', project)).body.myRole).toBe('editor');
    const [row] = await db
      .select({ role: invitationTable.role })
      .from(invitationTable)
      .where(eq(invitationTable.id, link.body.invitation.id));
    expect(row?.role).toBe('owner');

    const promoted = await call('owner', 'PUT', `${project}/members/${as.outsider.id}`, {
      role: 'owner',
    });
    expect(promoted.status).toBe(200);
    expect((await call('outsider', 'GET', project)).body.myRole).toBe('owner');
  });

  it('searches people only for those who can share', async () => {
    expect((await call('viewer', 'GET', '/api/v1/users/search?q=out')).status).toBe(403);
    const found = await call('editor', 'GET', '/api/v1/users/search?q=out');
    expect(found.body.items.map((p: { email: string }) => p.email)).toEqual([as.outsider.email]);
    // Within one project: its members and the people with a grant on one of its boards.
    const names = async (who: Who, projectId: string, q: string) => {
      const res = await call(who, 'GET', `/api/v1/users/search?q=${q}&projectId=${projectId}`);
      return res.status === 200 ? res.body.items.map((p: { id: string }) => p.id) : res.status;
    };
    const [elsewhere, inside] = await db
      .insert(project)
      .values([
        { name: 'Elsewhere', position: 'a0' },
        { name: 'Inside', position: 'a1' },
      ])
      .returning();
    const [insideRoot] = await db
      .insert(board)
      .values({ projectId: inside!.id, title: 'Root', position: 'a0' })
      .returning();
    await db.insert(projectMember).values([
      { projectId: elsewhere!.id, userId: as.editor.id, role: 'editor' as const },
      { projectId: elsewhere!.id, userId: as.outsider.id, role: 'viewer' as const },
      { projectId: inside!.id, userId: as.editor.id, role: 'editor' as const },
      { projectId: inside!.id, userId: as.viewer.id, role: 'viewer' as const },
    ]);
    expect(await names('editor', elsewhere!.id, 'out')).toEqual([as.outsider.id]);
    expect(await names('editor', inside!.id, 'out')).toEqual([]);
    expect(await names('editor', inside!.id, 'view')).toEqual([as.viewer.id]);
    const ended = { boardId: insideRoot!.id, userId: as.outsider.id, role: 'viewer' as const };
    await db.insert(boardGrant).values({ ...ended, expiresAt: new Date(Date.now() - 1000) });
    expect(await names('editor', inside!.id, 'out')).toEqual([]);
    await db
      .update(boardGrant)
      .set({ expiresAt: null })
      .where(eq(boardGrant.boardId, insideRoot!.id));
    expect(await names('editor', inside!.id, 'out')).toEqual([as.outsider.id]);
    expect(await names('viewer', inside!.id, 'out')).toBe(403);
    expect(await names('outsider', inside!.id, 'view')).toBe(404);
    await db.delete(project).where(inArray(project.id, [elsewhere!.id, inside!.id]));
    // Someone who shares no project is found only by a verified exact address.
    const [stranger] = await db
      .insert(user)
      .values({ name: 'Stranger', email: 'stranger-search@example.com' })
      .returning();
    const exact = '/api/v1/users/search?q=Stranger-Search@example.com';
    expect((await call('editor', 'GET', exact)).body.items).toEqual([]);
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, stranger!.id));
    expect(
      (await call('editor', 'GET', exact)).body.items.map((p: { id: string }) => p.id),
    ).toEqual([stranger!.id]);
    await db.delete(user).where(eq(user.id, stranger!.id));
  });

  it('signs in with personal tokens, which cannot manage the account', async () => {
    const created = await call('owner', 'POST', '/api/v1/me/tokens', { name: 'Script' });
    expect(created.status).toBe(201);
    const { token, id } = created.body;
    expect(token).toMatch(/^ink_/);
    const bearer = { bearer: token };
    expect(new Date(created.body.expiresAt).getTime() - Date.now()).toBeGreaterThan(
      89 * 86_400_000,
    );
    expect((await call(bearer, 'GET', '/api/v1/instance/members')).status).toBe(403);
    expect((await call(bearer, 'GET', '/api/v1/diagnostics')).status).toBe(403);
    expect((await call(bearer, 'GET', '/api/v1/me')).body.id).toBe(as.owner.id);
    expect((await call(bearer, 'POST', '/api/v1/me/tokens', { name: 'More' })).status).toBe(403);
    expect((await call(bearer, 'DELETE', '/api/v1/me', { password: PASSWORD })).status).toBe(403);
    const listed = await call('owner', 'GET', '/api/v1/me/tokens');
    expect(listed.body.items[0]).toMatchObject({ id, name: 'Script', client: null });
    expect(listed.body.items[0].lastUsedAt).not.toBeNull();
    expect((await call(bearer, 'DELETE', `/api/v1/me/tokens/${id}`)).status).toBe(204);
    const refused = await call(bearer, 'GET', '/api/v1/me');
    expect(refused.status).toBe(401);
    expect(refused.body.error.details).toEqual({ reason: 'token_revoked' });
  });

  it('requires a fresh cookie session to create tokens and app authorizations', async () => {
    await db
      .update(sessionTable)
      .set({ createdAt: new Date(Date.now() - 16 * 60_000) })
      .where(eq(sessionTable.userId, as.owner.id));
    try {
      expect((await call('owner', 'POST', '/api/v1/me/tokens', { name: 'Stale' })).status).toBe(
        403,
      );
      expect((await call('owner', 'POST', '/api/v1/app-authorizations', {})).status).toBe(403);
    } finally {
      await db
        .update(sessionTable)
        .set({ createdAt: new Date() })
        .where(eq(sessionTable.userId, as.owner.id));
    }
  });

  it('lists sessions without tokens and ends only your own, by id', async () => {
    const signIn = await call(null, 'POST', '/api/auth/sign-in/email', {
      email: as.owner.email,
      password: PASSWORD,
    });
    await expectSessionCookie(signIn);
    const other = { cookie: cookieOf(signIn.cookies, 'inkadra.session_token') };
    const listed = await call('owner', 'GET', '/api/v1/me/sessions');
    expect(listed.status).toBe(200);
    expect((await call(null, 'GET', '/api/v1/me/sessions')).status).toBe(401);
    const tokens = await db.select({ token: sessionTable.token }).from(sessionTable);
    for (const { token } of tokens) expect(JSON.stringify(listed.body)).not.toContain(token);
    for (const item of listed.body.items) {
      expect(Object.keys(item).sort()).toEqual([
        'createdAt',
        'current',
        'expiresAt',
        'id',
        'ipAddress',
        'updatedAt',
        'userAgent',
      ]);
      expect(item.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    }
    const mine = listed.body.items.find((s: { current: boolean }) => s.current);
    const second = listed.body.items.find((s: { current: boolean }) => !s.current);
    expect(mine && second).toBeTruthy();
    // Better Auth's endpoints that hand out or take session tokens are off.
    const raw = (method: string, path: string) =>
      fetch(`${base}${path}`, {
        method,
        headers: {
          origin: config.PUBLIC_URL,
          cookie: as.owner.cookie,
          ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
        },
        ...(method === 'POST' ? { body: JSON.stringify({ token: 'x' }) } : {}),
      });
    expect((await raw('GET', '/api/auth/list-sessions')).status).toBe(404);
    expect((await raw('POST', '/api/auth/revoke-session')).status).toBe(404);
    for (const endpoint of ['list-sessions', 'revoke-session']) {
      for (const path of [
        `/api/auth/${endpoint}?x=1`,
        `/api/auth/${endpoint}/`,
        `/api/auth//${endpoint}`,
        `/api/auth/${endpoint.replace('-', '%2D')}`,
        `/api/auth/${endpoint.toUpperCase()}`,
        `/api/auth/x/../${endpoint}`,
        `/api/auth%2F${endpoint}`,
        `/api/auth/${endpoint};x`,
      ]) {
        for (const method of ['GET', 'POST', 'HEAD', 'DELETE', 'PUT', 'OPTIONS']) {
          const response = await raw(method, path);
          expect([404, 405], `${method} ${path}`).toContain(response.status);
          await response.arrayBuffer();
        }
      }
    }

    // Someone else's session is not found, and tokens cannot end sessions.
    const theirs = (await call('editor', 'GET', '/api/v1/me/sessions')).body.items[0];
    expect((await call('owner', 'DELETE', `/api/v1/me/sessions/${theirs.id}`)).status).toBe(404);
    expect((await call('editor', 'GET', '/api/v1/me')).status).toBe(200);
    const created = await call('owner', 'POST', '/api/v1/me/tokens', { name: 'Sessions' });
    const bearer = { bearer: created.body.token };
    expect((await call(bearer, 'GET', '/api/v1/me/sessions')).status).toBe(403);
    expect((await call(bearer, 'DELETE', `/api/v1/me/sessions/${second.id}`)).status).toBe(403);

    expect((await call(other, 'GET', '/api/v1/me')).status).toBe(200);
    expect((await call('owner', 'DELETE', `/api/v1/me/sessions/${second.id}`)).status).toBe(204);
    expect((await call(other, 'GET', '/api/v1/me')).status).toBe(401);
    expect((await call('owner', 'GET', '/api/v1/me')).status).toBe(200);
    expect((await call('owner', 'DELETE', `/api/v1/me/sessions/${second.id}`)).status).toBe(404);

    const again = await call(null, 'POST', '/api/auth/sign-in/email', {
      email: as.owner.email,
      password: PASSWORD,
    });
    const fresh = { cookie: cookieOf(again.cookies, 'inkadra.session_token') };
    const self = (await call(fresh, 'GET', '/api/v1/me/sessions')).body.items.find(
      (s: { current: boolean }) => s.current,
    );
    expect((await call(fresh, 'DELETE', `/api/v1/me/sessions/${self.id}`)).status).toBe(204);
    expect((await call(fresh, 'GET', '/api/v1/me')).status).toBe(401);
    expect((await call('owner', 'POST', '/api/auth/revoke-other-sessions', {})).status).toBe(200);
    expect((await call('owner', 'GET', '/api/v1/me')).status).toBe(200);
  });

  it('tells a denied app only on its exact redirect address, with the state', async () => {
    const redirectUri = `https://${EXTENSION_ID}.chromiumapp.org/auth`;
    const deny = (body: Record<string, unknown>, who: Who | null = 'editor') =>
      call(who, 'POST', '/api/v1/app-authorizations/deny', {
        clientId: 'clipper',
        redirectUri,
        state: 'xyz',
        ...body,
      });
    expect((await deny({}, null)).status).toBe(401);
    for (const bad of [
      'https://evilevilevilevilevilevilevilevil.chromiumapp.org/auth',
      `https://${EXTENSION_ID}.chromiumapp.org/other`,
      'inkadra://auth',
      `${redirectUri}?state=leaked`,
      `${redirectUri}#fragment`,
      `${redirectUri}/../other`,
      `${redirectUri}.evil.example`,
      `https://${EXTENSION_ID}.chromiumapp.org@evil.example/auth`,
    ])
      expect((await deny({ redirectUri: bad })).status).toBe(400);
    expect((await deny({ clientId: 'mobile' })).status).toBe(400);

    const token = await call('owner', 'POST', '/api/v1/me/tokens', { name: 'Deny test' });
    expect(
      (
        await call({ bearer: token.body.token }, 'POST', '/api/v1/app-authorizations/deny', {
          clientId: 'mobile',
          redirectUri: 'inkadra://auth',
        })
      ).status,
    ).toBe(403);
    for (const origin of [
      'https://evil.example',
      'http://sibling.localhost:3000',
      'null',
      undefined,
    ]) {
      const response = await fetch(`${base}/api/v1/app-authorizations/deny`, {
        method: 'POST',
        headers: {
          cookie: as.editor.cookie,
          'content-type': 'application/json',
          ...(origin === undefined ? {} : { origin }),
        },
        body: JSON.stringify({ clientId: 'clipper', redirectUri, state: 'private-state' }),
      });
      expect(response.status).toBe(403);
      expect(response.headers.get('location')).toBeNull();
      expect(await response.text()).not.toContain('private-state');
    }

    const before = await db.select().from(verification);
    const denied = await deny({});
    expect(await db.select().from(verification)).toEqual(before);
    expect(denied.status).toBe(200);
    const target = new URL(denied.body.redirectTo);
    expect(target.origin + target.pathname).toBe(redirectUri);
    // RFC 9207 (decision 0143): the issuer, the address the browser authorized on.
    expect(Object.fromEntries(target.searchParams)).toEqual({
      error: 'access_denied',
      state: 'xyz',
      iss: new URL(config.PUBLIC_URL).origin,
    });
    const mobile = new URL(
      (await deny({ clientId: 'mobile', redirectUri: 'inkadra://auth', state: undefined })).body
        .redirectTo,
    );
    expect(mobile.searchParams.get('error')).toBe('access_denied');
    expect(mobile.searchParams.has('code')).toBe(false);
  });

  it('gives the official apps a token with a PKCE code', async () => {
    const verifier = randomBytes(32).toString('base64url');
    const redirectUri = `https://${EXTENSION_ID}.chromiumapp.org/auth`;
    const authorize = (body: Record<string, unknown>) =>
      call('editor', 'POST', '/api/v1/app-authorizations', {
        clientId: 'clipper',
        redirectUri,
        codeChallenge: pkceChallenge(verifier),
        codeChallengeMethod: 'S256',
        state: 'xyz',
        deviceName: 'Chrome su MacBook',
        ...body,
      });
    expect(
      (
        await authorize({
          redirectUri: 'https://evilevilevilevilevilevilevilevil.chromiumapp.org/auth',
        })
      ).status,
    ).toBe(400);

    const exchange = (code: string, codeVerifier = verifier) =>
      call(null, 'POST', '/api/v1/app-authorizations/token', {
        clientId: 'clipper',
        code,
        codeVerifier,
        redirectUri,
      });
    const first = new URL((await authorize({})).body.redirectTo);
    expect(first.origin + first.pathname).toBe(redirectUri);
    expect(first.searchParams.get('state')).toBe('xyz');
    expect(first.searchParams.get('iss')).toBe(new URL(config.PUBLIC_URL).origin);
    expect((await exchange(first.searchParams.get('code') ?? '', 'x'.repeat(43))).status).toBe(400);

    const second = new URL((await authorize({})).body.redirectTo);
    const code = second.searchParams.get('code') ?? '';
    const issued = await exchange(code);
    expect(issued.status).toBe(200);
    expect(issued.body.user.id).toBe(as.editor.id);
    expect((await exchange(code)).status).toBe(400);
    // A Clipper token only clips (decision 0137): its own routes work, the rest is refused.
    const clipBoards = await call({ bearer: issued.body.token }, 'GET', '/api/v1/me/clip-boards');
    expect(clipBoards.status).toBe(200);
    expect((await call({ bearer: issued.body.token }, 'GET', '/api/v1/me')).status).toBe(403);
    const tokens = await call('editor', 'GET', '/api/v1/me/tokens');
    expect(tokens.body.items).toEqual([
      expect.objectContaining({ name: 'Chrome su MacBook', client: 'clipper' }),
    ]);
  });

  it('names as issuer the address the browser authorized on (RFC 9207)', async () => {
    const redirectUri = `https://${EXTENSION_ID}.chromiumapp.org/auth`;
    const own = new URL(base).origin;
    // Another address of the same server (a LAN or Tailscale one, decision 0035): its own origin.
    for (const path of ['/api/v1/app-authorizations', '/api/v1/app-authorizations/deny']) {
      const response = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { cookie: as.editor.cookie, origin: own, 'content-type': 'application/json' },
        body: JSON.stringify({
          clientId: 'clipper',
          redirectUri,
          codeChallenge: pkceChallenge(randomBytes(32).toString('base64url')),
          codeChallengeMethod: 'S256',
        }),
      });
      expect(response.status).toBe(200);
      const target = new URL(((await response.json()) as { redirectTo: string }).redirectTo);
      expect(target.searchParams.get('iss')).toBe(own);
      expect(target.searchParams.has('state')).toBe(false);
    }
  });

  it('counts only failed passwords and leaves another source able to sign in', async () => {
    const attempt = (ip: string, password: string) =>
      auth.handler(
        new Request(`${config.PUBLIC_URL}/api/auth/sign-in/email`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-inkadra-client-ip': ip },
          body: JSON.stringify({ email: as.editor.email, password }),
        }),
      );
    for (let i = 0; i < 10; i++)
      expect((await attempt('192.0.2.121', 'wrong-password')).status).toBe(401);
    expect((await attempt('192.0.2.121', PASSWORD)).status).toBe(429);
    expect((await attempt('192.0.2.122', PASSWORD)).status).toBe(429);
    expect((await attempt('192.0.3.122', PASSWORD)).status).toBe(200);
  });

  it('emails sign-in links only to people who may sign in', async () => {
    mailer.sent.length = 0;
    const ask = (email: string) => call(null, 'POST', '/api/auth/sign-in/magic-link', { email });
    expect((await ask(as.editor.email)).status).toBe(200);
    expect((await ask('stranger@example.com')).status).toBe(200);
    await vi.waitFor(() => expect(mailer.sent.length).toBeGreaterThan(0));
    expect(mailer.sent.map((m) => m.to)).toEqual([as.editor.email]);
    expect(mailer.sent[0]?.text).toContain('/api/auth/magic-link/verify');
    await vi.waitFor(() => expect(mailer.sent.length).toBeGreaterThan(0));
    const link = new URL(mailer.sent[0]?.text.match(/https?:\/\/\S+/)?.[0] ?? '');
    // Removing callbackURL selects Better Auth's page-readable JSON response.
    link.searchParams.delete('callbackURL');
    await expectSessionCookie(await call(null, 'GET', `${link.pathname}${link.search}`));
  });

  it('revokes the tokens of an unverified account when a magic link proves its address', async () => {
    const [unproven] = await db
      .insert(user)
      .values({ name: 'Unproven', email: 'unproven@example.com' })
      .returning();
    const id = unproven!.id;
    await issueToken(db, id, { name: 'Script' });
    const { token } = await issueToken(db, id, { name: 'Phone', client: 'mobile' });
    const signIn = async () => {
      mailer.sent.length = 0;
      const ask = await call(
        null,
        'POST',
        '/api/auth/sign-in/magic-link',
        { email: 'unproven@example.com' },
        '192.0.2.201',
      );
      expect(ask.status).toBe(200);
      await vi.waitFor(() => expect(mailer.sent.length).toBeGreaterThan(0));
      const link = new URL(mailer.sent[0]?.text.match(/https?:\/\/\S+/)?.[0] ?? '');
      link.searchParams.delete('callbackURL');
      expect((await call(null, 'GET', `${link.pathname}${link.search}`)).status).toBe(200);
    };
    await signIn();
    expect(await db.select().from(personalToken).where(eq(personalToken.userId, id))).toEqual([]);
    const refused = await call({ bearer: token }, 'GET', '/api/v1/me');
    expect(refused.status).toBe(401);
    expect(refused.body.error.details).toEqual({ reason: 'token_revoked' });
    // Once verified, signing in with a magic link leaves tokens alone.
    const later = await issueToken(db, id, { name: 'Later' });
    await signIn();
    expect((await call({ bearer: later.token }, 'GET', '/api/v1/me')).body.id).toBe(id);
    await db.delete(user).where(eq(user.id, id));
  });

  it('shares the recipient email budget across magic links and password resets', async () => {
    const email = as.outsider.email;
    mailer.sent.length = 0;
    for (let i = 0; i < 4; i++) {
      expect((await call(null, 'POST', '/api/auth/sign-in/magic-link', { email })).status).toBe(
        200,
      );
      await vi.waitFor(() => expect(mailer.sent.length).toBe(Math.min(i + 1, 3)));
    }
    expect((await call(null, 'POST', '/api/auth/request-password-reset', { email })).status).toBe(
      200,
    );
    expect(mailer.sent).toHaveLength(3);
  });

  it('asks for a code after enabling two-factor authentication', async () => {
    // Test 2FA for an established account. On first email proof Better Auth deliberately
    // revokes unproven credentials, so a magic link would otherwise remove this password.
    await (await auth.$context).internalAdapter.updateUser(as.viewer.id, { emailVerified: true });
    const enabled = await call('viewer', 'POST', '/api/auth/two-factor/enable', {
      password: PASSWORD,
    });
    expect(enabled.status).toBe(200);
    const secret = new URL(enabled.body.totpURI).searchParams.get('secret') ?? '';
    expect(enabled.body.backupCodes.length).toBeGreaterThan(0);
    const verified = await call(
      { cookie: [as.viewer.cookie, ...enabled.cookies.map((c) => c.split(';')[0])].join('; ') },
      'POST',
      '/api/auth/two-factor/verify-totp',
      { code: totp(secret) },
    );
    expect(verified.status).toBe(200);
    await expectSessionCookie(verified);
    // Turning it on replaces the session.
    as.viewer.cookie = cookieOf(verified.cookies, 'inkadra.session_token');
    expect((await call('viewer', 'GET', '/api/v1/me')).body.twoFactorEnabled).toBe(true);

    mailer.sent.length = 0;
    const magic = await call(null, 'POST', '/api/auth/sign-in/magic-link', {
      email: as.viewer.email,
    });
    expect(magic.status).toBe(200);
    await vi.waitFor(() => expect(mailer.sent.length).toBeGreaterThan(0));
    const link = new URL(mailer.sent[0]?.text.match(/https?:\/\/\S+/)?.[0] ?? '');
    const response = await fetch(`${base}${link.pathname}${link.search}`, { redirect: 'manual' });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/login?twoFactor=true&next=%2F');
    const challenge = response.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    expect((await call({ cookie: challenge }, 'GET', '/api/v1/me')).status).toBe(401);
    const completed = await call(
      { cookie: challenge },
      'POST',
      '/api/auth/two-factor/verify-totp',
      { code: totp(secret) },
    );
    await expectSessionCookie(completed);
    // HTTP instances cannot use the Secure device cookie.
    expect(cookieOf(completed.cookies, '__Host-inkadra.known-device')).toBe('');

    const signIn = await call(null, 'POST', '/api/auth/sign-in/email', {
      email: as.viewer.email,
      password: PASSWORD,
    });
    expect(signIn.status).toBe(200);
    expect(signIn.body.twoFactorRedirect).toBe(true);
    expect(cookieOf(signIn.cookies, '__Host-inkadra.known-device')).toBe('');
    await expectPrivateSession(signIn);
    expect(cookieOf(signIn.cookies, 'inkadra.session_token').split('=')[1] ?? '').toBe('');
    const second = await call(
      { cookie: signIn.cookies.map((c) => c.split(';')[0]).join('; ') },
      'POST',
      '/api/auth/two-factor/verify-totp',
      { code: totp(secret) },
    );
    expect(second.status).toBe(200);
    await expectSessionCookie(second);
    const again = await call(null, 'POST', '/api/auth/sign-in/email', {
      email: as.viewer.email,
      password: PASSWORD,
    });
    await expectSessionCookie(
      await call(
        { cookie: again.cookies.map((c) => c.split(';')[0]).join('; ') },
        'POST',
        '/api/auth/two-factor/verify-backup-code',
        { code: enabled.body.backupCodes[0] },
      ),
    );
    mailer.sent.length = 0;
    const disabled = await call('viewer', 'POST', '/api/auth/two-factor/disable', {
      password: PASSWORD,
    });
    expect(disabled.status).toBe(200);
    expect(
      mailer.sent.some((m) => m.subject.startsWith('Two-step verification turned off on ')),
    ).toBe(true);
    as.viewer.cookie = cookieOf(disabled.cookies, 'inkadra.session_token');
  });

  it('closes the other sessions on a password change but keeps the one that made it', async () => {
    const issued = await call('guest', 'POST', '/api/v1/me/tokens', {
      name: 'Before password change',
    });
    expect(issued.status).toBe(201);
    const elsewhere = await call(null, 'POST', '/api/auth/sign-in/email', {
      email: as.guest.email,
      password: PASSWORD,
    });
    const elsewhereCookie = cookieOf(elsewhere.cookies, 'inkadra.session_token');
    expect((await call({ cookie: elsewhereCookie }, 'GET', '/api/v1/me')).status).toBe(200);
    const changed = await call('guest', 'POST', '/api/auth/change-password', {
      currentPassword: PASSWORD,
      newPassword: `${PASSWORD}-changed`,
      revokeOtherSessions: true,
    });
    await expectPrivateSession(changed);
    expect((await call({ bearer: issued.body.token }, 'GET', '/api/v1/me')).status).toBe(401);
    expect((await call({ cookie: elsewhereCookie }, 'GET', '/api/v1/me')).status).toBe(401);
    expect(
      mailer.sent.some(
        (m) => m.to === as.guest.email && m.subject.startsWith('Password changed on '),
      ),
    ).toBe(true);
    // The session that changed it stays: the board open in that tab keeps its collaboration.
    expect((await call('guest', 'GET', '/api/v1/me')).status).toBe(200);
    const changedCookie = as.guest.cookie;
    const token = await call({ cookie: changedCookie }, 'POST', '/api/v1/me/tokens', {
      name: 'Before reset',
    });
    expect(token.status).toBe(201);
    await db
      .update(personalToken)
      .set({ client: 'mobile' })
      .where(eq(personalToken.id, token.body.id));
    mailer.sent.length = 0;
    expect(
      (
        await call(null, 'POST', '/api/auth/request-password-reset', {
          email: as.guest.email,
          redirectTo: '/login',
        })
      ).status,
    ).toBe(200);
    // Reset delivery, including its budget check, is detached from the response.
    await vi.waitFor(() => expect(mailer.sent.length).toBeGreaterThan(0));
    const resetUrl = new URL(mailer.sent[0]?.text.match(/https?:\/\/\S+/)?.[0] ?? '');
    const reset = await call(null, 'POST', '/api/auth/reset-password', {
      token: resetUrl.pathname.split('/').pop(),
      newPassword: `${PASSWORD}-reset`,
    });
    expect(reset.status).toBe(200);
    expect((await call({ cookie: changedCookie }, 'GET', '/api/v1/me')).status).toBe(401);
    expect((await call({ bearer: token.body.token }, 'GET', '/api/v1/me')).status).toBe(401);
    expect(mailer.sent.some((m) => m.subject.startsWith('Password changed on '))).toBe(true);
  });

  it('deletes an account, but not while it is the only owner of a shared project', async () => {
    const blocked = await call(
      'owner',
      'DELETE',
      '/api/v1/me',
      { password: PASSWORD },
      '198.51.100.1',
    );
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.details.soleOwnerOf).toEqual([
      { id: projectId, name: 'Ultima corsa' },
    ]);

    const solo = await call('newbie', 'POST', '/api/v1/projects', { name: 'Solo' });
    // A project shared only through a board counts as shared.
    const lent = await call('newbie', 'POST', '/api/v1/projects', { name: 'Prestito' });
    const lentBoard = await call('newbie', 'POST', `/api/v1/projects/${lent.body.id}/boards`, {
      parentBoardId: lent.body.rootBoardId,
      title: 'Sopralluoghi',
    });
    const grant = `/api/v1/boards/${lentBoard.body.id}/grants/${as.outsider.id}`;
    expect((await call('newbie', 'PUT', grant, { role: 'viewer' })).status).toBe(200);
    const withGuest = await call('newbie', 'DELETE', '/api/v1/me', { password: PASSWORD });
    expect(withGuest.status).toBe(409);
    expect(withGuest.body.error.details.soleOwnerOf).toEqual([
      { id: lent.body.id, name: 'Prestito' },
    ]);
    expect((await call('newbie', 'DELETE', grant)).status).toBe(204);

    // Password confirmation takes the same burst budget as a password change.
    const guess = () =>
      call('newbie', 'DELETE', '/api/v1/me', { password: 'wrong-password-123' }, '203.0.113.9');
    for (let i = 0; i < 3; i++) expect((await guess()).status).toBe(403);
    const limited = await guess();
    expect(limited.status).toBe(429);
    expect(
      Number(limited.readableHeaders.find(([name]) => name === 'retry-after')?.[1]),
    ).toBeGreaterThan(0);
    expect((await call('newbie', 'DELETE', '/api/v1/me', {})).status).toBe(400);

    // A file of theirs still being processed elsewhere (#879): the save locks its row, then
    // the update and its copies lock their storage total. The deletion waits for the row
    // before it takes the total, so neither ends in a deadlock.
    const file = (inProject: string) => ({
      projectId: inProject,
      kind: 'video' as const,
      mime: 'video/mp4',
      filename: 'a.mp4',
      size: 100,
      storageKey: `originals/${randomBytes(8).toString('hex')}`,
      createdBy: as.newbie.id,
    });
    // The solo project holds files: the original and its copies go with the account (#846).
    const [mine] = await db.insert(asset).values(file(solo.body.id)).returning();
    const mineId = mine?.id as string;
    const rung = `variants/${mineId}/r0123-480.mp4`;
    const stored = [mine?.storageKey as string, `variants/${mineId}/256.webp`, rung];
    for (const key of stored) await deps.storage.write(key, Buffer.from('x'), 'video/mp4');
    await db.insert(assetVariant).values({
      assetId: mineId,
      size: '256',
      width: 1,
      height: 1,
      storageKey: `variants/${mineId}/256.webp`,
      bytes: 1,
    });
    await db
      .insert(assetRendition)
      .values({ assetId: mineId, name: '480', status: 'ready', recipe: 'x', storageKey: rung });
    const [processing] = await db.insert(asset).values(file(projectId)).returning();
    const id = processing?.id as string;
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = () => {};
    const holding = new Promise<void>((resolve) => {
      held = resolve;
    });
    const save = db.transaction(async (tx) => {
      await tx.select({ id: asset.id }).from(asset).where(eq(asset.id, id)).for('update');
      held();
      await released;
      await tx.update(asset).set({ status: 'ready' }).where(eq(asset.id, id));
      await tx.insert(assetVariant).values({
        assetId: id,
        size: '256',
        width: 1,
        height: 1,
        storageKey: `variants/${id}`,
        bytes: 10,
      });
    });
    await holding;
    const deletion = call('newbie', 'DELETE', '/api/v1/me', { password: PASSWORD });
    await vi.waitFor(
      async () => {
        const [waiting] = await db.execute<{ n: number }>(
          sql`select count(*)::int as n from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'`,
        );
        expect(waiting?.n).toBeGreaterThan(0);
      },
      { timeout: 10_000 },
    );
    release();
    await save;
    expect((await deletion).status).toBe(204);
    const [kept] = await db.select().from(asset).where(eq(asset.id, id));
    expect(kept?.createdBy).toBeNull();
    expect(await db.select().from(project).where(eq(project.id, solo.body.id))).toEqual([]);
    await deps.jobs.idle();
    for (const key of stored) expect(await deps.storage.size(key)).toBeNull();
    expect((await call('newbie', 'GET', '/api/v1/me')).status).toBe(401);
    // The shared project stays, without the person.
    const members = await call('owner', 'GET', `/api/v1/projects/${projectId}/members`);
    expect(members.body.items.map((m: { user: { id: string } }) => m.user.id)).not.toContain(
      as.newbie.id,
    );
  });

  it('removes board grants (including trashed boards), revokes invitations and suspends share links when a member is removed or leaves', async () => {
    const made = await call('owner', 'POST', '/api/v1/projects', { name: 'Leaving Project' });
    expect(made.status).toBe(201);
    const pId = made.body.id as string;
    const pRoot = made.body.rootBoardId as string;
    const subA = (
      await call('owner', 'POST', `/api/v1/projects/${pId}/boards`, {
        parentBoardId: pRoot,
        title: 'Live Sub',
      })
    ).body.id as string;
    const subTrashed = (
      await call('owner', 'POST', `/api/v1/projects/${pId}/boards`, {
        parentBoardId: pRoot,
        title: 'Trashed Sub',
      })
    ).body.id as string;

    // A second project where viewer also holds a board grant: must remain untouched.
    const otherProj = await call('owner', 'POST', '/api/v1/projects', { name: 'Other Project' });
    const otherSub = (
      await call('owner', 'POST', `/api/v1/projects/${otherProj.body.id}/boards`, {
        parentBoardId: otherProj.body.rootBoardId,
        title: 'Other Sub',
      })
    ).body.id as string;
    expect(
      (
        await call('owner', 'PUT', `/api/v1/boards/${otherSub}/grants/${as.viewer.id}`, {
          role: 'editor',
        })
      ).status,
    ).toBe(200);

    // Add viewer as member + board grants on both subA and subTrashed, plus a board-only guest on subA.
    expect(
      (
        await call('owner', 'PUT', `/api/v1/projects/${pId}/members/${as.viewer.id}`, {
          role: 'viewer',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call('owner', 'PUT', `/api/v1/boards/${subA}/grants/${as.viewer.id}`, {
          role: 'editor',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call('owner', 'PUT', `/api/v1/boards/${subTrashed}/grants/${as.viewer.id}`, {
          role: 'editor',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call('owner', 'PUT', `/api/v1/boards/${subA}/grants/${as.outsider.id}`, {
          role: 'viewer',
        })
      ).status,
    ).toBe(200);

    // Viewer creates a share link and a pending board invitation via their editor board grant on subA.
    const shareRes = await call('viewer', 'POST', `/api/v1/boards/${subA}/share-links`, {
      role: 'guest_view',
    });
    expect(shareRes.status).toBe(201);
    const shareToken = (shareRes.body.url as string).split('/s/')[1] as string;
    expect((await call(null, 'GET', `/api/v1/guest/by-token/${shareToken}`)).status).toBe(200);

    const invRes = await call('viewer', 'POST', '/api/v1/invitations', {
      kind: 'link',
      boardId: subA,
      role: 'viewer',
    });
    expect(invRes.status).toBe(201);
    const invId = invRes.body.invitation.id as string;
    const invToken = (invRes.body.invitation.url as string).split('/join/')[1] as string;
    expect(
      (
        await call(
          null,
          'GET',
          `/api/v1/invitations/by-token/${invToken}`,
          undefined,
          '198.51.100.77',
        )
      ).body.status,
    ).toBe('valid');

    // Move subTrashed to the trash while viewer still holds a grant on it.
    expect((await call('owner', 'DELETE', `/api/v1/boards/${subTrashed}`)).status).toBe(204);

    // 1. Owner removes viewer: loses membership and both board grants (live + trashed).
    expect(
      (await call('owner', 'DELETE', `/api/v1/projects/${pId}/members/${as.viewer.id}`)).status,
    ).toBe(204);
    expect((await call('viewer', 'GET', `/api/v1/boards/${subA}`)).status).toBe(404);
    const remainingAfterRemove = await db
      .select()
      .from(boardGrant)
      .where(eq(boardGrant.userId, as.viewer.id));
    expect(remainingAfterRemove.map((g) => g.boardId)).not.toContain(subA);
    expect(remainingAfterRemove.map((g) => g.boardId)).not.toContain(subTrashed);
    expect(remainingAfterRemove.map((g) => g.boardId)).toContain(otherSub);

    // Share link created by viewer is suspended; pending board invitation is revoked.
    expect((await call(null, 'GET', `/api/v1/guest/by-token/${shareToken}`)).status).toBe(403);
    const [revokedInv] = await db
      .select()
      .from(invitationTable)
      .where(eq(invitationTable.id, invId));
    expect(revokedInv?.revokedAt).not.toBeNull();
    expect(
      (
        await call(
          null,
          'GET',
          `/api/v1/invitations/by-token/${invToken}`,
          undefined,
          '198.51.100.77',
        )
      ).body.status,
    ).toBe('revoked');

    // Single audit event for the removal recording how many board grants went with it.
    const removedAudit = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.projectId, pId),
          eq(auditEvent.action, 'project.member_removed'),
          eq(auditEvent.targetId, as.viewer.id),
        ),
      );
    expect(removedAudit).toHaveLength(1);
    expect(removedAudit[0]?.details).toEqual({
      role: 'viewer',
      left: false,
      boardGrants: 2,
    });
    const grantAudit = await db
      .select()
      .from(auditEvent)
      .where(and(eq(auditEvent.projectId, pId), eq(auditEvent.action, 'board.grant_removed')));
    expect(grantAudit).toHaveLength(0);

    // 2. Member leaving alone also loses live and trashed board grants, share link and invitation.
    expect(
      (
        await call('owner', 'PUT', `/api/v1/projects/${pId}/members/${as.viewer.id}`, {
          role: 'viewer',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call('owner', 'PUT', `/api/v1/boards/${subA}/grants/${as.viewer.id}`, {
          role: 'editor',
        })
      ).status,
    ).toBe(200);
    await db.insert(boardGrant).values({
      boardId: subTrashed,
      userId: as.viewer.id,
      role: 'viewer',
      grantedBy: as.owner.id,
    });
    const leaveShareRes = await call('viewer', 'POST', `/api/v1/boards/${subA}/share-links`, {
      role: 'guest_view',
    });
    expect(leaveShareRes.status).toBe(201);
    const leaveShareToken = (leaveShareRes.body.url as string).split('/s/')[1] as string;
    const leaveInvRes = await call('viewer', 'POST', '/api/v1/invitations', {
      kind: 'link',
      boardId: subA,
      role: 'viewer',
    });
    expect(leaveInvRes.status).toBe(201);
    const leaveInvId = leaveInvRes.body.invitation.id as string;

    expect(
      (await call('viewer', 'DELETE', `/api/v1/projects/${pId}/members/${as.viewer.id}`)).status,
    ).toBe(204);
    expect((await call('viewer', 'GET', `/api/v1/boards/${subA}`)).status).toBe(404);
    const remainingAfterLeave = await db
      .select()
      .from(boardGrant)
      .where(eq(boardGrant.userId, as.viewer.id));
    expect(remainingAfterLeave.map((g) => g.boardId)).not.toContain(subA);
    expect(remainingAfterLeave.map((g) => g.boardId)).not.toContain(subTrashed);
    expect(remainingAfterLeave.map((g) => g.boardId)).toContain(otherSub);
    expect((await call(null, 'GET', `/api/v1/guest/by-token/${leaveShareToken}`)).status).toBe(403);
    const [revokedLeaveInv] = await db
      .select()
      .from(invitationTable)
      .where(eq(invitationTable.id, leaveInvId));
    expect(revokedLeaveInv?.revokedAt).not.toBeNull();
    const leftAudit = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.projectId, pId),
          eq(auditEvent.action, 'project.member_removed'),
          eq(auditEvent.targetId, as.viewer.id),
        ),
      );
    expect(leftAudit).toHaveLength(2);
    expect(leftAudit.map((e) => e.details)).toContainEqual({
      role: 'viewer',
      left: true,
      boardGrants: 2,
    });

    // 3. Board-only guest (no project membership) is untouched.
    expect(
      (await call('owner', 'DELETE', `/api/v1/projects/${pId}/members/${as.outsider.id}`)).status,
    ).toBe(404);
    expect((await call('outsider', 'GET', `/api/v1/boards/${subA}`)).status).toBe(200);

    // 4. Last owner still cannot leave, and keeps any custom board grant.
    expect(
      (
        await call('owner', 'PUT', `/api/v1/boards/${subA}/grants/${as.owner.id}`, {
          role: 'owner',
        })
      ).status,
    ).toBe(200);
    expect(
      (await call('owner', 'DELETE', `/api/v1/projects/${pId}/members/${as.owner.id}`)).status,
    ).toBe(409);
    expect(
      await db
        .select()
        .from(boardGrant)
        .where(and(eq(boardGrant.boardId, subA), eq(boardGrant.userId, as.owner.id))),
    ).toHaveLength(1);
  });

  it('revokes pending email invitations addressed to a removed member in that project only', async () => {
    // Ensure outsider's email is unverified so POST /invitations creates a pending email row.
    await (await auth.$context).internalAdapter.updateUser(as.outsider.id, {
      emailVerified: false,
    });
    const projA = await call('owner', 'POST', '/api/v1/projects', { name: 'Email Revoke A' });
    expect(projA.status).toBe(201);
    const pA = projA.body.id as string;
    const subA = (
      await call('owner', 'POST', `/api/v1/projects/${pA}/boards`, {
        parentBoardId: projA.body.rootBoardId,
        title: 'Board A',
      })
    ).body.id as string;

    const projB = await call('owner', 'POST', '/api/v1/projects', { name: 'Email Revoke B' });
    expect(projB.status).toBe(201);
    const pB = projB.body.id as string;

    // 1. Board email invitation to outsider with mixed case, plus a project email invitation to
    //    outsider in projA, an invitation to outsider in projB, and one to another address in projA.
    const mixedEmail = as.outsider.email.toUpperCase();
    const boardInv = await call('owner', 'POST', '/api/v1/invitations', {
      kind: 'email',
      email: mixedEmail,
      boardId: subA,
      role: 'editor',
    });
    expect(boardInv.status).toBe(201);
    const boardInvId = boardInv.body.invitation.id as string;
    const boardInvToken = mailer.sent.at(-1)?.text.match(/\/join\/([^\s]+)/)?.[1] as string;
    expect(boardInvToken).toBeTruthy();

    const projInv = await call('owner', 'POST', '/api/v1/invitations', {
      kind: 'email',
      email: mixedEmail,
      projectId: pA,
      role: 'viewer',
    });
    expect(projInv.status).toBe(201);
    const projInvId = projInv.body.invitation.id as string;

    const otherProjInv = await call('owner', 'POST', '/api/v1/invitations', {
      kind: 'email',
      email: mixedEmail,
      projectId: pB,
      role: 'viewer',
    });
    expect(otherProjInv.status).toBe(201);
    const otherProjInvId = otherProjInv.body.invitation.id as string;

    const otherAddrInv = await call('owner', 'POST', '/api/v1/invitations', {
      kind: 'email',
      email: 'someone-else@example.com',
      boardId: subA,
      role: 'viewer',
    });
    expect(otherAddrInv.status).toBe(201);
    const otherAddrInvId = otherAddrInv.body.invitation.id as string;

    // 2. Outsider becomes a member of projA another way, then is removed.
    expect(
      (
        await call('owner', 'PUT', `/api/v1/projects/${pA}/members/${as.outsider.id}`, {
          role: 'viewer',
        })
      ).status,
    ).toBe(200);
    expect(
      (await call('owner', 'DELETE', `/api/v1/projects/${pA}/members/${as.outsider.id}`)).status,
    ).toBe(204);

    // Both invitations in projA addressed to outsider are revoked and no longer open anything.
    const [bRow] = await db
      .select()
      .from(invitationTable)
      .where(eq(invitationTable.id, boardInvId));
    const [pRow] = await db.select().from(invitationTable).where(eq(invitationTable.id, projInvId));
    expect(bRow?.revokedAt).not.toBeNull();
    expect(pRow?.revokedAt).not.toBeNull();
    expect(
      (
        await call(
          null,
          'GET',
          `/api/v1/invitations/by-token/${boardInvToken}`,
          undefined,
          '198.51.100.78',
        )
      ).body.status,
    ).toBe('revoked');
    expect(
      (await call('outsider', 'POST', `/api/v1/invitations/by-token/${boardInvToken}/accept`))
        .status,
    ).toBe(404);
    expect((await call('outsider', 'GET', `/api/v1/boards/${subA}`)).status).toBe(404);

    // Invitations of other projects and to other addresses stay valid.
    const [otherPRow] = await db
      .select()
      .from(invitationTable)
      .where(eq(invitationTable.id, otherProjInvId));
    const [otherARow] = await db
      .select()
      .from(invitationTable)
      .where(eq(invitationTable.id, otherAddrInvId));
    expect(otherPRow?.revokedAt).toBeNull();
    expect(otherARow?.revokedAt).toBeNull();

    // 3. Concurrent acceptInvitation and member removal serialize on the account lock.
    await (await auth.$context).internalAdapter.updateUser(as.outsider.id, {
      emailVerified: false,
    });
    const raceInv = await call('owner', 'POST', '/api/v1/invitations', {
      kind: 'email',
      email: as.outsider.email,
      boardId: subA,
      role: 'editor',
    });
    expect(raceInv.status).toBe(201);
    const raceToken = mailer.sent.at(-1)?.text.match(/\/join\/([^\s]+)/)?.[1] as string;
    expect(
      (
        await call('owner', 'PUT', `/api/v1/projects/${pA}/members/${as.outsider.id}`, {
          role: 'viewer',
        })
      ).status,
    ).toBe(200);
    const [removedRes, acceptedRes] = await Promise.all([
      call('owner', 'DELETE', `/api/v1/projects/${pA}/members/${as.outsider.id}`),
      call('outsider', 'POST', `/api/v1/invitations/by-token/${raceToken}/accept`),
    ]);
    expect(removedRes.status).toBe(204);
    // Either removal ran first (accept -> 404) or accept ran first (200) and removal cleared it.
    expect([200, 404]).toContain(acceptedRes.status);
    expect((await call('outsider', 'GET', `/api/v1/boards/${subA}`)).status).toBe(404);
  });

  it('refuses an editor resending or revoking an invitation for a higher role', async () => {
    const link = await call('owner', 'POST', '/api/v1/invitations', { kind: 'link' });
    expect(link.status).toBe(201);
    const linkToken = link.body.invitation.url.split('/join/')[1];
    const claimed = await call(
      null,
      'POST',
      `/api/v1/invitations/by-token/${linkToken}/claim`,
      undefined,
      '198.51.100.79',
    );
    expect(claimed.status).toBe(204);
    const edSigned = await call(
      { cookie: cookieOf(claimed.cookies, 'inkadra.invitation') },
      'POST',
      '/api/auth/sign-up/email',
      { email: `role-guard-${Date.now()}@example.com`, password: PASSWORD, name: 'Role Guard' },
      '198.51.100.79',
    );
    expect(edSigned.status).toBe(200);
    const edId = edSigned.body.user.id as string;
    const ed = { cookie: cookieOf(edSigned.cookies, 'inkadra.session_token') };

    const proj = await call('owner', 'POST', '/api/v1/projects', { name: 'Role guard' });
    expect(proj.status).toBe(201);
    const pId = proj.body.id as string;
    expect(
      (
        await call('owner', 'PUT', `/api/v1/projects/${pId}/members/${edId}`, {
          role: 'editor',
        })
      ).status,
    ).toBe(200);
    // An owner creates an owner email invitation.
    const sent = await call('owner', 'POST', '/api/v1/invitations', {
      kind: 'email',
      email: 'future-owner@example.com',
      projectId: pId,
      role: 'owner',
    });
    expect(sent.status).toBe(201);
    const invId = sent.body.invitation.id as string;
    // Editor cannot revoke an active owner invitation.
    expect((await call(ed, 'DELETE', `/api/v1/invitations/${invId}`)).status).toBe(403);
    const [stillActive] = await db
      .select()
      .from(invitationTable)
      .where(eq(invitationTable.id, invId));
    expect(stillActive?.revokedAt).toBeNull();
    // Expire the invitation and backdate lastSentAt so cooldown does not mask the role check.
    const past = new Date(Date.now() - 86_400_000);
    await db
      .update(invitationTable)
      .set({ expiresAt: past, lastSentAt: past })
      .where(eq(invitationTable.id, invId));
    const [before] = await db.select().from(invitationTable).where(eq(invitationTable.id, invId));
    const mailsBefore = mailer.sent.length;
    // Editor cannot resend/renew an expired owner invitation.
    expect((await call(ed, 'POST', `/api/v1/invitations/${invId}/resend`)).status).toBe(403);
    expect(mailer.sent.length).toBe(mailsBefore);
    const [after] = await db.select().from(invitationTable).where(eq(invitationTable.id, invId));
    expect(after?.tokenHash).toBe(before?.tokenHash);
    expect(after?.expiresAt.getTime()).toBe(before?.expiresAt.getTime());

    // Even the original inviter cannot manage an owner invitation after being demoted to editor.
    expect(
      (
        await call('owner', 'PUT', `/api/v1/projects/${pId}/members/${edId}`, {
          role: 'owner',
        })
      ).status,
    ).toBe(200);
    const ownSent = await call(ed, 'POST', '/api/v1/invitations', {
      kind: 'email',
      email: 'demoted-owner-inv@example.com',
      projectId: pId,
      role: 'owner',
    });
    expect(ownSent.status).toBe(201);
    const ownInvId = ownSent.body.invitation.id as string;
    await db
      .update(invitationTable)
      .set({ expiresAt: past, lastSentAt: past })
      .where(eq(invitationTable.id, ownInvId));
    expect(
      (
        await call('owner', 'PUT', `/api/v1/projects/${pId}/members/${edId}`, {
          role: 'editor',
        })
      ).status,
    ).toBe(200);
    expect((await call(ed, 'POST', `/api/v1/invitations/${ownInvId}/resend`)).status).toBe(403);
    expect((await call(ed, 'DELETE', `/api/v1/invitations/${ownInvId}`)).status).toBe(403);

    // Owner still can revoke both.
    expect((await call('owner', 'DELETE', `/api/v1/invitations/${invId}`)).status).toBe(204);
    expect((await call('owner', 'DELETE', `/api/v1/invitations/${ownInvId}`)).status).toBe(204);
    await call('owner', 'DELETE', `/api/v1/projects/${pId}`);
  });

  it('triggers immediate collab access recheck on session/token/account revocations, password changes, and board moves', async () => {
    const link = await call('owner', 'POST', '/api/v1/invitations', { kind: 'link' });
    expect(link.status).toBe(201);
    const linkToken = link.body.invitation.url.split('/join/')[1];
    const claimed = await call(
      null,
      'POST',
      `/api/v1/invitations/by-token/${linkToken}/claim`,
      undefined,
      '198.51.100.81',
    );
    expect(claimed.status).toBe(204);
    const email = `recheck-${Date.now()}@example.com`;
    const signed = await call(
      { cookie: cookieOf(claimed.cookies, 'inkadra.invitation') },
      'POST',
      '/api/auth/sign-up/email',
      { email, password: PASSWORD, name: 'Recheck' },
      '198.51.100.81',
    );
    expect(signed.status).toBe(200);
    const userId = signed.body.user.id as string;
    const cookie1 = cookieOf(signed.cookies, 'inkadra.session_token');
    const second = await call(
      null,
      'POST',
      '/api/auth/sign-in/email',
      { email, password: PASSWORD },
      '198.51.100.82',
    );
    expect(second.status).toBe(200);
    const cookie2 = cookieOf(second.cookies, 'inkadra.session_token');

    // 1. DELETE /me/sessions/:id triggers recheckAccess.
    const sessions = await call({ cookie: cookie1 }, 'GET', '/api/v1/me/sessions');
    const otherSession = (sessions.body.items as Array<{ id: string; current: boolean }>).find(
      (s) => !s.current,
    );
    expect(otherSession).toBeDefined();
    notices.recheckAccess.mockClear();
    expect(
      (await call({ cookie: cookie1 }, 'DELETE', `/api/v1/me/sessions/${otherSession?.id}`)).status,
    ).toBe(204);
    expect(notices.recheckAccess).toHaveBeenCalledTimes(1);
    expect((await call({ cookie: cookie2 }, 'GET', '/api/v1/me')).status).toBe(401);

    // 2. DELETE /me/tokens/:id triggers recheckAccess.
    const token = await call({ cookie: cookie1 }, 'POST', '/api/v1/me/tokens', {
      name: 'Revoke me',
    });
    expect(token.status).toBe(201);
    notices.recheckAccess.mockClear();
    expect(
      (await call({ cookie: cookie1 }, 'DELETE', `/api/v1/me/tokens/${token.body.id}`)).status,
    ).toBe(204);
    expect(notices.recheckAccess).toHaveBeenCalledTimes(1);

    // 3. PATCH /boards/:boardId moving parentBoardId triggers recheckAccess and recomputes myRole.
    const proj = await call('owner', 'POST', '/api/v1/projects', { name: 'Move recheck' });
    const pId = proj.body.id as string;
    const rootId = proj.body.rootBoardId as string;
    const branchA = (
      await call('owner', 'POST', `/api/v1/projects/${pId}/boards`, {
        parentBoardId: rootId,
        title: 'Branch A',
      })
    ).body.id as string;
    const branchB = (
      await call('owner', 'POST', `/api/v1/projects/${pId}/boards`, {
        parentBoardId: rootId,
        title: 'Branch B',
      })
    ).body.id as string;
    const child = (
      await call('owner', 'POST', `/api/v1/projects/${pId}/boards`, {
        parentBoardId: branchA,
        title: 'Child',
      })
    ).body.id as string;
    expect(
      (await call('owner', 'PUT', `/api/v1/boards/${branchA}/grants/${userId}`, { role: 'owner' }))
        .status,
    ).toBe(200);
    expect(
      (await call('owner', 'PUT', `/api/v1/boards/${branchB}/grants/${userId}`, { role: 'editor' }))
        .status,
    ).toBe(200);
    // Title-only edit does not trigger recheckAccess.
    notices.recheckAccess.mockClear();
    const renamed = await call({ cookie: cookie1 }, 'PATCH', `/api/v1/boards/${child}`, {
      title: 'Renamed Child',
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body.myRole).toBe('owner');
    expect(notices.recheckAccess).not.toHaveBeenCalled();
    // Moving under branchB triggers recheckAccess and returns the new effective role (editor).
    const moved = await call({ cookie: cookie1 }, 'PATCH', `/api/v1/boards/${child}`, {
      parentBoardId: branchB,
    });
    expect(moved.status).toBe(200);
    expect(moved.body.myRole).toBe('editor');
    expect(notices.recheckAccess).toHaveBeenCalledTimes(1);
    await call('owner', 'DELETE', `/api/v1/projects/${pId}`);

    // 4. Password change triggers recheckAccess while keeping current session valid.
    const third = await call(
      null,
      'POST',
      '/api/auth/sign-in/email',
      { email, password: PASSWORD },
      '198.51.100.83',
    );
    const cookie3 = cookieOf(third.cookies, 'inkadra.session_token');
    notices.recheckAccess.mockClear();
    const changed = await call({ cookie: cookie1 }, 'POST', '/api/auth/change-password', {
      currentPassword: PASSWORD,
      newPassword: `${PASSWORD}-next`,
      revokeOtherSessions: true,
    });
    expect(changed.status).toBe(200);
    expect(notices.recheckAccess).toHaveBeenCalled();
    expect((await call({ cookie: cookie1 }, 'GET', '/api/v1/me')).status).toBe(200);
    expect((await call({ cookie: cookie3 }, 'GET', '/api/v1/me')).status).toBe(401);

    // 5. Password reset triggers recheckAccess.
    mailer.sent.length = 0;
    expect(
      (
        await call(null, 'POST', '/api/auth/request-password-reset', {
          email,
          redirectTo: '/login',
        })
      ).status,
    ).toBe(200);
    await vi.waitFor(() => expect(mailer.sent.length).toBeGreaterThan(0));
    const resetUrl = new URL(mailer.sent[0]?.text.match(/https?:\/\/\S+/)?.[0] ?? '');
    notices.recheckAccess.mockClear();
    expect(
      (
        await call(null, 'POST', '/api/auth/reset-password', {
          token: resetUrl.pathname.split('/').pop(),
          newPassword: `${PASSWORD}-final`,
        })
      ).status,
    ).toBe(200);
    expect(notices.recheckAccess).toHaveBeenCalled();
    expect((await call({ cookie: cookie1 }, 'GET', '/api/v1/me')).status).toBe(401);

    // 6. DELETE /me triggers recheckAccess.
    const fresh = await call(
      null,
      'POST',
      '/api/auth/sign-in/email',
      { email, password: `${PASSWORD}-final` },
      '198.51.100.84',
    );
    const freshCookie = cookieOf(fresh.cookies, 'inkadra.session_token');
    notices.recheckAccess.mockClear();
    expect(
      (
        await call({ cookie: freshCookie }, 'DELETE', '/api/v1/me', {
          password: `${PASSWORD}-final`,
        })
      ).status,
    ).toBe(204);
    expect(notices.recheckAccess).toHaveBeenCalledTimes(1);
  });
});
