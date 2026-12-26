import { createHash } from 'node:crypto';
import {
  API_PREFIX,
  CreateGuestSession,
  ElementRef,
  type GuestAsset,
  type GuestBoard,
  type GuestBoardSnapshot,
  type GuestElementReview,
  type GuestPick,
  type GuestSession,
  GuestSetElementReview,
  Id,
  type ReviewStatus,
  SetPick,
  type ShareLinkPreview,
  ShotCatalogs,
  ThumbnailSize,
  UpdateGuestSession,
  VariantQuery,
  type VideoNoLive,
  type VideoRung,
  z,
} from '@inkadra/shared';
import { verifyPassword } from 'better-auth/crypto';
import { and, asc, count, eq, getTableColumns, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { boardRoles, guestCan } from '../access.ts';
import type { Auth } from '../auth.ts';
import { storedElement } from '../board-content.ts';
import { type BoardNotifier, noNotices } from '../board-notices.ts';
import { lockCardData } from '../card-moves.ts';
import { readClassifications } from '../classifications.ts';
import type { Config } from '../config.ts';
import type { Database } from '../db/client.ts';
import {
  asset,
  assetVariant,
  comment,
  elementReview,
  elementReviewEvent,
  shareGuest,
  shareLink,
  sharePick,
  user,
} from '../db/schema.ts';
import { recordLinkOpen } from '../link-opens.ts';
import { afterCommit, notify, Recipients } from '../notifications.ts';
import { addressBucket, Failures } from '../rate-limits.ts';
import { safeEqual, sha256 } from '../secrets.ts';
import {
  bodyAssetIds,
  type DocViews,
  elementAssetIds,
  guestElement,
  pictureAssetId,
  resolveLink,
} from '../share-links.ts';
import { animatedVariantKey, type Storage } from '../storage.ts';
import { iso } from './api-routes.ts';
import {
  contentDisposition,
  fileHeaders,
  HLS_SIGNED_URL_TTL_S,
  isThumbnail,
  parseRange,
  sendRanged,
  sendWaveform,
} from './assets-routes.ts';
import { toHeaders } from './auth-routes.ts';
import { HttpError } from './errors.ts';
import {
  type GuestCommentEvent,
  guestCommentCounts,
  registerGuestCommentRoutes,
} from './guest-comments.ts';
import {
  createGuestAuth,
  type GuestContext,
  guestDenied,
  guestPath,
  linkStopped,
} from './guest-context.ts';
import { registerGuestReviewRoutes } from './guest-review.ts';
import { type LiveContext, offeredLive, renditionsOf, sendHls, toPlayback } from './hls.ts';
import { RateLimiter } from './link-previews.ts';
import { createTileServer } from './map-tiles.ts';
import type { PlanSheets } from './plan-sheet-routes.ts';

interface Deps {
  config: Config;
  auth: Auth;
  db: Database;
  storage: Storage;
  docs: DocViews;
  notices?: BoardNotifier;
  /** Live playback of video rungs (decision 0128). */
  live?: LiveContext;
  sheets: PlanSheets;
}

const TokenParams = z.object({ token: z.string().min(16).max(128) });
const LinkParams = z.object({ linkId: Id });
const BoardParams = z.object({ linkId: Id, boardId: Id });
const ElementParams = BoardParams.extend({ elementId: ElementRef });
const PlanParams = BoardParams.extend({ planId: ElementRef });
const AssetParams = z.object({ linkId: Id, assetId: Id });
const GuestHlsParams = z.object({ linkId: Id, assetId: Id, '*': z.string().max(40) });
const VariantParams = AssetParams.extend({ size: ThumbnailSize });

type GuestEvent =
  | GuestCommentEvent
  | {
      kind: 'review';
      projectId: string;
      boardId: string;
      elementId: string;
      status: ReviewStatus;
      previous: ReviewStatus;
      requestedBy: string | null;
      guestId: string;
    };

/** New guests a link accepts in a day, whatever the address (decision 0013). */
const NEW_GUESTS_PER_DAY = 500;

function matchesEtag(header: string | undefined, version: string) {
  if (!header) return false;
  return header
    .split(',')
    .map((t) => t.trim().replace(/^W\//, '').replace(/^"|"$/g, ''))
    .some((t) => t === version || t === '*');
}

export async function registerGuestRoutes(app: FastifyInstance, deps: Deps) {
  const { config, db, storage, docs } = deps;
  const notices = deps.notices ?? noNotices;

  /**
   * Whether the request also carries the session of someone who can open the board: the maker
   * of the link, or a member of the project, looking at their own link. Only real guests count
   * as opening a link, for the notification and for the "Opened" state of the link.
   */
  async function fromTeam(req: FastifyRequest, boardId: string) {
    try {
      const session = await deps.auth.api.getSession({ headers: toHeaders(req) });
      if (!session) return false;
      return (await boardRoles(db, { id: session.user.id }, [boardId])).has(boardId);
    } catch {
      return false;
    }
  }

  /** Use the same recipients, access checks and queued email preferences as team writes. */
  async function afterGuestWrite(event: GuestEvent) {
    await afterCommit(app.log, async () => {
      const recipients = new Recipients(null);
      if (event.kind === 'comment') {
        // Guests cannot mention; edits and deletions only invalidate the board's comments.
        if (event.action !== 'created') return;
        if (event.commentId !== event.threadId) {
          const writers = await db
            .selectDistinct({ id: comment.authorId })
            .from(comment)
            .where(
              and(
                eq(comment.boardId, event.boardId),
                or(eq(comment.id, event.threadId), eq(comment.threadId, event.threadId)),
                isNull(comment.deletedAt),
              ),
            );
          for (const writer of writers) recipients.add(writer.id, 'reply');
        } else if (event.elementId) {
          const card = await storedElement(db, event.boardId, event.elementId);
          recipients.add(card?.createdBy, 'comment');
        }
      } else {
        if (event.previous === event.status) return;
        const card = await storedElement(db, event.boardId, event.elementId);
        recipients.add(card?.createdBy, 'review').add(event.requestedBy, 'review');
      }
      await notify(
        db,
        {
          actor: { guestId: event.guestId },
          projectId: event.projectId,
          boardId: event.boardId,
          elementId: event.elementId,
          commentId: event.kind === 'comment' ? event.commentId : null,
          reviewStatus: event.kind === 'review' ? event.status : null,
        },
        recipients,
      );
    });
    // The injected notifier delivers in all and split mode, even if notification fanout fails.
    await afterCommit(app.log, () =>
      notices.notify(
        event.boardId,
        event.kind === 'comment'
          ? { type: 'comments', elementId: event.elementId, threadId: event.threadId }
          : { type: 'review', elementId: event.elementId },
      ),
    );
  }
  const guests = createGuestAuth({ config, db, docs });
  const serveTile = createTileServer(config);
  const previews = new RateLimiter(60, 60_000, 'guest-routes:previews');
  const wrongPasswords = new Failures(10, 15 * 60_000, 'guest-routes:wrongPasswords');
  const linkPasswords = new Failures(100, 15 * 60_000, 'guest-routes:linkPasswords');
  const newGuests = new RateLimiter(10, 60 * 60_000, 'guest-routes:newGuests');
  const v1 = (path: string) => `${API_PREFIX}${path}`;
  const assetPath = (linkId: string, assetId: string) => `${guestPath(linkId)}/assets/${assetId}`;

  /** Covers of the link's boards that guests may see as thumbnails. */
  async function covers(ctx: GuestContext): Promise<Set<string>> {
    const ids = [...ctx.boards.values()].flatMap((b) =>
      b.row.coverAssetId ? [b.row.coverAssetId] : [],
    );
    if (ids.length === 0) return new Set();
    const rows = await db
      .select({ id: asset.id })
      .from(asset)
      .where(
        and(
          inArray(asset.id, ids),
          eq(asset.projectId, ctx.link.projectId),
          eq(asset.status, 'ready'),
        ),
      );
    return new Set(rows.map((r) => r.id));
  }

  async function guestBoards(ctx: GuestContext): Promise<GuestBoard[]> {
    const ready = await covers(ctx);
    return [...ctx.boards.values()].map(({ row, parentBoardId }) => ({
      id: row.id,
      parentBoardId,
      kind: row.kind,
      title: row.title,
      coverUrl:
        row.coverAssetId && ready.has(row.coverAssetId)
          ? `${assetPath(ctx.link.id, row.coverAssetId)}/variants/512`
          : null,
    }));
  }

  async function toSession(ctx: GuestContext): Promise<GuestSession> {
    const [creator] = ctx.link.createdBy
      ? await db.select({ name: user.name }).from(user).where(eq(user.id, ctx.link.createdBy))
      : [];
    return {
      sharedBy: creator?.name ?? null,
      linkId: ctx.link.id,
      guest: { id: ctx.guest.id, name: ctx.guest.name },
      role: ctx.link.role,
      boardId: ctx.link.boardId,
      boards: await guestBoards(ctx),
      allowDownload: ctx.link.allowDownload,
      proofing: ctx.link.proofing,
      linkExpiresAt: ctx.link.expiresAt ? iso(ctx.link.expiresAt) : null,
      sessionExpiresAt: iso(ctx.guest.sessionExpiresAt),
      // Only the storyboard lists: guests cannot read /instance/classifications, nor the tags.
      shotCatalogs: ShotCatalogs.parse(await readClassifications(db)),
      maps: config.MAPS
        ? {
            attribution: config.MAP_TILE_ATTRIBUTION,
            ...(config.MAP_SATELLITE_TILE_URL
              ? { satelliteAttribution: config.MAP_SATELLITE_TILE_ATTRIBUTION }
              : {}),
          }
        : null,
    };
  }

  /**
   * A ready audio file guests may play inline: the sound track of a storyboard animatic of the
   * link (decision 0046), or the audio card of a board they see (#327).
   */
  function streamable(ctx: GuestContext, row: { id: string; kind: string; status: string }) {
    const reachable = ctx.assets.audio.has(row.id) || ctx.assets.shown.has(row.id);
    return reachable && row.kind === 'audio' && row.status === 'ready';
  }

  async function guestAssets(ctx: GuestContext, ids: string[]): Promise<GuestAsset[]> {
    if (ids.length === 0) return [];
    const [rows, variants, renditions] = await Promise.all([
      db
        .select()
        .from(asset)
        .where(and(inArray(asset.id, ids), eq(asset.projectId, ctx.link.projectId))),
      db.select().from(assetVariant).where(inArray(assetVariant.assetId, ids)),
      renditionsOf(db, ids),
    ]);
    // A sound track is only streamed, without its name (decision 0046).
    const downloads = (id: string) => ctx.link.allowDownload && ctx.assets.shown.has(id);
    // Rungs offered live, by video (decision 0128).
    const live = new Map<string, { names: VideoRung[]; noLive: VideoNoLive | null }>();
    if (deps.live)
      for (const row of rows)
        if (row.kind === 'video' && ctx.assets.shown.has(row.id))
          live.set(
            row.id,
            await offeredLive(
              deps.live,
              row,
              renditions.filter((r) => r.assetId === row.id),
            ),
          );
    return rows
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((row) => ({
        id: row.id,
        kind: row.kind,
        mime: row.mime,
        filename: downloads(row.id) ? row.filename : null,
        size: downloads(row.id) ? row.size : null,
        width: row.width,
        height: row.height,
        durationMs: row.durationMs,
        animated: row.animated,
        track: row.track ?? null,
        variants:
          row.status === 'ready'
            ? variants
                .filter((v) => v.assetId === row.id)
                .filter(isThumbnail)
                .sort((a, b) => Number(a.size) - Number(b.size))
                .map((v) => ({
                  size: v.size,
                  width: v.width,
                  height: v.height,
                  url: `${assetPath(ctx.link.id, row.id)}/variants/${v.size}`,
                }))
            : [],
        downloadUrl: downloads(row.id) ? `${assetPath(ctx.link.id, row.id)}/file` : null,
        streamUrl: streamable(ctx, row) ? `${assetPath(ctx.link.id, row.id)}/stream` : null,
        waveformUrl:
          row.status === 'ready' &&
          ctx.assets.shown.has(row.id) &&
          variants.some((v) => v.assetId === row.id && v.size === 'waveform')
            ? `${assetPath(ctx.link.id, row.id)}/waveform`
            : null,
        // The reduced copies of a video stream whatever `allowDownload` says, as sound does
        // (decision 0128); the original is a choice only when the link allows downloads.
        ...(row.kind === 'video' && ctx.assets.shown.has(row.id)
          ? {
              playback: toPlayback(
                renditions.filter((r) => r.assetId === row.id),
                `${assetPath(ctx.link.id, row.id)}/hls`,
                downloads(row.id) && row.proxyStatus === null,
                live.get(row.id)?.names ?? [],
                live.get(row.id)?.noLive ?? null,
              ),
            }
          : {}),
      }));
  }

  // Reviews as a guest sees them ---------------------------------------------------

  async function reviewRows(ctx: GuestContext, boardId: string, elementId?: string) {
    return db
      .select({ r: elementReview, userName: user.name, guestName: shareGuest.name })
      .from(elementReview)
      .leftJoin(user, eq(user.id, elementReview.changedBy))
      .leftJoin(shareGuest, eq(shareGuest.id, elementReview.changedByGuest))
      .where(
        and(
          eq(elementReview.boardId, boardId),
          or(isNull(elementReview.shareLinkId), eq(elementReview.shareLinkId, ctx.link.id)),
          elementId ? eq(elementReview.elementId, elementId) : undefined,
        ),
      );
  }
  type ReviewRow = Awaited<ReturnType<typeof reviewRows>>[number];

  function toGuestReview(row: ReviewRow, ctx: GuestContext): GuestElementReview {
    const { r } = row;
    const fromLink = r.shareLinkId !== null;
    return {
      elementId: r.elementId,
      status: r.status,
      // Notes only when a guest of this link wrote them.
      note: fromLink ? r.note : null,
      changedBy: fromLink
        ? { kind: 'guest', name: row.guestName, isYou: r.changedByGuest === ctx.guest.id }
        : r.changedBy
          ? { kind: 'team', name: r.importedAuthor ?? row.userName, isYou: false }
          : { kind: 'deleted', name: null, isYou: false },
      changedAt: iso(r.changedAt),
    };
  }

  /**
   * Per card, the status this guest sees: the more recent of the team's and their link's
   * decision (the team's on a tie); a withdrawn decision of the link counts for nobody.
   */
  function seenReviews(rows: ReviewRow[], ctx: GuestContext) {
    const team = new Map<string, ReviewRow>();
    const own = new Map<string, ReviewRow>();
    for (const row of rows) (row.r.shareLinkId ? own : team).set(row.r.elementId, row);
    const out = new Map<string, { row: ReviewRow; review: GuestElementReview }>();
    for (const id of new Set([...team.keys(), ...own.keys()])) {
      const t = team.get(id);
      const o = own.get(id);
      const link = o && o.r.status !== 'none' ? o : undefined;
      const pick = t && link ? (link.r.changedAt > t.r.changedAt ? link : t) : (link ?? t);
      if (pick) out.set(id, { row: pick, review: toGuestReview(pick, ctx) });
    }
    return out;
  }

  async function snapshotMeta(ctx: GuestContext, boardId: string) {
    const top = guests.requireBoard(ctx, boardId);
    const view = ctx.views.get(boardId);
    if (!view) throw new HttpError('not_found', 'Board not found.');
    const shown = await guests.shown(ctx, boardId);
    const ids = shown.map((e) => e.id);
    const shownAssets = new Set(
      [
        ...shown.flatMap(elementAssetIds),
        ...shown.flatMap((el) => bodyAssetIds(view.bodies.get(el.id) ?? {})),
      ].filter((id) => ctx.assets.shown.has(id)),
    );
    const audio = top.row.kind === 'storyboard' ? view.audio : null;
    const track = audio && ctx.assets.audio.has(audio.assetId) ? audio : null;
    const assetIds = [...new Set([...shownAssets, ...(track ? [track.assetId] : [])])];
    const coverIds = [
      ...new Set(
        [...ctx.boards.values()].flatMap(({ row }) => (row.coverAssetId ? [row.coverAssetId] : [])),
      ),
    ];
    const allAssetIds = [...new Set([...assetIds, ...coverIds])];
    return { top, view, shown, ids, shownAssets, track, assetIds, coverIds, allAssetIds };
  }
  type SnapshotMeta = Awaited<ReturnType<typeof snapshotMeta>>;

  /**
   * Computes the snapshot ETag from a single aggregate query + already-resolved link metadata,
   * so `304 Not Modified` polls avoid loading full assets, comments, reviews, picks and elements.
   */
  async function snapshotVersion(ctx: GuestContext, boardId: string, meta: SnapshotMeta) {
    const { top, view, ids, track, assetIds, allAssetIds } = meta;
    const canReadComments = guestCan(ctx.link, 'read_comments');
    const uuidArr = (list: string[]) => sql`${`{${list.join(',')}}`}::uuid[]`;
    const textArr = (list: string[]) =>
      list.length > 0
        ? sql`array[${sql.join(
            list.map((s) => sql`${s}`),
            sql`, `,
          )}]::text[]`
        : sql`'{}'::text[]`;
    const [fp] = await db.execute<{
      assets_fp: string;
      has_videos: boolean;
      variants_fp: string;
      renditions_fp: string;
      reviews_fp: string;
      picks_fp: string;
      comments_fp: string;
    }>(sql`
      with
      a_fp as (
        ${
          allAssetIds.length > 0
            ? sql`select
                count(*)::text || ':' || coalesce(bit_xor(hashtextextended(
                  a.id::text || '|' || a.status || '|' || a.filename || '|' || a.size::text
                  || '|' || coalesce(a.proxy_status, '') || '|' || coalesce(a.width::text, '')
                  || '|' || coalesce(a.height::text, '') || '|' || coalesce(a.duration_ms::text, '')
                  || '|' || a.animated::text || '|' || coalesce(a.track::text, ''), 0
                )), 0)::text as fp,
                coalesce(bool_or(a.kind = 'video'), false) as has_videos
              from asset a
              where a.id = any(${uuidArr(allAssetIds)}) and a.project_id = ${ctx.link.projectId}`
            : sql`select '0:0'::text as fp, false as has_videos`
        }
      ),
      v_fp as (
        ${
          allAssetIds.length > 0
            ? sql`select
                count(*)::text || ':' || coalesce(bit_xor(hashtextextended(
                  v.asset_id::text || '|' || v.size || '|' || coalesce(v.width::text, '')
                  || '|' || coalesce(v.height::text, '') || '|' || v.storage_key, 0
                )), 0)::text as fp
              from asset_variant v
              where v.asset_id = any(${uuidArr(allAssetIds)})`
            : sql`select '0:0'::text as fp`
        }
      ),
      r_fp as (
        ${
          allAssetIds.length > 0
            ? sql`select
                count(*)::text || ':' || coalesce(bit_xor(hashtextextended(
                  r.asset_id::text || '|' || r.name || '|' || r.status
                  || '|' || coalesce(r.width::text, '') || '|' || coalesce(r.height::text, '')
                  || '|' || coalesce(r.bytes::text, ''), 0
                )), 0)::text as fp
              from asset_rendition r
              where r.asset_id = any(${uuidArr(allAssetIds)})`
            : sql`select '0:0'::text as fp`
        }
      ),
      rev_fp as (
        ${
          ids.length > 0
            ? sql`select
                count(*)::text || ':' || coalesce(max(r.changed_at)::text, '')
                || ':' || coalesce(bit_xor(hashtextextended(
                  r.id::text || '|' || r.status || '|' || coalesce(r.note, '')
                  || '|' || r.changed_at::text || '|' || coalesce(r.imported_author, '')
                  || '|' || coalesce(r.share_link_id::text, '')
                  || '|' || coalesce(u.name, '') || '|' || coalesce(g.name, ''), 0
                )), 0)::text as fp
              from element_review r
              left join "user" u on u.id = r.changed_by
              left join share_guest g on g.id = r.changed_by_guest
              where r.board_id = ${boardId}
                and (r.share_link_id is null or r.share_link_id = ${ctx.link.id})
                and r.element_id = any(${textArr(ids)})`
            : sql`select '0::0'::text as fp`
        }
      ),
      pick_fp as (
        ${
          ids.length > 0
            ? sql`select
                count(*)::text || ':' || coalesce(max(p.updated_at)::text, '')
                || ':' || coalesce(bit_xor(hashtextextended(
                  p.element_id || '|' || coalesce(p.pick, '') || '|' || coalesce(p.stars::text, '')
                  || '|' || p.updated_at::text, 0
                )), 0)::text as fp
              from share_pick p
              where p.guest_id = ${ctx.guest.id}
                and p.board_id = ${boardId}
                and p.element_id = any(${textArr(ids)})`
            : sql`select '0::0'::text as fp`
        }
      ),
      cmt_fp as (
        ${
          canReadComments
            ? sql`with threads as (
                select c.id from comment c
                where c.board_id = ${boardId}
                  and c.thread_id is null
                  and c.visibility = 'everyone'
                  and (c.share_link_id is null or c.share_link_id = ${ctx.link.id})
                  and (${
                    ids.length > 0
                      ? sql`c.element_id is null or c.element_id = any(${textArr(ids)})`
                      : sql`c.element_id is null`
                  })
                  and (c.deleted_at is null or exists (
                    select 1 from comment r
                    where r.thread_id = c.id
                      and (r.share_link_id is null or r.share_link_id = ${ctx.link.id})
                  ))
              )
              select
                count(*)::text || ':' || coalesce(max(c.updated_at)::text, '')
                || ':' || coalesce(bit_xor(hashtextextended(
                  c.id::text || '|' || c.updated_at::text
                  || '|' || coalesce(c.resolved_at::text, '')
                  || '|' || coalesce(c.deleted_at::text, '')
                  || '|' || coalesce(u.name, '') || '|' || coalesce(g.name, ''), 0
                )), 0)::text as fp
              from comment c
              left join "user" u on u.id = c.author_id
              left join share_guest g on g.id = c.author_guest_id
              where (c.id in (select id from threads) or c.thread_id in (select id from threads))
                and (c.share_link_id is null or c.share_link_id = ${ctx.link.id})`
            : sql`select 'off'::text as fp`
        }
      )
      select
        a_fp.fp as assets_fp,
        a_fp.has_videos as has_videos,
        v_fp.fp as variants_fp,
        r_fp.fp as renditions_fp,
        rev_fp.fp as reviews_fp,
        pick_fp.fp as picks_fp,
        cmt_fp.fp as comments_fp
      from a_fp, v_fp, r_fp, rev_fp, pick_fp, cmt_fp`);
    let liveFp: unknown = null;
    if (deps.live && fp?.has_videos && assetIds.length > 0) {
      const [videoRows, renditions] = await Promise.all([
        db
          .select()
          .from(asset)
          .where(
            and(
              inArray(asset.id, assetIds),
              eq(asset.projectId, ctx.link.projectId),
              eq(asset.kind, 'video'),
            ),
          ),
        renditionsOf(db, assetIds),
      ]);
      const entries: Array<[string, VideoRung[], VideoNoLive | null]> = [];
      for (const row of videoRows.sort((a, b) => a.id.localeCompare(b.id)))
        if (ctx.assets.shown.has(row.id)) {
          const offered = await offeredLive(
            deps.live,
            row,
            renditions.filter((r) => r.assetId === row.id),
          );
          entries.push([row.id, offered.names, offered.noLive]);
        }
      liveFp = entries;
    }
    return createHash('sha256')
      .update(
        JSON.stringify({
          boardId,
          docAt: ctx.docUpdatedAt.get(boardId)?.toISOString() ?? null,
          link: [
            ctx.link.updatedAt,
            ctx.link.role,
            ctx.link.allowDownload,
            ctx.link.proofing,
            ctx.link.includeSubBoards,
            ctx.link.label,
          ],
          guestId: ctx.guest.id,
          aspect: top.row.kind === 'storyboard' ? view.aspect : null,
          track,
          ids,
          boards: [...ctx.boards.values()].map(({ row, parentBoardId }) => [
            row.id,
            parentBoardId,
            row.kind,
            row.title,
            row.coverAssetId,
            row.updatedAt,
          ]),
          fp,
          liveFp,
        }),
      )
      .digest('base64url')
      .slice(0, 32);
  }

  async function snapshotBody(
    ctx: GuestContext,
    boardId: string,
    meta: SnapshotMeta,
  ): Promise<Omit<GuestBoardSnapshot, 'version' | 'generatedAt'>> {
    const { top, view, shown, ids, shownAssets, track, assetIds } = meta;
    const visible = new Set(ids);
    const [boards, listed, reviews, commentCounts, picks] = await Promise.all([
      guestBoards(ctx),
      guestAssets(ctx, assetIds),
      reviewRows(ctx, boardId),
      guestCan(ctx.link, 'read_comments') ? guestCommentCounts(db, ctx, boardId, ids) : [],
      db
        .select()
        .from(sharePick)
        .where(and(eq(sharePick.guestId, ctx.guest.id), eq(sharePick.boardId, boardId))),
    ]);
    const breadcrumb: Array<{ id: string; title: string }> = [];
    for (let at = top.parentBoardId; at; at = ctx.boards.get(at)?.parentBoardId ?? null) {
      const b = ctx.boards.get(at);
      if (!b) break;
      breadcrumb.unshift({ id: b.row.id, title: b.row.title });
    }
    const board = boards.find((b) => b.id === boardId) as GuestBoard;
    // The sound track only once its file can be streamed; nothing about it before.
    const playable = track && listed.some((a) => a.id === track.assetId && a.streamUrl);
    const assets = listed.filter(
      (a) => shownAssets.has(a.id) || (playable && a.id === track.assetId),
    );
    return {
      board: {
        ...board,
        aspect: top.row.kind === 'storyboard' ? view.aspect : null,
        animaticAudio: playable ? { assetId: track.assetId, volume: track.volume } : null,
      },
      breadcrumb,
      elements: shown.map((el) => guestElement(view, el) as GuestBoardSnapshot['elements'][number]),
      assets,
      reviews: [...seenReviews(reviews, ctx).values()]
        .filter(({ review }) => visible.has(review.elementId) && review.status !== 'none')
        .map(({ review }) => review)
        .sort((a, b) => a.elementId.localeCompare(b.elementId)),
      commentCounts,
      picks: picks
        .filter((p) => visible.has(p.elementId))
        .sort((a, b) => a.elementId.localeCompare(b.elementId))
        .map((p) => ({
          boardId: p.boardId,
          elementId: p.elementId,
          pick: p.pick,
          stars: p.stars,
          updatedAt: iso(p.updatedAt),
        })),
    };
  }

  async function projectAsset(ctx: GuestContext, assetId: string) {
    const [row] = await db
      .select()
      .from(asset)
      .where(and(eq(asset.id, assetId), eq(asset.projectId, ctx.link.projectId)));
    if (!row) throw new HttpError('not_found', 'Asset not found.');
    return row;
  }

  /** A WebP thumbnail of a project file, once the caller checked the guest may see it. */
  async function sendVariant(
    ctx: GuestContext,
    req: FastifyRequest,
    reply: FastifyReply,
    {
      assetId,
      size,
      animated,
    }: { assetId: string; size: ThumbnailSize; animated?: string | undefined },
  ) {
    if ((await projectAsset(ctx, assetId)).status !== 'ready')
      throw new HttpError('not_found', 'The picture is not ready.');
    if (animated) {
      const key = animatedVariantKey(assetId, size);
      if ((await storage.size(key)) === null) throw new HttpError('not_found', 'No such variant.');
      const etag = createHash('sha256').update(`${assetId}-${size}-animated-${key}`).digest('hex');
      guestFileHeaders(reply, etag);
      if (matchesEtag(req.headers['if-none-match'], etag)) return reply.status(304).send();
      reply.header('content-type', 'image/webp');
      return reply.send(await storage.read(key));
    }
    const [variant] = await db
      .select({ ...getTableColumns(assetVariant), revision: sql<string>`xmin::text` })
      .from(assetVariant)
      .where(and(eq(assetVariant.assetId, assetId), eq(assetVariant.size, size)));
    if (!variant) throw new HttpError('not_found', 'No such variant.');
    const etag = createHash('sha256')
      .update(`${assetId}-${size}-${variant.storageKey}-${variant.revision}`)
      .digest('hex');
    guestFileHeaders(reply, etag);
    if (matchesEtag(req.headers['if-none-match'], etag)) return reply.status(304).send();
    reply.header('content-type', 'image/webp');
    return reply.send(await storage.read(variant.storageKey));
  }

  function guestFileHeaders(reply: FastifyReply, etag: string) {
    fileHeaders(reply, etag);
    // Checked on every request: a revoked link must stop serving at once.
    reply.header('cache-control', 'private, no-cache');
  }

  await app.register(async (scope) => {
    // The token must not leak to the sites of link cards nor into search engines.
    scope.addHook('onSend', async (_req, reply) => {
      reply.header('referrer-policy', 'no-referrer');
      reply.header('x-robots-tag', 'noindex, nofollow');
      if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
    });

    scope.get(v1('/guest/by-token/:token'), async (req, reply) => {
      if (!(await previews.take(addressBucket(req.ip)))) {
        reply.header('retry-after', previews.retryAfterSeconds(addressBucket(req.ip)));
        throw new HttpError('rate_limited', 'Too many requests: wait a minute.');
      }
      const { token } = TokenParams.parse(req.params);
      const [link] = await db
        .select()
        .from(shareLink)
        .where(eq(shareLink.tokenHash, sha256(token)));
      if (!link) throw new HttpError('not_found', 'Share link not found.');
      const resolved = await resolveLink(db, docs, link);
      if (resolved.status !== 'active') throw linkStopped(resolved.status);
      const locked = link.passwordHash !== null;
      const [creator] =
        !locked && link.createdBy
          ? await db.select({ name: user.name }).from(user).where(eq(user.id, link.createdBy))
          : [];
      const body: ShareLinkPreview = {
        linkId: link.id,
        instanceName: config.INSTANCE_NAME,
        needsPassword: locked,
        boardTitle: locked ? null : (resolved.boards.get(link.boardId)?.row.title ?? null),
        sharedBy: creator?.name ?? null,
        role: locked ? null : link.role,
        expiresAt: !locked && link.expiresAt ? iso(link.expiresAt) : null,
      };
      return body;
    });

    scope.post(v1('/guest/links/:linkId/session'), async (req, reply) => {
      const { linkId } = LinkParams.parse(req.params);
      const input = CreateGuestSession.parse(req.body ?? {});
      const [link] = await db.select().from(shareLink).where(eq(shareLink.id, linkId));
      if (!link || !safeEqual(sha256(input.token), link.tokenHash))
        throw new HttpError('not_found', 'Share link not found.');
      const resolved = await resolveLink(db, docs, link);
      if (resolved.status !== 'active') throw linkStopped(resolved.status);
      if (link.passwordHash) {
        const key = `${link.id}|${addressBucket(req.ip)}`;
        const passwordLimit = () => {
          // In-flight verifications have no known completion time. With no completed
          // blocking window, zero allows a retry instead of inventing a 15-minute lockout.
          reply.header(
            'retry-after',
            Math.max(
              wrongPasswords.retryAfterSeconds(key),
              linkPasswords.retryAfterSeconds(link.id),
            ),
          );
          return new HttpError('rate_limited', 'Too many wrong passwords: try again later.');
        };
        if ((await wrongPasswords.blocked(key)) || (await linkPasswords.blocked(link.id)))
          throw passwordLimit();
        if (!input.password)
          throw guestDenied('forbidden', 'password_required', 'This link needs a password.');
        // Reserve before the asynchronous hash check: simultaneous wrong passwords must
        // not all pass the limit while earlier checks are still running.
        if (!(await linkPasswords.begin(link.id))) throw passwordLimit();
        if (!(await wrongPasswords.begin(key))) {
          await linkPasswords.finish(link.id, false);
          throw passwordLimit();
        }
        let valid = false;
        try {
          valid = await verifyPassword({ hash: link.passwordHash, password: input.password });
        } finally {
          await wrongPasswords.finish(key, !valid);
          await linkPasswords.finish(link.id, !valid);
        }
        if (!valid) {
          throw guestDenied('forbidden', 'wrong_password', 'Wrong password.');
        }
      }
      const returning = await guests.cookieGuest(req, link.id);
      const addressKey = `${link.id}|${addressBucket(req.ip)}`;
      if (!returning && !(await newGuests.take(addressKey))) {
        reply.header('retry-after', newGuests.retryAfterSeconds(addressKey));
        throw new HttpError('rate_limited', 'Too many new guests: try again later.');
      }
      const team = await fromTeam(req, link.boardId);
      const guest = await db.transaction(async (tx) => {
        // Enforce the daily link-wide cap even for concurrent requests on different workers.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`guest-sessions:${link.id}`}))`,
        );
        if (!returning) {
          const [today] = await tx
            .select({ n: count() })
            .from(shareGuest)
            .where(
              and(
                eq(shareGuest.shareLinkId, link.id),
                gt(shareGuest.createdAt, sql`now() - interval '1 day'`),
              ),
            );
          if ((today?.n ?? 0) >= NEW_GUESTS_PER_DAY) {
            const [release] = await tx
              .select({
                seconds: sql<number>`ceil(extract(epoch from (${shareGuest.createdAt} + interval '1 day' - now())))::integer`,
              })
              .from(shareGuest)
              .where(
                and(
                  eq(shareGuest.shareLinkId, link.id),
                  gt(shareGuest.createdAt, sql`now() - interval '1 day'`),
                ),
              )
              .orderBy(asc(shareGuest.createdAt))
              .offset((today?.n ?? 0) - NEW_GUESTS_PER_DAY)
              .limit(1);
            reply.header('retry-after', Math.max(0, release?.seconds ?? 0));
            throw new HttpError('rate_limited', 'Too many new guests today: try again later.');
          }
        }
        const guest = await guests.startSession(reply, link, returning, input.name, tx);
        if (!team)
          await tx
            .update(shareLink)
            .set({
              viewCount: sql`${shareLink.viewCount} + 1`,
              lastUsedAt: new Date(),
              updatedAt: sql`${shareLink.updatedAt}`,
            })
            .where(eq(shareLink.id, link.id));
        return guest;
      });
      if (!team) await afterCommit(app.log, () => recordLinkOpen(db, link));
      return toSession({ link, guest, ...resolved });
    });

    scope.get(v1('/guest/links/:linkId/session'), async (req, reply) => {
      const { linkId } = LinkParams.parse(req.params);
      const ctx = await guests.requireGuest(req, reply, linkId);
      // A guest who comes back after a new named version counts as opening that version.
      if (!(await fromTeam(req, ctx.link.boardId)))
        await afterCommit(app.log, () => recordLinkOpen(db, ctx.link));
      return toSession(ctx);
    });

    scope.patch(v1('/guest/links/:linkId/session'), async (req, reply) => {
      const { linkId } = LinkParams.parse(req.params);
      const { name } = UpdateGuestSession.parse(req.body ?? {});
      const ctx = await guests.requireGuest(req, reply, linkId);
      await guests.takeWrite(ctx, reply);
      const [guest] = await db
        .update(shareGuest)
        .set({ name })
        .where(eq(shareGuest.id, ctx.guest.id))
        .returning();
      return toSession({ ...ctx, guest: guest ?? ctx.guest });
    });

    scope.delete(v1('/guest/links/:linkId/session'), async (req, reply) => {
      const { linkId } = LinkParams.parse(req.params);
      const guest = await guests.cookieGuest(req, linkId);
      if (guest)
        await db.update(shareGuest).set({ tokenHash: null }).where(eq(shareGuest.id, guest.id));
      guests.setCookie(reply, linkId, null);
      return reply.status(204).send();
    });

    scope.get(v1('/guest/links/:linkId/boards/:boardId'), async (req, reply) => {
      const { linkId, boardId } = BoardParams.parse(req.params);
      const ctx = await guests.requireGuest(req, reply, linkId);
      const meta = await snapshotMeta(ctx, boardId);
      const version = await snapshotVersion(ctx, boardId, meta);
      reply.header('etag', `"${version}"`);
      reply.header('cache-control', 'private, no-cache');
      if (matchesEtag(req.headers['if-none-match'], version)) return reply.status(304).send();
      const body = await snapshotBody(ctx, boardId, meta);
      const full: GuestBoardSnapshot = { ...body, version, generatedAt: new Date().toISOString() };
      return full;
    });

    // The set plan's sheet as a PDF, the client copy (decision 0122).
    scope.get(
      v1('/guest/links/:linkId/boards/:boardId/plans/:planId/sheet'),
      async (req, reply) => {
        const { linkId, boardId } = PlanParams.parse(req.params);
        const ctx = await guests.requireGuest(req, reply, linkId);
        guests.requireBoard(ctx, boardId);
        return deps.sheets.guest(req, reply, ctx, boardId);
      },
    );

    scope.get(v1('/guest/links/:linkId/assets/:assetId/variants/:size'), async (req, reply) => {
      const { linkId, assetId, size } = VariantParams.parse(req.params);
      const { animated } = VariantQuery.parse(req.query ?? {});
      const ctx = await guests.requireGuest(req, reply, linkId);
      const reachable = ctx.assets;
      if (!reachable.shown.has(assetId) && !reachable.covers.has(assetId))
        throw new HttpError('not_found', 'Asset not found.');
      return sendVariant(ctx, req, reply, { assetId, size, animated });
    });

    // Tiles are public map data: any guest of a working link may pan the maps of its boards.
    scope.get(v1('/guest/links/:linkId/map-tiles/:z/:x/:y'), async (req, reply) => {
      const { linkId } = LinkParams.parse(req.params);
      const ctx = await guests.requireGuest(req, reply, linkId);
      return serveTile(req, reply, `guest:${ctx.guest.id}`);
    });

    scope.get(v1('/guest/links/:linkId/assets/:assetId/file'), async (req, reply) => {
      const { linkId, assetId } = AssetParams.parse(req.params);
      const ctx = await guests.requireGuest(req, reply, linkId);
      // Covers are thumbnails only: they never make an original reachable.
      if (!ctx.assets.shown.has(assetId)) throw new HttpError('not_found', 'Asset not found.');
      if (!ctx.link.allowDownload)
        throw new HttpError('forbidden', 'This link does not allow downloads.');
      const row = await projectAsset(ctx, assetId);
      if (row.status === 'pending') throw new HttpError('not_found', 'The upload is not finished.');
      const etag = row.sha256 ?? row.id;
      guestFileHeaders(reply, etag);
      if (matchesEtag(req.headers['if-none-match'], etag)) return reply.status(304).send();
      reply.header('content-type', 'application/octet-stream');
      reply.header('content-disposition', contentDisposition('attachment', row.filename));
      reply.header('accept-ranges', 'bytes');
      const range = parseRange(req.headers.range, row.size);
      if (range === undefined) {
        reply.header('content-range', `bytes */${row.size}`);
        return reply.status(416).send();
      }
      if (range) {
        reply.status(206);
        reply.header('content-range', `bytes ${range.start}-${range.end}/${row.size}`);
        reply.header('content-length', range.end - range.start + 1);
        return reply.send(await storage.read(row.storageKey, range));
      }
      reply.header('content-length', row.size);
      return reply.send(await storage.read(row.storageKey));
    });

    // The sound track of a storyboard animatic: played inline whatever `allowDownload` says,
    // never as an attachment nor with its name (decision 0046).
    // Audio cards (#327) stream the same way, as their AAC copy when the worker made one: that
    // copy exists only when browsers do not all play the original.
    scope.get(v1('/guest/links/:linkId/assets/:assetId/stream'), async (req, reply) => {
      const { linkId, assetId } = AssetParams.parse(req.params);
      const ctx = await guests.requireGuest(req, reply, linkId);
      if (!ctx.assets.audio.has(assetId) && !ctx.assets.shown.has(assetId))
        throw new HttpError('not_found', 'Asset not found.');
      const row = await projectAsset(ctx, assetId);
      if (!streamable(ctx, row)) throw new HttpError('not_found', 'Asset not found.');
      const [copy] =
        row.proxyStatus === 'ready'
          ? await db
              .select()
              .from(assetVariant)
              .where(and(eq(assetVariant.assetId, assetId), eq(assetVariant.size, 'proxy')))
          : [];
      const key = copy?.storageKey ?? row.storageKey;
      const size = copy ? (copy.bytes ?? (await storage.size(copy.storageKey)) ?? 0) : row.size;
      guestFileHeaders(reply, row.sha256 ?? row.id);
      reply.header('cache-control', 'private, no-store');
      reply.header(
        'content-type',
        copy ? 'audio/mp4' : row.mime.startsWith('audio/') ? row.mime : 'audio/mpeg',
      );
      reply.header('content-disposition', 'inline');
      reply.header('accept-ranges', 'bytes');
      const range = parseRange(req.headers.range, size);
      if (range === undefined) {
        reply.header('content-range', `bytes */${size}`);
        return reply.status(416).send();
      }
      if (range) {
        reply.status(206);
        reply.header('content-range', `bytes ${range.start}-${range.end}/${size}`);
        reply.header('content-length', range.end - range.start + 1);
        return reply.send(await storage.read(key, range));
      }
      reply.header('content-length', size);
      return reply.send(await storage.read(key));
    });

    // The playlists and rungs of a video of the link (decision 0128): streamed whatever
    // `allowDownload` says, checked on every request.
    scope.get(v1('/guest/links/:linkId/assets/:assetId/hls/*'), async (req, reply) => {
      const { linkId, assetId, '*': file } = GuestHlsParams.parse(req.params);
      const ctx = await guests.requireGuest(req, reply, linkId);
      if (!ctx.assets.shown.has(assetId)) throw new HttpError('not_found', 'Asset not found.');
      const row = await projectAsset(ctx, assetId);
      if (row.kind !== 'video') throw new HttpError('not_found', 'Asset not found.');
      return sendHls(
        req,
        reply,
        db,
        storage,
        row,
        file,
        {
          notFound: () => {
            throw new HttpError('not_found', 'Asset not found.');
          },
          // A rung is a whole MP4: a guest who may not download never gets a bucket link to it.
          ranged: (key, size) =>
            sendRanged(
              req,
              reply,
              storage,
              key,
              size,
              ctx.link.allowDownload ? HLS_SIGNED_URL_TTL_S : false,
            ),
          fileHeaders: guestFileHeaders,
        },
        // Guests share the per-viewer limit of their link; each has a session of their own.
        deps.live && {
          context: deps.live,
          who: { id: `guest:${ctx.guest.id}`, group: `link:${ctx.link.id}` },
        },
      );
    });

    scope.get(v1('/guest/links/:linkId/assets/:assetId/waveform'), async (req, reply) => {
      const { linkId, assetId } = AssetParams.parse(req.params);
      const ctx = await guests.requireGuest(req, reply, linkId);
      if (!ctx.assets.shown.has(assetId)) throw new HttpError('not_found', 'Asset not found.');
      if ((await projectAsset(ctx, assetId)).status !== 'ready')
        throw new HttpError('not_found', 'Asset not found.');
      return sendWaveform(db, storage, req, reply, assetId, guestFileHeaders);
    });

    scope.put(
      v1('/guest/links/:linkId/boards/:boardId/elements/:elementId/review'),
      async (req, reply) => {
        const { linkId, boardId, elementId } = ElementParams.parse(req.params);
        const input = GuestSetElementReview.parse(req.body ?? {});
        const ctx = await guests.requireGuest(req, reply, linkId);
        guests.requireCan(ctx, 'review');
        guests.requireBoard(ctx, boardId);
        await guests.requireElement(ctx, boardId, elementId);
        guests.requireName(ctx);
        await guests.takeWrite(ctx, reply);
        const change = await db.transaction(async (tx) => {
          // One decision per link and card at a time.
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtext(${`review:${boardId}:${elementId}:${linkId}`}))`,
          );
          await lockCardData(tx, boardId, elementId);
          const rows = await tx
            .select()
            .from(elementReview)
            .where(
              and(
                eq(elementReview.boardId, boardId),
                eq(elementReview.elementId, elementId),
                or(isNull(elementReview.shareLinkId), eq(elementReview.shareLinkId, linkId)),
              ),
            );
          const own = rows.find((r) => r.shareLinkId === linkId);
          if (input.status === 'none') {
            const seen = seenReviews(
              rows.map((r) => ({ r, userName: null, guestName: null })),
              ctx,
            ).get(elementId);
            // A guest withdraws only a decision they made and still see.
            if (
              !seen ||
              seen.row.r.shareLinkId !== linkId ||
              seen.row.r.changedByGuest !== ctx.guest.id
            )
              throw new HttpError('forbidden', 'You can only withdraw your own decision.');
          }
          const note = input.status === 'none' ? null : input.note || null;
          const now = new Date();
          await tx
            .insert(elementReview)
            .values({
              boardId,
              elementId,
              projectId: ctx.link.projectId,
              status: input.status,
              note,
              changedByGuest: ctx.guest.id,
              shareLinkId: linkId,
              changedAt: now,
            })
            .onConflictDoUpdate({
              target: [elementReview.boardId, elementReview.elementId, elementReview.shareLinkId],
              set: { status: input.status, note, changedByGuest: ctx.guest.id, changedAt: now },
            });
          await tx.insert(elementReviewEvent).values({
            boardId,
            elementId,
            previous: own?.status ?? 'none',
            status: input.status,
            note,
            guestId: ctx.guest.id,
            shareLinkId: linkId,
          });
          return {
            previous: own?.status ?? 'none',
            requestedBy: rows.find((r) => r.shareLinkId === null)?.requestedBy ?? null,
          };
        });
        await afterGuestWrite({
          kind: 'review',
          projectId: ctx.link.projectId,
          ...change,
          boardId,
          elementId,
          status: input.status,
          guestId: ctx.guest.id,
        });
        const after = await reviewRows(ctx, boardId, elementId);
        const seen = seenReviews(after, ctx).get(elementId);
        if (seen) return seen.review;
        // Withdrawn and the team never set a status: the guest's own `none`.
        const own = after.find((r) => r.r.shareLinkId === linkId);
        if (!own) throw new Error('Review row missing');
        return toGuestReview(own, ctx);
      },
    );

    scope.put(
      v1('/guest/links/:linkId/boards/:boardId/elements/:elementId/pick'),
      async (req, reply) => {
        const { linkId, boardId, elementId } = ElementParams.parse(req.params);
        const input = SetPick.parse(req.body ?? {});
        const ctx = await guests.requireGuest(req, reply, linkId);
        guests.requireCan(ctx, 'pick');
        guests.requireBoard(ctx, boardId);
        const el = await guests.requireElement(ctx, boardId, elementId);
        const picture = pictureAssetId(el);
        if (!picture) throw new HttpError('bad_request', 'Only pictures can be picked.');
        guests.requireName(ctx);
        await guests.takeWrite(ctx, reply);
        const key = and(
          eq(sharePick.guestId, ctx.guest.id),
          eq(sharePick.boardId, boardId),
          eq(sharePick.elementId, elementId),
        );
        const [known] = await db
          .select({ id: asset.id })
          .from(asset)
          .where(and(eq(asset.id, picture), eq(asset.projectId, ctx.link.projectId)));
        const assetId = known?.id ?? null;
        const now = new Date();
        // One transaction, the board lock first: a pick sent during a move of the card's data
        // waits for it, then finds the card gone (decision 0141), never writes behind it.
        const body = await db.transaction(async (tx): Promise<GuestPick> => {
          await lockCardData(tx, boardId, elementId);
          const [existing] = await tx.select().from(sharePick).where(key).for('update');
          const pick = input.pick === undefined ? (existing?.pick ?? null) : input.pick;
          const stars = input.stars === undefined ? (existing?.stars ?? null) : input.stars;
          if (pick === null && stars === null) {
            await tx.delete(sharePick).where(key);
            return { boardId, elementId, pick: null, stars: null, updatedAt: iso(now) };
          }
          const [row] = await tx
            .insert(sharePick)
            .values({
              guestId: ctx.guest.id,
              shareLinkId: linkId,
              boardId,
              elementId,
              assetId,
              pick,
              stars,
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: [sharePick.guestId, sharePick.boardId, sharePick.elementId],
              set: { pick, stars, assetId, updatedAt: now },
            })
            .returning();
          if (!row) throw new Error('Pick not saved');
          return {
            boardId,
            elementId,
            pick: row.pick,
            stars: row.stars,
            updatedAt: iso(row.updatedAt),
          };
        });
        return body;
      },
    );

    registerGuestCommentRoutes(scope, { db, guests, afterWrite: afterGuestWrite });
    registerGuestReviewRoutes(scope, { db, docs, guests, guestAssets, sendVariant });
  });
}
