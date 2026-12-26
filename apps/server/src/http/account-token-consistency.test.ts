import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { and, eq, sql } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuth } from '../auth.ts';
import { loadConfig } from '../config.ts';
import { createDatabase, runMigrations } from '../db/client.ts';
import { auditEvent, personalToken, projectMember, user, verification } from '../db/schema.ts';
import { memoryMailer } from '../mailer.ts';
import { pkceChallenge } from '../secrets.ts';
import { testDeps } from '../test-deps.ts';
import { issueToken, MAX_TOKENS_PER_ACCOUNT } from '../tokens.ts';
import { createApp } from './app.ts';

const url = process.env.DATABASE_URL;
const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

describe.skipIf(!url)(
  'account, token and route validation consistency (needs DATABASE_URL)',
  () => {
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
    let adminCookie = '';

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

    async function createAppCode(cookie: string) {
      const verifier = randomBytes(32).toString('base64url');
      const authRes = await app.inject({
        method: 'POST',
        url: '/api/v1/app-authorizations',
        headers: { cookie, origin: config.PUBLIC_URL },
        payload: {
          clientId: 'mobile',
          redirectUri: 'inkadra://auth',
          codeChallenge: pkceChallenge(verifier),
          codeChallengeMethod: 'S256',
          deviceName: 'Phone',
        },
      });
      expect(authRes.statusCode).toBe(200);
      const code = new URL(authRes.json().redirectTo as string).searchParams.get('code') as string;
      return { code, verifier };
    }

    const exchange = (code: string, codeVerifier: string) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/app-authorizations/token',
        payload: {
          clientId: 'mobile',
          redirectUri: 'inkadra://auth',
          code,
          codeVerifier,
        },
      });

    beforeAll(async () => {
      await runMigrations(config.DATABASE_URL, migrationsFolder);
      await db.execute(sql`truncate table "user", project, instance_setting, verification cascade`);
      const deps = testDeps(db, log);
      deps.jobs.runTransfer = async () => {};
      const auth = createAuth(config, db, { mailer, log });
      app = await createApp({
        config,
        db,
        auth,
        log,
        ...deps,
        mailer,
        boards: {
          async addCard() {
            return { ok: true, elementId: randomUUID() };
          },
        },
      });
      // First registered user becomes instance admin.
      const admin = await signUp(`admin-${randomUUID()}@example.com`, 'Admin');
      adminCookie = admin.cookie;
    });

    afterAll(async () => {
      await app?.close();
      await client.end();
    });

    it('clears pending app authorization codes when stored tokens are revoked', async () => {
      // 1. Magic-link address verification
      const email = `ml-${randomUUID()}@example.com`;
      const person = await signUp(email, 'Person');
      const pending1 = await createAppCode(person.cookie);

      const beforeMails = mailer.sent.length;
      const req = await app.inject({
        method: 'POST',
        url: '/api/auth/sign-in/magic-link',
        headers: { origin: config.PUBLIC_URL },
        payload: { email, callbackURL: '/' },
      });
      expect(req.statusCode).toBe(200);
      for (let i = 0; i < 40 && mailer.sent.length === beforeMails; i++)
        await new Promise((r) => setTimeout(r, 25));
      const link = mailer.sent.at(-1)?.text.match(/https?:\/\/[^\s)]+/)?.[0] as string;
      const verify = await app.inject({
        method: 'GET',
        url: new URL(link).pathname + new URL(link).search,
        headers: { origin: config.PUBLIC_URL },
      });
      expect(verify.statusCode).toBeLessThan(400);
      expect((await exchange(pending1.code, pending1.verifier)).statusCode).toBe(400);

      // 2. Password reset
      const pwEmail = `pw-${randomUUID()}@example.com`;
      const pwUser = await signUp(pwEmail, 'ResetPerson');
      const pendingPw = await createAppCode(pwUser.cookie);
      const beforeResetMails = mailer.sent.length;
      const reqReset = await app.inject({
        method: 'POST',
        url: '/api/auth/request-password-reset',
        headers: { origin: config.PUBLIC_URL },
        payload: { email: pwEmail, redirectTo: '/reset' },
      });
      expect(reqReset.statusCode).toBe(200);
      for (let i = 0; i < 40 && mailer.sent.length === beforeResetMails; i++)
        await new Promise((r) => setTimeout(r, 25));
      const resetLink = mailer.sent.at(-1)?.text.match(/https?:\/\/[^\s)]+/)?.[0] as string;
      const resetUrl = new URL(resetLink);
      const resetToken =
        resetUrl.searchParams.get('token') ?? (resetUrl.pathname.split('/').pop() as string);
      const doReset = await app.inject({
        method: 'POST',
        url: '/api/auth/reset-password',
        headers: { origin: config.PUBLIC_URL },
        payload: { newPassword: 'new-correct-horse-battery', token: resetToken },
      });
      expect(doReset.statusCode).toBe(200);
      expect((await exchange(pendingPw.code, pendingPw.verifier)).statusCode).toBe(400);

      // 3. Deactivation by an administrator (with a non-JSON verification row present)
      const nonJsonId = `reset-password:${randomUUID()}`;
      await db.insert(verification).values({
        identifier: nonJsonId,
        value: 'plain-non-json-value',
        expiresAt: new Date(Date.now() + 60_000),
      });
      const toDeactivate = await signUp(`deact-${randomUUID()}@example.com`, 'Deact');
      const pending2 = await createAppCode(toDeactivate.cookie);
      const deact = await app.inject({
        method: 'PATCH',
        url: `/api/v1/instance/members/${toDeactivate.id}`,
        headers: { cookie: adminCookie, origin: config.PUBLIC_URL },
        payload: { active: false },
      });
      expect(deact.statusCode).toBe(200);
      const remainingAfterDeact = await db
        .select()
        .from(verification)
        .where(
          sql`case when ${verification.identifier} like 'app-code:%' then (${verification.value})::jsonb ->> 'userId' = ${toDeactivate.id} else false end`,
        );
      expect(remainingAfterDeact).toHaveLength(0);
      expect((await exchange(pending2.code, pending2.verifier)).statusCode).toBe(400);
      const keptNonJson = await db
        .select()
        .from(verification)
        .where(eq(verification.identifier, nonJsonId));
      expect(keptNonJson).toHaveLength(1);

      // 4. Exchanging a code that still exists for a deactivated account issues no token
      const deactivatedDirectly = await signUp(`deact-code-${randomUUID()}@example.com`, 'Deact2');
      const pendingDeact = await createAppCode(deactivatedDirectly.cookie);
      await db
        .update(user)
        .set({ deactivatedAt: new Date() })
        .where(eq(user.id, deactivatedDirectly.id));
      expect((await exchange(pendingDeact.code, pendingDeact.verifier)).statusCode).toBe(400);
      const issuedToDeact = await db
        .select()
        .from(personalToken)
        .where(eq(personalToken.userId, deactivatedDirectly.id));
      expect(issuedToDeact).toHaveLength(0);

      // 5. Account deletion
      const toDelete = await signUp(`del-${randomUUID()}@example.com`, 'DeleteMe');
      const pending3 = await createAppCode(toDelete.cookie);
      const del = await app.inject({
        method: 'DELETE',
        url: '/api/v1/me',
        headers: { cookie: toDelete.cookie, origin: config.PUBLIC_URL },
        payload: { password: 'correct-horse-battery' },
      });
      expect(del.statusCode).toBe(204);
      const remainingAfterDel = await db
        .select()
        .from(verification)
        .where(
          sql`case when ${verification.identifier} like 'app-code:%' then (${verification.value})::jsonb ->> 'userId' = ${toDelete.id} else false end`,
        );
      expect(remainingAfterDel).toHaveLength(0);
      expect((await exchange(pending3.code, pending3.verifier)).statusCode).toBe(400);
    });

    it('requires a web session for admin feedback routes', async () => {
      const [adminRow] = await db.select().from(user).where(eq(user.role, 'admin'));
      const { token } = await issueToken(db, adminRow?.id as string, { name: 'Admin script' });

      const bearerChecks = await Promise.all([
        app.inject({
          method: 'GET',
          url: '/api/v1/feedback/settings',
          headers: { authorization: `Bearer ${token}` },
        }),
        app.inject({
          method: 'PUT',
          url: '/api/v1/feedback/settings',
          headers: { authorization: `Bearer ${token}` },
          payload: { destination: 'inbox', repository: null, guests: false, retentionDays: 90 },
        }),
        app.inject({
          method: 'GET',
          url: '/api/v1/feedback/reports',
          headers: { authorization: `Bearer ${token}` },
        }),
        app.inject({
          method: 'POST',
          url: `/api/v1/feedback/reports/${randomUUID()}/retry`,
          headers: { authorization: `Bearer ${token}` },
        }),
        app.inject({
          method: 'DELETE',
          url: `/api/v1/feedback/reports/${randomUUID()}`,
          headers: { authorization: `Bearer ${token}` },
        }),
      ]);
      for (const res of bearerChecks) expect(res.statusCode).toBe(403);

      const withSession = await app.inject({
        method: 'GET',
        url: '/api/v1/feedback/settings',
        headers: { cookie: adminCookie },
      });
      expect(withSession.statusCode).toBe(200);

      const saved = await app.inject({
        method: 'PUT',
        url: '/api/v1/feedback/settings',
        headers: { cookie: adminCookie, origin: config.PUBLIC_URL },
        payload: { destination: 'inbox', repository: null, guests: false, retentionDays: 90 },
      });
      expect(saved.statusCode).toBe(200);
      const settingsAudits = await db
        .select()
        .from(auditEvent)
        .where(and(eq(auditEvent.action, 'settings.changed'), eq(auditEvent.targetId, 'feedback')));
      expect(settingsAudits.length).toBeGreaterThanOrEqual(1);
    });

    it('answers 404 on project export for callers who are not project members', async () => {
      const owner = await signUp(`exp-o-${randomUUID()}@example.com`, 'ExpOwner');
      const other = await signUp(`exp-x-${randomUUID()}@example.com`, 'ExpOther');
      const viewer = await signUp(`exp-v-${randomUUID()}@example.com`, 'ExpViewer');
      const proj = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/projects',
          headers: { cookie: owner.cookie, origin: config.PUBLIC_URL },
          payload: { name: 'Private Film' },
        })
      ).json();
      await app.inject({
        method: 'PUT',
        url: `/api/v1/projects/${proj.id}/members/${viewer.id}`,
        headers: { cookie: owner.cookie, origin: config.PUBLIC_URL },
        payload: { role: 'viewer' },
      });

      const missing = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${randomUUID()}/exports`,
        headers: { cookie: other.cookie, origin: config.PUBLIC_URL },
      });
      const nonMember = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${proj.id}/exports`,
        headers: { cookie: other.cookie, origin: config.PUBLIC_URL },
      });
      const asViewer = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${proj.id}/exports`,
        headers: { cookie: viewer.cookie, origin: config.PUBLIC_URL },
      });
      expect(missing.statusCode).toBe(404);
      expect(nonMember.statusCode).toBe(404);
      expect(nonMember.json()).toEqual(missing.json());
      expect(asViewer.statusCode).toBe(403);
    });

    it('re-checks owner membership inside the project deletion transaction', async () => {
      const ownerA = await signUp(`del-a-${randomUUID()}@example.com`, 'OwnerA');
      const ownerB = await signUp(`del-b-${randomUUID()}@example.com`, 'OwnerB');
      const proj = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/projects',
          headers: { cookie: ownerA.cookie, origin: config.PUBLIC_URL },
          payload: { name: 'Shared Film' },
        })
      ).json();
      await app.inject({
        method: 'PUT',
        url: `/api/v1/projects/${proj.id}/members/${ownerB.id}`,
        headers: { cookie: ownerA.cookie, origin: config.PUBLIC_URL },
        payload: { role: 'owner' },
      });

      // Hold the project row lock so DELETE waits after its pre-transaction role check,
      // demote ownerA to viewer, then release the lock.
      let releaseLock!: () => void;
      let lockDone!: Promise<void>;
      const lockAcquired = new Promise<void>((resolve) => {
        lockDone = db.transaction(async (tx) => {
          await tx.execute(sql`select id from project where id = ${proj.id}::uuid for update`);
          resolve();
          await new Promise<void>((r) => {
            releaseLock = r;
          });
          await tx
            .update(projectMember)
            .set({ role: 'viewer' })
            .where(and(eq(projectMember.projectId, proj.id), eq(projectMember.userId, ownerA.id)));
        });
      });
      await lockAcquired;

      const deletePromise = app.inject({
        method: 'DELETE',
        url: `/api/v1/projects/${proj.id}`,
        headers: { cookie: ownerA.cookie, origin: config.PUBLIC_URL },
      });
      await new Promise((r) => setTimeout(r, 80));
      releaseLock();

      const [delRes] = await Promise.all([deletePromise, lockDone]);
      expect(delRes.statusCode).toBe(403);
      const check = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${proj.id}`,
        headers: { cookie: ownerB.cookie },
      });
      expect(check.statusCode).toBe(200);

      // Concurrent deletes by two owners: only one succeeds and logs project.deleted.
      await app.inject({
        method: 'PUT',
        url: `/api/v1/projects/${proj.id}/members/${ownerA.id}`,
        headers: { cookie: ownerB.cookie, origin: config.PUBLIC_URL },
        payload: { role: 'owner' },
      });
      const [r1, r2] = await Promise.all([
        app.inject({
          method: 'DELETE',
          url: `/api/v1/projects/${proj.id}`,
          headers: { cookie: ownerA.cookie, origin: config.PUBLIC_URL },
        }),
        app.inject({
          method: 'DELETE',
          url: `/api/v1/projects/${proj.id}`,
          headers: { cookie: ownerB.cookie, origin: config.PUBLIC_URL },
        }),
      ]);
      expect([r1.statusCode, r2.statusCode].sort()).toEqual([204, 404]);
      const deletedEvents = await db
        .select()
        .from(auditEvent)
        .where(and(eq(auditEvent.action, 'project.deleted'), eq(auditEvent.targetId, proj.id)));
      expect(deletedEvents).toHaveLength(1);
    });

    it('rejects NUL characters in cursors and multipart clips and invalid guest link ids with 400', async () => {
      const u = await signUp(`val-${randomUUID()}@example.com`, 'ValUser');
      const proj = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/projects',
          headers: { cookie: u.cookie, origin: config.PUBLIC_URL },
          payload: { name: 'Validation Film' },
        })
      ).json();

      const nulCursor = Buffer.from(JSON.stringify(['a\u0000b', randomUUID()])).toString(
        'base64url',
      );
      const cursorRes = await app.inject({
        method: 'GET',
        url: `/api/v1/projects?cursor=${nulCursor}`,
        headers: { cookie: u.cookie },
      });
      expect(cursorRes.statusCode).toBe(400);

      const membersCursorRes = await app.inject({
        method: 'GET',
        url: `/api/v1/instance/members?cursor=${nulCursor}`,
        headers: { cookie: adminCookie },
      });
      expect(membersCursorRes.statusCode).toBe(400);

      const boundary = '----ClipValidationBoundary';
      const fileBody = [
        `--${boundary}\r\nContent-Disposition: form-data; name="boardId"\r\n\r\n${proj.rootBoardId}\r\n`,
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="note\u0000.txt"\r\nContent-Type: text/plain\r\n\r\nhello\r\n`,
        `--${boundary}--\r\n`,
      ].join('');
      const clipRes = await app.inject({
        method: 'POST',
        url: '/api/v1/clip',
        headers: {
          cookie: u.cookie,
          origin: config.PUBLIC_URL,
          'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        payload: fileBody,
      });
      expect(clipRes.statusCode).toBe(400);

      const fieldBody = [
        `--${boundary}\r\nContent-Disposition: form-data; name="boardId"\r\n\r\n${proj.rootBoardId}\r\n`,
        `--${boundary}\r\nContent-Disposition: form-data; name="text"\r\n\r\nhello\u0000world\r\n`,
        `--${boundary}--\r\n`,
      ].join('');
      const clipFieldRes = await app.inject({
        method: 'POST',
        url: '/api/v1/clip',
        headers: {
          cookie: u.cookie,
          origin: config.PUBLIC_URL,
          'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        payload: fieldBody,
      });
      expect(clipFieldRes.statusCode).toBe(400);

      const fbStatusRes = await app.inject({
        method: 'GET',
        url: '/api/v1/guest/links/not-a-uuid/feedback/status',
        headers: { cookie: 'inkadra.guest=some-token' },
      });
      expect(fbStatusRes.statusCode).toBe(400);

      const fbPostRes = await app.inject({
        method: 'POST',
        url: '/api/v1/guest/links/not-a-uuid/feedback',
        headers: { cookie: 'inkadra.guest=some-token', origin: config.PUBLIC_URL },
        payload: {},
      });
      expect(fbPostRes.statusCode).toBe(400);
    });

    it('enforces the per-account token limit across concurrent personal token and app code requests', async () => {
      const u = await signUp(`cap-${randomUUID()}@example.com`, 'CapUser');
      const pending1 = await createAppCode(u.cookie);
      const pending2 = await createAppCode(u.cookie);
      const pendingOver = await createAppCode(u.cookie);

      // Leave exactly one slot open and race personal-token and app-code creation concurrently.
      const rows = Array.from({ length: MAX_TOKENS_PER_ACCOUNT - 1 }, (_, i) => ({
        userId: u.id,
        name: `tok-${i}`,
        tokenHash: `hash-${randomUUID()}`,
        prefix: 'ink_000000',
      }));
      await db.insert(personalToken).values(rows);

      const raced = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/api/v1/me/tokens',
          headers: { cookie: u.cookie, origin: config.PUBLIC_URL },
          payload: { name: 'Race personal 1' },
        }),
        app.inject({
          method: 'POST',
          url: '/api/v1/me/tokens',
          headers: { cookie: u.cookie, origin: config.PUBLIC_URL },
          payload: { name: 'Race personal 2' },
        }),
        exchange(pending1.code, pending1.verifier),
        exchange(pending2.code, pending2.verifier),
      ]);
      const statuses = raced.map((r) => r.statusCode);
      expect(statuses.filter((s) => s === 200 || s === 201)).toHaveLength(1);
      expect(statuses.filter((s) => s === 409)).toHaveLength(3);

      const personalOver = await app.inject({
        method: 'POST',
        url: '/api/v1/me/tokens',
        headers: { cookie: u.cookie, origin: config.PUBLIC_URL },
        payload: { name: 'One too many' },
      });
      expect(personalOver.statusCode).toBe(409);

      const appOver = await exchange(pendingOver.code, pendingOver.verifier);
      expect(appOver.statusCode).toBe(409);

      const all = await db.select().from(personalToken).where(eq(personalToken.userId, u.id));
      expect(all).toHaveLength(MAX_TOKENS_PER_ACCOUNT);
    });
  },
);
