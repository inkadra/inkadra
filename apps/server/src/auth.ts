import { APIError, betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { createAuthEndpoint, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { genericOAuth, magicLink } from 'better-auth/plugins';
import { and, count, eq, lt, ne, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import { z } from 'zod';
import { recordSignInEvent } from './audit.ts';
import { DEVICE_AGE, DEVICE_COOKIE, knownDevices } from './auth-device.ts';
import { authSecurity, authSource } from './auth-security.ts';
import { hardenedTwoFactor, readableTwoFactor } from './auth-two-factor.ts';
import type { Config } from './config.ts';
import type { Database } from './db/client.ts';
import * as schema from './db/schema.ts';
import { readInstanceSettings } from './instance-settings.ts';
import {
  acceptInvitation,
  findInvitation,
  invitationCookieName,
  invitationFromCookie,
  invitedAddressMatches,
  readCookie,
  reserveInvitationUse,
} from './invitations.ts';
import { type Mailer, maskAddress, securityNotification, sendDetached } from './mailer.ts';
import { magicLinkMail, resetMail } from './mails.ts';
import { ORIGIN_HEADER } from './request-origin.ts';
import { revokeAppAuthorizations, revokeTokens as revokeStoredTokens } from './tokens.ts';

/** Internal header carrying the client address from the HTTP layer to Better Auth. */
export const CLIENT_IP_HEADER = 'x-inkadra-client-ip';

/** Provider id of the generic OIDC provider in Better Auth (`/api/auth/callback/oidc`). */
export const OIDC_PROVIDER_ID = 'oidc';

export async function countUsers(db: Database): Promise<number> {
  const [row] = await db.select({ n: count() }).from(schema.user);
  return row?.n ?? 0;
}

/**
 * Atomically claims the first-run setup: exactly one sign-up gets `true`, even when several
 * arrive at once. If the claiming sign-up failed before creating its user, the claim goes
 * stale after a minute and the next sign-up on the still-empty instance can take it over.
 * Both the claim and the takeover are single statements that also require no account to
 * exist, so a count read before another sign-up's account was created never decides alone.
 * shortcut: Better Auth inserts the account after this hook, outside its statements, so a
 * claimant slower than the minute can still lose its claim to a second one; closing that needs
 * the insert in the same transaction.
 */
export async function claimSetup(db: Database): Promise<boolean> {
  const value = { claimedAt: new Date().toISOString() };
  const none = sql`not exists (select 1 from ${schema.user})`;
  const claimed = await db.execute(
    sql`insert into ${schema.instanceSetting} (key, value)
      select 'setup', ${JSON.stringify(value)}::jsonb where ${none}
      on conflict do nothing returning key`,
  );
  if (claimed.length > 0) return true;
  const retaken = await db
    .update(schema.instanceSetting)
    .set({ value })
    .where(
      and(
        eq(schema.instanceSetting.key, 'setup'),
        lt(schema.instanceSetting.updatedAt, sql`now() - interval '1 minute'`),
        none,
      ),
    )
    .returning({ key: schema.instanceSetting.key });
  return retaken.length > 0;
}

const domainOf = (email: string) => email.split('@').pop()?.toLowerCase() ?? '';

export interface AuthDeps {
  mailer?: Mailer;
  log?: Logger;
  /** Called after sessions or tokens are revoked so open collaboration sockets recheck access. */
  onSessionRevoked?: () => void;
}

function createAuthInstance(
  config: Config,
  db: Database,
  deps: AuthDeps,
  cookieUrl: string,
  security: ReturnType<typeof authSecurity>,
) {
  const { mailer } = deps;
  const email = Boolean(mailer?.enabled);
  const allowedDomains = config.GOOGLE_ALLOWED_DOMAINS.map((d) => d.toLowerCase());
  const google =
    config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET
      ? {
          clientId: config.GOOGLE_CLIENT_ID,
          clientSecret: config.GOOGLE_CLIENT_SECRET,
          prompt: 'select_account' as const,
          mapProfileToUser: (profile: { email: string; hd?: string }) => {
            if (
              allowedDomains.length &&
              (!profile.hd || !allowedDomains.includes(profile.hd.toLowerCase()))
            )
              throw new APIError('FORBIDDEN', {
                code: 'DOMAIN_NOT_ALLOWED',
                message: 'Domain not allowed.',
              });
            return {};
          },
          // Google enforces a single hosted domain itself; several are checked below.
          ...(allowedDomains.length === 1 ? { hd: allowedDomains[0] } : {}),
        }
      : undefined;
  const oidc =
    config.OIDC_CLIENT_ID && config.OIDC_CLIENT_SECRET && config.OIDC_DISCOVERY_URL
      ? {
          providerId: OIDC_PROVIDER_ID,
          name: config.OIDC_NAME,
          discoveryUrl: config.OIDC_DISCOVERY_URL,
          clientId: config.OIDC_CLIENT_ID,
          clientSecret: config.OIDC_CLIENT_SECRET,
          scopes: config.OIDC_SCOPES.split(/\s+/).filter(Boolean),
          pkce: true,
          requireIdTokenVerification: true,
          mapProfileToUser: (profile: { email?: string | null; [key: string]: unknown }) => {
            const isGoogle =
              new URL(config.OIDC_DISCOVERY_URL ?? '').hostname === 'accounts.google.com';
            const domains = (
              config.OIDC_ALLOWED_DOMAINS.length
                ? config.OIDC_ALLOWED_DOMAINS
                : isGoogle
                  ? allowedDomains
                  : []
            ).map((d) => d.toLowerCase());
            const domain = isGoogle
              ? typeof profile.hd === 'string'
                ? profile.hd.toLowerCase()
                : ''
              : domainOf(profile.email ?? '');
            if (
              domains.length &&
              (!domains.includes(domain) ||
                (!isGoogle && profile.email_verified !== true && profile.email_verified !== 'true'))
            )
              throw new APIError('FORBIDDEN', {
                code: 'DOMAIN_NOT_ALLOWED',
                message: 'Domain not allowed.',
              });
            return {};
          },
        }
      : undefined;

  const checkDomain = (address: string) => {
    if (!allowedDomains.includes(domainOf(address)))
      throw new APIError('FORBIDDEN', {
        code: 'DOMAIN_NOT_ALLOWED',
        message: 'This Google account is not from an allowed domain.',
      });
  };

  const trusted = ['google', ...(oidc && config.OIDC_TRUST_EMAIL ? [OIDC_PROVIDER_ID] : [])];

  const devices = knownDevices(config.AUTH_SECRET);
  const mailInstance = { instanceName: config.INSTANCE_NAME, publicUrl: config.PUBLIC_URL };
  // Hooks receive shallow copies of the endpoint context but share ctx.context; reservations
  // made before the password check live there until the after hook settles them.
  type BudgetContext = { inkadraReservations?: string[]; inkadraCloseOthers?: boolean };
  const mailBudget = async (address: string, ip: string) =>
    (await security.take(`mail:${address}:${authSource(ip)}`, 3, 900)) &&
    (await security.take(`mail:${address}`, 10, 3600));
  // Headers set on a before-hook context are dropped when the hook throws; attach them here.
  const tooManyAttempts = (retryAfter: number) =>
    new APIError(
      'TOO_MANY_REQUESTS',
      { message: 'Too many attempts.' },
      { 'retry-after': String(Math.max(1, retryAfter)) },
    );
  // Audit (#806): failed sign-ins and lockouts of existing accounts only, the address masked,
  // aggregated per account and IP and capped per hour (`recordSignInEvent`). One lockout event
  // per window, not one per refused attempt.
  const accountOf = async (address: string) =>
    address
      ? ((
          await db
            .select({ id: schema.user.id })
            .from(schema.user)
            .where(eq(schema.user.email, address))
        )[0]?.id ?? null)
      : null;
  const auditSignIn = async (
    action: 'auth.sign_in_failed' | 'auth.locked_out',
    ip: string,
    who: { address?: string; userId?: string | null },
    details: Record<string, unknown> = {},
  ) => {
    const userId = who.userId ?? (await accountOf(who.address ?? ''));
    if (!userId) return;
    recordSignInEvent(db, {
      action,
      userId,
      ip,
      details: { ...(who.address ? { email: maskAddress(who.address) } : {}), ...details },
    }).catch((err) => deps.log?.error({ err }, 'audit event not recorded'));
  };
  const lockedOut = async (
    key: string,
    seconds: number,
    ip: string,
    who: { address?: string; userId?: string | null },
  ) => {
    if (await security.take(`audit:${key}`, 1, seconds))
      await auditSignIn('auth.locked_out', ip, who, { seconds });
  };
  const revokeTokens = async (
    user: { id: string; email: string; locale?: string | null },
    all = false,
  ) => {
    await revokeStoredTokens(
      db,
      and(
        eq(schema.personalToken.userId, user.id),
        all ? undefined : sql`${schema.personalToken.client} is null`,
      ),
      'token_revoked',
    );
    if (all) await revokeAppAuthorizations(db, user.id);
    deps.onSessionRevoked?.();
    securityNotification(mailer, user, 'password', mailInstance, deps.log);
  };
  // Invitations whose use the user-create hook counted, by the endpoint context it shares with
  // the after hook.
  const reservedInvitations = new WeakMap<object, string>();
  // Magic links that proved the address of an unverified account, by the endpoint context the
  // user-update hooks share.
  const provenAddresses = new WeakSet<object>();
  const auth = betterAuth({
    // Scope availability failures to credential entry, never session lookup/sign-out.
    rateLimit: { enabled: false },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const invitation =
          ctx.path === '/sign-up/email'
            ? await invitationFromCookie(db, ctx.headers?.get('cookie'), cookieUrl)
            : null;
        if (ctx.path === '/sign-up/email' && (await countUsers(db)) > 0) {
          const { registration } = await readInstanceSettings(db, config);
          if (registration !== 'open' && (registration === 'closed' || !invitation))
            throw new APIError('FORBIDDEN', {
              code: 'REGISTRATION_CLOSED',
              message: 'Registration is closed. Ask an administrator for an invitation.',
            });
        }
        if (ctx.path === '/sign-up/email') {
          if (
            invitation &&
            typeof ctx.body?.email === 'string' &&
            !invitedAddressMatches(invitation, ctx.body.email)
          )
            throw new APIError('FORBIDDEN', {
              code: 'INVITATION_EMAIL_MISMATCH',
              message: 'Use the invited email address.',
            });
        }
        const sensitive =
          ctx.path.startsWith('/sign-in/') ||
          ctx.path.startsWith('/sign-up/') ||
          ctx.path === '/change-password' ||
          ctx.path === '/change-email' ||
          ctx.path.startsWith('/callback/') ||
          ctx.path === '/magic-link/verify' ||
          ctx.path.startsWith('/two-factor/') ||
          ctx.path === '/request-password-reset' ||
          ctx.path === '/reset-password';
        // Internal auth.api calls (for example /api/v1 session checks) are not HTTP auth traffic.
        if (!ctx.request) return;
        if (config.NODE_ENV !== 'production' && config.AUTH_RATE_LIMITS === 'off') return;
        const address =
          typeof ctx.body?.email === 'string' ? ctx.body.email.trim().toLowerCase() : '';
        const ip = ctx.headers?.get(CLIENT_IP_HEADER) ?? 'unknown';
        try {
          const generic = await security.consume(`generic:${authSource(ip)}`, 100, 10);
          if (!generic.allowed) {
            throw tooManyAttempts(generic.retryAfter);
          }
          if (!sensitive) return;
          const strict =
            ctx.path.startsWith('/sign-up/') ||
            ['/change-password', '/change-email'].includes(ctx.path);
          const burst = await security.consume(
            `ip:${authSource(ip)}:${ctx.path}`,
            strict ? 3 : 30,
            strict ? 10 : 60,
          );
          if (!burst.allowed) {
            throw tooManyAttempts(burst.retryAfter);
          }
          if (ctx.path === '/sign-in/email' && address) {
            const device = devices.verify(ctx.getCookie(DEVICE_COOKIE) ?? undefined, address);
            const held: string[] = [];
            (ctx.context as BudgetContext).inkadraReservations = held;
            for (const [id, max, seconds] of [
              [`login:${address}:${authSource(ip)}`, 10, 900],
              device
                ? ([`device:${device}`, 5, 900] as const)
                : ([`account:${address}`, 50, 3600] as const),
            ] as const) {
              const result = await security.consume(id, max, seconds);
              held.push(id);
              if (!result.allowed) {
                await Promise.all(held.map((key) => security.refund(key)));
                delete (ctx.context as BudgetContext).inkadraReservations;
                await lockedOut(id, seconds, ip, { address }).catch(() => {});
                throw tooManyAttempts(result.retryAfter);
              }
            }
          }
          if (ctx.path.startsWith('/two-factor/verify-')) {
            const session = await getSessionFromCtx(ctx);
            const cookie = ctx.context.createAuthCookie('two_factor');
            const challenge = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
            const record = challenge
              ? await ctx.context.internalAdapter.findVerificationValue(challenge)
              : null;
            const userId = session?.user.id ?? record?.value;
            if (userId) {
              const result = await security.consume(`totp:${userId}`, 10, 300);
              if (!result.allowed) {
                await lockedOut(`totp:${userId}`, 300, ip, { userId }).catch(() => {});
                throw tooManyAttempts(result.retryAfter);
              }
            }
          }
        } catch (err) {
          if (err instanceof APIError) throw err;
          security.reportError();
          if (!sensitive) return;
          throw new APIError('SERVICE_UNAVAILABLE', {
            message: 'Authentication temporarily unavailable.',
          });
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        const ok = !(ctx.context.returned instanceof APIError);
        try {
          const enabled = config.NODE_ENV === 'production' || config.AUTH_RATE_LIMITS !== 'off';
          const held = (ctx.context as BudgetContext).inkadraReservations;
          delete (ctx.context as BudgetContext).inkadraReservations;
          if (
            held &&
            !(
              ctx.context.returned instanceof APIError &&
              ctx.context.returned.status === 'UNAUTHORIZED'
            )
          )
            await Promise.all(held.map((id) => security.refund(id)));
          if (
            ctx.request &&
            ctx.path === '/sign-in/email' &&
            ctx.context.returned instanceof APIError &&
            ctx.context.returned.status === 'UNAUTHORIZED'
          ) {
            const address =
              typeof ctx.body?.email === 'string' ? ctx.body.email.trim().toLowerCase() : '';
            await auditSignIn(
              'auth.sign_in_failed',
              ctx.headers?.get(CLIENT_IP_HEADER) ?? 'unknown',
              { address },
            ).catch((err) => deps.log?.error({ err }, 'audit event not recorded'));
          }
          const verifiedUser = ctx.context.newSession?.user ?? ctx.context.session?.user;
          if (enabled && ok && ctx.path.startsWith('/two-factor/verify-') && verifiedUser) {
            const user = verifiedUser;
            await security.storage.delete(`totp:${user.id}`);
          }
        } catch {
          security.reportError();
        }
        if (ctx.path === '/change-password' && ok && ctx.context.session)
          await revokeTokens(ctx.context.session.user);
        if (
          ok &&
          (ctx.path === '/revoke-other-sessions' ||
            ctx.path === '/revoke-sessions' ||
            ctx.path === '/sign-out')
        )
          deps.onSessionRevoked?.();
        if (ctx.path === '/two-factor/disable' && ok && ctx.context.session)
          securityNotification(
            mailer,
            ctx.context.session.user,
            'twoFactor',
            mailInstance,
            deps.log,
          );
      }),
    },
    appName: config.INSTANCE_NAME,
    baseURL: config.PUBLIC_URL,
    basePath: '/api/auth',
    secret: config.AUTH_SECRET,
    trustedOrigins: async (request) => [
      config.PUBLIC_URL,
      ...(request ? [new URL(request.url).origin] : []),
    ],
    // They expose or take session tokens; the account page uses /api/v1/me/sessions instead.
    disabledPaths: [
      '/list-sessions',
      '/revoke-session',
      '/update-user',
      '/get-access-token',
      '/refresh-token',
    ],
    database: (options: Parameters<ReturnType<typeof drizzleAdapter>>[0]) => {
      const adapter = drizzleAdapter(db, {
        provider: 'pg',
        schema: {
          user: schema.user,
          session: schema.session,
          account: schema.account,
          verification: schema.verification,
          twoFactor: schema.twoFactor,
        },
      })(options);
      return {
        ...adapter,
        // Filter at the adapter boundary: HTTP endpoints, internal getSession and
        // collab all use this authoritative lookup, including session refresh.
        findOne: async (
          input: Parameters<ReturnType<ReturnType<typeof drizzleAdapter>>['findOne']>[0],
        ) => {
          const row = await adapter.findOne({
            ...input,
            ...(input.model === 'session'
              ? {
                  where: [
                    ...(input.where ?? []),
                    {
                      field: 'transport',
                      value: cookieUrl.startsWith('https:') ? 'https' : 'http',
                    },
                  ],
                }
              : {}),
          });
          return input.model === 'twoFactor'
            ? readableTwoFactor(row, config.AUTH_SECRET, config.AUTH_SECRET_PREVIOUS)
            : row;
        },
      };
    },
    emailAndPassword: {
      enabled: true,
      revokeSessionsOnPasswordReset: true,
      onPasswordReset: async ({ user }) => revokeTokens(user, true),
      minPasswordLength: 10,
      maxPasswordLength: 128,
      autoSignIn: true,
      ...(email
        ? {
            sendResetPassword: async ({ user, url }, request) => {
              void (async () => {
                if (
                  !(await mailBudget(
                    user.email.toLowerCase(),
                    request?.headers.get(CLIENT_IP_HEADER) ?? 'unknown',
                  ))
                )
                  return;
                sendDetached(
                  mailer,
                  resetMail(
                    user.email,
                    user as { locale?: string | null },
                    url,
                    config.INSTANCE_NAME,
                  ),
                  deps.log,
                );
              })().catch((err) => deps.log?.warn({ err }, 'sign-in email not prepared'));
            },
          }
        : {}),
    },
    socialProviders: google ? { google } : {},
    account: {
      accountLinking: { enabled: true, trustedProviders: trusted },
    },
    user: {
      additionalFields: {
        role: { type: 'string', required: false, defaultValue: 'member', input: false },
        // Set through PATCH /api/v1/me, which validates it.
        locale: { type: 'string', required: false, input: false },
      },
    },
    session: {
      additionalFields: {
        transport: { type: 'string', required: false, input: false },
      },
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
      // Deleting the account or changing security settings needs a sign-in this recent.
      freshAge: 60 * 15,
    },
    plugins: [
      {
        id: 'cookie-only-sessions',
        // Project every HTTP JSON response, after endpoint and two-factor hooks finish.
        // Better Auth returns both token and session.token (including password rotation).
        // No web consumer needs either; auth.api calls retain tokens for internal use.
        // Personal/PKCE tokens live under /api/v1 and do not pass through this plugin.
        async onResponse(response) {
          // Redirects may carry a JSON content type despite having no JSON body.
          if (response.status >= 300 && response.status < 400) return;
          if (!response.body) return;
          if (!response.headers.get('content-type')?.includes('application/json')) return;
          const body = JSON.stringify(await response.json(), (key, value) =>
            key === 'token' ? undefined : value,
          );
          const headers = new Headers(response.headers);
          headers.delete('content-length');
          return {
            response: new Response(body, {
              status: response.status,
              statusText: response.statusText,
              headers,
            }),
          };
        },
      },
      {
        id: 'keep-current-session',
        // Better Auth's own revocation deletes every session and issues a new one, so the board
        // the person is editing would lose its collaboration sign-in (it follows the session id).
        // The current session stays; only the others are removed once the password has changed.
        hooks: {
          before: [
            {
              matcher: (ctx) => ctx.path === '/change-password',
              handler: createAuthMiddleware(async (ctx) => {
                if (ctx.body?.revokeOtherSessions !== true) return;
                (ctx.context as BudgetContext).inkadraCloseOthers = true;
                return { context: { ...ctx, body: { ...ctx.body, revokeOtherSessions: false } } };
              }),
            },
          ],
          after: [
            {
              matcher: (ctx) => ctx.path === '/change-password',
              handler: createAuthMiddleware(async (ctx) => {
                if (!(ctx.context as BudgetContext).inkadraCloseOthers) return;
                if (ctx.context.returned instanceof APIError) return;
                const current = ctx.context.session;
                if (!current) return;
                await db
                  .delete(schema.session)
                  .where(
                    and(
                      eq(schema.session.userId, current.user.id),
                      ne(schema.session.id, current.session.id),
                    ),
                  );
                deps.onSessionRevoked?.();
              }),
            },
          ],
        },
      },
      hardenedTwoFactor(config.INSTANCE_NAME),
      ...(config.DEMO_MODE ? [demoSessions] : []),
      ...(oidc ? [genericOAuth({ config: [oidc] })] : []),
      ...(email
        ? [
            magicLink({
              storeToken: 'hashed',
              expiresIn: 60 * 15,
              sendMagicLink: async ({ email: to, url }, ctx) => {
                // Detach lookup as well as SMTP to avoid disclosing account existence by latency.
                void (async () => {
                  const [existing] = await db
                    .select({ locale: schema.user.locale })
                    .from(schema.user)
                    .where(eq(schema.user.email, to.toLowerCase()));
                  if (!existing) {
                    const invited = await invitationFromCookie(
                      db,
                      ctx?.headers?.get('cookie'),
                      cookieUrl,
                    );
                    const { registration } = await readInstanceSettings(db, config);
                    if (
                      (registration === 'closed' || (registration !== 'open' && !invited)) &&
                      (await countUsers(db)) > 0
                    )
                      return;
                  }
                  if (
                    !(await mailBudget(
                      to.toLowerCase(),
                      ctx?.headers?.get(CLIENT_IP_HEADER) ?? 'unknown',
                    ))
                  )
                    return;
                  sendDetached(
                    mailer,
                    magicLinkMail(to, existing ?? {}, url, config.INSTANCE_NAME),
                    deps.log,
                  );
                })().catch((err) => deps.log?.warn({ err }, 'sign-in email not prepared'));
              },
            }),
          ]
        : []),
      {
        id: 'known-device',
        hooks: {
          after: [
            {
              matcher: (ctx) =>
                new URL(cookieUrl).protocol === 'https:' &&
                Boolean(ctx.context.newSession) &&
                Boolean(ctx.path) &&
                ((ctx.path ?? '').startsWith('/sign-in/') ||
                  (ctx.path ?? '').startsWith('/sign-up/') ||
                  (ctx.path ?? '').startsWith('/callback/') ||
                  ctx.path === '/magic-link/verify' ||
                  (ctx.path ?? '').startsWith('/two-factor/verify-')),
              handler: createAuthMiddleware(async (ctx) => {
                const user = ctx.context.newSession?.user;
                // Runs after the upstream two-factor hook has removed provisional sessions.
                if (!user) return;
                const result = ctx.context.returned;
                if (result instanceof APIError && result.statusCode >= 400) return;
                ctx.setCookie(DEVICE_COOKIE, devices.issue(user), {
                  httpOnly: true,
                  secure: true,
                  sameSite: 'lax',
                  path: '/',
                  maxAge: DEVICE_AGE,
                });
              }),
            },
          ],
        },
      },
    ],
    advanced: {
      // Better Auth prepends __Secure- even to explicitly named cookies. Disable that
      // automatic prefix, set Secure explicitly, and own the complete __Host- names.
      useSecureCookies: false,
      cookiePrefix: cookieUrl.startsWith('https:') ? '__Host-inkadra' : 'inkadra',
      defaultCookieAttributes: { secure: cookieUrl.startsWith('https:'), path: '/' },
      cookies: {
        session_token: {
          name: cookieUrl.startsWith('https:')
            ? '__Host-inkadra.session_token'
            : 'inkadra.session_token',
        },
      },
      database: { generateId: 'uuid' },
      // The HTTP bridge puts Fastify's client address (which honours TRUST_PROXY) in this header
      // and drops any copy sent by the client, so rate limits cannot be dodged with X-Forwarded-For.
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    telemetry: { enabled: false },
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            const [owner] = await db
              .select()
              .from(schema.user)
              .where(eq(schema.user.id, session.userId));
            if (!owner || owner.deactivatedAt)
              throw new APIError('FORBIDDEN', { message: 'Account deactivated.' });
            return {
              data: { ...session, transport: cookieUrl.startsWith('https:') ? 'https' : 'http' },
            };
          },
        },
      },
      user: {
        create: {
          before: async (user, ctx) => {
            // The first account of an instance is its administrator. After that, sign-up is
            // closed unless REGISTRATION=open or the browser claimed a valid invitation.
            if (await claimSetup(db)) return { data: { ...user, role: 'admin' } };
            const { registration } = await readInstanceSettings(db, config);
            if (registration !== 'open') {
              const invited = await invitationFromCookie(
                db,
                ctx?.headers?.get('cookie'),
                cookieUrl,
              );
              if (!invited || registration === 'closed') {
                throw new APIError('FORBIDDEN', {
                  code: 'REGISTRATION_CLOSED',
                  message: 'Registration is closed. Ask an administrator for an invitation.',
                });
              }
              if (!invitedAddressMatches(invited, user.email)) {
                throw new APIError('FORBIDDEN', {
                  code: 'INVITATION_EMAIL_MISMATCH',
                  message: `This invitation was sent to ${invited.email}: sign up with that address.`,
                });
              }
              // Count the use now, atomically: parallel sign-ups with the same link must not
              // all pass the check above and exceed its maxUses.
              if (!(await reserveInvitationUse(db, invited.id)))
                throw new APIError('FORBIDDEN', {
                  code: 'REGISTRATION_CLOSED',
                  message: 'Registration is closed. Ask an administrator for an invitation.',
                });
              if (ctx) reservedInvitations.set(ctx, invited.id);
            }
            return { data: { ...user, role: 'member' } };
          },
          after: async (user, ctx) => {
            const reserved = ctx ? reservedInvitations.get(ctx) : undefined;
            // A reserved invitation may have just used its last use, so look it up by token.
            const token = readCookie(ctx?.headers?.get('cookie'), invitationCookieName(cookieUrl));
            const invited = reserved
              ? token
                ? await findInvitation(db, token)
                : null
              : await invitationFromCookie(db, ctx?.headers?.get('cookie'), cookieUrl);
            if (!invited || (reserved && invited.id !== reserved)) return;
            try {
              await acceptInvitation(db, invited.id, user.id, { reserved: !!reserved });
            } catch (err) {
              // The account exists either way; the invitation page can be opened again.
              deps.log?.warn({ err }, 'invitation not accepted at sign-up');
            }
          },
        },
        // A magic link to an account whose address was not verified makes Better Auth remove
        // its password, links and sessions, then mark the address verified. Tokens and app
        // authorizations made before the address was proven go too.
        update: {
          before: async (data, ctx) => {
            if (ctx?.path === '/magic-link/verify' && data.emailVerified === true)
              provenAddresses.add(ctx);
          },
          after: async (user, ctx) => {
            if (!ctx || !provenAddresses.delete(ctx)) return;
            await revokeStoredTokens(db, eq(schema.personalToken.userId, user.id), 'token_revoked');
            await revokeAppAuthorizations(db, user.id);
            deps.onSessionRevoked?.();
          },
        },
      },
      account: {
        create: {
          before: async (account) => {
            // Linking Google to an existing account.
            if (account.providerId !== 'google' || allowedDomains.length === 0) return;
            const [owner] = await db
              .select({ email: schema.user.email })
              .from(schema.user)
              .where(eq(schema.user.id, account.userId));
            checkDomain(owner?.email ?? '');
          },
        },
      },
    },
  });
  /**
   * Password confirmation for actions outside Better Auth's endpoints (account deletion).
   * Internal auth.api calls skip the hooks above, so this takes its own budgets: a burst per
   * source, like /change-password, and a failure budget per user that only a correct password
   * refunds. It is not the sign-in budget per address: anyone who knows the address can spend
   * that one, which would lock a signed-in person out of deleting the account.
   */
  const confirmPassword = async (
    owner: { id: string },
    password: string,
    headers: Headers,
  ): Promise<'ok' | 'wrong' | 'unavailable' | 'failed' | { retryAfter: number }> => {
    const limited = config.NODE_ENV === 'production' || config.AUTH_RATE_LIMITS !== 'off';
    const ip = headers.get(CLIENT_IP_HEADER) ?? 'unknown';
    const failures = `delete:${owner.id}`;
    const held: string[] = [];
    const refund = () =>
      Promise.all(held.map((id) => security.refund(id))).catch(() => security.reportError());
    if (limited) {
      try {
        for (const [id, max, seconds] of [
          [`ip:${authSource(ip)}:/delete-user`, 3, 10],
          [failures, 10, 3600],
        ] as const) {
          const result = await security.consume(id, max, seconds);
          held.push(id);
          if (!result.allowed) {
            await refund();
            return { retryAfter: Math.max(1, result.retryAfter) };
          }
        }
      } catch {
        security.reportError();
        return 'unavailable';
      }
    }
    try {
      await auth.api.verifyPassword({ body: { password }, headers });
    } catch (err) {
      if (err instanceof APIError && err.body?.code === 'INVALID_PASSWORD') return 'wrong';
      // Not an answer about the password (database, session): nothing to count.
      deps.log?.error({ err }, 'password confirmation failed');
      if (limited) await refund();
      return 'failed';
    }
    if (limited) await security.refund(failures).catch(() => security.reportError());
    return 'ok';
  };
  return Object.assign(auth, {
    confirmPassword,
    readySecurity: () => security.ready(),
    closeSecurity: () => security.close(),
  });
}

/**
 * Signs a demo sandbox in (decision 0084): `auth.api.demoSession({ body: { userId } })`, called
 * by POST /api/v1/demo/sandbox once the sandbox exists. Never over HTTP: the router would serve
 * it, so a call that comes with a request is refused, and the demo lets no /api/auth path but
 * the session's own through anyway.
 */
const demoSessions = {
  id: 'demo-sessions',
  endpoints: {
    demoSession: createAuthEndpoint(
      '/demo-session',
      { method: 'POST', body: z.object({ userId: z.uuid() }), metadata: { SERVER_ONLY: true } },
      async (ctx) => {
        if (ctx.request) throw new APIError('NOT_FOUND');
        const { userId } = ctx.body;
        const found = await ctx.context.internalAdapter.findUserById(userId);
        if (!found) throw new APIError('NOT_FOUND');
        const session = await ctx.context.internalAdapter.createSession(userId);
        await setSessionCookie(ctx, { session, user: found });
        return ctx.json({ ok: true });
      },
    ),
  },
};

/** Two immutable cookie policies avoid mutating shared Better Auth state across requests. */
export function createAuth(config: Config, db: Database, deps: AuthDeps = {}) {
  const security = authSecurity(config, deps.log);
  const canonical = createAuthInstance(config, db, deps, config.PUBLIC_URL, security);
  let alternate: ReturnType<typeof createAuthInstance> | undefined;
  const select = (origin?: string | null) => {
    if (!origin || origin.startsWith('https:') === config.PUBLIC_URL.startsWith('https:'))
      return canonical;
    alternate ??= createAuthInstance(config, db, deps, origin, security);
    return alternate;
  };
  const api = new Proxy(canonical.api, {
    get(target, key) {
      const method = Reflect.get(target, key);
      if (typeof method !== 'function') return method;
      return (input: { headers?: Headers } = {}) => {
        const selected = select(input.headers?.get(ORIGIN_HEADER));
        return Reflect.get(selected.api, key)(input);
      };
    },
  });
  return {
    ...canonical,
    api,
    confirmPassword: (...args: Parameters<typeof canonical.confirmPassword>) =>
      select(args[2].get(ORIGIN_HEADER)).confirmPassword(...args),
    handler: (request: Request) => select(new URL(request.url).origin).handler(request),
    closeSecurity: () => security.close(),
  };
}

export type Auth = ReturnType<typeof createAuth>;
