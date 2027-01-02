import { CURRENT_SCHEMA_VERSION, MIN_WRITER_SCHEMA } from '@inkadra/doc-schema';
import {
  API_PREFIX,
  ASSET_LOOKUP_CAPABILITY,
  AUDIT_CAPABILITY,
  AUDIT_CSV_CAPABILITY,
  AUTHORIZATION_RESPONSE_ISS_CAPABILITY,
  BACKUP_TARGETS_CAPABILITY,
  BOARD_WRITERS_CAPABILITY,
  CALENDAR_CALL_WRAP_CAPABILITY,
  CLASSIFICATION_DELETE_CAPABILITY,
  COLLAB_PATH,
  CONDITIONAL_RESTORE_CAPABILITY,
  CREW_ONE_ROW_PER_CHARACTER_CAPABILITY,
  CREW_REPLACE_CHARACTER_CAPABILITY,
  DIAGNOSTIC_PROXY_TRUST_CAPABILITY,
  ELEMENT_DATA_MOVE_CAPABILITY,
  ELEMENT_DATA_MOVE_CREW_CAPABILITY,
  type Health,
  IDEMPOTENT_IMPORT_CAPABILITY,
  type Instance,
  type InstanceVersion,
  LOAD_TEST_CAPABILITY,
  PER_MEMBER_PROJECT_ORDER_CAPABILITY,
  PLAN_SHEET_PDF_CAPABILITY,
  SCHEDULE_SOURCES_CAPABILITY,
  SERVER_LIVE_CAPABILITY,
  TODO_LIST_CATALOG_CAPABILITY,
  TRANSFER_CANCEL_CAPABILITY,
  TRASHED_BOARDS_CAPABILITY,
  UpdateMe,
  type User,
  VIDEO_LIVE_CAPABILITY,
  VIDEO_RENDITIONS_CAPABILITY,
  VIEWFINDER_CAPABILITY,
} from '@inkadra/shared';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { canCreateProjects } from '../access-expiry.ts';
import type { Auth } from '../auth.ts';
import { countUsers, OIDC_PROVIDER_ID } from '../auth.ts';
import { type Config, VERSION } from '../config.ts';
import type { Database } from '../db/client.ts';
import { user } from '../db/schema.ts';
import { demoInfo } from '../demo.ts';
import { readInstanceSettings } from '../instance-settings.ts';
import type { Mailer } from '../mailer.ts';
import { mediaTools } from '../media/video.ts';
import { myTasks } from '../tasks.ts';
import { requireActor } from './auth-routes.ts';
import { HttpError, UNAVAILABLE_ERRORS_CAPABILITY } from './errors.ts';
import type { LiveContext } from './hls.ts';

interface Deps {
  config: Config;
  db: Database;
  auth: Auth;
  mailer: Mailer;
  /** Background work; `runLoadTest` only where a worker runs it. */
  jobs: Pick<import('../jobs.ts').Jobs, 'runLoadTest'>;
  pingQueue?: () => Promise<boolean>;
  /** Live playback of video rungs (decision 0128), where it runs. */
  live?: LiveContext;
}

export const iso = (d: Date) => d.toISOString();

export function toUser(row: typeof user.$inferSelect): User {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    image: row.image,
    role: row.role,
    locale: row.locale,
    twoFactorEnabled: row.twoFactorEnabled,
    createdAt: iso(row.createdAt),
  };
}

export function registerApiRoutes(app: FastifyInstance, deps: Deps) {
  const { config, db, auth } = deps;
  const v1 = (path: string) => `${API_PREFIX}${path}`;

  app.get(v1('/me/tasks'), async (req) => {
    const actor = await requireActor(auth, req, db);
    return { items: await myTasks(db, actor.id) };
  });

  // Polled by Docker and proxies every few seconds: keep these out of the request log.
  // Liveness (#816): the process answers. A database or Valkey outage must not get it restarted.
  app.get('/livez', { logLevel: 'warn' }, async () => ({ status: 'ok' }));
  // Readiness: whether it can serve requests now, for load balancers and external monitors.
  const health = async (_req: FastifyRequest, reply: FastifyReply) => {
    let database: 'ok' | 'error' = 'ok';
    try {
      await db.execute(sql`select 1`);
    } catch {
      database = 'error';
    }
    let queue: Health['checks']['queue'] = 'disabled';
    if (deps.pingQueue) queue = (await deps.pingQueue()) ? 'ok' : 'error';
    const ok = database === 'ok' && queue !== 'error';
    const body: Health = {
      status: ok ? 'ok' : 'degraded',
      checks: { database, queue },
    };
    return reply.status(ok ? 200 : 503).send(body);
  };
  app.get(v1('/health'), { logLevel: 'warn' }, health);
  app.get('/readyz', { logLevel: 'warn' }, health);

  app.get(v1('/instance'), async () => {
    const users = await countUsers(db);
    const settings = await readInstanceSettings(db, config);
    // The demo has no first account to set up and no sign-in but "Try the demo".
    const demo = config.DEMO_MODE ? await demoInfo(db, config) : undefined;
    const body: Instance = {
      name: settings.name,
      publicUrl: config.PUBLIC_URL,
      setupRequired: !demo && users === 0,
      registration: demo ? 'closed' : users === 0 ? 'first-user' : settings.registration,
      auth: {
        emailPassword: !demo,
        google: Boolean(config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET),
        oidc:
          config.OIDC_CLIENT_ID && config.OIDC_DISCOVERY_URL
            ? [{ id: OIDC_PROVIDER_ID, name: config.OIDC_NAME }]
            : [],
        magicLink: deps.mailer.enabled,
        email: deps.mailer.enabled,
      },
      releaseNews: deps.mailer.enabled && settings.releaseNews,
      collabPath: COLLAB_PATH,
      // The web role runs the same image as the worker, so it sees the same tools.
      media: await (async () => {
        const tools = await mediaTools();
        return {
          videoPosters: tools.ffmpeg !== null,
          rawPreviews: config.RAW_PREVIEWS && tools.exiftool !== null,
          pdfPreviews: config.PDF_PREVIEWS && tools.pdftoppm !== null,
          videoProxies: config.VIDEO_PROXIES && tools.ffmpeg !== null && tools.ffprobe !== null,
        };
      })(),
      maps: {
        enabled: config.MAPS,
        attribution: config.MAP_TILE_ATTRIBUTION,
        ...(config.MAP_SATELLITE_TILE_URL
          ? { satelliteAttribution: config.MAP_SATELLITE_TILE_ATTRIBUTION }
          : {}),
        geocoding: Boolean(config.MAP_GEOCODER_URL),
      },
      limits: { uploadMaxBytes: config.UPLOAD_MAX_SIZE },
      serverTime: new Date().toISOString(),
      ...(demo ? { demo } : {}),
    };
    return body;
  });

  app.get(v1('/instance/version'), async (req) => {
    await requireActor(auth, req, db);
    return {
      version: VERSION,
      api: 'v1',
      docSchemaVersion: CURRENT_SCHEMA_VERSION,
      minWriterSchema: MIN_WRITER_SCHEMA,
      capabilities: [
        'boards',
        'comments',
        'resumable-uploads',
        'idempotent-creations',
        'idempotent-project-creations',
        'token-invalid-reasons',
        'client-asset-ids',
        'min-writer-schema',
        'board-restore-marker',
        'board-restore-history',
        'token-proof',
        // Board notice `asset`: a file's copies are being made again (#787).
        'asset-notices',
        // Board notice `boardGone` before a board deleted or trashed while open closes (#951).
        'board-gone-notice',
        BOARD_WRITERS_CAPABILITY,
        PLAN_SHEET_PDF_CAPABILITY,
        // POST /assets/lookup: the metadata of many assets in one request.
        ASSET_LOOKUP_CAPABILITY,
        TRANSFER_CANCEL_CAPABILITY,
        SERVER_LIVE_CAPABILITY,
        CLASSIFICATION_DELETE_CAPABILITY,
        TODO_LIST_CATALOG_CAPABILITY,
        IDEMPOTENT_IMPORT_CAPABILITY,
        VIDEO_RENDITIONS_CAPABILITY,
        // Optional `limit` and `cursor` on the member lists (#804).
        'list-pages',
        UNAVAILABLE_ERRORS_CAPABILITY,
        SCHEDULE_SOURCES_CAPABILITY,
        // GET /instance/audit: administrative and security actions (#806).
        AUDIT_CAPABILITY,
        // GET /instance/audit.csv: the filtered events as one CSV file (#897).
        AUDIT_CSV_CAPABILITY,
        BACKUP_TARGETS_CAPABILITY,
        // Project.position is the caller's own order (decision 0134).
        PER_MEMBER_PROJECT_ORDER_CAPABILITY,
        // A character card is linked to one crew row; a second is 409 `character_taken` (0091).
        CREW_ONE_ROW_PER_CHARACTER_CAPABILITY,
        // POST /projects/{id}/crew/{memberId}/replace-character: one step (decision 0144).
        CREW_REPLACE_CHARACTER_CAPABILITY,
        // GET /diagnostics may answer the check `proxy_trust_narrow`.
        DIAGNOSTIC_PROXY_TRUST_CAPABILITY,
        // POST /boards/{id}/element-data/move: a card's comments and reviews follow it (0140).
        ELEMENT_DATA_MOVE_CAPABILITY,
        // The move also turns the crew row that plays a moved character card (0145).
        ELEMENT_DATA_MOVE_CREW_CAPABILITY,
        // `restoreCards` on a board's connection: cards put back only if absent (0142).
        CONDITIONAL_RESTORE_CAPABILITY,
        // The authorization response of /authorize carries `iss` (RFC 9207, decision 0143).
        AUTHORIZATION_RESPONSE_ISS_CAPABILITY,
        // The boards in a project's trash, listed and restored (decision 0154).
        TRASHED_BOARDS_CAPABILITY,
        // The calendar link follows the preference `calendarCallWrap`.
        CALENDAR_CALL_WRAP_CAPABILITY,
        // Viewfinder photos, camera packages and lens checks: off until the release (0158).
        ...(config.VIEWFINDER ? [VIEWFINDER_CAPABILITY] : []),
        // Settings → Server runs the load test (#908): only where a worker can run it.
        ...(deps.jobs.runLoadTest ? [LOAD_TEST_CAPABILITY] : []),
        // Only where live playback actually runs: a GPU fast enough, and turned on (0128).
        ...(deps.live && (await deps.live.settings()).live.enabled ? [VIDEO_LIVE_CAPABILITY] : []),
      ],
    } satisfies InstanceVersion;
  });

  app.get(v1('/me'), async (req) => {
    const actor = await requireActor(auth, req, db, true);
    const [row] = await db.select().from(user).where(eq(user.id, actor.id));
    if (!row) throw new HttpError('unauthorized', 'Sign in to continue.');
    return { ...toUser(row), canCreateProjects: await canCreateProjects(db, config, row) };
  });

  app.patch(v1('/me'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const patch = UpdateMe.parse(req.body ?? {});
    const [row] =
      Object.keys(patch).length === 0
        ? await db.select().from(user).where(eq(user.id, actor.id))
        : await db.update(user).set(patch).where(eq(user.id, actor.id)).returning();
    if (!row) throw new HttpError('unauthorized', 'Sign in to continue.');
    return { ...toUser(row), canCreateProjects: await canCreateProjects(db, config, row) };
  });
}
