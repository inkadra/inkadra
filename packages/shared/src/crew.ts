// SPDX-License-Identifier: MPL-2.0
import { ElementRef } from './comments.ts';
import { Id, orNull, z } from './common.ts';
import { UserSummary } from './users.ts';

export const CrewMemberInput = z
  .object({
    name: z.string().trim().min(1).max(120),
    role: z.string().max(500),
    department: z.string().trim().max(120),
    phone: z.string().max(500),
    email: z.union([z.email(), z.literal('')]),
    pickup: z.string().max(1000),
    notes: z.string().max(10000),
    userId: Id.nullable(),
    character: z.object({ boardId: Id, elementId: ElementRef }).strict().nullable(),
    onSetContact: z.boolean(),
    position: z.number().int().min(0),
  })
  .strict()
  .openapi('CrewMemberInput');
export type CrewMemberInput = z.infer<typeof CrewMemberInput>;
// A spread, not `.extend()`: zod-to-openapi 9 writes an extended strict object as `allOf` of two
// strict halves, which admits no object at all.
export const CrewMember = z
  .strictObject({
    ...CrewMemberInput.shape,
    id: Id,
    projectId: Id,
    account: orNull(UserSummary).optional(),
    revision: z.number().int().min(1),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .openapi('CrewMember');
export type CrewMember = z.infer<typeof CrewMember>;
export const UpdateCrewMember = z
  .strictObject({
    ...CrewMemberInput.shape,
    revision: z.number().int().min(1),
  })
  .openapi('UpdateCrewMember');
/**
 * A character card is played by one crew row (decision 0091): linking it to a second row is a 409
 * with this `details.reason` and the row that plays it as `details.member`. Servers that enforce
 * it advertise `CREW_ONE_ROW_PER_CHARACTER_CAPABILITY` in `/instance/version`.
 */
export const CHARACTER_TAKEN = 'character_taken';
export const CREW_ONE_ROW_PER_CHARACTER_CAPABILITY = 'crew-one-row-per-character';
/**
 * "Replace in one step" (decision 0144): the row of the path saves this edit, which links the
 * character card the row `from` plays, and `from` stops playing it, in one transaction. Both
 * revisions are checked; a retry after a lost answer finds it done and answers the same.
 * Servers that answer it advertise `CREW_REPLACE_CHARACTER_CAPABILITY`.
 */
export const ReplaceCrewCharacter = z
  .strictObject({
    ...UpdateCrewMember.shape,
    character: z.object({ boardId: Id, elementId: ElementRef }).strict(),
    from: Id.openapi({ description: 'The row that plays the character card now.' }),
    fromRevision: z.number().int().min(1),
  })
  .openapi('ReplaceCrewCharacter');
export type ReplaceCrewCharacter = z.infer<typeof ReplaceCrewCharacter>;
export const CREW_REPLACE_CHARACTER_CAPABILITY = 'crew-replace-character';
/** Both rows as they are after the replacement: `from` with no character. */
export const CrewCharacterReplaced = z
  .object({ member: CrewMember, from: CrewMember })
  .openapi('CrewCharacterReplaced');
export type CrewCharacterReplaced = z.infer<typeof CrewCharacterReplaced>;
/** Merges the row `from` into the row of the path, which is kept; both revisions are checked. */
export const MergeCrewMember = z
  .object({
    revision: z.number().int().min(1),
    from: Id,
    fromRevision: z.number().int().min(1),
  })
  .strict()
  .openapi('MergeCrewMember');
export type MergeCrewMember = z.infer<typeof MergeCrewMember>;

type CrewLinks = Pick<CrewMemberInput, 'userId' | 'character'>;
const sameCharacter = (a: CrewLinks['character'], b: CrewLinks['character']) =>
  a?.boardId === b?.boardId && a?.elementId === b?.elementId;
/**
 * Two rows can become one when no link is lost: a row holds one account and one character, so
 * rows linked to two different accounts or characters stay separate (one row per character, 0091).
 */
export const canMergeCrew = (a: CrewLinks, b: CrewLinks) =>
  (!a.userId || !b.userId || a.userId === b.userId) &&
  (!a.character || !b.character || sameCharacter(a.character, b.character));
/** The kept row's values win; its blanks are filled from the other row. */
export const mergeCrewInputs = (kept: CrewMemberInput, other: CrewMemberInput): CrewMemberInput => {
  const text = (key: 'role' | 'department' | 'phone' | 'email' | 'pickup' | 'notes') =>
    kept[key].trim() ? kept[key] : other[key];
  return {
    ...kept,
    role: text('role'),
    department: text('department'),
    phone: text('phone'),
    email: text('email'),
    pickup: text('pickup'),
    notes: text('notes'),
    userId: kept.userId ?? other.userId,
    character: kept.character ?? other.character,
    onSetContact: kept.onSetContact || other.onSetContact,
  };
};
export const BulkCreateCrew = z
  .object({ items: z.array(CrewMemberInput).min(1).max(500) })
  .strict()
  .openapi('BulkCreateCrew');
export const Crew = z.object({ items: z.array(CrewMember), nextCursor: z.null() }).openapi('Crew');
export type Crew = z.infer<typeof Crew>;

/** Character contacts are private too; the live board overrides this stored-board preview. */
export const CrewCharacter = z
  .object({
    boardId: Id,
    elementId: ElementRef,
    name: z.string(),
    actor: z.string(),
    contact: z.string(),
  })
  .openapi('CrewCharacter');
export type CrewCharacter = z.infer<typeof CrewCharacter>;
export const CrewCharacters = z.object({ items: z.array(CrewCharacter) }).openapi('CrewCharacters');
