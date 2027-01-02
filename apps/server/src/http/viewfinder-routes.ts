import {
  API_PREFIX,
  CAMERA_PACKAGE_LIMIT,
  CAMERA_PACKAGES_MAX,
  type CameraPackage,
  CameraPackageInput,
  Id,
  LENS_CHECK_LIMIT,
  LENS_CHECKS_MAX,
  LensCheckInput,
  LensCheckQuery,
  LensCheckRemoval,
  type LensChecks,
  PHOTO_EXISTS,
  PHOTO_SCENE_MISSING,
  type PhotoLocation,
  type PhotoScene,
  type ProjectRole,
  sharedFieldOfView,
  UpdateCameraPackage,
  UpdateViewfinderPhoto,
  UpdateViewfinderSetting,
  type ViewfinderPhoto,
  ViewfinderPhotoInput,
  ViewfinderPhotoQuery,
  type ViewfinderSetting,
  z,
} from '@inkadra/shared';
import {
  and,
  asc,
  count,
  DrizzleQueryError,
  desc,
  eq,
  isNotNull,
  isNull,
  ne,
  type SQL,
  sql,
} from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  type Actor,
  assetRolesLight,
  atLeast,
  projectRole,
  requireProjectRole,
} from '../access.ts';
import type { Auth } from '../auth.ts';
import { movedTo } from '../card-moves.ts';
import type { Database } from '../db/client.ts';
import {
  asset,
  board,
  cameraPackage,
  elementMove,
  lensCheck,
  project,
  user,
  viewfinderPhoto,
  viewfinderSettings,
} from '../db/schema.ts';
import { recordDeletions } from '../file-deletions.ts';
import type { Jobs } from '../jobs.ts';
import { lockActiveAccount } from '../locks.ts';
import { removeFilesLater } from '../queues.ts';
import { RateLimiter } from '../rate-limits.ts';
import type { Storage } from '../storage.ts';
import { iso } from './api-routes.ts';
import { requireActor } from './auth-routes.ts';
import { HttpError } from './errors.ts';
import { idempotentCreation } from './idempotency.ts';
import { afterCursor, atText, decodeCursor, pageOf } from './keyset.ts';
import { dropUnusedFile } from './unused-file.ts';

interface Deps {
  db: Database;
  auth: Auth;
  storage: Storage;
  jobs: Jobs;
}

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

const v1 = (path: string) => `${API_PREFIX}${path}`;
const ProjectParams = z.object({ projectId: Id });
const PackageParams = z.object({ packageId: Id });
const PhotoParams = z.object({ photoId: Id });
const Revision = z.strictObject({ revision: z.number().int().min(1) });

const presentPackage = (row: typeof cameraPackage.$inferSelect): CameraPackage => ({
  ...row,
  createdAt: iso(row.createdAt),
  updatedAt: iso(row.updatedAt),
});

/** Positions leave the server only here, for project members, and only while the project keeps them. */
const presentPhoto = (
  { lat, lon, accuracy, ...row }: typeof viewfinderPhoto.$inferSelect,
  kind: string,
  keepsLocation: boolean,
): ViewfinderPhoto => ({
  ...row,
  kind: kind === 'video' ? 'video' : 'image',
  location: keepsLocation && lat !== null && lon !== null ? { lat, lon, accuracy } : null,
  takenAt: iso(row.takenAt),
  createdAt: iso(row.createdAt),
  updatedAt: iso(row.updatedAt),
});

const readSetting = async (
  db: Pick<Database, 'select'>,
  projectId: string,
): Promise<ViewfinderSetting> =>
  (
    await db
      .select({ location: viewfinderSettings.location, revision: viewfinderSettings.revision })
      .from(viewfinderSettings)
      .where(eq(viewfinderSettings.projectId, projectId))
  )[0] ?? { location: false, revision: 0 };
const keepsLocation = async (db: Pick<Database, 'select'>, projectId: string) =>
  (await readSetting(db, projectId)).location;

/**
 * Before a write to the photos of a project, and before the rows of its boards and files: a
 * change that holds the project for longer goes first or waits.
 */
const shareProject = (tx: Tx, projectId: string) =>
  tx.select({ id: project.id }).from(project).where(eq(project.id, projectId)).for('key share');

/**
 * The position to store: none while the project does not keep them. The setting stays locked until
 * the write commits, so turning location off waits for it, then erases it too.
 */
async function positionToStore(tx: Tx, projectId: string, location: PhotoLocation | null) {
  const [setting] = await tx
    .select({ location: viewfinderSettings.location })
    .from(viewfinderSettings)
    .where(eq(viewfinderSettings.projectId, projectId))
    .for('share');
  return setting?.location && location ? location : { lat: null, lon: null, accuracy: null };
}

/** A failed query names its values, and errors are logged: a position must not get there. */
async function withoutValues<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (err) {
    if (err instanceof DrizzleQueryError) throw err.cause ?? new Error('The query failed');
    throw err;
  }
}

/** A row by its own id: people outside its project learn no more than for an unknown id. */
async function requireRowRole(
  db: Database,
  actor: Actor,
  row: { projectId: string } | undefined,
  needed: ProjectRole,
  what: string,
) {
  const role = row ? await projectRole(db, actor, row.projectId) : null;
  if (!row || role === null) throw new HttpError('not_found', `${what} not found.`);
  if (!atLeast(role, needed)) throw new HttpError('forbidden', `Needs the ${needed} role.`);
}

/**
 * The scene where its card is now: one that moved to another storyboard since the photo was taken
 * is followed there (decision 0141). Only its board is checked: a scene deleted meanwhile must not
 * hold up a phone's queue, and reads as missing like one deleted later.
 */
async function currentScene(tx: Tx, projectId: string, scene: PhotoScene | null) {
  if (!scene) return null;
  const { elementId } = scene;
  let { boardId } = scene;
  const seen = new Set<string>();
  while (!seen.has(boardId)) {
    seen.add(boardId);
    const [moved] = await tx
      .select({ to: elementMove.toBoardId })
      .from(elementMove)
      .where(and(eq(elementMove.boardId, boardId), eq(elementMove.elementId, elementId)));
    if (!moved) break;
    boardId = moved.to;
  }
  // One board is locked, never two: a move locks both of its boards, by id.
  if (await movedTo(tx, boardId, elementId))
    throw new HttpError('conflict', 'The scene is moving to another board: try again.');
  const [there] = await tx
    .select({ id: board.id })
    .from(board)
    .where(and(eq(board.id, boardId), eq(board.projectId, projectId)));
  if (!there)
    throw new HttpError('bad_request', 'The scene is not on a board of this project.', {
      reason: PHOTO_SCENE_MISSING,
    });
  return { boardId, elementId };
}

/**
 * Camera packages, photos, the location setting and lens checks of the mobile viewfinder (decision
 * 0158). Project data, like the crew (0091): a grant on one board gives 404.
 */
export function registerViewfinderRoutes(app: FastifyInstance, deps: Deps) {
  const { db, auth } = deps;
  const limiter = new RateLimiter(10, 60_000, 'viewfinder-routes:lensChecks');

  // Camera packages
  app.get(v1('/projects/:projectId/camera-packages'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const { projectId } = ProjectParams.parse(req.params);
    await requireProjectRole(db, actor, projectId, 'viewer');
    const rows = await db
      .select()
      .from(cameraPackage)
      .where(eq(cameraPackage.projectId, projectId))
      .orderBy(asc(cameraPackage.createdAt), asc(cameraPackage.id));
    return { items: rows.map(presentPackage), nextCursor: null };
  });

  const packageOf = async (id: string) =>
    (await db.select().from(cameraPackage).where(eq(cameraPackage.id, id)))[0];

  app.post(v1('/projects/:projectId/camera-packages'), async (req, reply) => {
    const actor = await requireActor(auth, req, db);
    const { projectId } = ProjectParams.parse(req.params);
    await requireProjectRole(db, actor, projectId, 'editor');
    const input = CameraPackageInput.parse(req.body);
    const result = await idempotentCreation(
      db,
      req,
      actor.id,
      `camera-package:${projectId}`,
      input,
      async (tx) => {
        // The project row makes two creations at the limit count one after the other.
        const [locked] = await tx
          .select({ id: project.id })
          .from(project)
          .where(eq(project.id, projectId))
          .for('no key update');
        if (!locked) throw new HttpError('not_found', 'Project not found.');
        const [there] = await tx
          .select({ n: count() })
          .from(cameraPackage)
          .where(eq(cameraPackage.projectId, projectId));
        if ((there?.n ?? 0) >= CAMERA_PACKAGES_MAX)
          throw new HttpError(
            'conflict',
            `A project has at most ${CAMERA_PACKAGES_MAX} camera packages.`,
            { reason: CAMERA_PACKAGE_LIMIT },
          );
        const [row] = await tx
          .insert(cameraPackage)
          .values({ ...input, projectId, createdBy: actor.id })
          .returning();
        if (!row) throw new Error('Camera package missing');
        return row;
      },
    );
    const row = 'created' in result ? result.created : await packageOf(result.replayed);
    if (!row) throw new HttpError('not_found', 'Camera package not found.');
    return reply.code(201).send(presentPackage(row));
  });

  const stalePackage = async (id: string) => {
    const current = await packageOf(id);
    if (!current) return new HttpError('not_found', 'Camera package not found.');
    return new HttpError('conflict', 'The camera package changed meanwhile.', {
      current: presentPackage(current),
    });
  };

  app.patch(v1('/camera-packages/:packageId'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const { packageId } = PackageParams.parse(req.params);
    await requireRowRole(db, actor, await packageOf(packageId), 'editor', 'Camera package');
    const { revision, ...patch } = UpdateCameraPackage.parse(req.body);
    const [row] = await db
      .update(cameraPackage)
      .set({ ...patch, revision: revision + 1, updatedAt: new Date() })
      .where(and(eq(cameraPackage.id, packageId), eq(cameraPackage.revision, revision)))
      .returning();
    if (!row) throw await stalePackage(packageId);
    return presentPackage(row);
  });

  app.delete(v1('/camera-packages/:packageId'), async (req, reply) => {
    const actor = await requireActor(auth, req, db);
    const { packageId } = PackageParams.parse(req.params);
    await requireRowRole(db, actor, await packageOf(packageId), 'editor', 'Camera package');
    const { revision } = Revision.parse(req.body);
    const gone = await db
      .delete(cameraPackage)
      .where(and(eq(cameraPackage.id, packageId), eq(cameraPackage.revision, revision)))
      .returning({ id: cameraPackage.id });
    if (!gone.length) throw await stalePackage(packageId);
    return reply.code(204).send();
  });

  // Photos
  const readPhotos = (where: SQL | undefined, limit: number) =>
    db
      .select({
        photo: viewfinderPhoto,
        kind: asset.kind,
        id: viewfinderPhoto.id,
        at: atText(viewfinderPhoto.takenAt),
      })
      .from(viewfinderPhoto)
      .innerJoin(asset, eq(asset.id, viewfinderPhoto.assetId))
      .where(where)
      .orderBy(desc(viewfinderPhoto.takenAt), desc(viewfinderPhoto.id))
      .limit(limit);
  const readPhoto = async (id: string) => {
    const [row] = await readPhotos(eq(viewfinderPhoto.id, id), 1);
    if (!row) throw new HttpError('not_found', 'Photo not found.');
    return presentPhoto(row.photo, row.kind, await keepsLocation(db, row.photo.projectId));
  };
  const photoOf = async (id: string) =>
    (
      await db
        .select({
          projectId: viewfinderPhoto.projectId,
          assetId: viewfinderPhoto.assetId,
          scene: viewfinderPhoto.scene,
          revision: viewfinderPhoto.revision,
        })
        .from(viewfinderPhoto)
        .where(eq(viewfinderPhoto.id, id))
    )[0];
  const stalePhoto = async (id: string) =>
    new HttpError('conflict', 'The photo changed meanwhile.', { current: await readPhoto(id) });

  app.get(v1('/projects/:projectId/photos'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const { projectId } = ProjectParams.parse(req.params);
    await requireProjectRole(db, actor, projectId, 'viewer');
    const { cursor, limit, boardId, elementId } = ViewfinderPhotoQuery.parse(req.query);
    if (!boardId !== !elementId)
      throw new HttpError('bad_request', 'A scene is a boardId and an elementId.');
    const after = decodeCursor(cursor);
    const keeps = await keepsLocation(db, projectId);
    const found = await readPhotos(
      and(
        eq(viewfinderPhoto.projectId, projectId),
        boardId
          ? sql`${viewfinderPhoto.scene} = ${JSON.stringify({ boardId, elementId })}::jsonb`
          : undefined,
        after ? afterCursor(viewfinderPhoto.takenAt, viewfinderPhoto.id, after) : undefined,
      ),
      limit + 1,
    );
    const { rows, nextCursor } = pageOf(found, limit);
    // A photo whose file the person may not open (0148) is left out; the page is then shorter.
    const files = await assetRolesLight(
      db,
      actor,
      rows.map((r) => r.photo.assetId),
    );
    const readable = rows.filter((r) => files.get(r.photo.assetId)?.role);
    return { items: readable.map((r) => presentPhoto(r.photo, r.kind, keeps)), nextCursor };
  });

  app.post(v1('/projects/:projectId/photos'), async (req, reply) => {
    const actor = await requireActor(auth, req, db);
    const { projectId } = ProjectParams.parse(req.params);
    await requireProjectRole(db, actor, projectId, 'editor');
    const input = ViewfinderPhotoInput.parse(req.body);
    const creation = idempotentCreation(
      db,
      req,
      actor.id,
      `photo:${projectId}`,
      input,
      async (tx) => {
        await shareProject(tx, projectId);
        const scene = await currentScene(tx, projectId, input.scene);
        // Locked, so two requests for one file come one after the other.
        const [file] = await tx
          .select()
          .from(asset)
          .where(and(eq(asset.id, input.assetId), eq(asset.projectId, projectId)))
          .for('no key update');
        // Deleting a photo deletes its file: only the person who uploaded it makes it one.
        if (file?.createdBy !== actor.id)
          throw new HttpError('bad_request', 'The file is not one you uploaded to this project.');
        if (file.boardId !== null)
          throw new HttpError('bad_request', 'Upload the file to the project, without a board.');
        if (file.kind !== 'image' && file.kind !== 'video')
          throw new HttpError('bad_request', 'A photo is an image or a video.');
        if (file.status === 'pending')
          throw new HttpError('bad_request', 'The upload of the file is not finished.');
        const [taken] = await tx
          .select({ id: viewfinderPhoto.id })
          .from(viewfinderPhoto)
          .where(eq(viewfinderPhoto.assetId, file.id));
        if (taken)
          throw new HttpError('conflict', 'This file is a photo already.', {
            reason: PHOTO_EXISTS,
            photoId: taken.id,
          });
        const { location, takenAt, ...rest } = input;
        const [row] = await tx
          .insert(viewfinderPhoto)
          .values({
            ...rest,
            ...(await positionToStore(tx, projectId, location)),
            projectId,
            scene,
            takenAt: new Date(takenAt),
            createdBy: actor.id,
          })
          .returning({ id: viewfinderPhoto.id });
        if (!row) throw new Error('Photo missing');
        return row;
      },
    );
    const result = await withoutValues(creation);
    // A retry is answered with the photo as it is now: 404 once it is gone.
    const id = 'created' in result ? result.created.id : result.replayed;
    return reply.code(201).send(await readPhoto(id));
  });

  app.patch(v1('/photos/:photoId'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const { photoId } = PhotoParams.parse(req.params);
    const before = await photoOf(photoId);
    await requireRowRole(db, actor, before, 'editor', 'Photo');
    const { revision, scene, note, location } = UpdateViewfinderPhoto.parse(req.body);
    if (!before || before.revision !== revision) throw await stalePhoto(photoId);
    const { projectId } = before;
    // A scene that stays is not checked again: its board may be gone since.
    const sameScene =
      scene?.boardId === before.scene?.boardId && scene?.elementId === before.scene?.elementId;
    const change = db.transaction(async (tx) => {
      await shareProject(tx, projectId);
      const there =
        scene === undefined || sameScene ? undefined : await currentScene(tx, projectId, scene);
      return tx
        .update(viewfinderPhoto)
        .set({
          note,
          scene: there,
          ...(location === undefined ? {} : await positionToStore(tx, projectId, location)),
          revision: revision + 1,
          updatedAt: new Date(),
        })
        .where(and(eq(viewfinderPhoto.id, photoId), eq(viewfinderPhoto.revision, revision)))
        .returning({ id: viewfinderPhoto.id });
    });
    if (!(await withoutValues(change)).length) throw await stalePhoto(photoId);
    return readPhoto(photoId);
  });

  app.delete(v1('/photos/:photoId'), async (req, reply) => {
    const actor = await requireActor(auth, req, db);
    const { photoId } = PhotoParams.parse(req.params);
    const before = await photoOf(photoId);
    await requireRowRole(db, actor, before, 'editor', 'Photo');
    const { revision } = Revision.parse(req.body);
    const files = await db.transaction(async (tx) => {
      const { projectId, assetId } = before as { projectId: string; assetId: string };
      // The project, then the file, as a replaced logo: whoever is about to show the file waits
      // or finds it gone.
      await tx
        .select({ id: project.id })
        .from(project)
        .where(eq(project.id, projectId))
        .for('no key update');
      await tx.select({ id: asset.id }).from(asset).where(eq(asset.id, assetId)).for('update');
      const gone = await tx
        .delete(viewfinderPhoto)
        .where(and(eq(viewfinderPhoto.id, photoId), eq(viewfinderPhoto.revision, revision)))
        .returning({ id: viewfinderPhoto.id });
      if (!gone.length) return null;
      const keys = await dropUnusedFile(tx, projectId, assetId);
      await recordDeletions(tx, keys);
      return keys;
    });
    if (!files) throw await stalePhoto(photoId);
    await removeFilesLater({ db, jobs: deps.jobs, storage: deps.storage }, files, req.log);
    return reply.code(204).send();
  });

  // Whether the project keeps where photos were taken
  app.get(v1('/projects/:projectId/viewfinder'), async (req): Promise<ViewfinderSetting> => {
    const actor = await requireActor(auth, req, db);
    const { projectId } = ProjectParams.parse(req.params);
    await requireProjectRole(db, actor, projectId, 'viewer');
    return readSetting(db, projectId);
  });

  app.put(v1('/projects/:projectId/viewfinder'), async (req): Promise<ViewfinderSetting> => {
    const actor = await requireActor(auth, req, db);
    const { projectId } = ProjectParams.parse(req.params);
    await requireProjectRole(db, actor, projectId, 'owner');
    const { location, revision, eraseLocations } = UpdateViewfinderSetting.parse(req.body);
    return db.transaction(async (tx) => {
      // The project row: the setting may have no row of its own to lock yet.
      await tx
        .select({ id: project.id })
        .from(project)
        .where(eq(project.id, projectId))
        .for('no key update');
      const current = await readSetting(tx, projectId);
      if (current.revision !== revision)
        throw new HttpError('conflict', 'The setting changed meanwhile.', { current });
      const next = { location, revision: revision + 1 };
      await tx
        .insert(viewfinderSettings)
        .values({ projectId, ...next })
        .onConflictDoUpdate({
          target: viewfinderSettings.projectId,
          set: { ...next, updatedAt: new Date() },
        });
      if (eraseLocations)
        await tx
          .update(viewfinderPhoto)
          .set({ lat: null, lon: null, accuracy: null })
          .where(and(eq(viewfinderPhoto.projectId, projectId), isNotNull(viewfinderPhoto.lat)));
      return next;
    });
  });

  // Lens checks
  const readChecks = async (userId: string, model: string): Promise<LensChecks> => {
    const own = await db
      .select({
        camera: lensCheck.camera,
        fieldOfView: lensCheck.fieldOfView,
        error: lensCheck.error,
        checkedAt: lensCheck.checkedAt,
      })
      .from(lensCheck)
      .where(and(eq(lensCheck.phoneModel, model), eq(lensCheck.userId, userId)))
      .orderBy(asc(lensCheck.camera));
    // Without the caller's own, which would let them work out the others'.
    const others = await db
      .select({ camera: lensCheck.camera, fieldOfView: lensCheck.fieldOfView })
      .from(lensCheck)
      .innerJoin(user, and(eq(user.id, lensCheck.userId), isNull(user.deactivatedAt)))
      .where(and(eq(lensCheck.phoneModel, model), ne(lensCheck.userId, userId)))
      .orderBy(asc(lensCheck.camera));
    const byCamera = new Map<string, number[]>();
    for (const { camera, fieldOfView } of others)
      byCamera.set(camera, [...(byCamera.get(camera) ?? []), fieldOfView]);
    return {
      own: own.map((row) => ({ ...row, checkedAt: iso(row.checkedAt) })),
      shared: [...byCamera].flatMap(([camera, angles]) => {
        const fieldOfView = sharedFieldOfView(angles);
        return fieldOfView === null ? [] : [{ camera, fieldOfView }];
      }),
    };
  };

  app.get(v1('/lens-checks'), async (req) => {
    const actor = await requireActor(auth, req, db);
    return readChecks(actor.id, LensCheckQuery.parse(req.query).model);
  });

  app.put(v1('/lens-checks'), async (req) => {
    const actor = await requireActor(auth, req, db);
    const { model } = LensCheckQuery.parse(req.query);
    const { camera, ...measure } = LensCheckInput.parse(req.body);
    await limiter.require(actor.id, 'Too many lens checks: wait a minute.');
    await db.transaction(async (tx) => {
      await lockActiveAccount(tx, actor.id);
      const mine = await tx
        .select({ model: lensCheck.phoneModel, camera: lensCheck.camera })
        .from(lensCheck)
        .where(eq(lensCheck.userId, actor.id));
      const again = mine.some((row) => row.model === model && row.camera === camera);
      if (!again && mine.length >= LENS_CHECKS_MAX)
        throw new HttpError('conflict', `A person keeps at most ${LENS_CHECKS_MAX} lens checks.`, {
          reason: LENS_CHECK_LIMIT,
        });
      await tx
        .insert(lensCheck)
        .values({ phoneModel: model, camera, userId: actor.id, ...measure })
        .onConflictDoUpdate({
          target: [lensCheck.phoneModel, lensCheck.camera, lensCheck.userId],
          set: { ...measure, checkedAt: new Date() },
        });
    });
    return readChecks(actor.id, model);
  });

  app.delete(v1('/lens-checks'), async (req, reply) => {
    const actor = await requireActor(auth, req, db);
    const { model, camera } = LensCheckRemoval.parse(req.query);
    await db
      .delete(lensCheck)
      .where(
        and(
          eq(lensCheck.phoneModel, model),
          eq(lensCheck.camera, camera),
          eq(lensCheck.userId, actor.id),
        ),
      );
    return reply.code(204).send();
  });
}
