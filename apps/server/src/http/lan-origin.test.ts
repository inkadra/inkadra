import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { boardDocName, CURRENT_SCHEMA_VERSION } from '@inkadra/doc-schema';
import { sql } from 'drizzle-orm';
import pino from 'pino';
import { expect, it } from 'vitest';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { createAuth } from '../auth.ts';
import { attachCollab, createCollabServer } from '../collab.ts';
import { loadConfig } from '../config.ts';
import { createDatabase, runMigrations } from '../db/client.ts';
import { memoryMailer } from '../mailer.ts';
import { testDeps } from '../test-deps.ts';
import { createApp } from './app.ts';

it.skipIf(!process.env.DATABASE_URL)(
  'signs in, writes and collaborates over LAN HTTP with canonical HTTPS',
  async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      AUTH_RATE_LIMITS: 'off',
      PUBLIC_URL: 'https://boards.example.test',
      DATABASE_URL: process.env.DATABASE_URL ?? 'unused',
      AUTH_SECRET: 'lan-origin-test-secret-lan-origin-test',
      TRUST_PROXY: 'loopback',
      REGISTRATION: 'open',
    });
    const { db, sql: client } = createDatabase(config.DATABASE_URL, 2);
    await runMigrations(
      config.DATABASE_URL,
      fileURLToPath(new URL('../../drizzle', import.meta.url)),
    );
    await db.execute(sql`truncate table "user", project, instance_setting cascade`);
    const log = pino({ level: 'silent' });
    const mailer = memoryMailer();
    const auth = createAuth(config, db, { mailer });
    const app = await createApp({ config, db, auth, log, mailer, ...testDeps(db, log) });
    const collab = createCollabServer({
      db,
      auth,
      log,
      publicUrl: config.PUBLIC_URL,
      trustProxy: false,
    });
    attachCollab(app.server, collab);
    const lan = { host: 'nas:7340', origin: 'http://nas:7340' };
    const credentials = {
      email: 'owner@example.test',
      name: 'Owner',
      password: 'lan-password-for-tests',
    };
    try {
      const signup = await app.inject({
        method: 'POST',
        url: '/api/auth/sign-up/email',
        headers: lan,
        payload: credentials,
      });
      expect(signup.statusCode).toBe(200);
      const login = await app.inject({
        method: 'POST',
        url: '/api/auth/sign-in/email',
        headers: lan,
        payload: credentials,
      });
      expect(login.statusCode).toBe(200);
      const cookie = login.cookies.find((c) => c.name === 'inkadra.session_token')!;
      expect(cookie).toBeDefined();
      expect(cookie.secure).not.toBe(true);
      const headers = { ...lan, cookie: `${cookie.name}=${cookie.value}` };
      expect((await app.inject({ url: '/api/v1/me', headers })).statusCode).toBe(200);
      const project = await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        headers,
        payload: { name: 'LAN' },
      });
      expect(project.statusCode).toBe(201);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/projects',
            headers: { ...headers, origin: 'https://evil.test' },
            payload: { name: 'CSRF' },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/auth/sign-in/email',
            headers: { ...lan, origin: 'https://evil.test' },
            payload: credentials,
          })
        ).statusCode,
      ).toBe(403);
      const invite = await app.inject({
        method: 'POST',
        url: '/api/v1/invitations',
        headers,
        payload: { kind: 'email', email: 'invited@example.test' },
      });
      expect(invite.statusCode).toBe(201);
      expect(invite.json().invitation.url).toMatch(/^https:\/\/boards.example.test\/join\//);
      expect(mailer.sent.at(-1)?.text).toContain('https://boards.example.test/join/');
      const share = await app.inject({
        method: 'POST',
        url: `/api/v1/boards/${project.json().rootBoardId}/share-links`,
        headers,
        payload: { label: 'LAN share' },
      });
      expect(share.statusCode).toBe(201);
      expect(share.json().url).toMatch(/^https:\/\/boards.example.test\//);
      const proxy = {
        host: 'internal:3000',
        origin: config.PUBLIC_URL,
        'x-forwarded-host': 'boards.example.test',
        'x-forwarded-proto': 'https',
      };
      const httpsLogin = await app.inject({
        method: 'POST',
        url: '/api/auth/sign-in/email',
        headers: proxy,
        payload: credentials,
      });
      expect(httpsLogin.statusCode).toBe(200);
      expect(
        httpsLogin.cookies.find((c) => c.name === '__Host-inkadra.session_token')?.secure,
      ).toBe(true);
      // RFC 9207 (decision 0143): `iss` is the address the browser authorized on.
      const issuer = async (requestHeaders: Record<string, string>, remoteAddress?: string) => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/app-authorizations',
          headers: requestHeaders,
          ...(remoteAddress ? { remoteAddress } : {}),
          payload: {
            clientId: 'mobile',
            redirectUri: 'inkadra://auth',
            codeChallenge: 'A'.repeat(43),
            codeChallengeMethod: 'S256',
          },
        });
        expect(res.statusCode).toBe(200);
        return new URL(res.json().redirectTo).searchParams.get('iss');
      };
      const lanCookie = headers.cookie;
      expect(await issuer(headers)).toBe('http://nas:7340');
      // No Origin, a same-origin fetch: the address the request came to.
      const sameOrigin = { 'sec-fetch-site': 'same-origin', cookie: lanCookie };
      expect(await issuer({ host: lan.host, ...sameOrigin })).toBe('http://nas:7340');
      // Always the browser's serialized form, which clients compare as a string.
      expect(await issuer({ host: 'NAS:7340', ...sameOrigin })).toBe('http://nas:7340');
      // Forwarded headers only from a trusted proxy.
      expect(
        await issuer(
          { host: lan.host, 'x-forwarded-host': 'evil.test', ...sameOrigin },
          '203.0.113.9',
        ),
      ).toBe('http://nas:7340');
      const httpsSession = httpsLogin.cookies.find(
        (c) => c.name === '__Host-inkadra.session_token',
      )!;
      const viaProxy = { ...proxy, cookie: `${httpsSession.name}=${httpsSession.value}` };
      expect(await issuer(viaProxy)).toBe('https://boards.example.test');
      const { origin: _, ...noOrigin } = viaProxy;
      expect(await issuer({ ...noOrigin, 'sec-fetch-site': 'same-origin' })).toBe(
        'https://boards.example.test',
      );
      const spoof = await app.inject({
        method: 'POST',
        url: '/api/auth/sign-in/email',
        headers: { ...lan, 'x-forwarded-proto': 'https' },
        remoteAddress: '203.0.113.9',
        payload: credentials,
      });
      expect(spoof.cookies.find((c) => c.name === 'inkadra.session_token')?.secure).not.toBe(true);
      expect(spoof.statusCode).toBe(200);
      await app.listen({ host: '127.0.0.1', port: 0 });
      const address = app.server.address();
      if (!address || typeof address === 'string') throw new Error('No listener');
      async function collaborate(
        requestHeaders: Record<string, string>,
        port = typeof address === 'object' && address ? address.port : 0,
      ) {
        const websocket = new HocuspocusProviderWebsocket({
          url: `ws://127.0.0.1:${port}/collab?schemaVersion=${CURRENT_SCHEMA_VERSION}`,
          WebSocketPolyfill: class extends WebSocket {
            constructor(url: string) {
              super(url, { headers: requestHeaders });
            }
          },
        });
        const document = new Y.Doc();
        const provider = new HocuspocusProvider({
          websocketProvider: websocket,
          name: boardDocName(project.json().rootBoardId),
          document,
          token: '',
        });
        try {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('LAN collaboration timed out')), 5000);
            provider.on('synced', () => {
              clearTimeout(timer);
              resolve();
            });
            provider.on('authenticationFailed', () => {
              clearTimeout(timer);
              reject(new Error('LAN collaboration rejected'));
            });
            // Shared websocket providers require explicit attachment (as in the web app).
            provider.attach();
          });
        } finally {
          provider.destroy();
          websocket.destroy();
          document.destroy();
        }
      }
      await collaborate(headers);
      await expect(collaborate({ ...headers, origin: 'https://evil.test' })).rejects.toThrow(
        'LAN collaboration rejected',
      );
      await expect(
        collaborate({
          ...headers,
          origin: 'https://evil.test',
          'x-inkadra-request-origin': 'https://evil.test',
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'evil.test',
        }),
      ).rejects.toThrow('LAN collaboration rejected');
      const httpsCookie = httpsLogin.cookies.find(
        (c) => c.name === '__Host-inkadra.session_token',
      )!;
      const secureHttp = createServer();
      const secureCollab = createCollabServer({
        db,
        auth,
        log,
        publicUrl: config.PUBLIC_URL,
        trustProxy: 'loopback',
      });
      attachCollab(secureHttp, secureCollab);
      try {
        await new Promise<void>((resolve) => secureHttp.listen(0, '127.0.0.1', resolve));
        const secureAddress = secureHttp.address();
        if (!secureAddress || typeof secureAddress === 'string')
          throw new Error('No HTTPS proxy listener');
        const proxySocket = {
          ...proxy,
          cookie: `__Host-inkadra.session_token=${httpsCookie.value}`,
        };
        await collaborate(proxySocket, secureAddress.port);
        await expect(
          collaborate(
            {
              ...proxySocket,
              cookie: `__Host-inkadra.session_token=${cookie.value}`,
            },
            secureAddress.port,
          ),
        ).rejects.toThrow('LAN collaboration rejected');
      } finally {
        await secureCollab.destroy();
        await new Promise<void>((resolve, reject) =>
          secureHttp.close((err) => (err ? reject(err) : resolve())),
        );
      }

      for (const [transportHeaders, replay] of [
        [proxy, `__Host-inkadra.session_token=${cookie.value}`],
        [lan, `inkadra.session_token=${httpsCookie.value}`],
      ] as const) {
        expect(
          (
            await app.inject({
              url: '/api/v1/me',
              headers: { ...transportHeaders, cookie: replay },
            })
          ).statusCode,
        ).toBe(401);
        expect(
          (
            await app.inject({
              url: '/api/auth/get-session',
              headers: { ...transportHeaders, cookie: replay },
            })
          ).json(),
        ).toBeNull();
      }
      await expect(
        collaborate({
          ...lan,
          cookie: `inkadra.session_token=${httpsCookie.value}`,
        }),
      ).rejects.toThrow('LAN collaboration rejected');
    } finally {
      await collab.destroy();
      await app.close();
      auth.closeSecurity();
      await client.end({ timeout: 1 });
    }
  },
);
