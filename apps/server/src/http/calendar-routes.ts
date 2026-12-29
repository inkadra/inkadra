import { randomUUID } from 'node:crypto';
import { API_PREFIX, Id, offered, readUserPreferences } from '@inkadra/shared';
import { and, asc, eq, gte, isNull, lte, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import * as Y from 'yjs';
import { activeMember, anyUuid, boardRoles } from '../access.ts';
import type { OpenTask } from '../board-preview.ts';
import {
  type CalendarEvent,
  calendarToken,
  matchesToken,
  serializeCalendar,
  shootingDayWrap,
  tokenHash,
} from '../calendar.ts';
import {
  board,
  boardDoc,
  calendarFeed,
  project,
  projectMember,
  shootingDay,
  user,
  userPreference,
} from '../db/schema.ts';
import { readInstanceSettings } from '../instance-settings.ts';
import { mailText } from '../mail-texts.ts';
import { addressBucket, RateLimiter } from '../rate-limits.ts';
import { tasksInDoc } from '../tasks.ts';
import type { AppDeps } from './app.ts';
import { requireActor } from './auth-routes.ts';
import { HttpError } from './errors.ts';

/** Events outside this window are not published; the feed is bounded in time and in size. */
const FEED_PAST_DAYS = 90;
const FEED_FUTURE_DAYS = 365;
const FEED_MAX_EVENTS = 2000;
const FEED_DOC_BATCH = 25;
/** Bump when the body changes for the same data, so clients do not keep a stale validator. */
const FEED_VERSION = 3;

export function registerCalendarRoutes(
  app: FastifyInstance,
  { db, auth, config }: Pick<AppDeps, 'db' | 'auth' | 'config'>,
) {
  const network = new RateLimiter(60, 60_000, 'calendar-routes:network');
  const users = new RateLimiter(30, 60_000, 'calendar-routes:users');
  for (const method of ['GET', 'POST'] as const)
    app.route({
      method,
      url: `${API_PREFIX}/me/calendar-feed`,
      handler: async (req, reply) => {
        const actor = await requireActor(auth, req, db);
        reply.header('cache-control', 'no-store');
        if (!(await readInstanceSettings(db, config)).calendarFeedEnabled)
          return { enabled: false, url: null };
        const generation = randomUUID();
        const token = calendarToken(config.AUTH_SECRET, actor.id, generation);
        const values = { userId: actor.id, generation, tokenHash: tokenHash(token) };
        if (method === 'POST')
          await db
            .insert(calendarFeed)
            .values(values)
            .onConflictDoUpdate({
              target: calendarFeed.userId,
              set: { ...values, updatedAt: new Date() },
            });
        else await db.insert(calendarFeed).values(values).onConflictDoNothing();
        const [row] = await db.select().from(calendarFeed).where(eq(calendarFeed.userId, actor.id));
        if (!row) throw new Error('Calendar credential missing');
        const current = calendarToken(config.AUTH_SECRET, actor.id, row.generation);
        // A changed installation secret revokes feeds; the user must explicitly regenerate.
        if (!matchesToken(current, row.tokenHash))
          throw new HttpError(
            'conflict',
            'Regenerate the calendar link after the installation secret changed.',
          );
        return { enabled: true, url: `${config.PUBLIC_URL}/calendar/${current}.ics` };
      },
    });
  app.get<{ Params: { token: string } }>('/calendar/:token.ics', async (req, reply) => {
    reply
      .header('cache-control', 'private, no-cache')
      .header('referrer-policy', 'no-referrer')
      .header('x-robots-tag', 'noindex, nofollow');
    if (!(await network.take(addressBucket(req.ip))))
      return reply
        .code(429)
        .header('retry-after', Math.max(1, network.retryAfterSeconds(addressBucket(req.ip))))
        .send();
    const token = req.params.token;
    const userId = token.split('.')[0];
    if (!Id.safeParse(userId).success || token.length > 100)
      throw new HttpError('not_found', 'Calendar not found.');
    const [credential] = await db
      .select({
        feed: calendarFeed,
        user: { locale: user.locale },
        preferences: userPreference.preferences,
        preferencesAt: userPreference.updatedAt,
      })
      .from(calendarFeed)
      .innerJoin(user, and(eq(user.id, calendarFeed.userId), isNull(user.deactivatedAt)))
      .leftJoin(userPreference, eq(userPreference.userId, calendarFeed.userId))
      .where(eq(calendarFeed.userId, userId as string));
    const settings = await readInstanceSettings(db, config);
    if (
      !credential ||
      !matchesToken(token, credential.feed.tokenHash) ||
      !matchesToken(
        calendarToken(config.AUTH_SECRET, credential.feed.userId, credential.feed.generation),
        credential.feed.tokenHash,
      ) ||
      !settings.calendarFeedEnabled
    )
      throw new HttpError('not_found', 'Calendar not found.');
    if (!(await users.take(credential.feed.userId)))
      return reply
        .code(429)
        .header('retry-after', Math.max(1, users.retryAfterSeconds(credential.feed.userId)))
        .send();
    // Membership is read before content on every fetch, including conditional requests.
    // Content is read only after the cheap ETag misses (stored documents are the costly part).
    const rows = await db
      .select({
        board,
        name: project.name,
        timeZone: project.timeZone,
        projectUpdatedAt: project.updatedAt,
        docUpdatedAt: boardDoc.updatedAt,
      })
      .from(projectMember)
      .innerJoin(project, and(eq(project.id, projectMember.projectId), isNull(project.archivedAt)))
      .innerJoin(board, and(eq(board.projectId, project.id), isNull(board.deletedAt)))
      .leftJoin(boardDoc, eq(boardDoc.boardId, board.id))
      .where(and(eq(projectMember.userId, credential.feed.userId), activeMember()))
      .orderBy(asc(board.id));
    // Same member visibility as My Tasks: guest-only filters do not apply to members.
    const readable = await boardRoles(
      db,
      { id: credential.feed.userId },
      rows.map((r) => r.board.id),
    );
    const boards = rows.filter((r) => readable.has(r.board.id));
    const byId = new Map(boards.map((row) => [row.board.id, row]));
    const day = 86400000;
    const from = new Date(Date.now() - FEED_PAST_DAYS * day).toISOString().slice(0, 10);
    const to = new Date(Date.now() + FEED_FUTURE_DAYS * day).toISOString().slice(0, 10);
    // Production off (decision 0121, #676): no shooting days; they come back when it is on again.
    const preferences = readUserPreferences(credential.preferences);
    const shooting = offered(preferences.modulesOff, 'calendar', 'shooting');
    // Off: shooting days are all-day events, with no call or wrap time anywhere.
    const times = preferences.calendarCallWrap;
    const days =
      shooting && boards.length
        ? await db
            .select({
              id: shootingDay.id,
              boardId: shootingDay.boardId,
              date: shootingDay.date,
              callTime: shootingDay.callTime,
              wrap: shootingDay.wrap,
              blocks: shootingDay.blocks,
              location: shootingDay.location,
              updatedAt: shootingDay.updatedAt,
            })
            .from(shootingDay)
            .where(
              and(
                sql`${shootingDay.boardId} = any(${`{${boards.map((r) => r.board.id).join(',')}}`}::uuid[])`,
                gte(shootingDay.date, from),
                lte(shootingDay.date, to),
              ),
            )
            .orderBy(asc(shootingDay.date), asc(shootingDay.id))
            .limit(FEED_MAX_EVENTS)
        : [];
    const texts = mailText(credential.user).calendar;
    // Cheap fingerprint of everything the body is built from: rows' timestamps, the window and the
    // credential. It is the validator, so a 304 never decodes a document.
    const hash = tokenHash(
      JSON.stringify([
        FEED_VERSION,
        from,
        credential.user.locale,
        settings.name,
        config.PUBLIC_URL,
        credential.feed.generation,
        times,
        credential.preferencesAt,
        boards.map((r) => [r.board.id, r.board.updatedAt, r.projectUpdatedAt, r.docUpdatedAt]),
        days.map((d) => [d.id, d.updatedAt]),
      ]),
    );
    const etag = `"${hash}"`;
    let modifiedAt = credential.feed.lastModified;
    if (credential.feed.contentHash !== hash) {
      modifiedAt = new Date();
      await db
        .update(calendarFeed)
        .set({ contentHash: hash, lastModified: modifiedAt })
        .where(
          and(
            eq(calendarFeed.userId, credential.feed.userId),
            eq(calendarFeed.generation, credential.feed.generation),
          ),
        );
    }
    reply.header('etag', etag).header('last-modified', modifiedAt.toUTCString());
    if (
      req.headers['if-none-match']
        ?.split(',')
        .map((s) => s.trim().replace(/^W\//, ''))
        .includes(etag)
    )
      return reply.code(304).send();
    const link = (b: { projectId: string; id: string }) =>
      `${config.PUBLIC_URL}/p/${b.projectId}/b/${b.id}`;
    const events: CalendarEvent[] = [];
    for (const d of days) {
      const row = byId.get(d.boardId);
      if (!row) continue;
      const computed = shootingDayWrap(d);
      const effectiveWrap = computed?.wrap ?? null;
      events.push({
        uid: `shooting-${d.id}`,
        title: `${row.board.title} · ${row.name}`,
        description: times
          ? `${texts.call(d.callTime, d.location, effectiveWrap)}\n${link(row.board)}`
          : [d.location, link(row.board)].filter(Boolean).join('\n'),
        date: d.date,
        ...(times
          ? {
              time: d.callTime,
              wrap: effectiveWrap,
              ...(computed ? { wrapDayOffset: computed.dayOffset } : {}),
            }
          : {}),
        timeZone: row.timeZone ?? undefined,
        location: d.location,
        // A change of the switch revises every shooting day (timed ↔ all-day): calendar apps
        // that keep an event until its DTSTAMP moves then take the new one.
        modified:
          credential.preferencesAt && credential.preferencesAt > d.updatedAt
            ? credential.preferencesAt
            : d.updatedAt,
      });
    }
    const withDocs = boards.filter((r) => r.docUpdatedAt);
    if (withDocs.length > 0) {
      const fresh = sql`(coalesce(${boardDoc.indexedAt} >= ${boardDoc.updatedAt}, false)
        and ${boardDoc.tasks} is not null)`;
      const candidates = await db
        .select({
          boardId: boardDoc.boardId,
          tasks: sql<OpenTask[] | null>`case when ${fresh} then ${boardDoc.tasks} end`,
        })
        .from(boardDoc)
        .where(
          and(
            sql`${boardDoc.boardId} = any(${`{${withDocs.map((r) => r.board.id).join(',')}}`}::uuid[])`,
            sql`(not ${fresh} or ${boardDoc.tasks} @> ${JSON.stringify([{ assigneeId: credential.feed.userId }])}::jsonb)`,
          ),
        );
      const staleIds: string[] = [];
      for (const { boardId, tasks } of candidates) {
        if (!tasks) {
          staleIds.push(boardId);
          continue;
        }
        const row = byId.get(boardId);
        if (!row) continue;
        for (const task of tasks) {
          if (
            task.assigneeId !== credential.feed.userId ||
            !task.dueDate ||
            task.dueDate < from ||
            task.dueDate > to
          )
            continue;
          events.push({
            uid: `task-${boardId}-${task.elementId}-${task.itemId}`,
            title: texts.deadline(task.text, row.board.title),
            description: `${texts.todo(row.board.title)}\n${link(row.board)}`,
            date: task.dueDate,
            modified: row.docUpdatedAt ?? row.board.updatedAt,
          });
        }
      }
      for (let at = 0; at < staleIds.length; at += FEED_DOC_BATCH) {
        const states = await db
          .select({ boardId: boardDoc.boardId, state: boardDoc.state })
          .from(boardDoc)
          .where(anyUuid(boardDoc.boardId, staleIds.slice(at, at + FEED_DOC_BATCH)));
        for (const { boardId, state } of states) {
          const row = byId.get(boardId);
          if (!row) continue;
          const doc = new Y.Doc();
          // One damaged document must not take the whole feed down; skip it (no bearer in the log).
          try {
            Y.applyUpdate(doc, state);
            for (const task of tasksInDoc(doc, credential.feed.userId, {
              projectId: row.board.projectId,
              projectName: row.name,
              boardId,
              boardTitle: row.board.title,
            })) {
              if (!task.dueDate || task.dueDate < from || task.dueDate > to) continue;
              events.push({
                uid: `task-${boardId}-${task.elementId}-${task.itemId}`,
                title: texts.deadline(task.text, row.board.title),
                description: `${texts.todo(row.board.title)}\n${link(row.board)}`,
                date: task.dueDate,
                modified: row.docUpdatedAt ?? row.board.updatedAt,
              });
            }
          } catch (err) {
            req.log.warn({ err, boardId }, 'calendar feed: board skipped');
          } finally {
            doc.destroy();
          }
        }
      }
    }
    // Plain code-unit comparison: the order must not depend on the server's locale.
    const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    events.sort((a, b) => order(a.date, b.date) || order(a.uid, b.uid));
    events.length = Math.min(events.length, FEED_MAX_EVENTS);
    const body = serializeCalendar(
      events,
      settings.name === 'Inkadra' ? 'Inkadra' : `Inkadra · ${settings.name}`,
    );
    return reply.type('text/calendar; charset=utf-8').send(body);
  });
}
