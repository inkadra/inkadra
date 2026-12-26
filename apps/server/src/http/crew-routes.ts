import {
  API_PREFIX,
  BulkCreateCrew,
  CHARACTER_TAKEN,
  type CrewCharacter,
  CrewMemberInput,
  canMergeCrew,
  Id,
  MergeCrewMember,
  mergeCrewInputs,
  ReplaceCrewCharacter,
  UpdateCrewMember,
  z,
} from '@inkadra/shared';
import { and, asc, desc, eq, inArray, isNull, notInArray, type SQL, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import * as Y from 'yjs';
import { anyUuid, boardRoles, requireBoardRole, requireProjectRole } from '../access.ts';
import { clearingAnswers } from '../attendance.ts';
import type { Auth } from '../auth.ts';
import { type BoardReader, docCharacters, storedCharacters } from '../board-content.ts';
import type { Config } from '../config.ts';
import type { Database } from '../db/client.ts';
import {
  board,
  boardDoc,
  boardElementIndex,
  crewMember,
  elementMove,
  projectMember,
  shootingDay,
  user,
} from '../db/schema.ts';
import { checkDemoCrew } from '../demo-crew.ts';
import { requireActor } from './auth-routes.ts';
import { HttpError } from './errors.ts';
import { idempotentCreation } from './idempotency.ts';

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
const Params = z.object({ projectId: Id });
const MemberParams = Params.extend({ memberId: Id });
const Revision = z.object({ revision: z.number().int().min(1) }).strict();
const inputOf = ({
  id: _id,
  projectId: _project,
  revision: _revision,
  createdAt: _created,
  updatedAt: _updated,
  ...input
}: typeof crewMember.$inferSelect) => input;
/** The fields that say who is called and when: an edit of the others leaves every answer. */
const CALL_FIELDS = ['name', 'role', 'department', 'position', 'userId'] as const;
/** The lock every write of a project's crew links takes: bulk pastes, cast links, card links. */
const lockCrew = (tx: Transaction, projectId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${projectId}, 0))`);
const present = (row: typeof crewMember.$inferSelect) => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export function registerCrewRoutes(
  app: FastifyInstance,
  {
    db,
    auth,
    boardReader,
    config,
  }: {
    db: Database;
    auth: Auth;
    boardReader?: BoardReader;
    config?: Pick<Config, 'DEMO_MODE'>;
  },
) {
  const demo = config?.DEMO_MODE === true;
  const base = `${API_PREFIX}/projects/:projectId/crew`;
  /** Every response carries the same shape as the list: the row and its linked account. */
  const readCrew = async (where: SQL | undefined) =>
    (
      await db
        .select({
          member: crewMember,
          account: { id: user.id, name: user.name, image: user.image },
        })
        .from(crewMember)
        .leftJoin(user, eq(user.id, crewMember.userId))
        .where(where)
        .orderBy(asc(crewMember.position), asc(crewMember.id))
    ).map((r) => ({ ...present(r.member), account: r.account }));
  const readRows = (rows: Array<{ id: string }>) =>
    rows.length
      ? readCrew(
          inArray(
            crewMember.id,
            rows.map((r) => r.id),
          ),
        )
      : Promise.resolve([]);
  const clearing = <T>(tx: Transaction, projectId: string, write: () => Promise<T>) =>
    clearingAnswers(tx, boardReader, projectId, write);
  /** A merge and a delete also rewrite the day calls of their rows. */
  const clearingCalls = <T>(tx: Transaction, projectId: string, write: () => Promise<T>) =>
    clearingAnswers(tx, boardReader, projectId, write, { movesCalls: true });
  const characters = (boardId: string) =>
    boardReader?.characters ? boardReader.characters(boardId) : storedCharacters(db, boardId);
  // Project membership is intentional: a grant on one board must not disclose project contacts.
  const validateLinks = async (
    actor: Awaited<ReturnType<typeof requireActor>>,
    projectId: string,
    input: z.infer<typeof CrewMemberInput>,
    stored?: typeof crewMember.$inferSelect,
  ) => {
    if (input.userId) {
      const [account] = await db
        .select({ id: user.id })
        .from(user)
        .where(eq(user.id, input.userId));
      if (!account) throw new HttpError('bad_request', 'Account not found.');
      // A sandbox links only its own people: no account of another sandbox (decision 0132).
      if (demo) {
        const [member] = await db
          .select({ id: projectMember.userId })
          .from(projectMember)
          .where(
            and(eq(projectMember.projectId, projectId), eq(projectMember.userId, input.userId)),
          );
        if (!member) throw new HttpError('bad_request', 'Account not found.');
      }
    }
    // An unchanged link to a card deleted since stays savable: the inspector offers Unlink.
    const unchanged =
      stored?.character?.boardId === input.character?.boardId &&
      stored?.character?.elementId === input.character?.elementId;
    if (input.character && !unchanged) {
      const access = await requireBoardRole(db, actor, input.character.boardId, 'viewer');
      if (access.board.projectId !== projectId)
        throw new HttpError('bad_request', 'Character board belongs to another project.');
      if (
        !(await characters(input.character.boardId)).some(
          (c) => c.elementId === input.character?.elementId,
        )
      )
        throw new HttpError('bad_request', 'Character not found.');
    }
  };
  /**
   * One row per character card (decision 0091): a card another row of the project plays answers
   * 409 with that row. Called under `lockCrew`, so two editors linking one card at once cannot
   * both pass. Rows that already share a card (old cast links merged) keep it until changed.
   */
  const checkCharacterFree = async (
    tx: Transaction,
    projectId: string,
    character: z.infer<typeof CrewMemberInput>['character'],
    except: string[] = [],
  ) => {
    if (!character) return;
    // A card whose data moved to another board is not there any more (decisions 0141, 0145):
    // a link to it from an older view would point where the card left. Read under the crew
    // lock, which the move holds.
    const [moved] = await tx
      .select({ to: elementMove.toBoardId })
      .from(elementMove)
      .where(
        and(
          eq(elementMove.boardId, character.boardId),
          eq(elementMove.elementId, character.elementId),
        ),
      );
    if (moved)
      throw new HttpError('bad_request', 'Character not found: it moved to another board.');
    const [other] = await tx
      .select({ id: crewMember.id })
      .from(crewMember)
      .where(
        and(
          eq(crewMember.projectId, projectId),
          sql`${crewMember.character} = ${JSON.stringify(character)}::jsonb`,
          except.length ? notInArray(crewMember.id, except) : undefined,
        ),
      )
      .orderBy(asc(crewMember.position), asc(crewMember.id))
      .limit(1);
    if (!other) return;
    const [member] = await readCrew(eq(crewMember.id, other.id));
    throw new HttpError('conflict', 'This character is already played by another crew member.', {
      reason: CHARACTER_TAKEN,
      member,
    });
  };
  app.get(`${base}/characters`, async (req) => {
    const actor = await requireActor(auth, req, db);
    const { projectId } = Params.parse(req.params);
    await requireProjectRole(db, actor, projectId, 'viewer');
    // A fixed order, storyboards first, so a client picking the card of a name picks the same one.
    const fresh = sql<boolean>`coalesce(${boardDoc.indexedAt} >= ${boardDoc.updatedAt}, false)`;
    const boards = await db
      .select({
        id: board.id,
        hasDoc: sql<boolean>`${boardDoc.boardId} is not null`,
        fresh,
        hasCharacters: sql<boolean>`exists (select 1 from ${boardElementIndex}
          where ${boardElementIndex.boardId} = ${board.id}
            and ${boardElementIndex.type} = 'character')`,
      })
      .from(board)
      .leftJoin(boardDoc, eq(boardDoc.boardId, board.id))
      .where(and(eq(board.projectId, projectId), isNull(board.deletedAt)))
      .orderBy(desc(sql`${board.kind} = 'storyboard'`), asc(board.createdAt), asc(board.id));
    const roles = await boardRoles(
      db,
      actor,
      boards.map((row) => row.id),
    );
    const readable = boards.filter((row) => roles.has(row.id));
    const byBoard = new Map<string, CrewCharacter[]>();
    const needStored: string[] = [];
    for (const row of readable) {
      if (boardReader?.liveCharacters) {
        const live = boardReader.liveCharacters(row.id);
        if (live) {
          byBoard.set(row.id, live);
          continue;
        }
      } else if (boardReader?.characters) {
        byBoard.set(row.id, await boardReader.characters(row.id));
        continue;
      }
      if (!row.hasDoc || (row.fresh && !row.hasCharacters)) {
        byBoard.set(row.id, []);
        continue;
      }
      needStored.push(row.id);
    }
    const CHARACTER_DOC_BATCH = 50;
    for (let at = 0; at < needStored.length; at += CHARACTER_DOC_BATCH) {
      const docs = await db
        .select({ boardId: boardDoc.boardId, state: boardDoc.state })
        .from(boardDoc)
        .where(anyUuid(boardDoc.boardId, needStored.slice(at, at + CHARACTER_DOC_BATCH)));
      for (const { boardId, state } of docs) {
        const doc = new Y.Doc();
        try {
          Y.applyUpdate(doc, state);
          byBoard.set(boardId, docCharacters(doc, boardId));
        } finally {
          doc.destroy();
        }
      }
    }
    const items: CrewCharacter[] = [];
    for (const row of readable) {
      const found = byBoard.get(row.id);
      if (found?.length)
        items.push(
          ...[...found].sort((a, b) =>
            a.elementId < b.elementId ? -1 : a.elementId > b.elementId ? 1 : 0,
          ),
        );
    }
    return { items };
  });
  app.get(base, async (req) => {
    const actor = await requireActor(auth, req, db);
    const { projectId } = Params.parse(req.params);
    await requireProjectRole(db, actor, projectId, 'viewer');
    return { items: await readCrew(eq(crewMember.projectId, projectId)), nextCursor: null };
  });
  app.post(base, async (req, reply) => {
    const actor = await requireActor(auth, req, db);
    const { projectId } = Params.parse(req.params);
    await requireProjectRole(db, actor, projectId, 'editor');
    const input = CrewMemberInput.parse(req.body);
    // The links depend on current state, so they count only when something is created: a retry
    // answers with the row it made even if the account or card has gone since (decision 0103).
    const invalid = validateLinks(actor, projectId, input).then(
      () => null,
      (error: unknown) => error,
    );
    const result = await idempotentCreation(
      db,
      req,
      actor.id,
      `crew:${projectId}`,
      input,
      async (tx) => {
        const error = await invalid;
        if (error) throw error;
        await checkCharacterFree(tx, projectId, input.character);
        const [row] = await clearing(tx, projectId, () =>
          tx
            .insert(crewMember)
            .values({ ...input, projectId })
            .returning(),
        );
        if (!row) throw new Error('Crew member missing');
        if (demo) await checkDemoCrew(tx, projectId);
        return row;
      },
      // The crew lock first, as every lock before the account's (decision 0134).
      (tx) => lockCrew(tx, projectId).then(() => {}),
    );
    // A retry is answered with the crew member as it is now: 404 once it is gone or merged.
    if ('replayed' in result) {
      const [now] = await readCrew(
        and(eq(crewMember.id, result.replayed), eq(crewMember.projectId, projectId)),
      );
      if (!now) throw new HttpError('not_found', 'Crew member not found.');
      return reply.code(201).send(now);
    }
    return reply.code(201).send((await readRows([result.created]))[0]);
  });
  app.post(`${base}/bulk`, async (req, reply) => {
    const actor = await requireActor(auth, req, db);
    const { projectId } = Params.parse(req.params);
    await requireProjectRole(db, actor, projectId, 'editor');
    const { items } = BulkCreateCrew.parse(req.body);
    for (const input of items) await validateLinks(actor, projectId, input);
    // Serialize bulk pastes per project, including duplicate detection within the same paste.
    const rows = await db.transaction(async (tx) => {
      await lockCrew(tx, projectId);
      const cards = new Set<string>();
      for (const { character } of items) {
        if (!character) continue;
        const key = JSON.stringify([character.boardId, character.elementId]);
        if (cards.has(key))
          throw new HttpError('bad_request', 'Two rows of the paste link the same character.');
        cards.add(key);
        await checkCharacterFree(tx, projectId, character);
      }
      const existing = await tx
        .select({ name: crewMember.name })
        .from(crewMember)
        .where(eq(crewMember.projectId, projectId));
      const names = new Set(existing.map((r) => r.name.trim().toLowerCase()));
      const values = items
        .filter((r) => {
          const key = r.name.trim().toLowerCase();
          if (names.has(key)) return false;
          names.add(key);
          return true;
        })
        .map((input) => ({ ...input, projectId }));
      const made = values.length
        ? await clearing(tx, projectId, () => tx.insert(crewMember).values(values).returning())
        : [];
      if (demo) await checkDemoCrew(tx, projectId);
      return made;
    });
    return reply.code(201).send({ items: await readRows(rows), nextCursor: null });
  });
  app.put(`${base}/:memberId`, async (req) => {
    const actor = await requireActor(auth, req, db);
    const { projectId, memberId } = MemberParams.parse(req.params);
    await requireProjectRole(db, actor, projectId, 'editor');
    const { revision, ...input } = UpdateCrewMember.parse(req.body);
    const [stored] = await db
      .select()
      .from(crewMember)
      .where(and(eq(crewMember.projectId, projectId), eq(crewMember.id, memberId)));
    if (!stored) throw new HttpError('not_found', 'Crew member not found.');
    // A stale edit is answered as stale before its links are checked: one from an older view
    // of a row whose card moved meanwhile (0145) is a 409 with the row as it is, not a refused
    // link. The guarded update below still catches a change that races this read.
    if (stored.revision !== revision)
      throw new HttpError('conflict', 'Crew member changed by another person.', {
        current: (await readRows([stored]))[0],
      });
    await validateLinks(actor, projectId, input, stored);
    const relinked =
      stored.character?.boardId !== input.character?.boardId ||
      stored.character?.elementId !== input.character?.elementId;
    const [row] = await db.transaction(async (tx) => {
      if (relinked && input.character) {
        await lockCrew(tx, projectId);
        await checkCharacterFree(tx, projectId, input.character, [memberId]);
      }
      const save = async () =>
        tx
          .update(crewMember)
          .set({ ...input, revision: revision + 1, updatedAt: sql`now()` })
          .where(
            and(
              eq(crewMember.projectId, projectId),
              eq(crewMember.id, memberId),
              eq(crewMember.revision, revision),
            ),
          )
          .returning();
      return relinked || CALL_FIELDS.some((field) => stored[field] !== input[field])
        ? clearing(tx, projectId, save)
        : save();
    });
    if (row) return (await readRows([row]))[0];
    const [current] = await readCrew(
      and(eq(crewMember.projectId, projectId), eq(crewMember.id, memberId)),
    );
    if (!current) throw new HttpError('not_found', 'Crew member not found.');
    throw new HttpError('conflict', 'Crew member changed by another person.', { current });
  });
  app.post(`${base}/:memberId/merge`, async (req) => {
    const actor = await requireActor(auth, req, db);
    const { projectId, memberId } = MemberParams.parse(req.params);
    await requireProjectRole(db, actor, projectId, 'editor');
    const { revision, from, fromRevision } = MergeCrewMember.parse(req.body);
    if (from === memberId) throw new HttpError('bad_request', 'A row cannot merge with itself.');
    const row = await db.transaction((tx) =>
      clearingCalls(tx, projectId, async () => {
        // Both rows are locked before the days are read: a day save holding them `for share`
        // commits first and its call is moved below, or waits and then drops the removed row.
        const rows = await tx
          .select()
          .from(crewMember)
          .where(and(eq(crewMember.projectId, projectId), inArray(crewMember.id, [memberId, from])))
          .orderBy(asc(crewMember.id))
          .for('update');
        const kept = rows.find((r) => r.id === memberId);
        const other = rows.find((r) => r.id === from);
        if (!kept || !other) throw new HttpError('not_found', 'Crew member not found.');
        if (kept.revision !== revision || other.revision !== fromRevision)
          throw new HttpError('conflict', 'Crew member changed by another person.');
        if (!canMergeCrew(kept, other))
          throw new HttpError('bad_request', 'The rows link different accounts or characters.');
        const [merged] = await tx
          .update(crewMember)
          .set({
            ...mergeCrewInputs(inputOf(kept), inputOf(other)),
            revision: revision + 1,
            updatedAt: sql`now()`,
          })
          .where(eq(crewMember.id, memberId))
          .returning();
        // The other row's day calls move here; on a day both rows have one, the kept row's wins.
        const days = await tx
          .select({ id: shootingDay.id, calls: shootingDay.calls })
          .from(shootingDay)
          .where(
            and(
              eq(shootingDay.projectId, projectId),
              sql`${shootingDay.calls} @> ${JSON.stringify([{ crewMemberId: from }])}::jsonb`,
            ),
          )
          .for('update');
        for (const day of days) {
          const keptHasCall = day.calls.some((c) => c.crewMemberId === memberId);
          const calls = day.calls.flatMap((c) =>
            c.crewMemberId !== from ? [c] : keptHasCall ? [] : [{ ...c, crewMemberId: memberId }],
          );
          await tx
            .update(shootingDay)
            .set({ calls, revision: sql`${shootingDay.revision} + 1` })
            .where(eq(shootingDay.id, day.id));
        }
        await tx.delete(crewMember).where(eq(crewMember.id, from));
        if (!merged) throw new Error('Crew member missing');
        return merged;
      }),
    );
    return (await readRows([row]))[0];
  });
  /**
   * Replace in one step (decision 0144): this row saves the edit that links the card `from`
   * plays, and `from` lets it go, under the crew lock with both rows locked, so the card is never
   * unplayed or played twice in between and neither row overwrites a colleague's edit.
   */
  app.post(`${base}/:memberId/replace-character`, async (req) => {
    const actor = await requireActor(auth, req, db);
    const { projectId, memberId } = MemberParams.parse(req.params);
    await requireProjectRole(db, actor, projectId, 'editor');
    const { revision, from, fromRevision, ...input } = ReplaceCrewCharacter.parse(req.body);
    if (from === memberId) throw new HttpError('bad_request', 'A row cannot replace itself.');
    const [stored] = await db
      .select()
      .from(crewMember)
      .where(and(eq(crewMember.projectId, projectId), eq(crewMember.id, memberId)));
    if (!stored) throw new HttpError('not_found', 'Crew member not found.');
    await validateLinks(actor, projectId, input, stored);
    const done = await db.transaction((tx) =>
      clearing(tx, projectId, async () => {
        // The crew lock first (as every write of a character link), then both rows by id.
        await lockCrew(tx, projectId);
        const rows = await tx
          .select()
          .from(crewMember)
          .where(and(eq(crewMember.projectId, projectId), inArray(crewMember.id, [memberId, from])))
          .orderBy(asc(crewMember.id))
          .for('update');
        const row = rows.find((r) => r.id === memberId);
        const other = rows.find((r) => r.id === from);
        if (!row || !other) throw new HttpError('not_found', 'Crew member not found.');
        const plays = (r: typeof row) =>
          r.character?.boardId === input.character.boardId &&
          r.character?.elementId === input.character.elementId;
        const current = inputOf(row) as Record<string, unknown>;
        // A retry after a lost answer: the edit is saved and `from` let the card go. Answered as
        // the first time, with no write.
        if (
          !plays(other) &&
          plays(row) &&
          Object.entries(input).every(
            ([key, value]) => key === 'character' || current[key] === value,
          )
        )
          return [row, other] as const;
        if (row.revision !== revision)
          throw new HttpError('conflict', 'Crew member changed by another person.', {
            current: (await readRows([row]))[0],
          });
        if (other.revision !== fromRevision)
          throw new HttpError('conflict', 'Crew member changed by another person.', {
            from: (await readRows([other]))[0],
          });
        if (!plays(other))
          throw new HttpError('bad_request', 'The other row does not play this character.');
        // Rows that already shared the card (old cast links) keep refusing: one row per card.
        await checkCharacterFree(tx, projectId, input.character, [memberId, from]);
        const [released] = await tx
          .update(crewMember)
          .set({ character: null, revision: fromRevision + 1, updatedAt: sql`now()` })
          .where(eq(crewMember.id, from))
          .returning();
        const [saved] = await tx
          .update(crewMember)
          .set({ ...input, revision: revision + 1, updatedAt: sql`now()` })
          .where(eq(crewMember.id, memberId))
          .returning();
        if (!saved || !released) throw new Error('Crew member missing');
        return [saved, released] as const;
      }),
    );
    const [member, released] = await readRows([...done]).then((rows) =>
      done.map((d) => rows.find((r) => r.id === d.id)),
    );
    return { member, from: released };
  });
  app.delete(`${base}/:memberId`, async (req, reply) => {
    const actor = await requireActor(auth, req, db);
    const { projectId, memberId } = MemberParams.parse(req.params);
    await requireProjectRole(db, actor, projectId, 'editor');
    const { revision } = Revision.parse(req.body);
    await db.transaction((tx) =>
      clearingCalls(tx, projectId, async () => {
        const [row] = await tx
          .delete(crewMember)
          .where(
            and(
              eq(crewMember.projectId, projectId),
              eq(crewMember.id, memberId),
              eq(crewMember.revision, revision),
            ),
          )
          .returning();
        if (!row) {
          const [current] = await tx
            .select({ id: crewMember.id })
            .from(crewMember)
            .where(and(eq(crewMember.projectId, projectId), eq(crewMember.id, memberId)));
          throw new HttpError(
            current ? 'conflict' : 'not_found',
            'Crew member changed or removed.',
          );
        }
        await tx
          .update(shootingDay)
          .set({
            calls: sql`coalesce((select jsonb_agg(call) from jsonb_array_elements(${shootingDay.calls}) as call where call->>'crewMemberId' <> ${memberId}), '[]'::jsonb)`,
            revision: sql`${shootingDay.revision} + 1`,
          })
          .where(
            and(
              eq(shootingDay.projectId, projectId),
              sql`${shootingDay.calls} @> ${JSON.stringify([{ crewMemberId: memberId }])}::jsonb`,
            ),
          );
      }),
    );
    return reply.code(204).send();
  });
}
