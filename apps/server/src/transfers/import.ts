import { createHash, randomUUID } from 'node:crypto';
import { Transform } from 'node:stream';
import {
  CURRENT_SCHEMA_VERSION,
  migrateBoardDoc,
  readElement,
  roots,
  SchemaTooNewError,
  validateBoardDoc,
} from '@inkadra/doc-schema';
import {
  ArchiveAsset,
  ArchiveBoard,
  ArchiveClassifications,
  ArchiveComment,
  ArchiveExportSettings,
  ArchiveGuests,
  ArchivePerson,
  ArchiveProject,
  ArchiveReviews,
  ArchiveShootingDay,
  ArchiveVersion,
  ArchiveViewfinder,
  CAMERA_PACKAGES_MAX,
  CATALOG_UUID,
  checkArchiveStructure,
  EXPORT_LOGO_MAX_BYTES,
  EXPORT_LOGO_TYPES,
  PROJECT_ARCHIVE_LIMITS as LIMITS,
  NEW_BOARD_VIEWS,
  PROJECT_ARCHIVE_FORMAT,
  PROJECT_ARCHIVE_VERSION,
  ProjectArchiveManifest,
  type ScheduleBlock,
  SHOT_CATALOG_KEYS,
  type TransferSummary,
  z,
} from '@inkadra/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { PgInsertValue, PgTable } from 'drizzle-orm/pg-core';
import { generateKeyBetween } from 'fractional-indexing';
import type { Logger } from 'pino';
import * as Y from 'yjs';
import { readClassifications, reviveUsed } from '../classifications.ts';
import type { Database } from '../db/client.ts';
import {
  asset,
  board,
  boardDoc,
  boardVersion,
  cameraPackage,
  comment,
  elementReview,
  elementReviewEvent,
  project,
  projectExportSettings,
  projectMember,
  shareGuest,
  shareLink,
  sharePick,
  shootingDay,
  user,
  viewfinderPhoto,
} from '../db/schema.ts';
import { clearDeletions, recordDeletions, removeFiles } from '../file-deletions.ts';
import { readPreferences, readTheme } from '../http/export-settings-routes.ts';
import { cleanMime, kindOf } from '../http/uploads.ts';
import type { Jobs } from '../jobs.ts';
import { lockAccount } from '../locks.ts';
import { mailText } from '../mail-texts.ts';
import { adoptDays } from '../production.ts';
import { isOrderKey, nextOwnPosition } from '../project-order.ts';
import { entriesFor, writeBoardIndex } from '../search/index-doc.ts';
import { newSecret, sha256 } from '../secrets.ts';
import { originalKey, type Storage } from '../storage.ts';
import { assertSpace, type StorageEnv, StorageFullError } from '../storage-limits.ts';
import { remapDoc, remapMentions } from './remap.ts';
import { ArchiveError, piped, readZip, type ZipReader } from './zip.ts';

export interface ImportDeps {
  db: Database;
  storage: Storage;
  jobs: Pick<Jobs, 'processAsset'>;
  /** Largest file, as UPLOAD_MAX_SIZE; 0 = no limit. */
  uploadMaxSize: number;
  /** Largest archive, uncompressed (IMPORT_MAX_SIZE); 0 = no limit. */
  importMaxSize: number;
  /** Set: the files must fit in the importer's space and the instance's (decision 0081). */
  storageEnv?: StorageEnv;
  log?: Logger;
}

const json = LIMITS.jsonBytes;
const list = <T extends z.ZodType>(item: T, max: number) => z.array(item).max(max);

async function optionalJson<T extends z.ZodType>(
  zip: ZipReader,
  name: string,
  schema: T,
  empty: z.infer<T>,
): Promise<z.infer<T>> {
  return zip.has(name) ? zip.json(name, schema, json) : empty;
}

/** The cards of a document that do not validate: kept as stored, never shown. */
function unreadableIds(doc: Y.Doc): Set<string> {
  const ids = new Set<string>();
  for (const [id, map] of roots(doc).elements.entries()) if (!readElement(map)) ids.add(id);
  return ids;
}

/**
 * Loads and checks a document of the archive, migrated to this server's schema. Cards that cannot
 * be read stay in it, as on a running server; anything else that is not valid refuses the import.
 */
async function loadDoc(zip: ZipReader, name: string, boardId: string): Promise<Y.Doc> {
  const doc = new Y.Doc();
  const state = await zip.buffer(name, LIMITS.documentBytes);
  try {
    Y.applyUpdate(doc, state);
  } catch {
    throw new ArchiveError('invalid_archive', `${name} is not a Yjs document.`);
  }
  for (const card of roots(doc).elements.values() as Iterable<unknown>)
    if (!(card instanceof Y.Map))
      throw new ArchiveError('invalid_archive', `${name}: an element is not a card.`);
  try {
    migrateBoardDoc(doc, boardId);
  } catch (err) {
    if (err instanceof SchemaTooNewError)
      throw new ArchiveError('too_new', 'The archive comes from a newer Inkadra.');
    throw err;
  }
  if (roots(doc).elements.size > LIMITS.elements)
    throw new ArchiveError('too_large', `${name} has too many elements.`);
  const unreadable = unreadableIds(doc);
  const issues = validateBoardDoc(doc).filter(
    (i) => i.elementId === '' || !unreadable.has(i.elementId),
  );
  if (issues.length > 0)
    throw new ArchiveError('invalid_archive', `${name}: ${issues[0]?.message ?? 'invalid'}`);
  return doc;
}

/**
 * A block with the boards of this import (decision 0123): a frame or scene on a board the archive
 * does not hold loses its board id and keeps its label, so it reads as missing.
 */
export function remapBlock(block: ScheduleBlock, boardIds: ReadonlyMap<string, string>) {
  const { shotBoardId, sceneBoardId, ...rest } = block;
  const shot = shotBoardId === undefined ? undefined : boardIds.get(shotBoardId);
  const scene = sceneBoardId === undefined ? undefined : boardIds.get(sceneBoardId);
  return {
    ...rest,
    ...(shot ? { shotBoardId: shot } : {}),
    ...(scene ? { sceneBoardId: scene } : {}),
  } as ScheduleBlock;
}

/** Parents before children, whatever order boards.json lists them in (the tree is checked). */
function treeOrder(boards: ArchiveBoard[]): ArchiveBoard[] {
  const children = new Map<string | null, ArchiveBoard[]>();
  for (const b of boards) children.set(b.parentId, [...(children.get(b.parentId) ?? []), b]);
  const ordered: ArchiveBoard[] = [];
  const queue = [...(children.get(null) ?? [])];
  while (queue.length) {
    const b = queue.shift() as ArchiveBoard;
    ordered.push(b);
    queue.push(...(children.get(b.id) ?? []));
  }
  return ordered;
}

/**
 * Creates a project from an archive (decision 0037), owned by `userId` alone. Files go to
 * storage first, then everything else in one transaction; on failure before the commit the
 * files are removed, after it they belong to the project.
 */
export async function importProject(
  deps: ImportDeps,
  path: string,
  userId: string,
  progress: (done: number) => Promise<void> | void = () => {},
  /** Runs first in the import's transaction; throws when the import must not commit (#810). */
  fence: (tx: Pick<Database, 'select'>) => Promise<void> = async () => {},
): Promise<{
  projectId: string;
  projectName: string;
  /** When the archive was made, from its manifest. */
  exportedAt: string;
  summary: TransferSummary;
}> {
  const { db, storage } = deps;
  const zip = await readZip(path, {
    entries: LIMITS.entries,
    totalBytes: deps.importMaxSize > 0 ? deps.importMaxSize : Number.MAX_SAFE_INTEGER,
    compressionRatio: LIMITS.compressionRatio,
  });
  const written: string[] = [];
  let committed = false;
  try {
    const raw = await zip.json('manifest.json', z.object({ format: z.string() }).loose(), json);
    if (raw.format !== PROJECT_ARCHIVE_FORMAT)
      throw new ArchiveError('invalid_archive', 'Not an Inkadra project archive.');
    const manifest = await zip.json('manifest.json', ProjectArchiveManifest, json);
    if (manifest.formatVersion > PROJECT_ARCHIVE_VERSION)
      throw new ArchiveError(
        'unsupported_version',
        'The archive format is newer than this server.',
      );
    if (manifest.docSchemaVersion > CURRENT_SCHEMA_VERSION)
      throw new ArchiveError('too_new', 'The archive comes from a newer Inkadra.');

    const meta = await zip.json('project.json', ArchiveProject, json);
    const listed = await zip.json('boards.json', list(ArchiveBoard, LIMITS.boards), json);
    const people = await optionalJson(zip, 'people.json', list(ArchivePerson, LIMITS.people), []);
    const assets = await optionalJson(zip, 'assets.json', list(ArchiveAsset, LIMITS.assets), []);
    const versions = await optionalJson(
      zip,
      'versions.json',
      list(ArchiveVersion, LIMITS.versions),
      [],
    );
    const comments = await optionalJson(
      zip,
      'comments.json',
      list(ArchiveComment, LIMITS.comments),
      [],
    );
    const reviews = await optionalJson(
      zip,
      'reviews.json',
      z.object({
        current: list(ArchiveReviews.shape.current.element, LIMITS.rows),
        history: list(ArchiveReviews.shape.history.element, LIMITS.rows),
      }),
      { current: [], history: [] },
    );
    // Only `shots` and `todoLists` are read: the rest has never been checked on import.
    const archiveShots = await optionalJson(
      zip,
      'classifications.json',
      ArchiveClassifications.pick({ shots: true, todoLists: true }),
      {},
    );
    const exportSettings = await optionalJson(
      zip,
      'export-settings.json',
      ArchiveExportSettings.nullable(),
      null,
    );
    const days = await optionalJson(
      zip,
      'schedule.json',
      list(ArchiveShootingDay, LIMITS.rows),
      [],
    );
    const guestData = await optionalJson(
      zip,
      'guests.json',
      z.object({
        links: list(ArchiveGuests.shape.links.element, LIMITS.rows),
        guests: list(ArchiveGuests.shape.guests.element, LIMITS.rows),
        reviews: list(ArchiveGuests.shape.reviews.element, LIMITS.rows),
        history: list(ArchiveGuests.shape.history.element, LIMITS.rows),
        picks: list(ArchiveGuests.shape.picks.element, LIMITS.rows),
      }),
      { links: [], guests: [], reviews: [], history: [], picks: [] },
    );
    const viewfinder = await optionalJson(
      zip,
      'viewfinder.json',
      z.object({
        packages: list(ArchiveViewfinder.shape.packages.element, CAMERA_PACKAGES_MAX),
        photos: list(ArchiveViewfinder.shape.photos.element, LIMITS.assets),
      }),
      { packages: [], photos: [] },
    );
    const problem = checkArchiveStructure({
      photos: viewfinder.photos,
      guests: guestData,
      boards: listed,
      assets,
      comments,
      versions,
      reviews,
      schedule: days,
      logoAssetId: exportSettings?.logoAssetId ?? null,
    });
    if (problem) throw new ArchiveError('invalid_archive', `Inconsistent archive: ${problem}.`);
    const boards = treeOrder(listed);
    const root = boards[0] as ArchiveBoard;

    // People are never matched to accounts (decision 0037): everything belongs to the
    // importer and keeps the author's name as display-only text.
    const names = new Map(people.map((p) => [p.id.toLowerCase(), p.name]));
    const person = (_id: string) => userId;
    const personOrNull = (id: string | null) => (id ? userId : null);
    const nameOf = (id: string | null) => (id ? (names.get(id.toLowerCase()) ?? null) : null);
    const remappedPeople = people.length;

    const boardIds = new Map(boards.map((b) => [b.id, randomUUID()]));
    for (const b of boards)
      if (b !== root && !isOrderKey(b.position))
        throw new ArchiveError('invalid_archive', `Board ${b.id} has an invalid position.`);

    // Documents first: a bad one fails the import before any file is written. Each is loaded,
    // checked and dropped; the import reads it again when it writes it, so memory holds one
    // document at a time whatever the size of the project.
    for (const b of boards) {
      const name = `boards/${b.id}/document.yjs`;
      if (zip.has(name)) (await loadDoc(zip, name, boardIds.get(b.id) as string)).destroy();
    }
    for (const v of versions) {
      const id = boardIds.get(v.boardId);
      const name = `versions/${v.id}.yjs`;
      if (id && zip.has(name)) (await loadDoc(zip, name, id)).destroy();
    }
    await progress(0.05);

    // Files: streamed into storage with the size and checksum checked on the way.
    const archiveBytes = assets.reduce((n, a) => n + a.size, 0);
    const totalBytes = archiveBytes || 1;
    // All or nothing: the files must fit before any is written, and again when the project is
    // committed (below), under the lock that keeps parallel uploads from passing a limit.
    const fits = async (tx: Pick<Database, 'select' | 'execute'>, bytes: number) => {
      if (!deps.storageEnv) return;
      try {
        await assertSpace(tx, deps.storageEnv, userId, bytes);
      } catch (err) {
        if (err instanceof StorageFullError)
          throw new ArchiveError('storage_full', 'The files do not fit in the space left.');
        throw err;
      }
    };
    await db.transaction((tx) => fits(tx, archiveBytes));
    let bytesDone = 0;
    let skippedFiles = 0;
    const stored = new Map<string, { id: string; size: number; sha256: string }>();
    const max = deps.uploadMaxSize > 0 ? deps.uploadMaxSize : Number.MAX_SAFE_INTEGER;
    for (const a of assets) {
      const name = `files/${a.id}`;
      const size = zip.size(name);
      if (size === null || size !== a.size || size > max) {
        skippedFiles += 1;
        continue;
      }
      const id = randomUUID();
      const hash = createHash('sha256');
      const hashing = new Transform({
        transform(chunk, _enc, done) {
          hash.update(chunk);
          done(null, chunk);
        },
      });
      const key = originalKey(id);
      // Recorded first: after a crash before the rows below, the sweep removes it (#801).
      await recordDeletions(db, [key]);
      written.push(key);
      // piped: a damaged or truncated entry fails the write instead of hanging it.
      await storage.writeStream(
        key,
        piped(await zip.stream(name, size), hashing),
        cleanMime(a.mime, a.filename),
      );
      const digest = hash.digest('hex');
      if (a.sha256 && a.sha256 !== digest) {
        await removeFiles(db, storage, [key]);
        written.pop();
        skippedFiles += 1;
        continue;
      }
      stored.set(a.id, { id, size, sha256: digest });
      bytesDone += size;
      await progress(0.05 + 0.85 * (bytesDone / totalBytes));
    }
    const catalogs = await readClassifications(db);
    const here = new Set(SHOT_CATALOG_KEYS.flatMap((key) => catalogs[key].map((o) => o.id)));
    const shotText = new Map(
      (archiveShots.shots ?? []).filter((o) => !here.has(o.id)).map((o) => [o.id, o.label]),
    );
    // A kind of to-do list of another instance becomes the kind of the same name here, else
    // the list's title (decision 0136): no card holds a kind this instance does not know.
    const kindsHere = new Set(catalogs.todoLists.map((o) => o.id));
    const kindByName = new Map(catalogs.todoLists.map((o) => [o.label.toLowerCase(), o.id]));
    const kindNames = new Map((archiveShots.todoLists ?? []).map((o) => [o.id, o.label]));
    const todoList = (list: string) => {
      if (kindsHere.has(list) || !CATALOG_UUID.test(list)) return { list };
      const title = kindNames.get(list);
      const same = title && kindByName.get(title.toLowerCase());
      return same ? { list: same } : { title };
    };
    const maps = {
      boards: boardIds,
      assets: new Map([...stored].map(([from, file]) => [from, file.id])),
      person,
      shotText,
      todoList,
    };
    /** A document of the archive, checked, migrated and pointing at this project's ids. */
    const document = async (name: string, boardId: string) => {
      const doc = zip.has(name) ? await loadDoc(zip, name, boardId) : new Y.Doc();
      if (!zip.has(name)) migrateBoardDoc(doc, boardId);
      remapDoc(doc, boardId, maps);
      return doc;
    };

    // What the boards' search index will hold: a value removed here since the export comes
    // back, archived (decision 0126), in one go before any row (decision 0134), so the index
    // of each board below finds nothing left to bring back and takes no lock.
    const tags = new Set<string>();
    const text: string[] = [];
    // Counted here, as each board is stored: rewriting its ids makes some cards readable again.
    const unreadableCards: NonNullable<TransferSummary['unreadableCards']> = [];
    for (const b of boards) {
      const boardId = boardIds.get(b.id) as string;
      const doc = await document(`boards/${b.id}/document.yjs`, boardId);
      try {
        const count = unreadableIds(doc).size;
        if (count)
          unreadableCards.push({ boardId, title: b === root ? meta.name : b.title, count });
        for (const e of entriesFor(doc)) {
          for (const t of e.tags) tags.add(t);
          if (e.type === 'frame' || e.type === 'todo') text.push(e.text);
        }
      } finally {
        doc.destroy();
      }
    }

    const projectId = randomUUID();
    const commentIds = new Map(comments.map((c) => [c.id, randomUUID()]));
    let elements = 0;
    const created = await db.transaction(async (tx) => {
      // Locks in the order of locks.ts (decision 0134), all before the transfer row `fence`
      // locks: the classification uses and the catalog (reviveUsed), then the importer's
      // account, which their deletion and their other creations wait for.
      await reviveUsed(tx, { projectTypes: meta.type ? [meta.type] : [], tags, text });
      await lockAccount(tx, userId);
      const [importer] = await tx
        .select({ id: user.id })
        .from(user)
        .where(and(eq(user.id, userId), isNull(user.deactivatedAt)));
      if (!importer) throw new ArchiveError('invalid_archive', 'gone');
      await fence(tx);
      // The files belong to the rows made here: no longer to remove.
      await clearDeletions(tx, written);
      // After the importer's own projects (decision 0134), the project's own position too.
      const position = await nextOwnPosition(tx, userId);
      await tx.insert(project).values({
        id: projectId,
        name: meta.name,
        iconShape: meta.icon.shape,
        iconColor: meta.icon.color,
        iconEmoji: meta.icon.emoji ?? null,
        type: meta.type,
        timeZone: meta.timeZone ?? null,
        shootingStart: meta.shootingStart,
        shootingEnd: meta.shootingEnd,
        position,
        createdBy: userId,
      });
      await tx.insert(projectMember).values({ projectId, userId, role: 'owner', position });

      // Boards one by one, parents first: each carries its document and search index.
      for (const b of boards) {
        const isRoot = b === root;
        const id = boardIds.get(b.id) as string;
        await tx.insert(board).values({
          id,
          projectId,
          parentBoardId: b.parentId ? (boardIds.get(b.parentId) as string) : null,
          kind: b.kind,
          views: b.views ?? null,
          // The root board carries the project name, as on creation.
          title: isRoot ? meta.name : b.title,
          position: isRoot ? 'a0' : b.position,
          // Set once the files exist, at the end (see below).
          coverAssetId: null,
          icon: b.icon ?? null,
          docSchemaVersion: CURRENT_SCHEMA_VERSION,
          createdBy: personOrNull(b.createdBy),
          createdAt: new Date(b.createdAt),
        });
        const doc = await document(`boards/${b.id}/document.yjs`, id);
        try {
          const state = Y.encodeStateAsUpdate(doc);
          await tx.insert(boardDoc).values({
            boardId: id,
            state,
            schemaVersion: CURRENT_SCHEMA_VERSION,
            size: state.byteLength,
            // Its files were never indexed: the index records them all, as the importer owns the
            // new project and may download every file of it (decision 0150).
            filesIndexed: false,
          });
          elements += await writeBoardIndex(tx, id, doc);
        } finally {
          doc.destroy();
        }
      }

      for (const v of versions) {
        const boardId = boardIds.get(v.boardId);
        const name = `versions/${v.id}.yjs`;
        if (!boardId || !zip.has(name)) continue;
        const doc = await document(name, boardId);
        try {
          const state = Y.encodeStateAsUpdate(doc);
          await tx.insert(boardVersion).values({
            boardId,
            kind: 'named',
            name: v.name,
            state,
            schemaVersion: CURRENT_SCHEMA_VERSION,
            size: state.byteLength,
            elementCount: roots(doc).elements.size,
            createdBy: personOrNull(v.createdBy),
            importedAuthor: nameOf(v.createdBy),
            createdAt: new Date(v.createdAt),
          });
        } finally {
          doc.destroy();
        }
      }

      // Thread starts before replies (the structure check made sure every reply has one).
      const guestThreads = new Set(
        comments.filter((c) => c.threadId === null && c.guestName !== null).map((c) => c.id),
      );
      const commentRow = (c: (typeof comments)[number]) => {
        const guest = c.guestName !== null;
        return {
          id: commentIds.get(c.id) as string,
          projectId,
          boardId: boardIds.get(c.boardId) as string,
          elementId: c.elementId,
          threadId: c.threadId ? (commentIds.get(c.threadId) as string) : null,
          // Guests and people alike become the importer, with their name kept for display.
          authorId: guest ? userId : personOrNull(c.authorId),
          importedAuthor: guest ? c.guestName || null : nameOf(c.authorId),
          body: c.deletedAt ? '' : remapMentions(c.body, names),
          mentions: [],
          // Share links are not exported: a guest thread without its link would read, under
          // decision 0013, as visible to every link. Replies follow their thread.
          visibility:
            guest || (c.threadId !== null && guestThreads.has(c.threadId))
              ? ('team' as const)
              : c.visibility,
          pin: c.pin,
          resolvedAt: c.threadId === null && c.resolvedAt ? new Date(c.resolvedAt) : null,
          resolvedBy: c.threadId === null && c.resolvedAt ? personOrNull(c.resolvedBy) : null,
          createdAt: new Date(c.createdAt),
          editedAt: c.editedAt ? new Date(c.editedAt) : null,
          deletedAt: c.deletedAt ? new Date(c.deletedAt) : null,
        };
      };
      await insertBatches(tx, comment, comments.filter((c) => c.threadId === null).map(commentRow));
      await insertBatches(tx, comment, comments.filter((c) => c.threadId !== null).map(commentRow));

      // One team status per card: the last one listed wins.
      const current = new Map<string, (typeof reviews.current)[number]>();
      for (const r of reviews.current) current.set(`${r.boardId}:${r.elementId}`, r);
      await insertBatches(
        tx,
        elementReview,
        [...current.values()].map((r) => ({
          boardId: boardIds.get(r.boardId) as string,
          projectId,
          elementId: r.elementId,
          status: r.status,
          note: r.note,
          changedBy: personOrNull(r.changedBy),
          importedAuthor: nameOf(r.changedBy),
          requestedBy: personOrNull(r.requestedBy),
          changedAt: new Date(r.changedAt),
        })),
      );
      await insertBatches(
        tx,
        elementReviewEvent,
        reviews.history.map((e) => ({
          boardId: boardIds.get(e.boardId) as string,
          elementId: e.elementId,
          previous: e.previous,
          status: e.status,
          note: e.note,
          userId: personOrNull(e.userId),
          importedAuthor: nameOf(e.userId),
          createdAt: new Date(e.createdAt),
        })),
      );
      await insertBatches(
        tx,
        shootingDay,
        days.map((d) => ({
          projectId,
          boardId: boardIds.get(d.boardId) as string,
          date: d.date,
          callTime: d.callTime,
          wrap: d.wrap,
          location: d.location,
          notes: d.notes,
          blocks: d.blocks.map((block) => remapBlock(block, boardIds)),
        })),
      );
      // Before format 2 the days were the storyboards' (decision 0123): they move to a
      // Production board, made as a running server makes it, at the end of the root.
      if (
        manifest.formatVersion < 2 &&
        days.length > 0 &&
        !boards.some((b) => b.kind === 'production')
      ) {
        const rootId = boardIds.get(root.id) as string;
        const [last] = await tx
          .select({ position: board.position })
          .from(board)
          .where(eq(board.parentBoardId, rootId))
          .orderBy(desc(board.position))
          .limit(1);
        const [importer] = await tx
          .select({ locale: user.locale })
          .from(user)
          .where(eq(user.id, userId));
        const productionId = randomUUID();
        await tx.insert(board).values({
          id: productionId,
          projectId,
          parentBoardId: rootId,
          kind: 'production',
          views: NEW_BOARD_VIEWS.production,
          title: mailText({ locale: importer?.locale }).productionBoard,
          position: generateKeyBetween(last?.position ?? null, null),
          docSchemaVersion: CURRENT_SCHEMA_VERSION,
          createdBy: userId,
        });
        await adoptDays(tx, projectId, productionId);
      }

      // The storage lock, then the asset rows (#879, locks.ts). The asset rows lock their
      // uploader's storage total, which an upload holding the storage lock may wait for, so
      // they come last: the storage lock is held only for the files, what points at them and
      // the commit, not for the boards, versions and comments above. The files must still
      // fit: another upload may have taken the space meanwhile.
      await fits(
        tx,
        [...stored.values()].reduce((n, f) => n + f.size, 0),
      );
      await insertBatches(
        tx,
        asset,
        assets.flatMap((a) => {
          const file = stored.get(a.id);
          if (!file) return [];
          const mime = cleanMime(a.mime, a.filename);
          return [
            {
              id: file.id,
              projectId,
              kind: kindOf(mime, a.filename),
              mime,
              filename: a.filename,
              size: file.size,
              sha256: file.sha256,
              storageKey: originalKey(file.id),
              status: 'processing' as const,
              sourceUrl: a.sourceUrl,
              // Always the importer, even without an author in the archive: the files count
              // in their space (decision 0081).
              createdBy: userId,
              importedAuthor: nameOf(a.createdBy),
              createdAt: new Date(a.createdAt),
            },
          ];
        }),
      );

      for (const b of boards) {
        const cover = b.coverAssetId ? stored.get(b.coverAssetId)?.id : undefined;
        if (cover)
          await tx
            .update(board)
            .set({ coverAssetId: cover })
            .where(eq(board.id, boardIds.get(b.id) as string));
      }
      // Guest picks and the export logo point at files too.
      await importGuests(tx, guestData, { projectId, userId, boardIds, stored });

      if (exportSettings) {
        // The logo stays only if its file was stored and is one a logo may be (decision 0039).
        const logo = exportSettings.logoAssetId
          ? assets.find((a) => a.id === exportSettings.logoAssetId)
          : undefined;
        const file = logo ? stored.get(logo.id) : undefined;
        const fits =
          logo !== undefined &&
          file !== undefined &&
          file.size <= EXPORT_LOGO_MAX_BYTES &&
          (EXPORT_LOGO_TYPES as readonly string[]).includes(cleanMime(logo.mime, logo.filename));
        await tx.insert(projectExportSettings).values({
          projectId,
          preferences: readPreferences(exportSettings.preferences),
          theme: readTheme(exportSettings.theme ?? null),
          logoAssetId: fits ? file.id : null,
          updatedBy: userId,
        });
      }

      await insertBatches(
        tx,
        cameraPackage,
        viewfinder.packages.map((row) => ({
          ...row,
          projectId,
          createdBy: personOrNull(row.createdBy),
          importedAuthor: nameOf(row.createdBy),
          createdAt: new Date(row.createdAt),
        })),
      );
      await insertBatches(
        tx,
        viewfinderPhoto,
        viewfinder.photos.flatMap(({ assetId, scene, ...photo }) => {
          const file = stored.get(assetId);
          if (!file) return [];
          const boardId = scene ? boardIds.get(scene.boardId) : undefined;
          return {
            ...photo,
            projectId,
            assetId: file.id,
            scene: scene && boardId ? { boardId, elementId: scene.elementId } : null,
            takenAt: new Date(photo.takenAt),
            createdBy: personOrNull(photo.createdBy),
            importedAuthor: nameOf(photo.createdBy),
            createdAt: new Date(photo.createdAt),
          };
        }),
      );

      return { commentCount: comments.length };
    });
    // From here the project exists: its files belong to it and are never removed on error.
    committed = true;

    // Thumbnails, EXIF and palette are made again, as for any upload. Best effort: an asset
    // whose job could not be queued stays `processing`, and the hourly sweep queues it again.
    for (const file of stored.values()) {
      await deps.jobs.processAsset(file.id).catch((err) => {
        deps.log?.warn({ err, asset: file.id }, 'imported file not queued, the sweep retries');
      });
    }
    await progress(1);
    return {
      projectId,
      projectName: meta.name,
      exportedAt: manifest.exportedAt,
      summary: {
        boards: boards.length,
        elements,
        files: stored.size,
        comments: created.commentCount,
        skippedFiles,
        remappedPeople,
        ...(unreadableCards.length ? { unreadableCards } : {}),
      },
    };
  } catch (err) {
    if (!committed && written.length) await removeFiles(db, storage, written).catch(() => {});
    throw err;
  } finally {
    zip.close();
  }
}

/**
 * Guest decisions and proofing (decision 0086). Each link of the archive becomes a link of the
 * new project that is already revoked and has a token nobody was given: no address opens it
 * and a revoked link cannot be changed. Its guests have no session, so nobody can act as them;
 * they keep their names, and the team sees their decisions and picks as on the exporting
 * server. Like any stopped link, retention clears the names 90 days after the import.
 */
async function importGuests(
  tx: Pick<Database, 'insert'>,
  data: ArchiveGuests,
  ids: {
    projectId: string;
    userId: string;
    boardIds: Map<string, string>;
    stored: Map<string, { id: string }>;
  },
) {
  if (data.guests.length === 0) return;
  const now = new Date();
  // Only links some guest belongs to, as an export writes them: a hand-made archive's empty
  // link adds nothing.
  const used = new Set(data.guests.map((g) => g.linkId));
  const usedLinks = data.links.filter((l) => used.has(l.id));
  const links = new Map(usedLinks.map((l) => [l.id, randomUUID()]));
  const guests = new Map(data.guests.map((g) => [g.id, randomUUID()]));
  const linkOf = new Map(data.guests.map((g) => [g.id, links.get(g.linkId) as string]));
  const board = (id: string) => ids.boardIds.get(id) as string;
  await insertBatches(
    tx,
    shareLink,
    usedLinks.map((l) => ({
      id: links.get(l.id) as string,
      projectId: ids.projectId,
      boardId: board(l.boardId),
      role: l.role,
      includeSubBoards: l.includeSubBoards,
      label: l.label,
      // A token made and thrown away: its hash matches no address.
      tokenHash: sha256(newSecret('', 32)),
      tokenSealed: '',
      proofing: l.proofing,
      createdBy: ids.userId,
      revokedAt: now,
      createdAt: new Date(l.createdAt),
    })),
  );
  await insertBatches(
    tx,
    shareGuest,
    data.guests.map((g) => ({
      id: guests.get(g.id) as string,
      shareLinkId: linkOf.get(g.id) as string,
      name: g.name,
      tokenHash: null,
      sessionExpiresAt: now,
      authenticatedAt: new Date(g.createdAt),
      lastSeenAt: new Date(g.createdAt),
      createdAt: new Date(g.createdAt),
    })),
  );
  // One decision per link and card: the last one listed wins.
  const current = new Map<string, (typeof data.reviews)[number]>();
  for (const r of data.reviews)
    current.set(`${linkOf.get(r.guestId)}:${r.boardId}:${r.elementId}`, r);
  await insertBatches(
    tx,
    elementReview,
    [...current.values()].map((r) => ({
      boardId: board(r.boardId),
      projectId: ids.projectId,
      elementId: r.elementId,
      status: r.status,
      note: r.note,
      changedByGuest: guests.get(r.guestId) as string,
      shareLinkId: linkOf.get(r.guestId) as string,
      changedAt: new Date(r.changedAt),
    })),
  );
  await insertBatches(
    tx,
    elementReviewEvent,
    data.history.map((e) => ({
      boardId: board(e.boardId),
      elementId: e.elementId,
      previous: e.previous,
      status: e.status,
      note: e.note,
      guestId: guests.get(e.guestId) as string,
      shareLinkId: linkOf.get(e.guestId) as string,
      createdAt: new Date(e.createdAt),
    })),
  );
  // One pick per guest and card, as stored.
  const picks = new Map<string, (typeof data.picks)[number]>();
  for (const p of data.picks) picks.set(`${p.guestId}:${p.boardId}:${p.elementId}`, p);
  await insertBatches(
    tx,
    sharePick,
    [...picks.values()].map((p) => ({
      guestId: guests.get(p.guestId) as string,
      shareLinkId: linkOf.get(p.guestId) as string,
      boardId: board(p.boardId),
      elementId: p.elementId,
      assetId: p.assetId ? (ids.stored.get(p.assetId)?.id ?? null) : null,
      pick: p.pick,
      stars: p.stars,
      updatedAt: new Date(p.updatedAt),
    })),
  );
}

/** Multi-row inserts, a few hundred rows per statement. */
async function insertBatches<T extends PgTable>(
  tx: Pick<Database, 'insert'>,
  table: T,
  rows: PgInsertValue<T>[],
  size = 500,
) {
  for (let i = 0; i < rows.length; i += size)
    await tx.insert(table).values(rows.slice(i, i + size));
}
