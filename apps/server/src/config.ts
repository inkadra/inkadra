import { Encrypter } from 'age-encryption';
import { z } from 'zod';

const optional = z.string().min(1).optional();
const list = z
  .string()
  .default('')
  .transform((v) =>
    v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
const bool = (fallback: 'true' | 'false') =>
  z
    .enum(['true', 'false'])
    .default(fallback)
    .transform((v) => v === 'true');

const Env = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
  PUBLIC_URL: z.url().transform((u) => u.replace(/\/+$/, '')),
  DATABASE_URL: z.string().min(1),
  /** Connections of the main pool of each process (#800); collab gets its own in `all`. */
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(200).default(10),
  DATABASE_COLLAB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(4),
  /** Session limits of those pools in milliseconds; 0 turns one off. */
  DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(0).default(60_000),
  DATABASE_LOCK_TIMEOUT_MS: z.coerce.number().int().min(0).default(15_000),
  DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS: z.coerce.number().int().min(0).default(60_000),
  REDIS_URL: z.string().min(1).optional(),
  AUTH_SECRET: z.string().min(32, 'AUTH_SECRET must be at least 32 characters'),
  AUTH_SECRET_PREVIOUS: z.string().min(32).optional(),
  FEEDBACK_RELAY_URL: z
    .union([
      z.literal(''),
      // Plain http only to this machine, for tests: reports must not cross a network in clear.
      z.url().refine((u) => {
        const { protocol, hostname } = new URL(u);
        return protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
      }, 'FEEDBACK_RELAY_URL must use https'),
    ])
    .default('https://relay.inkadra.com')
    .transform((u) => u.replace(/\/+$/, '')),
  FEEDBACK_GITHUB_TOKEN: optional,
  INSTANCE_NAME: z.string().min(1).default('Inkadra'),
  AUTH_RATE_LIMITS: z.enum(['on', 'off']).default('on'),
  CSP_REPORT_URI: z.url().optional(),
  /** `false` sends the page policy as report-only, an escape hatch while a setup is fixed. */
  CSP_ENFORCE: bool('true'),
  /** Sent only on HTTPS requests of an instance whose PUBLIC_URL is https; `false` turns it off. */
  HSTS_ENABLED: bool('true'),
  OIDC_ALLOWED_DOMAINS: list,
  REGISTRATION: z.enum(['invite', 'open', 'closed']).default('invite'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().default(3000),
  COLLAB_PORT: z.coerce.number().int().default(3001),
  /** Bytes or a size such as `64MB` (powers of 1024, as UPLOAD_MAX_SIZE). */
  BOARD_MAX_STATE_BYTES: z
    .string()
    .default('64MB')
    .transform(parseSize)
    .pipe(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)),
  BOARD_MAX_ELEMENTS: z.coerce
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .default(20_000),
  DATA_DIR: z.string().default('/data'),
  WEB_DIST: z.string().optional(),
  /** Largest file an upload may have: bytes or a size such as `500MB`, `20GB`; 0 = no limit. */
  UPLOAD_MAX_SIZE: z.string().default('20GB').transform(parseSize),
  /**
   * Space of the whole instance and default space of each person (decision 0081): bytes or a
   * size such as `500GB`, in powers of 1000 as Settings shows sizes; 0 = no limit. Set, they
   * win over Settings → Storage and lock it there.
   */
  STORAGE_LIMIT: z.string().transform(parseDecimalSize).optional(),
  STORAGE_LIMIT_PER_USER: z.string().transform(parseDecimalSize).optional(),
  /** Largest project archive an import accepts, compressed and uncompressed; 0 = no limit. */
  IMPORT_MAX_SIZE: z.string().default('20GB').transform(parseSize),
  /** Where files live: `local` (DATA_DIR/files) or any S3-compatible bucket. */
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  /** Empty for AWS; the MinIO, Garage or R2 address otherwise. */
  S3_ENDPOINT: z.url().optional(),
  S3_REGION: z.string().min(1).default('us-east-1'),
  S3_BUCKET: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  /** `true` for MinIO and most self-hosted S3 servers. */
  S3_FORCE_PATH_STYLE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /**
   * Browsers fetch originals, playable copies and video segments straight from the bucket, through
   * short-lived signed URLs, instead of through the server (#839). Off by default: the bucket must
   * be reachable from browsers and allow the instance's origin (CORS).
   */
  S3_PUBLIC_REDIRECT: bool('false'),
  /** The bucket's address as browsers reach it, when it differs from S3_ENDPOINT. */
  S3_PUBLIC_ENDPOINT: z.url().optional(),
  /**
   * Decode HEIC/HEIF photos (iPhone) to make thumbnails. HEVC is covered by patents in some
   * countries: set to `false` to store HEIC files without previews.
   */
  HEIC_PREVIEWS: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  /**
   * Thumbnails of camera RAW files (CR2, CR3, NEF, ARW, DNG, RAF, ORF, RW2) from the JPEG
   * preview the camera embedded, read with exiftool where the worker has it (decision 0048).
   */
  RAW_PREVIEWS: bool('true'),
  /** Thumbnails of page 1 of PDFs and their page count, with poppler where the worker has it. */
  PDF_PREVIEWS: bool('true'),
  /**
   * Playable H.264/AAC MP4 copies of videos browsers cannot play (ProRes, MKV, AVI, MXF, HEVC),
   * made by the worker when it has ffmpeg (decision 0048). `false` saves the storage they take.
   */
  VIDEO_PROXIES: bool('true'),
  /** Longest source, in seconds, that gets a copy; 0 = no limit. */
  VIDEO_PROXY_MAX_DURATION: z.coerce.number().int().min(0).default(7200),
  /**
   * Largest source that gets a copy: bytes or a size such as `500MB`, `20GB`; 0 = no limit,
   * the default (decision 0128): the cost of a copy follows the duration, not the bytes.
   */
  VIDEO_PROXY_MAX_SOURCE_SIZE: z.string().default('0').transform(parseSize),
  /**
   * Largest shorter side of a copy, in pixels (1080 makes 1920×1080 at most); never upscaled.
   * Unset: 1080 (decision 0128).
   */
  VIDEO_PROXY_RESOLUTION: z.coerce.number().int().min(144).max(2160).optional(),
  /**
   * Cap on the peak video bitrate of a copy, as ffmpeg reads it (`5M`, `2500k`). Unset: the
   * quality preset sets the rate of each size and frame rate (decision 0128).
   */
  VIDEO_PROXY_BITRATE: z
    .string()
    .regex(/^\d+(\.\d+)?[kKmM]?$/, 'Use a bitrate such as 5M or 2500k')
    .optional(),
  /**
   * Copies made at once by each worker. Each takes up to 4 GiB of address space (about 1 to
   * 2 GB of RAM in practice for 1080p) and VIDEO_PROXY_THREADS cores. Unset: 1 with libx264,
   * 2 with a hardware encoder (consumer NVIDIA cards allow a handful of sessions at once).
   */
  VIDEO_PROXY_CONCURRENCY: z.coerce.number().int().min(1).max(4).optional(),
  /**
   * `office`: a `worker` that only converts Office documents, beside the one that does the rest
   * (deploy/compose.office.yaml).
   */
  WORKER_QUEUES: z.enum(['all', 'office']).default('all'),
  /**
   * Hardware encoding of playable copies (#358): `auto` tries NVENC, QSV then VAAPI with a
   * one-second test encode when the worker starts; `none` keeps libx264. A copy the GPU fails
   * is made again with libx264.
   */
  VIDEO_PROXY_HWACCEL: z.enum(['auto', 'nvenc', 'qsv', 'vaapi', 'none']).default('auto'),
  /** Render node of QSV and VAAPI. */
  VIDEO_PROXY_VAAPI_DEVICE: z
    .string()
    .regex(/^\/dev\/[\w./-]+$/, 'Use a device path such as /dev/dri/renderD128')
    .default('/dev/dri/renderD128'),
  /**
   * Quality preset of playable copies (decision 0128): `light`, `balanced` or `high`. Set, it
   * wins over Settings → Video and locks the choice there.
   */
  VIDEO_QUALITY: z.enum(['light', 'balanced', 'high']).optional(),
  /**
   * Rungs of the video ladder made and stored, by shorter side: `480,720,1080`. Set, it wins
   * over Settings → Video and locks the choice there.
   */
  VIDEO_RENDITIONS: z
    .string()
    .regex(
      /^\s*(480|720|1080|2160)(\s*,\s*(480|720|1080|2160))*\s*$/,
      'Use rungs such as 480,720,1080',
    )
    .transform(
      (v) =>
        [...new Set(v.split(',').map((r) => r.trim()))] as Array<'480' | '720' | '1080' | '2160'>,
    )
    .optional(),
  /**
   * Renditions encoded while someone watches (decision 0128). Set, it wins over Settings →
   * Video and locks the switch there.
   */
  VIDEO_LIVE: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  /**
   * Live sessions at once, instead of the number the worker measures at start (decision
   * 0128); 0 turns live playback off. Set, it locks the control in Settings → Video.
   */
  VIDEO_LIVE_MAX_SESSIONS: z.coerce.number().int().min(0).max(64).optional(),
  /** Encoder threads of one copy; it runs at a lower priority (nice 10) than the web role. */
  VIDEO_PROXY_THREADS: z.coerce.number().int().min(1).max(16).default(2),
  /**
   * Map pictures of map cards and GPX files (decision 0053). The server fetches the tiles,
   * once per picture, when someone adds a map; viewers never contact the tile server. `false`
   * leaves map cards with the address and link only.
   */
  MAPS: bool('true'),
  /** Tile server, with `{z}`, `{x}` and `{y}`; mind the usage policy of the default one. */
  MAP_TILE_URL: z
    .string()
    .regex(
      /^https?:\/\/\S*\{z\}\S*\{x\}\S*\{y\}\S*$/,
      'Use an http(s) address with {z}, {x} and {y}',
    )
    .default('https://tile.openstreetmap.org/{z}/{x}/{y}.png'),
  /** Optional second source, fetched only by the server. */
  MAP_SATELLITE_TILE_URL: z
    .string()
    .regex(/^https?:\/\/\S*\{z\}\S*\{x\}\S*\{y\}\S*$/)
    .optional(),
  MAP_SATELLITE_TILE_ATTRIBUTION: z.string().min(1).max(200).default('Satellite'),
  /** Credit of the tiles, shown on every map picture. */
  MAP_TILE_ATTRIBUTION: z.string().min(1).max(200).default('© OpenStreetMap contributors'),
  /**
   * Address search for map cards: a Nominatim-compatible `/search` endpoint (for example
   * `https://nominatim.openstreetmap.org/search`). Unset: addresses are not looked up.
   */
  MAP_GEOCODER_URL: z.url().optional(),
  /**
   * Which peers may set X-Forwarded-For: `false`, or a comma-separated list of addresses,
   * CIDRs or the presets `loopback`, `linklocal`, `uniquelocal` (private networks, where a
   * reverse proxy normally sits). `true` trusts everyone and lets clients pick their address.
   */
  TRUST_PROXY: z
    .string()
    .default('loopback,linklocal,uniquelocal')
    .transform((v): boolean | string => (v === 'true' || v === 'false' ? v === 'true' : v)),
  /**
   * Host address compose.yaml publishes the ports on, handed in by compose. A loopback address
   * means only this machine reaches them, which the Server page's TRUST_PROXY check uses.
   */
  INKADRA_BIND: z.string().optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  /** Client addresses in request logs: personal data, so off unless asked for (#837). */
  LOG_CLIENT_IP: bool('false'),
  /** Bearer token of GET /metrics (Prometheus); unset, the endpoint does not exist (#817). */
  METRICS_TOKEN: z.string().min(32, 'METRICS_TOKEN must be at least 32 characters').optional(),

  /** Sign in with Google: OAuth client of type "Web application" in Google Cloud. */
  GOOGLE_CLIENT_ID: optional,
  GOOGLE_CLIENT_SECRET: optional,
  /** Comma-separated domains (`studio.it`) whose Google accounts may sign in; empty = any. */
  GOOGLE_ALLOWED_DOMAINS: list,
  /** One generic OpenID Connect provider (Authentik, Keycloak, Authelia, Pocket ID…). */
  OIDC_NAME: z.string().min(1).max(40).default('SSO'),
  /** The provider's `.well-known/openid-configuration` address. */
  OIDC_DISCOVERY_URL: z.url().optional(),
  OIDC_CLIENT_ID: optional,
  OIDC_CLIENT_SECRET: optional,
  OIDC_SCOPES: z.string().default('openid email profile'),
  /** Link OIDC sign-ins to existing accounts with the same email. Only if the provider checks emails. */
  OIDC_TRUST_EMAIL: bool('false'),
  /** `smtp://user:password@host:587` or `smtps://…:465`. Without it no email is sent. */
  SMTP_URL: optional,
  MAIL_FROM: optional,
  /** Chrome extension ids allowed to ask for a token (`https://<id>.chromiumapp.org/`). */
  CLIPPER_EXTENSION_IDS: list,

  /**
   * At start, gives every project with shooting days or a crew its Production board and moves
   * its days there (decision 0123). `false` skips it; it runs at the next start set to `true`.
   */
  PRODUCTION_BOARD_MOVE: bool('true'),
  /**
   * At start, when migrations are pending on a database that has data, a database backup is
   * written first and the server refuses to migrate if it fails (#805). `true` skips it.
   */
  SKIP_PRE_MIGRATION_BACKUP: bool('false'),
  /** Where backups are written (#899); default `DATA_DIR/backups`. Another disk or mount. */
  BACKUP_DIR: optional,
  /**
   * A bucket the archives are copied to once written and verified (#899), whatever
   * STORAGE_DRIVER is; it replaces the copy to `backups/` of the files bucket. Keys only here,
   * never in the database.
   */
  BACKUP_S3_ENDPOINT: z.url().optional(),
  BACKUP_S3_REGION: z.string().min(1).default('us-east-1'),
  BACKUP_S3_BUCKET: optional,
  BACKUP_S3_ACCESS_KEY_ID: optional,
  BACKUP_S3_SECRET_ACCESS_KEY: optional,
  /** Folder of the archives in that bucket, ending with `/`. */
  // The first folder in lower-case letters only, as every storage key (`checkKey`).
  BACKUP_S3_PREFIX: z
    .string()
    .regex(/^[a-z]+\/([A-Za-z0-9._-]+\/)*$/, 'A folder such as backups/ or inkadra/backups/')
    .default('backups/'),
  BACKUP_S3_FORCE_PATH_STYLE: bool('false'),
  /**
   * An age recipient (`age1…`, from `age-keygen`): the copies in the bucket are encrypted to it
   * and named `….zip.age`; the archives in the backup folder stay plain. Without it the copies
   * are plain zip files, with a warning at start. Never the value in a message.
   */
  BACKUP_AGE_RECIPIENT: z
    .string()
    .trim()
    .refine((r) => {
      try {
        new Encrypter().addRecipient(r);
        return true;
      } catch {
        return false;
      }
    }, 'Not an age recipient: the public key age-keygen prints, starting with age1')
    .optional(),
  /** The file with the age identity (`AGE-SECRET-KEY-1…`), read only to restore an encrypted copy. */
  BACKUP_AGE_IDENTITY_FILE: optional,

  /**
   * The mobile viewfinder's photos, camera packages and lens checks (decision 0158): without it
   * their routes do not exist and the capability is not advertised. Off until the release, which
   * turns the default to `true` here.
   */
  VIEWFINDER: bool('false'),

  /**
   * The public demo (decision 0084): "Try the demo" makes a sandbox without an account, which
   * goes after DEMO_TTL with its files. Off by default; on, everything that could be abused is
   * closed (see `demoConfig`).
   */
  DEMO_MODE: bool('false'),
  /** How long a sandbox lives: `1h`, `30m`, `90s` or seconds. */
  DEMO_TTL: z.string().default('1h').transform(parseDuration),
  /** Space of each sandbox, in powers of 1000 as the storage limits. */
  DEMO_STORAGE: z.string().default('100MB').transform(parseDecimalSize),
  /** Sandboxes open at once; the button says to come back later past it. */
  DEMO_MAX_SANDBOXES: z.coerce.number().int().min(1).max(10_000).default(50),
  /** Cloudflare Turnstile on "Try the demo", checked by the server; both or neither. */
  TURNSTILE_SITE_KEY: optional,
  TURNSTILE_SECRET: optional,
});

const UNITS: Record<string, number> = {
  '': 1,
  B: 1,
  K: 1024,
  M: 1024 ** 2,
  G: 1024 ** 3,
  T: 1024 ** 4,
};

/** Parses `1048576`, `500MB`, `20 GB` or `2TiB` into bytes, with binary multiples. */
export function parseSize(value: string, ctx: z.RefinementCtx, base = 1024): number {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([KMGT]?)(?:I?B)?\s*$/i.exec(value);
  const unit = UNITS[m?.[2]?.toUpperCase() ?? ''];
  if (!m || unit === undefined) {
    ctx.addIssue({ code: 'custom', message: 'Use bytes or a size such as 500MB or 20GB' });
    return z.NEVER;
  }
  const power = Math.round(Math.log(unit) / Math.log(1024));
  return Math.floor(Number(m[1]) * base ** power);
}

/** As parseSize, with `500GB` meaning 500 × 1000³ bytes: the storage limits (decision 0081). */
export function parseDecimalSize(value: string, ctx: z.RefinementCtx): number {
  return parseSize(value, ctx, 1000);
}

/** Parses `1h`, `30m`, `90s` or plain seconds into milliseconds; at least one minute. */
export function parseDuration(value: string, ctx: z.RefinementCtx): number {
  const m = /^\s*(\d+)\s*([smh]?)\s*$/i.exec(value);
  const unit: Record<string, number> = { '': 1000, s: 1000, m: 60_000, h: 3_600_000 };
  const ms = m ? Number(m[1]) * (unit[m[2]?.toLowerCase() ?? ''] ?? 0) : 0;
  if (!m || !(ms >= 60_000)) {
    ctx.addIssue({
      code: 'custom',
      message: 'Use a duration of a minute or more, such as 1h or 30m',
    });
    return z.NEVER;
  }
  return ms;
}

export type Config = z.infer<typeof Env>;

/** Largest file of a demo sandbox, whatever UPLOAD_MAX_SIZE says. */
export const DEMO_FILE_MAX = 10_000_000;

/**
 * The demo closes what a stranger could abuse, whatever the environment says (decision 0084):
 * no email, sign-in, feedback relay, maps or heavy media tools; the CSP enforced; files of
 * 10 MB at most and a sandbox's space as everyone's limit.
 */
export function demoConfig(c: Config): Config {
  if (!c.DEMO_MODE) return c;
  return {
    ...c,
    CSP_ENFORCE: true,
    REGISTRATION: 'closed',
    UPLOAD_MAX_SIZE:
      c.UPLOAD_MAX_SIZE > 0 ? Math.min(c.UPLOAD_MAX_SIZE, DEMO_FILE_MAX) : DEMO_FILE_MAX,
    STORAGE_LIMIT_PER_USER: c.DEMO_STORAGE,
    VIDEO_PROXIES: false,
    RAW_PREVIEWS: false,
    HEIC_PREVIEWS: false,
    PDF_PREVIEWS: false,
    MAPS: false,
    MAP_GEOCODER_URL: undefined,
    MAP_SATELLITE_TILE_URL: undefined,
    SMTP_URL: undefined,
    MAIL_FROM: undefined,
    FEEDBACK_RELAY_URL: '',
    FEEDBACK_GITHUB_TOKEN: undefined,
    GOOGLE_CLIENT_ID: undefined,
    GOOGLE_CLIENT_SECRET: undefined,
    OIDC_CLIENT_ID: undefined,
    OIDC_CLIENT_SECRET: undefined,
    OIDC_DISCOVERY_URL: undefined,
    CLIPPER_EXTENSION_IDS: [],
  };
}

/**
 * The folders of stored files in storage (`storage.ts`): originals (and the tus uploads next
 * to them), thumbnails and other copies, feedback attachments. Nothing else may write there.
 */
export const STORAGE_PREFIXES = ['originals/', 'variants/', 'feedback/'] as const;

/**
 * An empty variable is an unset one: compose.yaml hands the container every line of .env, so
 * `OIDC_SCOPES=` must mean the default, not an empty value. FEEDBACK_RELAY_URL is the one
 * where empty means something: no relay.
 */
function withoutEmpty(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([key, value]) => value !== '' || key === 'FEEDBACK_RELAY_URL'),
  );
}

/** Secrets printed in this repository (CONTRIBUTING.md, the end-to-end tests). */
const EXAMPLE_SECRETS = new Set([
  'change-me-to-32-random-characters-or-more',
  'e2e-only-secret-e2e-only-secret-e2e-only',
]);

/** True for an example value or one with too few different characters to be random. */
export function isWeakSecret(secret: string) {
  return (
    EXAMPLE_SECRETS.has(secret) ||
    secret.toLowerCase().includes('change-me') ||
    new Set(secret).size < 8
  );
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.superRefine((c, ctx) => {
    if (c.STORAGE_DRIVER === 's3' && !c.S3_BUCKET)
      ctx.addIssue({
        code: 'custom',
        path: ['S3_BUCKET'],
        message: 'Required with STORAGE_DRIVER=s3',
      });
    for (const [a, b] of [
      ['BACKUP_S3_ACCESS_KEY_ID', 'BACKUP_S3_SECRET_ACCESS_KEY'],
      ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
      ['OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET'],
      ['OIDC_CLIENT_ID', 'OIDC_DISCOVERY_URL'],
    ] as const) {
      if (Boolean(c[a]) !== Boolean(c[b]))
        ctx.addIssue({
          code: 'custom',
          path: [c[a] ? b : a],
          message: `Set together with ${c[a] ? a : b}`,
        });
    }
    // Archives among the stored files would be listed, cleaned up or served as files (#899).
    if (STORAGE_PREFIXES.some((p) => c.BACKUP_S3_PREFIX.startsWith(p)))
      ctx.addIssue({
        code: 'custom',
        path: ['BACKUP_S3_PREFIX'],
        message: `Not inside the folders of stored files (${STORAGE_PREFIXES.join(', ')})`,
      });
    // Never the value in the message. AUTH_SECRET_PREVIOUS may be weak: it only keeps values
    // sealed with the old secret readable, the way out of a weak one (see configuration.md).
    if (c.NODE_ENV === 'production' && isWeakSecret(c.AUTH_SECRET))
      ctx.addIssue({
        code: 'custom',
        path: ['AUTH_SECRET'],
        message:
          'Too easy to guess (an example value or too few different characters): generate one ' +
          'with `openssl rand -hex 32`. To keep two-factor secrets and sealed tokens readable, ' +
          'move the old value to AUTH_SECRET_PREVIOUS',
      });
    if (c.SMTP_URL && !c.MAIL_FROM)
      ctx.addIssue({ code: 'custom', path: ['MAIL_FROM'], message: 'Required with SMTP_URL' });
    if (Boolean(c.TURNSTILE_SITE_KEY) !== Boolean(c.TURNSTILE_SECRET))
      ctx.addIssue({
        code: 'custom',
        path: [c.TURNSTILE_SITE_KEY ? 'TURNSTILE_SECRET' : 'TURNSTILE_SITE_KEY'],
        message: 'Set together with the other Turnstile key',
      });
    // A public demo without its bot check would hand sandboxes to anyone: it does not start.
    if (c.DEMO_MODE && c.NODE_ENV === 'production' && !c.TURNSTILE_SECRET)
      ctx.addIssue({
        code: 'custom',
        path: ['TURNSTILE_SECRET'],
        message: 'Required with DEMO_MODE in production, with TURNSTILE_SITE_KEY',
      });
  }).safeParse(withoutEmpty(env));
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid configuration:\n${lines.join('\n')}\nSee .env.example.`);
  }
  return demoConfig(parsed.data);
}

const version = process.env.INKADRA_VERSION || '0.1.0-dev';
export const VERSION =
  version === 'edge' && process.env.INKADRA_REVISION
    ? `edge-${process.env.INKADRA_REVISION.slice(0, 7)}`
    : version;
