import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Database contract. Changes go through a migration generated with `pnpm db:generate`
 * and reviewed in the Integrazione PR (see CONTRIBUTING.md).
 */

const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => 'bytea',
  toDriver: (value) => Buffer.from(value),
  fromDriver: (value) => new Uint8Array(value),
});

/**
 * Fractional-index keys (`fractional-indexing`) compare by code unit, so the database must order
 * them by bytes too, whatever the collation of the instance (`en_US.UTF-8` folds case).
 */
const position = () =>
  customType<{ data: string }>({ dataType: () => 'text COLLATE "C"' })('position').notNull();

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

// Auth (tables required by Better Auth, with Inkadra fields) ------------------

export const user = pgTable('user', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  role: text('role', { enum: ['admin', 'member'] })
    .notNull()
    .default('member'),
  locale: text('locale'),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  /** Per-account choice over `membersCanCreateProjects`; null follows the instance (0041). */
  canCreateProjects: boolean('can_create_projects'),
  /** Storage limit of this account in bytes (decision 0081): null follows the instance, 0 none. */
  storageLimit: bigint('storage_limit', { mode: 'number' }),
  twoFactorEnabled: boolean('two_factor_enabled').notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** One bounded normalized avatar per account, replaced atomically and cascaded on removal. */
export const userAvatar = pgTable('user_avatar', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  version: uuid('version').notNull(),
  image: bytea('image').notNull(),
});

export const session = pgTable(
  'session',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    token: text('token').notNull().unique(),
    transport: text('transport').notNull().default('https'),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('session_user_idx').on(t.userId), index('session_expires_idx').on(t.expiresAt)],
);

export const account = pgTable(
  'account',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
    scope: text('scope'),
    password: text('password'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('account_user_idx').on(t.userId)],
);

export const verification = pgTable(
  'verification',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('verification_identifier_idx').on(t.identifier),
    index('verification_expires_idx').on(t.expiresAt),
  ],
);

/** TOTP secret and backup codes (Better Auth two-factor plugin; both stored encrypted). */
export const twoFactor = pgTable(
  'two_factor',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    secret: text('secret').notNull(),
    backupCodes: text('backup_codes').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    verified: boolean('verified').notNull().default(true),
    failedVerificationCount: integer('failed_verification_count').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
  },
  (t) => [index('two_factor_user_idx').on(t.userId), index('two_factor_secret_idx').on(t.secret)],
);

/**
 * Bearer tokens for the browser clipper, the mobile app and scripts. Only a SHA-256 of the
 * token is kept.
 */
export const personalToken = pgTable(
  'personal_token',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    client: text('client', { enum: ['clipper', 'mobile'] }),
    /** What the token may call (decision 0137): `full`, or `clip` for the Clipper's routes only. */
    scope: text('scope', { enum: ['full', 'clip'] })
      .notNull()
      .default('full'),
    tokenHash: text('token_hash').notNull().unique(),
    prefix: text('prefix').notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: createdAt(),
    /** Token proof (decision 0113): names the key; null until the token asks for one. */
    proofKeyId: text('proof_key_id').unique(),
    /** The proof key, sealed with AUTH_SECRET. */
    proofKey: text('proof_key'),
  },
  (t) => [index('personal_token_user_idx').on(t.userId)],
);

/**
 * Hashes of revoked tokens, kept 30 days to tell their holder why (decision 0099). Revoking
 * still deletes the `personal_token` row, so no token query can forget this table.
 */
export const revokedToken = pgTable(
  'revoked_token',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    reason: text('reason', { enum: ['token_revoked', 'account_deactivated'] }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('revoked_token_revoked_at_idx').on(t.revokedAt),
    index('revoked_token_user_idx').on(t.userId),
  ],
);

/**
 * Asset ids made from a clientAssetId (decision 0097). The row outlives its asset on
 * purpose: an id whose asset was deleted is never made again by a blind retry. The purge
 * of an unfinished upload removes both, so that one may start again. No key to `asset`.
 */
export const clientAsset = pgTable('client_asset', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
});

// Instance -------------------------------------------------------------------

/** Instance-wide settings and one-time markers (key `setup`: the first account was claimed). */
export const instanceSetting = pgTable('instance_setting', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<Record<string, unknown>>().notNull(),
  updatedAt: updatedAt(),
});

// Projects, boards, permissions ---------------------------------------------

const roleEnum = ['owner', 'editor', 'commenter', 'viewer'] as const;

export const project = pgTable('project', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  iconShape: text('icon_shape', {
    enum: [
      'diamond',
      'circle',
      'triangle',
      'square',
      'hexagon',
      'star',
      'pentagon',
      'cross',
      'octagon',
      'drop',
      'moon',
      'clapperboard',
    ],
  })
    .notNull()
    .default('circle'),
  iconEmoji: text('icon_emoji'),
  iconColor: text('icon_color', {
    enum: ['blue', 'orange', 'purple', 'green', 'neutral', 'teal', 'yellow', 'red', 'pink'],
  })
    .notNull()
    .default('neutral'),
  position: position(),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  type: text('type'),
  /** IANA zone of the shooting times; null when never set (read as UTC by the calendar feed). */
  timeZone: text('time_zone'),
  shootingStart: date('shooting_start'),
  shootingEnd: date('shooting_end'),
  createdBy: uuid('created_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const projectMember = pgTable(
  'project_member',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: text('role', { enum: roleEnum }).notNull(),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
    /**
     * When the membership ends (decision 0041). Access checks ignore it from then on; the
     * sweep removes the row. Never set for owners.
     */
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    /** Set once the "expires soon" notification went out for the current `expiresAt`. */
    expiryWarnedAt: timestamp('expiry_warned_at', { withTimezone: true }),
    /**
     * The project's place in this person's own list (decision 0134); null reads as
     * `project.position` (rows restored from an older backup).
     */
    position: customType<{ data: string }>({ dataType: () => 'text COLLATE "C"' })('position'),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.userId] }),
    index('project_member_user_idx').on(t.userId),
    index('project_member_expires_idx').on(t.expiresAt).where(sql`${t.expiresAt} is not null`),
    check('project_member_owner_no_expiry', sql`${t.role} <> 'owner' or ${t.expiresAt} is null`),
  ],
);

export const projectPin = pgTable(
  'project_pin',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.projectId] }),
    foreignKey({
      columns: [t.projectId, t.userId],
      foreignColumns: [projectMember.projectId, projectMember.userId],
    }).onDelete('cascade'),
  ],
);

/** Personal project groups (decision 0056): how one person sorts their list, never access. */
export const projectGroup = pgTable(
  'project_group',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    color: text('color', {
      enum: ['blue', 'orange', 'purple', 'green', 'teal', 'pink'],
    }).notNull(),
    position: position(),
    collapsed: boolean('collapsed').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('project_group_user_idx').on(t.userId),
    // Target of the item foreign key: a group only ever holds its own person's projects.
    unique('project_group_id_user_key').on(t.id, t.userId),
  ],
);

/** A project in one of its member's groups: at most one group per person and project. */
export const projectGroupItem = pgTable(
  'project_group_item',
  {
    userId: uuid('user_id').notNull(),
    projectId: uuid('project_id').notNull(),
    groupId: uuid('group_id').notNull(),
    position: position(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.projectId] }),
    index('project_group_item_group_idx').on(t.groupId),
    // Leaving the project takes it out of the group; dissolving the group frees its projects.
    foreignKey({
      name: 'project_group_item_member_fk',
      columns: [t.projectId, t.userId],
      foreignColumns: [projectMember.projectId, projectMember.userId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'project_group_item_group_fk',
      columns: [t.groupId, t.userId],
      foreignColumns: [projectGroup.id, projectGroup.userId],
    }).onDelete('cascade'),
  ],
);

export const board = pgTable(
  'board',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    parentBoardId: uuid('parent_board_id'),
    kind: text('kind', { enum: ['board', 'moodboard', 'storyboard', 'production'] })
      .notNull()
      .default('board'),
    /**
     * The optional views that are on (decision 0121); null on boards from before it, whose
     * views follow from their kind and content.
     */
    views: jsonb('views').$type<import('@inkadra/shared').BoardOptionalView[]>(),
    title: text('title').notNull(),
    position: position(),
    coverAssetId: uuid('cover_asset_id').references(() => asset.id, { onDelete: 'set null' }),
    /** Board card icon (symbol or emoji and colour, as projects); null = the default icon. */
    icon: jsonb('icon').$type<import('@inkadra/shared').Board['icon']>(),
    docSchemaVersion: integer('doc_schema_version').notNull().default(1),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({ columns: [t.parentBoardId], foreignColumns: [t.id] }).onDelete('cascade'),
    index('board_project_idx').on(t.projectId),
    index('board_parent_idx').on(t.parentBoardId),
    index('board_cover_asset_idx').on(t.coverAssetId).where(sql`${t.coverAssetId} is not null`),
    // Exactly one root board per project.
    uniqueIndex('board_root_uq').on(t.projectId).where(sql`${t.parentBoardId} is null`),
    // One Production board per project, trashed ones included (decision 0123): a deleted one is
    // brought back with its days, never made a second time.
    uniqueIndex('board_production_uq').on(t.projectId).where(sql`${t.kind} = 'production'`),
  ],
);

/** Overrides the inherited project role on a board and its sub-boards. */
export const boardGrant = pgTable(
  'board_grant',
  {
    boardId: uuid('board_id')
      .notNull()
      .references(() => board.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: text('role', { enum: roleEnum }).notNull(),
    grantedBy: uuid('granted_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    /** When the grant ends and the inherited role applies again (decision 0041). */
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    expiryWarnedAt: timestamp('expiry_warned_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.boardId, t.userId] }),
    index('board_grant_user_idx').on(t.userId),
    index('board_grant_expires_idx').on(t.expiresAt).where(sql`${t.expiresAt} is not null`),
    check('board_grant_owner_no_expiry', sql`${t.role} <> 'owner' or ${t.expiresAt} is null`),
  ],
);

/**
 * Invitations to a project, a board or (from administrators) the instance alone. The token is
 * looked up by its SHA-256. For `link` invitations `tokenSealed` keeps it encrypted with a key
 * derived from AUTH_SECRET, so the people who manage it can copy the link again; `email`
 * invitations get a new token when they are sent again, so they keep none.
 */
export const invitation = pgTable(
  'invitation',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind', { enum: ['email', 'link'] }).notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    tokenSealed: text('token_sealed'),
    email: text('email'),
    projectId: uuid('project_id').references(() => project.id, { onDelete: 'cascade' }),
    boardId: uuid('board_id').references(() => board.id, { onDelete: 'cascade' }),
    role: text('role', { enum: roleEnum }),
    invitedBy: uuid('invited_by').references(() => user.id, { onDelete: 'set null' }),
    uses: integer('uses').notNull().default(0),
    maxUses: integer('max_uses'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** When the role given by accepting ends; copied to the membership or grant (0041). */
    accessExpiresAt: timestamp('access_expires_at', { withTimezone: true }),
    lastSentAt: timestamp('last_sent_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index('invitation_project_idx').on(t.projectId),
    index('invitation_board_idx').on(t.boardId),
    index('invitation_inviter_created_idx')
      .on(t.invitedBy, t.createdAt)
      .where(sql`${t.invitedBy} is not null`),
    index('invitation_expires_idx').on(t.expiresAt),
    index('invitation_revoked_idx').on(t.revokedAt).where(sql`${t.revokedAt} is not null`),
    index('invitation_access_expires_idx')
      .on(t.accessExpiresAt)
      .where(sql`${t.accessExpiresAt} is not null`),
  ],
);

/** Latest Yjs state of a board (a full update, compacted on store). */
export const boardDoc = pgTable(
  'board_doc',
  {
    boardId: uuid('board_id')
      .primaryKey()
      .references(() => board.id, { onDelete: 'cascade' }),
    state: bytea('state').notNull(),
    schemaVersion: integer('schema_version').notNull(),
    size: integer('size').notNull(),
    updatedAt: updatedAt(),
    /** When board_element_index was last rebuilt from `state`; null = never (backfill). */
    indexedAt: timestamp('indexed_at', { withTimezone: true }),
    /**
     * Navigation counts of `state`, written with the index; valid only while `indexed_at` is not
     * older than `updated_at`, otherwise readers decode the document.
     */
    counts: jsonb('counts').$type<Omit<import('@inkadra/shared').BoardCount, 'boardId'>>(),
    /** Open assigned to-do items of `state`, written with the index under the same rule (#803). */
    tasks: jsonb('tasks').$type<import('../board-preview.ts').OpenTask[]>(),
    /** Cards in the unsorted tray of `state`, written with the index under the same rule. */
    unsorted: jsonb('unsorted').$type<{ count: number; assetIds: string[] }>(),
    /**
     * board_asset holds the files of `state` (decision 0148). False only on documents stored
     * before it existed, until the backfill indexes them; their project keeps the old file
     * rule meanwhile.
     */
    filesIndexed: boolean('files_indexed').notNull().default(true),
  },
  (t) => [
    // The index backfill of every collab process looks for these at start and hourly (#814),
    // and for boards indexed before their tasks were stored (#803).
    index('board_doc_unindexed_idx')
      .on(t.boardId)
      .where(sql`${t.indexedAt} is null or ${t.indexedAt} < ${t.updatedAt} or ${t.tasks} is null`),
    // Empty once the files of every document are in board_asset (decision 0148).
    index('board_doc_files_unindexed_idx').on(t.boardId).where(sql`not ${t.filesIndexed}`),
  ],
);

/**
 * Fencing token of the collab lease (collab-epoch.ts): one row, the epoch of the newest collab
 * process. A board document is written only by a process whose epoch is not older.
 */
export const collabEpoch = pgTable(
  'collab_epoch',
  {
    id: integer('id').primaryKey(),
    epoch: integer('epoch').notNull(),
  },
  (t) => [check('collab_epoch_single_row', sql`${t.id} = 1`)],
);

/**
 * Searchable view of the elements of each board, rebuilt from the Yjs document whenever it is
 * stored (docs/decisions/0012). Never edited directly: the document is the source.
 */
export const boardElementIndex = pgTable(
  'board_element_index',
  {
    boardId: uuid('board_id')
      .notNull()
      .references(() => board.id, { onDelete: 'cascade' }),
    elementId: text('element_id').notNull(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    /** Short label for results: title, shot label, file name. */
    title: text('title').notNull().default(''),
    /** Every searchable text of the element, title included, one space apart. */
    text: text('text').notNull().default(''),
    /** Lower case. */
    tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
    /** Lower case tags prefixed with U+0001 for GIN trigram prefix search; empty when no tags. */
    tagsText: text('tags_text').notNull().default(''),
    assetId: uuid('asset_id'),
    /** A few plain fields for views across boards (frames: label, scene, status). */
    data: jsonb('data').$type<Record<string, unknown>>(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.boardId, t.elementId] }),
    index('board_element_index_project_idx').on(t.projectId),
    index('board_element_index_text_idx').using('gin', t.text.op('gin_trgm_ops')),
    index('board_element_index_tags_idx').using('gin', t.tags),
    index('board_element_index_tags_text_idx')
      .using('gin', t.tagsText.op('gin_trgm_ops'))
      .where(sql`${t.tagsText} <> ''`),
    // Largest files and the Server page find the cards of a file (#814).
    index('board_element_index_asset_idx').on(t.assetId).where(sql`${t.assetId} is not null`),
  ],
);

/**
 * The files each board document shows (decision 0148): cards, pictures in notes, the animatic's
 * sound. Rebuilt with board_element_index from the document, which stays the source. Who may
 * open a file follows the boards that show it. No key to `asset`: a document may name any id.
 */
export const boardAsset = pgTable(
  'board_asset',
  {
    boardId: uuid('board_id')
      .notNull()
      .references(() => board.id, { onDelete: 'cascade' }),
    assetId: uuid('asset_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.boardId, t.assetId] }),
    index('board_asset_asset_idx').on(t.assetId),
  ],
);

/**
 * Files someone who may download them placed on a board (decision 0150): the index records a
 * newly shown file in board_asset only when it is approved here, was uploaded to the board, or
 * the board already showed it. A row is used up once the index records the file.
 */
export const boardAssetApproval = pgTable(
  'board_asset_approval',
  {
    boardId: uuid('board_id')
      .notNull()
      .references(() => board.id, { onDelete: 'cascade' }),
    assetId: uuid('asset_id').notNull(),
    approvedBy: uuid('approved_by').references(() => user.id, { onDelete: 'set null' }),
    approvedAt: timestamp('approved_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.boardId, t.assetId] }),
    index('board_asset_approval_approved_by_idx')
      .on(t.approvedBy)
      .where(sql`${t.approvedBy} is not null`),
  ],
);

// Files ----------------------------------------------------------------------

export const asset = pgTable(
  'asset',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['image', 'video', 'audio', 'file'] }).notNull(),
    mime: text('mime').notNull(),
    filename: text('filename').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    sha256: text('sha256'),
    storageKey: text('storage_key').notNull(),
    width: integer('width'),
    height: integer('height'),
    durationMs: integer('duration_ms'),
    /** First video and audio streams of a video, as ffprobe names their codecs. */
    videoCodec: text('video_codec'),
    audioCodec: text('audio_codec'),
    frameRate: real('frame_rate'),
    /**
     * What the probe of a video said beyond its codecs (decision 0128): HDR transfer, bits,
     * pixel format, interlacing, rotation. Live playback reads it to tell whether the source
     * can be encoded in real time. Null for older videos and other files.
     */
    mediaInfo: jsonb('media_info').$type<{
      hdr: 'pq' | 'hlg' | null;
      bits: number;
      pixelFormat: string | null;
      interlaced: boolean;
      rotated: boolean;
    }>(),
    /**
     * The playable MP4 copy of a video browsers cannot play (decision 0048): null when none is
     * needed. Its file is the `proxy` row of `asset_variant`.
     */
    proxyStatus: text('proxy_status', {
      enum: ['queued', 'processing', 'ready', 'failed', 'skipped'],
    }),
    proxyProgress: integer('proxy_progress'),
    /** Pages of a PDF, when poppler could read it. */
    pageCount: integer('page_count'),
    /** The route of a GPX file (decision 0053). */
    track: jsonb('track').$type<import('@inkadra/shared').AssetTrack>(),
    status: text('status', { enum: ['pending', 'processing', 'ready', 'failed'] })
      .notNull()
      .default('pending'),
    exif: jsonb('exif').$type<Record<string, unknown>>(),
    palette: jsonb('palette').$type<string[]>(),
    /** The worker wrote moving thumbnails beside the posters (`<size>-animated.webp`). */
    animated: boolean('animated').notNull().default(false),
    sourceUrl: text('source_url'),
    createdBy: uuid('created_by').references(() => user.id, { onDelete: 'set null' }),
    /**
     * The board the file was uploaded to, whose people may open it until a board shows it
     * (decision 0148); null for files of the project itself and older files. No key: a board
     * that is gone simply gives nobody a role.
     */
    boardId: uuid('board_id'),
    /** Came with an imported project: the author's name there, display-only (decision 0037). */
    importedAuthor: text('imported_author'),
    createdAt: createdAt(),
  },
  (t) => [
    index('asset_project_idx').on(t.projectId),
    index('asset_sha_idx').on(t.sha256),
    // Storage limits add up the files of the uploader at each new file (decision 0081).
    index('asset_created_by_idx').on(t.createdBy),
    // Hourly sweeps of unfinished uploads, stalled jobs and stuck proxies (#814).
    index('asset_unfinished_idx')
      .on(t.status, t.createdAt)
      .where(sql`${t.status} in ('pending', 'processing')`),
    index('asset_proxy_pending_idx')
      .on(t.createdAt)
      .where(sql`${t.proxyStatus} in ('queued', 'processing')`),
  ],
);

/**
 * Running totals of stored bytes per uploader (#799), kept by triggers on `asset`,
 * `asset_variant` and `asset_rendition` that update each total once per statement (migration
 * 0052, with the unlogged `storage_total_gone` they use within a statement, not a Drizzle table)
 * and reconciled daily: storage limits
 * read them instead of adding up every file. Counts files in every status, as a new upload
 * does; one row has no person (files whose uploader was deleted).
 */
export const storageTotal = pgTable(
  'storage_total',
  {
    userId: uuid('user_id').references(() => user.id, { onDelete: 'cascade' }),
    /** Originals and their copies: what a person's limit counts. */
    bytes: bigint('bytes', { mode: 'number' }).notNull().default(0),
    /** Originals still arriving, at their declared size (part of `bytes`). */
    pendingBytes: bigint('pending_bytes', { mode: 'number' }).notNull().default(0),
    /** Rungs of video ladders: the instance total only (decision 0128). */
    renditionBytes: bigint('rendition_bytes', { mode: 'number' }).notNull().default(0),
  },
  (t) => [unique('storage_total_user_unique').on(t.userId).nullsNotDistinct()],
);

export const assetVariant = pgTable(
  'asset_variant',
  {
    assetId: uuid('asset_id')
      .notNull()
      .references(() => asset.id, { onDelete: 'cascade' }),
    /**
     * A WebP thumbnail width, `proxy`: the playable copy of a video or audio file (decision
     * 0048), or `waveform`: the peaks of an audio file as JSON (#327). The last two are not
     * thumbnails and never listed with them (`isThumbnail`).
     */
    size: text('size', { enum: ['256', '512', '1024', '2048', 'proxy', 'waveform'] }).notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    storageKey: text('storage_key').notNull(),
    /** Null for WebP thumbnails. */
    mime: text('mime'),
    /** Bytes of the file; null for thumbnails written before it was recorded. */
    bytes: bigint('bytes', { mode: 'number' }),
  },
  (t) => [primaryKey({ columns: [t.assetId, t.size] })],
);

/**
 * One rung of the H.264 ladder of a video (decision 0128): a fragmented MP4 played on its own
 * or through its byte-range HLS playlist. Copies made before the ladder stay `proxy` rows of
 * `asset_variant`.
 */
export const assetRendition = pgTable(
  'asset_rendition',
  {
    assetId: uuid('asset_id')
      .notNull()
      .references(() => asset.id, { onDelete: 'cascade' }),
    /** The rung by shorter side; its real height is `height` (never upscaled). */
    name: text('name', { enum: ['480', '720', '1080', '2160'] }).notNull(),
    status: text('status', { enum: ['queued', 'processing', 'ready', 'failed'] }).notNull(),
    /** Percent done while `processing`. */
    progress: integer('progress'),
    width: integer('width'),
    height: integer('height'),
    /** RFC 6381 codecs of the file: `avc1.640028,mp4a.40.2`. */
    codecs: text('codecs'),
    /** Average bitrate of the file, bit/s. */
    bitrate: integer('bitrate'),
    /** Highest bitrate of one fragment, bit/s: `BANDWIDTH` in the master playlist. */
    peakBitrate: integer('peak_bitrate'),
    frameRate: real('frame_rate'),
    bytes: bigint('bytes', { mode: 'number' }),
    /** `variants/<assetId>/r<gen>-<name>.mp4`, written once; null until ready. */
    storageKey: text('storage_key'),
    /** The byte-range HLS media playlist of the file, with relative URIs. */
    playlist: text('playlist'),
    /** What made it: `h264/<preset>/<version>`; regeneration redoes rows of another recipe. */
    recipe: text('recipe').notNull(),
    /** `qsv`, `nvenc`, `vaapi`, `software`, `<backend>+cpu-decode`. */
    encoder: text('encoder'),
    /** Milliseconds the encode took: the speed the Video page estimates from. */
    encodeMs: integer('encode_ms'),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.assetId, t.name] })],
);

// Review and sharing (docs/decisions/0013) -------------------------------------

/**
 * Comments on a board (`element_id` null) or one of its cards. A reply points to the first
 * comment of its thread on the same board; replies have no replies. The author is an account,
 * a guest of a share link, or nobody once the account is deleted. `mentions` holds the user ids
 * written as `@{id}` in the body that could read the board when it was saved.
 *
 * `share_link_id` is the audience among guests: set on everything a guest writes (their link)
 * and on `everyone` threads the team limits to one link. Guests read `everyone` threads whose
 * link is null or theirs, and replies whose link is null or theirs. It cascades: a comment
 * never outlives its link, so it can never fall back to "every link".
 */
export const comment = pgTable(
  'comment',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    boardId: uuid('board_id')
      .notNull()
      .references(() => board.id, { onDelete: 'cascade' }),
    elementId: text('element_id'),
    threadId: uuid('thread_id'),
    authorId: uuid('author_id').references(() => user.id, { onDelete: 'set null' }),
    /** A guest of `share_link_id` (composite foreign key). */
    authorGuestId: uuid('author_guest_id'),
    shareLinkId: uuid('share_link_id').references(() => shareLink.id, { onDelete: 'cascade' }),
    /** Came with an imported project: the author's name there, display-only (decision 0037). */
    importedAuthor: text('imported_author'),
    body: text('body').notNull(),
    mentions: uuid('mentions').array().notNull().default(sql`'{}'::uuid[]`),
    visibility: text('visibility', { enum: ['team', 'everyone'] })
      .notNull()
      .default('team'),
    pin: jsonb('pin').$type<{ x: number; y: number }>(),
    /** Thread starts only. Only the team resolves, so there is no guest column. */
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolvedBy: uuid('resolved_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    /** Any change of the row (edit, resolve, reopen, delete); part of the guest snapshot ETag. */
    updatedAt: updatedAt(),
    editedAt: timestamp('edited_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    unique('comment_id_board_uq').on(t.id, t.boardId),
    // A reply belongs to a thread of the same board.
    foreignKey({ columns: [t.threadId, t.boardId], foreignColumns: [t.id, t.boardId] }).onDelete(
      'cascade',
    ),
    // A guest author belongs to the link of the comment. Guests go only with their link.
    foreignKey({
      name: 'comment_author_guest_fk',
      columns: [t.authorGuestId, t.shareLinkId],
      foreignColumns: [shareGuest.id, shareGuest.shareLinkId],
    }).onDelete('cascade'),
    index('comment_board_element_idx').on(t.boardId, t.elementId),
    index('comment_project_idx').on(t.projectId),
    // Thread lists: keyset on (created_at, id), newest first; a thread start never moves.
    index('comment_threads_idx')
      .on(t.boardId, t.createdAt.desc(), t.id.desc())
      .where(sql`${t.threadId} is null`),
    index('comment_replies_idx')
      .on(t.threadId, t.createdAt, t.id)
      .where(sql`${t.threadId} is not null`),
    index('comment_share_link_idx').on(t.shareLinkId).where(sql`${t.shareLinkId} is not null`),
    index('comment_author_idx').on(t.authorId).where(sql`${t.authorId} is not null`),
    index('comment_resolved_by_idx').on(t.resolvedBy).where(sql`${t.resolvedBy} is not null`),
    check('comment_one_author_ck', sql`num_nonnulls(${t.authorId}, ${t.authorGuestId}) <= 1`),
    check('comment_guest_link_ck', sql`${t.authorGuestId} is null or ${t.shareLinkId} is not null`),
    check('comment_team_no_link_ck', sql`${t.visibility} = 'everyone' or ${t.shareLinkId} is null`),
  ],
);

/** The quick reactions (decision 0013): a small fixed set, on comments and on cards. */
export const reactionEmojiEnum = ['👍', '❤️', '✅', '❓'] as const;

/**
 * A quick reaction to a comment or reply, by an account or by a guest of a share link (never
 * both). Stored with the review data, not in the board document. One row per person and emoji;
 * it goes with the comment, the account or the guest.
 */
export const commentReaction = pgTable(
  'comment_reaction',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    commentId: uuid('comment_id')
      .notNull()
      .references(() => comment.id, { onDelete: 'cascade' }),
    emoji: text('emoji', { enum: reactionEmojiEnum }).notNull(),
    userId: uuid('user_id').references(() => user.id, { onDelete: 'cascade' }),
    /** A guest of `share_link_id` (composite foreign key). */
    guestId: uuid('guest_id'),
    shareLinkId: uuid('share_link_id').references(() => shareLink.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'comment_reaction_guest_fk',
      columns: [t.guestId, t.shareLinkId],
      foreignColumns: [shareGuest.id, shareGuest.shareLinkId],
    }).onDelete('cascade'),
    uniqueIndex('comment_reaction_user_uq')
      .on(t.commentId, t.emoji, t.userId)
      .where(sql`${t.userId} is not null`),
    uniqueIndex('comment_reaction_guest_uq')
      .on(t.commentId, t.emoji, t.guestId)
      .where(sql`${t.guestId} is not null`),
    index('comment_reaction_user_idx').on(t.userId).where(sql`${t.userId} is not null`),
    index('comment_reaction_share_link_idx')
      .on(t.shareLinkId)
      .where(sql`${t.shareLinkId} is not null`),
    check('comment_reaction_one_author_ck', sql`num_nonnulls(${t.userId}, ${t.guestId}) = 1`),
  ],
);

/** A quick reaction to a card of the board, by an account. Gone with the board or the account. */
export const elementReaction = pgTable(
  'element_reaction',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    boardId: uuid('board_id')
      .notNull()
      .references(() => board.id, { onDelete: 'cascade' }),
    elementId: text('element_id').notNull(),
    emoji: text('emoji', { enum: reactionEmojiEnum }).notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('element_reaction_uq').on(t.boardId, t.elementId, t.emoji, t.userId),
    index('element_reaction_user_idx').on(t.userId),
  ],
);

/**
 * What a person has read of a thread: when they last opened it, and whether they marked it
 * unread by hand. A thread is unread for them when `marked_unread` is set or someone else wrote
 * in it after `read_at` (or they never opened it). Per person, so it needs no notice.
 */
export const commentRead = pgTable(
  'comment_read',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    threadId: uuid('thread_id')
      .notNull()
      .references(() => comment.id, { onDelete: 'cascade' }),
    readAt: timestamp('read_at', { withTimezone: true }).notNull().defaultNow(),
    markedUnread: boolean('marked_unread').notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.threadId] }),
    index('comment_read_thread_idx').on(t.threadId),
  ],
);

const reviewStatusEnum = ['none', 'in_review', 'approved', 'changes_requested'] as const;

/**
 * Review status of a card, one row per source (decision 0013): the team's status
 * (`share_link_id` null, set by accounts) and, for each link whose guests reviewed the card,
 * the latest decision of a guest of that link. Decisions of one link are never shown to guests
 * of another: a guest sees the more recent of the team row and their own link's row; the team
 * sees the most recent row of all. A link row with `none` is a withdrawn decision and shows
 * nothing, so the team status shows through. Clearing keeps the row with `none`, so the latest
 * `changed_at` always moves (guest ETag). Link rows go with their link.
 */
export const elementReview = pgTable(
  'element_review',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    boardId: uuid('board_id')
      .notNull()
      .references(() => board.id, { onDelete: 'cascade' }),
    elementId: text('element_id').notNull(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    status: text('status', { enum: reviewStatusEnum }).notNull(),
    note: text('note'),
    /** Team rows: the account that made the change. */
    changedBy: uuid('changed_by').references(() => user.id, { onDelete: 'set null' }),
    /** Link rows: the guest of `share_link_id` who made the change (composite foreign key). */
    changedByGuest: uuid('changed_by_guest'),
    shareLinkId: uuid('share_link_id').references(() => shareLink.id, { onDelete: 'cascade' }),
    /** Team rows: who last set `in_review`, told about later decisions. */
    requestedBy: uuid('requested_by').references(() => user.id, { onDelete: 'set null' }),
    /** Came with an imported project: the author's name there, display-only (decision 0037). */
    importedAuthor: text('imported_author'),
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One team row (link null) and one row per link for each card. NULLS NOT DISTINCT makes
    // the null link count as one value; the index also serves board-wide reads and cascades.
    unique('element_review_uq').on(t.boardId, t.elementId, t.shareLinkId).nullsNotDistinct(),
    index('element_review_project_idx').on(t.projectId),
    foreignKey({
      name: 'element_review_guest_fk',
      columns: [t.changedByGuest, t.shareLinkId],
      foreignColumns: [shareGuest.id, shareGuest.shareLinkId],
    }).onDelete('cascade'),
    index('element_review_share_link_idx')
      .on(t.shareLinkId)
      .where(sql`${t.shareLinkId} is not null`),
    index('element_review_changed_by_idx').on(t.changedBy).where(sql`${t.changedBy} is not null`),
    index('element_review_requested_by_idx')
      .on(t.requestedBy)
      .where(sql`${t.requestedBy} is not null`),
    // A team row has no guest; a link row has its guest and no account.
    check(
      'element_review_source_ck',
      sql`(${t.shareLinkId} is null and ${t.changedByGuest} is null) or (${t.shareLinkId} is not null and ${t.changedByGuest} is not null and ${t.changedBy} is null and ${t.requestedBy} is null and ${t.status} <> 'in_review')`,
    ),
  ],
);

/** Every change of a review status, of the team or of one link, never edited. */
export const elementReviewEvent = pgTable(
  'element_review_event',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    boardId: uuid('board_id')
      .notNull()
      .references(() => board.id, { onDelete: 'cascade' }),
    elementId: text('element_id').notNull(),
    previous: text('previous', { enum: reviewStatusEnum }).notNull(),
    status: text('status', { enum: reviewStatusEnum }).notNull(),
    note: text('note'),
    userId: uuid('user_id').references(() => user.id, { onDelete: 'set null' }),
    /** A guest of `share_link_id` (composite foreign key). */
    guestId: uuid('guest_id'),
    /**
     * The source the change belongs to: null for the team, else the link of the guest. It
     * cascades, so a guest's decision can never turn into one of the team.
     */
    shareLinkId: uuid('share_link_id').references(() => shareLink.id, { onDelete: 'cascade' }),
    /** Came with an imported project: the author's name there, display-only (decision 0037). */
    importedAuthor: text('imported_author'),
    createdAt: createdAt(),
  },
  (t) => [
    index('element_review_event_element_idx').on(
      t.boardId,
      t.elementId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    foreignKey({
      name: 'element_review_event_guest_fk',
      columns: [t.guestId, t.shareLinkId],
      foreignColumns: [shareGuest.id, shareGuest.shareLinkId],
    }).onDelete('cascade'),
    index('element_review_event_share_link_idx')
      .on(t.shareLinkId)
      .where(sql`${t.shareLinkId} is not null`),
    index('element_review_event_user_idx').on(t.userId).where(sql`${t.userId} is not null`),
    check(
      'element_review_event_source_ck',
      sql`(${t.shareLinkId} is null and ${t.guestId} is null) or (${t.shareLinkId} is not null and ${t.guestId} is not null and ${t.userId} is null)`,
    ),
  ],
);

/**
 * Cards whose server data moved to another board (decision 0141): from then on, comments,
 * reactions, reviews and picks about the card on this board are refused, so nothing lands where
 * the card no longer is. Moving the data back removes the row. Gone with either board.
 */
export const elementMove = pgTable(
  'element_move',
  {
    boardId: uuid('board_id')
      .notNull()
      .references(() => board.id, { onDelete: 'cascade' }),
    elementId: text('element_id').notNull(),
    toBoardId: uuid('to_board_id')
      .notNull()
      .references(() => board.id, { onDelete: 'cascade' }),
    movedAt: timestamp('moved_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.boardId, t.elementId] }),
    index('element_move_to_board_idx').on(t.toBoardId),
  ],
);

/**
 * In-app notifications; email is sent from these rows according to the preference, after
 * checking again that the person can still open the board. The excerpt is not stored: it is
 * rendered from the comment as it is when the notification is read or emailed.
 */
export const notification = pgTable(
  'notification',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    type: text('type', {
      enum: [
        'mention',
        'reply',
        'comment',
        'review',
        'invitation_accepted',
        'export_ready',
        'import_ready',
        'access_expiring',
        'access_expired',
        'link_opened',
        'task_assigned',
        'feedback_received',
        'review_submitted',
        'server_alert',
        'update_available',
      ],
    }).notNull(),
    actorId: uuid('actor_id').references(() => user.id, { onDelete: 'set null' }),
    actorGuestId: uuid('actor_guest_id').references(() => shareGuest.id, { onDelete: 'set null' }),
    projectId: uuid('project_id').references(() => project.id, { onDelete: 'cascade' }),
    boardId: uuid('board_id').references(() => board.id, { onDelete: 'cascade' }),
    elementId: text('element_id'),
    commentId: uuid('comment_id').references(() => comment.id, { onDelete: 'cascade' }),
    reviewStatus: text('review_status', { enum: reviewStatusEnum }),
    /** access_expiring/access_expired: whose access, and when it ends (decision 0041). */
    subjectUserId: uuid('subject_user_id').references(() => user.id, { onDelete: 'cascade' }),
    accessExpiresAt: timestamp('access_expires_at', { withTimezone: true }),
    /** link_opened, review_submitted: the link of the guest; the notification shows its label. */
    shareLinkId: uuid('share_link_id').references(() => shareLink.id, { onDelete: 'cascade' }),
    /** server_alert: what is wrong with the server (#514). */
    serverAlert: jsonb('server_alert').$type<import('@inkadra/shared').ServerAlert>(),
    readAt: timestamp('read_at', { withTimezone: true }),
    /** Set once the notification went out by email, alone or in a digest. */
    emailedAt: timestamp('emailed_at', { withTimezone: true }),
    /**
     * Claimed for an email until then (#812): a worker that dies before sending leaves the row
     * to the next run once the lease ends, so the email goes out at least once. A failed send
     * moves it later, with a growing wait.
     */
    emailLeaseUntil: timestamp('email_lease_until', { withTimezone: true }),
    /** Failed email attempts; past `MAX_EMAIL_ATTEMPTS` the row is given up (#812). */
    emailAttempts: integer('email_attempts').notNull().default(0),
    /** Given up after `MAX_EMAIL_ATTEMPTS`: never sent, shown on the Server page (#812). */
    emailFailedAt: timestamp('email_failed_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index('notification_user_idx').on(t.userId, t.createdAt.desc(), t.id.desc()),
    index('notification_unread_idx').on(t.userId).where(sql`${t.readAt} is null`),
    // The email job: unread notifications not emailed yet, oldest first.
    index('notification_email_idx')
      .on(t.createdAt)
      .where(sql`${t.emailedAt} is null and ${t.readAt} is null`),
    // Retention: notifications are removed after 90 days.
    index('notification_created_idx').on(t.createdAt),
    index('notification_email_failed_idx')
      .on(t.emailFailedAt)
      .where(sql`${t.emailFailedAt} is not null`),
    index('notification_actor_idx').on(t.actorId).where(sql`${t.actorId} is not null`),
    index('notification_subject_idx')
      .on(t.subjectUserId)
      .where(sql`${t.subjectUserId} is not null`),
    index('notification_actor_guest_idx')
      .on(t.actorGuestId)
      .where(sql`${t.actorGuestId} is not null`),
    // Comments are hard-deleted and cascade here.
    index('notification_comment_idx').on(t.commentId).where(sql`${t.commentId} is not null`),
    index('notification_share_link_idx').on(t.shareLinkId).where(sql`${t.shareLinkId} is not null`),
    // Deleting a board or a project cascades here: without these each delete scans the table.
    index('notification_board_idx').on(t.boardId).where(sql`${t.boardId} is not null`),
    index('notification_project_idx').on(t.projectId).where(sql`${t.projectId} is not null`),
  ],
);

export const notificationPreference = pgTable('notification_preference', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  email: text('email', { enum: ['immediate', 'daily', 'off'] })
    .notNull()
    .default('immediate'),
  lastDigestAt: timestamp('last_digest_at', { withTimezone: true }),
  /** Notification types never written for this person (#302); `mention` is never here. */
  inboxOff: text('inbox_off').array().notNull().default(sql`'{}'::text[]`),
  /** Notification types kept in the Inbox but never emailed (#302). */
  emailOff: text('email_off').array().notNull().default(sql`'{}'::text[]`),
  updatedAt: updatedAt(),
});

/**
 * Personal preferences (#302, decision 0055): one JSON record per account, read through
 * `readUserPreferences` so fields a newer or older server wrote never break it.
 */
export const releaseAnnouncement = pgTable('release_announcement', {
  version: text('version').primaryKey(),
  createdAt: createdAt(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
});

export const releaseDelivery = pgTable(
  'release_delivery',
  {
    version: text('version')
      .notNull()
      .references(() => releaseAnnouncement.version),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    // A durable claim before SMTP avoids duplicates after an ambiguous delivery/crash.
    attemptedAt: timestamp('attempted_at', { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.version, t.userId] })],
);

export const userPreference = pgTable('user_preference', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  preferences: jsonb('preferences').$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: updatedAt(),
});

/**
 * Links for guests without an account. The token is looked up by its SHA-256 and kept sealed
 * (like link invitations) so managers can copy it again; the password only as a hash. Guest
 * sessions opened before `sessions_valid_after` (a password change) must enter it again. A link
 * acts for `created_by`: it works only while that person has at least editor on the board, and
 * shows only sub-boards where they have it (checked on every request, decision 0013).
 */
export const shareLink = pgTable(
  'share_link',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    boardId: uuid('board_id')
      .notNull()
      .references(() => board.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['guest_view', 'guest_comment', 'guest_approve'] }).notNull(),
    includeSubBoards: boolean('include_sub_boards').notNull().default(true),
    label: text('label'),
    tokenHash: text('token_hash').notNull().unique(),
    tokenSealed: text('token_sealed').notNull(),
    passwordHash: text('password_hash'),
    sessionsValidAfter: timestamp('sessions_valid_after', { withTimezone: true })
      .notNull()
      .defaultNow(),
    allowDownload: boolean('allow_download').notNull().default(false),
    proofing: boolean('proofing').notNull().default(false),
    createdBy: uuid('created_by').references(() => user.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    /** Sessions opened or resumed, not polls. */
    viewCount: integer('view_count').notNull().default(0),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: createdAt(),
    /** Any change of the options; part of the guest snapshot ETag. */
    updatedAt: updatedAt(),
  },
  (t) => [
    index('share_link_board_idx').on(t.boardId),
    index('share_link_project_idx').on(t.projectId),
    index('share_link_created_by_idx').on(t.createdBy).where(sql`${t.createdBy} is not null`),
  ],
);

/**
 * The first time a link was opened for each version of its board (the newest named version at
 * that moment, '' before any). It only decides whether to notify the owner of the link: no
 * address, device or guest is stored, and views are not counted per row.
 */
export const shareLinkOpen = pgTable(
  'share_link_open',
  {
    shareLinkId: uuid('share_link_id')
      .notNull()
      .references(() => shareLink.id, { onDelete: 'cascade' }),
    versionKey: text('version_key').notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.shareLinkId, t.versionKey] })],
);

/**
 * A guest of a share link: the person behind one browser, with the name they typed. The cookie
 * token is looked up by its SHA-256 and replaced each time the guest opens the link again; it
 * is null after the guest leaves. The session lasts 30 days after the last request
 * (`session_expires_at`, moved forward at most once an hour) and never beyond the link expiry.
 * Rows are never deleted while their link exists: retention clears `name` once the link has
 * been revoked or expired for 90 days, so totals and authorship stay.
 */
export const shareGuest = pgTable(
  'share_guest',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shareLinkId: uuid('share_link_id')
      .notNull()
      .references(() => shareLink.id, { onDelete: 'cascade' }),
    name: text('name'),
    tokenHash: text('token_hash').unique(),
    authenticatedAt: timestamp('authenticated_at', { withTimezone: true }).notNull().defaultNow(),
    sessionExpiresAt: timestamp('session_expires_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    index('share_guest_link_idx').on(t.shareLinkId),
    unique('share_guest_id_link_uq').on(t.id, t.shareLinkId),
  ],
);

/** Photo proofing: what each guest picked, rejected or starred. */
export const sharePick = pgTable(
  'share_pick',
  {
    guestId: uuid('guest_id').notNull(),
    shareLinkId: uuid('share_link_id')
      .notNull()
      .references(() => shareLink.id, { onDelete: 'cascade' }),
    boardId: uuid('board_id')
      .notNull()
      .references(() => board.id, { onDelete: 'cascade' }),
    elementId: text('element_id').notNull(),
    /** The picture the card showed when it was picked. */
    assetId: uuid('asset_id').references(() => asset.id, { onDelete: 'set null' }),
    pick: text('pick', { enum: ['picked', 'rejected'] }),
    stars: integer('stars'),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.guestId, t.boardId, t.elementId] }),
    // The guest belongs to the link of the pick.
    foreignKey({
      name: 'share_pick_guest_fk',
      columns: [t.guestId, t.shareLinkId],
      foreignColumns: [shareGuest.id, shareGuest.shareLinkId],
    }).onDelete('cascade'),
    index('share_pick_link_idx').on(t.shareLinkId),
    index('share_pick_board_idx').on(t.boardId),
    index('share_pick_asset_idx').on(t.assetId).where(sql`${t.assetId} is not null`),
    check('share_pick_stars_ck', sql`${t.stars} between 1 and 5`),
    check('share_pick_value_ck', sql`${t.pick} is not null or ${t.stars} is not null`),
  ],
);

/** Saved states of a board document: a full Yjs update each (docs/decisions/0013). */
export const boardVersion = pgTable(
  'board_version',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    boardId: uuid('board_id')
      .notNull()
      .references(() => board.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['auto', 'named', 'restore'] }).notNull(),
    name: text('name'),
    state: bytea('state').notNull(),
    schemaVersion: integer('schema_version').notNull(),
    size: integer('size').notNull(),
    elementCount: integer('element_count').notNull(),
    createdBy: uuid('created_by').references(() => user.id, { onDelete: 'set null' }),
    /** Came with an imported project: the author's name there, display-only (decision 0037). */
    importedAuthor: text('imported_author'),
    createdAt: createdAt(),
    /** Retention removes the version after this; null for named versions. */
    expiresAt: timestamp('expires_at', { withTimezone: true }),
  },
  (t) => [
    index('board_version_board_idx').on(t.boardId, t.createdAt.desc(), t.id.desc()),
    index('board_version_expires_idx').on(t.expiresAt),
    index('board_version_created_by_idx').on(t.createdBy).where(sql`${t.createdBy} is not null`),
    check('board_version_named_ck', sql`${t.kind} <> 'named' or ${t.name} is not null`),
  ],
);

/**
 * The last restores of each board (decision 0112), so a client that edited offline can say who
 * restored it and to which version. The version's name and time are copied: they survive the
 * version being renamed or pruned.
 */
export const boardRestore = pgTable(
  'board_restore',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    boardId: uuid('board_id')
      .notNull()
      .references(() => board.id, { onDelete: 'cascade' }),
    /** `meta.restores` of the board document after this restore (decision 0109). */
    count: integer('count').notNull(),
    restoredBy: uuid('restored_by').references(() => user.id, { onDelete: 'set null' }),
    /** No foreign key: the version may be pruned or deleted later. */
    versionId: uuid('version_id').notNull(),
    versionKind: text('version_kind', { enum: ['auto', 'named', 'restore'] }).notNull(),
    versionName: text('version_name'),
    versionCreatedAt: timestamp('version_created_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('board_restore_count_idx').on(t.boardId, t.count),
    index('board_restore_by_idx').on(t.restoredBy).where(sql`${t.restoredBy} is not null`),
  ],
);

/**
 * Who wrote under a Yjs client id of a board (decision 0120): the account of the first socket
 * that delivered structs under it, or the server itself. Nothing about the person is copied.
 */
export const boardWriter = pgTable(
  'board_writer',
  {
    boardId: uuid('board_id')
      .notNull()
      .references(() => board.id, { onDelete: 'cascade' }),
    /** Yjs client ids are unsigned 32-bit integers. */
    clientId: bigint('client_id', { mode: 'number' }).notNull(),
    /** Null for the server's own writes, and once the account is deleted. */
    userId: uuid('user_id').references(() => user.id, { onDelete: 'set null' }),
    kind: text('kind', { enum: ['user', 'server'] }).notNull(),
    /** Another account (or the server) wrote under the id too: nobody is named. */
    contested: boolean('contested').notNull().default(false),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull(),
    /** Up to 32 `[clock, epochSeconds]`, oldest first: when writes up to `clock` were stored. */
    marks: jsonb('marks').$type<Array<[number, number]>>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.boardId, t.clientId] }),
    index('board_writer_last_seen_idx').on(t.lastSeenAt),
    // Deleting an account sets its rows' user to null.
    index('board_writer_user_idx').on(t.userId).where(sql`${t.userId} is not null`),
  ],
);

// Production planning is separate from storyboard content (decision 0022).
export const shootingDay = pgTable(
  'shooting_day',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    boardId: uuid('board_id')
      .notNull()
      .references(() => board.id, { onDelete: 'cascade' }),
    date: text('date').notNull(),
    callTime: text('call_time').notNull(),
    wrap: text('wrap'),
    location: text('location').notNull(),
    notes: text('notes').notNull(),
    blocks: jsonb('blocks').$type<import('@inkadra/shared').ScheduleBlock[]>().notNull(),
    // Per-person calls (decision 0092): private team data, never in guest or client output.
    calls: jsonb('calls').$type<import('@inkadra/shared').DayCall[]>().notNull().default([]),
    updatedBy: jsonb('updated_by').$type<{ id: string; name: string }>(),
    revision: integer('revision').notNull().default(1),
    /**
     * The board a day came from when `adoptDays` moved it to the Production board (decision
     * 0123); no foreign key, never read by the app: it is the way back by hand.
     */
    movedFrom: uuid('moved_from'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('shooting_day_board_date_idx').on(t.boardId, t.date),
    // The startup move and `adoptDays` read a project's days (decision 0123).
    index('shooting_day_project_idx').on(t.projectId),
  ],
);

/**
 * A former link from a free-text cast name of a board's schedule to an account. Crew rows hold
 * these links now (decision 0091): each one is merged into the crew once and marked, not read.
 */
export const castLink = pgTable(
  'cast_link',
  {
    boardId: uuid('board_id')
      .notNull()
      .references(() => board.id, { onDelete: 'cascade' }),
    castKey: text('cast_key').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    mergedAt: timestamp('merged_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.boardId, t.castKey] }),
    index('cast_link_user_idx').on(t.userId),
  ],
);

/** What a person linked to the cast of a shooting day answered about being on set. */
export const shootingDayAttendance = pgTable(
  'shooting_day_attendance',
  {
    dayId: uuid('day_id')
      .notNull()
      .references(() => shootingDay.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    status: text('status', { enum: ['confirmed', 'declined'] }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.dayId, t.userId] }),
    index('shooting_day_attendance_user_idx').on(t.userId),
  ],
);

/** Bounded personal history of confirmed clip destinations. */
export const clipBoardUse = pgTable(
  'clip_board_use',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    boardId: uuid('board_id')
      .notNull()
      .references(() => board.id, { onDelete: 'cascade' }),
    usedAt: timestamp('used_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.boardId] }),
    index('clip_board_use_board_idx').on(t.boardId),
  ],
);

/**
 * Shared PDF and image export settings of a project (decision 0039). `preferences` holds the
 * dialog's starting choices as JSON, read field by field against ExportPreferences so a value a
 * later version adds or drops never breaks the row; the logo is an asset of the project.
 */
export const projectExportSettings = pgTable(
  'project_export_settings',
  {
    projectId: uuid('project_id')
      .primaryKey()
      .references(() => project.id, { onDelete: 'cascade' }),
    preferences: jsonb('preferences').$type<Record<string, unknown>>().notNull().default({}),
    logoAssetId: uuid('logo_asset_id').references(() => asset.id, { onDelete: 'set null' }),
    /** The presentation and PDF theme (decision 0057), read field by field like `preferences`. */
    theme: jsonb('theme').$type<Record<string, unknown>>().notNull().default({}),
    updatedBy: uuid('updated_by').references(() => user.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('project_export_settings_logo_idx')
      .on(t.logoAssetId)
      .where(sql`${t.logoAssetId} is not null`),
  ],
);

// Export, import and backups (docs/decisions/0037) ---------------------------

/**
 * A project export or import of one person, run by the worker. The archive lives in
 * `DATA_DIR/transfers/<id>.zip` (shared by the web and worker roles): exports until
 * `expires_at`, uploaded imports until they are read.
 */
export const projectTransfer = pgTable(
  'project_transfer',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind', { enum: ['export', 'import'] }).notNull(),
    status: text('status', { enum: ['queued', 'running', 'ready', 'failed'] })
      .notNull()
      .default('queued'),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** Export: the source. Import: the new project, once created. */
    projectId: uuid('project_id').references(() => project.id, { onDelete: 'set null' }),
    projectName: text('project_name').notNull(),
    /** Thousandths of the work done. */
    progress: integer('progress').notNull().default(0),
    /** Set by each claim: only the run that holds it may move or finish the row (#810). */
    runId: uuid('run_id'),
    size: bigint('size', { mode: 'number' }),
    failure: text('failure'),
    summary: jsonb('summary').$type<import('@inkadra/shared').TransferSummary>(),
    createdAt: createdAt(),
    /** Moves with every progress step: a `running` row still for 15 minutes is interrupted. */
    updatedAt: updatedAt(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
  },
  (t) => [
    index('project_transfer_user_idx').on(t.userId, t.createdAt.desc()),
    index('project_transfer_project_idx').on(t.projectId).where(sql`${t.projectId} is not null`),
    index('project_transfer_expires_idx').on(t.expiresAt).where(sql`${t.expiresAt} is not null`),
    // One import at a time per person: each holds a whole archive on disk.
    uniqueIndex('project_transfer_one_import_uq')
      .on(t.userId)
      .where(sql`${t.kind} = 'import' and ${t.status} in ('queued', 'running')`),
    index('project_transfer_active_idx')
      .on(t.updatedAt)
      .where(sql`${t.status} in ('queued', 'running')`),
  ],
);

/** Instance backups: rows survive their files so the history shows failures too. */
export const instanceBackup = pgTable(
  'instance_backup',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** `pre-upgrade`: written at start before pending migrations (#805), kept apart. */
    trigger: text('trigger', { enum: ['scheduled', 'manual', 'pre-upgrade'] }).notNull(),
    status: text('status', { enum: ['running', 'ready', 'failed'] })
      .notNull()
      .default('running'),
    fileName: text('file_name'),
    size: bigint('size', { mode: 'number' }),
    copiedToBucket: boolean('copied_to_bucket').notNull().default(false),
    fileCount: integer('file_count'),
    fileBytes: bigint('file_bytes', { mode: 'number' }),
    failure: text('failure'),
    requestedBy: uuid('requested_by').references(() => user.id, { onDelete: 'set null' }),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    /**
     * Moved by the running backup every few seconds. A `running` row older than 15 minutes is
     * marked `failed` (`interrupted`) by the next start or the hourly sweep, so a crash never
     * blocks later backups through the unique index below.
     */
    heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }).notNull().defaultNow(),
    /** Set when a worker claims the backup: only that run may move or finish the row (#810). */
    runId: uuid('run_id'),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    /** Set once retention removed the archive. */
    removedAt: timestamp('removed_at', { withTimezone: true }),
    /** When the archive was read back and its files looked up in storage (#794). */
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    /** Files the archive lists that storage did not have when it was verified. */
    missingFiles: integer('missing_files'),
    /** Files looked up in storage: all of them, or a sample on large instances (#794). */
    checkedFiles: integer('checked_files'),
    /** Files storage could not answer for (errors after a retry): neither found nor missing. */
    unverifiedFiles: integer('unverified_files'),
    /** False when the verification ran out of time or stalled: the backup is kept, unchecked. */
    verifyComplete: boolean('verify_complete'),
    /** Stored files copied into the archive (#899); null for a database-only backup. */
    mediaCount: integer('media_count'),
    mediaBytes: bigint('media_bytes', { mode: 'number' }),
  },
  (t) => [
    index('instance_backup_started_idx').on(t.startedAt.desc()),
    // One backup at a time across workers.
    uniqueIndex('instance_backup_running_uq').on(t.status).where(sql`${t.status} = 'running'`),
  ],
);

/**
 * Load tests started from Settings → Server (#908). The test account and project are written
 * here as soon as they exist, without foreign keys: a run that crashed still says what to
 * delete, and the startup sweep deletes it.
 */
export const loadTestRun = pgTable(
  'load_test_run',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    preset: text('preset', { enum: ['small', 'medium', 'large'] }).notNull(),
    status: text('status', {
      enum: [
        'scheduled',
        'running',
        'passed',
        'failed',
        'aborted',
        'stopped',
        'cancelled',
        'refused',
        'interrupted',
      ],
    }).notNull(),
    reason: text('reason'),
    /** Null for a run started now. */
    scheduledFor: timestamp('scheduled_for', { withTimezone: true }),
    requestedBy: uuid('requested_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    /** Moved by the running job every few seconds; a silent `running` row was interrupted. */
    heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }),
    /** Asked from the page; the job reads it with each heartbeat. */
    stopRequestedAt: timestamp('stop_requested_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    progress: jsonb('progress').$type<import('@inkadra/shared').LoadTestProgress>(),
    report: jsonb('report').$type<import('@inkadra/shared').LoadTestReport>(),
    testUserId: uuid('test_user_id'),
    testProjectId: uuid('test_project_id'),
    /** Set once the test account and its project are gone. */
    cleanedAt: timestamp('cleaned_at', { withTimezone: true }),
  },
  (t) => [
    index('load_test_run_created_idx').on(t.createdAt.desc()),
    // One run scheduled or running at a time, across processes.
    uniqueIndex('load_test_run_active_uq')
      .on(sql`(true)`)
      .where(sql`${t.status} in ('scheduled', 'running')`),
  ],
);

/** Only a digest of the bearer credential; generation is public key-derivation context. */
export const calendarFeed = pgTable('calendar_feed', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  generation: uuid('generation').notNull(),
  tokenHash: text('token_hash').notNull(),
  contentHash: text('content_hash'),
  lastModified: timestamp('last_modified', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: updatedAt(),
});

/** Local inbox is durable before attempting the private GitHub relay. */
export const feedbackReport = pgTable(
  'feedback_report',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    number: integer('number').generatedAlwaysAsIdentity().notNull().unique(),
    owner: text('owner').notNull(),
    requestId: uuid('request_id').notNull(),
    reporter: text('reporter').notNull(),
    report: jsonb('report').$type<import('@inkadra/shared').CreateFeedback>().notNull(),
    destination: text('destination').notNull(),
    repository: text('repository'),
    delivery: text('delivery', {
      enum: ['inbox', 'pending', 'delivered', 'uncertain', 'refused'],
    }).notNull(),
    failure: text('failure'),
    issueNumber: integer('issue_number'),
    signature: text('signature'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('feedback_report_request_uq').on(t.owner, t.requestId),
    index('feedback_report_pending_idx').on(t.delivery, t.nextAttemptAt),
  ],
);
export const feedbackAttachment = pgTable('feedback_attachment', {
  id: text('id').primaryKey(),
  owner: text('owner').notNull(),
  reportId: uuid('report_id').references(() => feedbackReport.id),
  kind: text('kind', { enum: ['screenshot', 'video', 'file'] }).notNull(),
  name: text('name').notNull(),
  mime: text('mime').notNull(),
  bytes: integer('bytes').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

/** Private project team data; never part of a board document or guest export. */
export const crewMember = pgTable(
  'crew_member',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    role: text('role').notNull(),
    department: text('department').notNull(),
    phone: text('phone').notNull(),
    email: text('email').notNull(),
    pickup: text('pickup').notNull(),
    notes: text('notes').notNull(),
    userId: uuid('user_id').references(() => user.id, { onDelete: 'set null' }),
    character: jsonb('character').$type<{ boardId: string; elementId: string }>(),
    onSetContact: boolean('on_set_contact').notNull().default(false),
    position: integer('position').notNull().default(0),
    revision: integer('revision').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('crew_member_project_position_idx').on(t.projectId, t.position, t.id)],
);

/** Ids made by successful creations; keys are scoped to user and endpoint and retained seven days. */
export const creationRequest = pgTable(
  'creation_request',
  {
    keyHash: text('key_hash').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    fingerprint: text('fingerprint').notNull(),
    resourceId: uuid('resource_id').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    index('creation_request_expiry_idx').on(t.expiresAt),
    index('creation_request_user_idx').on(t.userId),
  ],
);

/**
 * Stored files whose rows are gone, recorded in the transaction that deletes the rows (#801).
 * The removal clears the record; `sweepDeletions` removes what is still listed a day later
 * (a crash after the commit, Redis down or emptied, a removal job that gave up). An import
 * lists its files before writing them and clears them with the rows that use them.
 */
export const pendingFileDeletion = pgTable(
  'pending_file_deletion',
  {
    key: text('key').primaryKey(),
    createdAt: createdAt(),
  },
  (t) => [index('pending_file_deletion_created_idx').on(t.createdAt)],
);

/**
 * Administrative and security-relevant actions (#806), append-only. Not tied to the rows it
 * names: deleting the person, the project or the board keeps the event, with the actor's name
 * as it was. Removed after `AUDIT_RETENTION_DAYS` by the daily maintenance job.
 */
export const auditEvent = pgTable(
  'audit_event',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    actorId: uuid('actor_id').references(() => user.id, { onDelete: 'set null' }),
    actorName: text('actor_name'),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    projectId: uuid('project_id'),
    ip: text('ip'),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [
    index('audit_event_at_idx').on(t.at.desc().nullsFirst(), t.id.desc().nullsFirst()),
    index('audit_event_action_idx').on(t.action, t.at.desc().nullsFirst()),
    index('audit_event_actor_idx').on(t.actorId).where(sql`${t.actorId} is not null`),
    index('audit_event_target_idx')
      .on(t.targetType, t.targetId)
      .where(sql`${t.targetType} is not null and ${t.targetId} is not null`),
  ],
);

// Viewfinder (decision 0158) -------------------------------------------------

/** A camera and its lenses, as the crew set them up. Project data, like the crew. */
export const cameraPackage = pgTable(
  'camera_package',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    settings: jsonb('settings').$type<import('@inkadra/shared').CameraPackageSettings>().notNull(),
    createdBy: uuid('created_by').references(() => user.id, { onDelete: 'set null' }),
    importedAuthor: text('imported_author'),
    revision: integer('revision').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('camera_package_project_idx').on(t.projectId, t.createdAt, t.id),
    index('camera_package_created_by_idx').on(t.createdBy),
  ],
);

/**
 * What the viewfinder knew when it took a picture or clip; the file is an ordinary asset. The
 * position is for project members only, and only while `viewfinder_settings.location` is on.
 */
export const viewfinderPhoto = pgTable(
  'viewfinder_photo',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    assetId: uuid('asset_id')
      .notNull()
      .unique()
      .references(() => asset.id, { onDelete: 'cascade' }),
    /** As `crew_member.character`: no key, so a scene that is gone reads as missing. */
    scene: jsonb('scene').$type<{ boardId: string; elementId: string }>(),
    settings: jsonb('settings')
      .$type<import('@inkadra/shared').ViewfinderPhotoSettings>()
      .notNull(),
    note: text('note').notNull(),
    takenAt: timestamp('taken_at', { withTimezone: true }).notNull(),
    lat: doublePrecision('lat'),
    lon: doublePrecision('lon'),
    /** In metres. */
    accuracy: doublePrecision('accuracy'),
    createdBy: uuid('created_by').references(() => user.id, { onDelete: 'set null' }),
    importedAuthor: text('imported_author'),
    revision: integer('revision').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('viewfinder_photo_project_taken_idx').on(t.projectId, t.takenAt, t.id),
    index('viewfinder_photo_created_by_idx').on(t.createdBy),
  ],
);

/** Whether a project keeps where its photos were taken: off without a row. */
export const viewfinderSettings = pgTable('viewfinder_settings', {
  projectId: uuid('project_id')
    .primaryKey()
    .references(() => project.id, { onDelete: 'cascade' }),
  location: boolean('location').notNull().default(false),
  revision: integer('revision').notNull().default(1),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * One person's measure of a phone camera: the horizontal angle of its whole still picture, and
 * how far off it can be, as a share of it. No serial number or device id.
 */
export const lensCheck = pgTable(
  'lens_check',
  {
    phoneModel: text('phone_model').notNull(),
    camera: text('camera').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    fieldOfView: doublePrecision('field_of_view').notNull(),
    error: doublePrecision('error').notNull(),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.phoneModel, t.camera, t.userId] }),
    index('lens_check_user_idx').on(t.userId),
  ],
);
