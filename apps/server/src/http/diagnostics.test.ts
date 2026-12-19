import { fileURLToPath } from 'node:url';
import type { Diagnostics } from '@inkadra/shared';
import { sql } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuth } from '../auth.ts';
import { loadConfig } from '../config.ts';
import { createDatabase, runMigrations } from '../db/client.ts';
import { instanceSetting } from '../db/schema.ts';
import { testDeps } from '../test-deps.ts';
import { createApp } from './app.ts';

const url = process.env.DATABASE_URL;
const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

describe.skipIf(!url)('diagnostics (needs DATABASE_URL)', () => {
  const { db, sql: client } = createDatabase(url ?? 'postgres://unused', 2);
  let deps: ReturnType<typeof testDeps>;
  const config = loadConfig({
    NODE_ENV: 'test',
    PUBLIC_URL: 'https://inkadra.example.com',
    DATABASE_URL: url ?? 'postgres://unused',
    AUTH_SECRET: 'test-secret-test-secret-test-secret-0123',
    TRUST_PROXY: '127.0.0.1',
    REGISTRATION: 'open',
  });
  let app: Awaited<ReturnType<typeof createApp>>;

  // inject() connects from 127.0.0.1, which TRUST_PROXY accepts: like a proxy on the host.
  const viaProxy = { 'x-forwarded-for': '203.0.113.7', 'x-forwarded-proto': 'https' };
  const get = (headers: Record<string, string> = {}) =>
    app.inject({
      url: '/api/v1/diagnostics',
      headers: { host: 'inkadra.example.com', ...headers },
    });
  const check = (body: Diagnostics, id: string) => body.checks.find((c) => c.id === id);
  const cookieOf = (res: { headers: Record<string, unknown> }) =>
    [res.headers['set-cookie'] ?? []]
      .flat()
      .map((c) => String(c).split(';')[0])
      .join('; ');

  beforeAll(async () => {
    deps = testDeps(db, pino({ level: 'silent' }));
    config.DATA_DIR = deps.root;
    await runMigrations(config.DATABASE_URL, migrationsFolder);
    await db.execute(sql`truncate table "user", project, instance_setting cascade`);
    app = await createApp({
      config,
      db,
      auth: createAuth(config, db),
      log: pino({ level: 'silent' }),
      ...deps,
    });
  });

  afterAll(async () => {
    await app?.close();
    await client.end();
  });

  it('is open before setup and reveals no configuration', async () => {
    const res = await get(viaProxy);
    expect(res.statusCode).toBe(200);
    const body = res.json<Diagnostics>();
    expect(body.request).toMatchObject({
      protocol: 'https',
      host: 'inkadra.example.com',
      clientIp: '203.0.113.7',
      proxyTrusted: true,
    });
    expect(check(body, 'public_url_matches_request')?.status).toBe('ok');
    expect(check(body, 'proxy_trusted')?.status).toBe('ok');
    expect(check(body, 'database')?.status).toBe('ok');
    expect(check(body, 'data_dir_writable')?.status).toBe('ok');
    expect(check(body, 'storage')?.status).toBe('ok');
    for (const c of body.checks) expect([c.expected, c.actual]).toEqual([null, null]);
  });

  it('warns for alternate direct origins and a proxy without the scheme', async () => {
    const body = (await get({ 'x-forwarded-for': '203.0.113.7' })).json<Diagnostics>();
    expect(body.request.protocol).toBe('http');
    expect(check(body, 'public_url_matches_request')?.status).toBe('warning');
    const direct = (await get({ host: 'nas:7340' })).json<Diagnostics>();
    expect(check(direct, 'public_url_matches_request')?.status).toBe('warning');
  });

  it('limits how often it runs before setup', async () => {
    // Its own address, so the other checks of this file keep theirs.
    const codes: number[] = [];
    for (let i = 0; i < 12; i++)
      codes.push((await get({ 'x-forwarded-for': '203.0.113.99' })).statusCode);
    expect(codes).toContain(429);
  });

  it('needs an administrator once the first account exists', async () => {
    const signUp = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      headers: { origin: config.PUBLIC_URL, ...viaProxy },
      payload: { email: 'admin@example.com', password: 'correct-horse-battery', name: 'Admin' },
    });
    expect(signUp.statusCode).toBe(200);
    expect((await get(viaProxy)).statusCode).toBe(401);

    // A worker asked for QSV and fell back to libx264.
    const value = { backend: 'software', label: 'Software (libx264)', requested: 'qsv' };
    await db
      .insert(instanceSetting)
      .values({ key: 'videoEncoder', value })
      .onConflictDoUpdate({ target: instanceSetting.key, set: { value } });
    const res = await get({ ...viaProxy, cookie: cookieOf(signUp) });
    expect(res.statusCode).toBe(200);
    const body = res.json<Diagnostics>();
    expect(check(body, 'public_url_matches_request')).toMatchObject({
      expected: 'https://inkadra.example.com',
      actual: 'https://inkadra.example.com',
    });
    expect(check(body, 'proxy_trusted')).toMatchObject({
      expected: `TRUST_PROXY includes ${body.request.peerAddress}`,
      actual: 'TRUST_PROXY=127.0.0.1',
    });
    // inject() connects from loopback, which the check leaves out.
    expect(check(body, 'proxy_trust_narrow')).toMatchObject({
      status: 'ok',
      actual: 'TRUST_PROXY=127.0.0.1',
    });
    expect(check(body, 'data_dir_writable')?.actual).toBe(deps.root);
    expect(check(body, 'video_encoding')).toEqual({
      id: 'video_encoding',
      status: 'warning',
      expected: 'VIDEO_PROXY_HWACCEL=qsv',
      actual: 'Software (libx264) · live playback off: needs GPU hardware encoding',
    });
  });

  it('does not limit an administrator who reloads the app (#681)', async () => {
    const signIn = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-in/email',
      headers: { origin: config.PUBLIC_URL, ...viaProxy },
      payload: { email: 'admin@example.com', password: 'correct-horse-battery' },
    });
    const codes: number[] = [];
    for (let i = 0; i < 12; i++)
      codes.push((await get({ ...viaProxy, cookie: cookieOf(signIn) })).statusCode);
    expect(codes).toEqual(Array(12).fill(200));
  });

  it('refuses members who are not administrators', async () => {
    const signUp = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      headers: { origin: config.PUBLIC_URL, ...viaProxy },
      payload: { email: 'member@example.com', password: 'correct-horse-battery', name: 'Member' },
    });
    expect(signUp.statusCode).toBe(200);
    const res = await get({ ...viaProxy, cookie: cookieOf(signUp) });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: { code: 'forbidden' } });
  });
});
