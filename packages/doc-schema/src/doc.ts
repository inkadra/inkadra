// SPDX-License-Identifier: MPL-2.0
import * as Y from 'yjs';
import { z } from 'zod';
import {
  AspectRatio,
  Element,
  type ElementType,
  FrameShape,
  MAX_PLAN_CIRCUITS,
  MAX_PLAN_ICONS,
  MAX_PLAN_OPENINGS,
  MAX_PLAN_WALLS,
  MAX_SHAPES,
  MAX_STROKES,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWS,
  PlanCircuit,
  PlanIcon,
  PlanOpening,
  PlanShape,
  PlanStroke,
  PlanWall,
  Stroke,
  TableRow,
} from './elements.ts';
import { fastCheckOf, UNSURE } from './fast-items.ts';

/** Bump when the shape of the board document changes, and add a migration below. */
export const CURRENT_SCHEMA_VERSION = 29;

/**
 * For each document schema since decision 0102, the oldest client schema proven safe to write a
 * document of it, with the test that proves it (a test of canvas-core's older-client.test.ts, by
 * its title). Each version needs its own entry, and an entry is its own version unless a proof
 * says otherwise: a bump never inherits the minimum of the version before it.
 */
export const WRITER_SCHEMAS: Readonly<Record<number, { min: number; proof?: string }>> = {
  22: { min: 22 },
  23: { min: 23 },
  24: { min: 24 },
  25: { min: 25 },
  26: { min: 26 },
  // The proof to lower it to 26 exists (older-client.test.ts, "schema 27 from 26: …"); kept at
  // 27 until the maintainer lowers a minimum for the first time.
  27: { min: 27 },
  28: { min: 28 },
  29: { min: 29 },
};

/**
 * The oldest schema whose clients may write a document of CURRENT_SCHEMA_VERSION, if they run
 * the strict card check (decision 0102); clients that do not need the current schema.
 */
export const MIN_WRITER_SCHEMA: number =
  WRITER_SCHEMAS[CURRENT_SCHEMA_VERSION]?.min ?? CURRENT_SCHEMA_VERSION;

/** Persisted ProseMirror additions: older editor schemas can destructively normalize them. */
export const NOTE_BODY_FORMAT = {
  version: 19,
  marks: ['noteInk'],
  nodes: ['taskList', 'taskItem', 'mention', 'noteImage'],
  blockAttributes: ['textAlign'],
} as const;

/**
 * Inline `mention` node of a note body (schema 19): an account of the project, by id, with
 * the name it had when it was written. Guests receive the name only.
 */
export const NoteMention = z.object({ id: z.string().min(1).max(64), label: z.string().max(200) });
export type NoteMention = z.infer<typeof NoteMention>;

/** Block `noteImage` node of a note body (schema 19): an uploaded picture of the project. */
export const NoteImage = z.object({
  assetId: z.string().min(1).max(64),
  alt: z.string().max(500).nullable().optional(),
});
export type NoteImage = z.infer<typeof NoteImage>;

/** Asset ids of the `noteImage` nodes of a note body, in document order. */
export function noteImageAssetIds(body: Y.XmlFragment | Y.XmlElement): string[] {
  const out: string[] = [];
  for (const child of body.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.nodeName === 'noteImage') {
      const id = child.getAttribute('assetId');
      if (typeof id === 'string' && id) out.push(id);
    } else out.push(...noteImageAssetIds(child));
  }
  return out;
}

export const DOC_NAME_PREFIX = 'board:';

/** Name of the Hocuspocus document for a board. */
export function boardDocName(boardId: string): string {
  return `${DOC_NAME_PREFIX}${boardId}`;
}

export function parseBoardDocName(name: string): string | null {
  if (!name.startsWith(DOC_NAME_PREFIX)) return null;
  const id = name.slice(DOC_NAME_PREFIX.length);
  return /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

/**
 * Root types of a board document. Nothing else may be stored at the root.
 * `meta` holds `schemaVersion`, `boardId`, from version 2 `aspect` (the AspectRatio of a
 * storyboard's frames), from version 9 `animaticAudio` (the sound track of its animatic),
 * `restores`, written by the server only (decision 0109), and from version 27, on a project's
 * root board, `productionCard`: the id of the Production board whose card its clients placed
 * once (decision 0123).
 */
export function roots(doc: Y.Doc) {
  return {
    meta: doc.getMap<unknown>('meta'),
    elements: doc.getMap<Y.Map<unknown>>('elements'),
  };
}

export function getSchemaVersion(doc: Y.Doc): number {
  const v = roots(doc).meta.get('schemaVersion');
  return typeof v === 'number' ? v : 0;
}

/**
 * How many times the server brought the board back to a saved version (decision 0109), 0 before
 * the first restore and on servers that do not count them. Written by the server in the restore's
 * own transaction; clients only read it.
 */
export function getRestoreCount(doc: Y.Doc): number {
  const v = roots(doc).meta.get('restores');
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : 0;
}

export function initBoardDoc(doc: Y.Doc, boardId: string): void {
  const { meta } = roots(doc);
  doc.transact(() => {
    meta.set('schemaVersion', CURRENT_SCHEMA_VERSION);
    meta.set('boardId', boardId);
  });
}

export function createBoardDoc(boardId: string): Y.Doc {
  const doc = new Y.Doc();
  initBoardDoc(doc, boardId);
  return doc;
}

type Migration = (doc: Y.Doc) => void;

/**
 * migrations[n] upgrades a document from version n to n + 1.
 * Version 0 is an empty document that was never initialised.
 *
 * A step must be CRDT-idempotent: the same document is migrated by the server when it loads it
 * and, independently, by each client that kept a copy on the device (#791), and the results are
 * merged. Only `Y.Map#set` with values that follow from the document alone, and deletions; never
 * insert into a `Y.Array` or a text, never create a new shared type in place of an existing one,
 * and no random ids or timestamps: two runs would add the item twice or keep both.
 */
const migrations: Record<number, Migration> = {
  // 2: scene, frame and arrow elements, `tags` on every element, `meta.aspect`. All additive,
  // so version 1 documents are valid as they are; the bump keeps older servers from loading
  // documents with element types they do not know.
  1: () => {},
  // 3: `guestHidden` on every element (decision 0013). Additive, so version 2 documents are
  // valid as they are; the bump keeps builds that do not know the field from copying or
  // recreating hidden cards without it, which would show them to guests.
  2: () => {},
  // 4: optional file captions (decision 0020). Existing documents need no data changes;
  // older builds must not silently discard captions when copying file cards.
  3: () => {},
  // 5: optional video still provenance on images and storyboard frames (decision 0042).
  // Existing documents stay unchanged; older clients must not discard the source.
  4: () => {},
  // 6: optional `path` (straight or curved) on arrows (decision 0043). Existing arrows stay
  // straight; older builds must not straighten curved arrows when copying them.
  5: () => {},
  // 7: character and location elements (decision 0044). Additive; the bump keeps older
  // servers from loading documents with element types they would refuse to validate.
  6: () => {},
  // 8: optional non-destructive `crop` and `rotation` on image elements (decision 0045).
  // Existing images stay uncropped and unrotated; older builds must not strip crop or rotation.
  7: () => {},
  // 9: optional `meta.animaticAudio`, the sound track of a storyboard's animatic (decision
  // 0046). Existing storyboards play silent; older builds must not drop the track on restore.
  8: () => {},
  // 10: optional `color` on columns and the section heading element (#307, #318). Additive;
  // older builds must not drop a column's colour or refuse documents with headings.
  9: () => {},
  // 11: the table and map elements (#317, #319, decisions 0052 and 0053). Additive; the bump
  // keeps older servers from loading documents with element types they would refuse to validate.
  10: () => {},
  // 12: optional assigneeId and dueDate on to-do items; old items stay unassigned.
  11: () => {},
  // 13: optional `list` and `sceneId` on to-do cards (#323, decision 0058). Existing lists stay
  // ordinary; older builds must not drop the kind or the scene when copying a card.
  12: () => {},
  // 14: the set plan element (#335, decision 0062). Additive; the bump keeps older servers from
  // loading documents with an element type they would refuse to validate.
  13: () => {},
  // 15: plans grow (#335 v2, decision 0062): more icon kinds, sizes, lenses and beams,
  // blocking steps, layers, groups, scenes, variants and a real scale. All optional; older
  // builds must not drop them when copying a plan.
  14: () => {},
  // 16: contextual appearance, image strokes and NOTE_BODY_FORMAT ProseMirror extensions. Omitted fields preserve old
  // documents; older builds must not drop the fields when copying cards.
  15: () => {},
  // 17: optional character details. Existing cards remain unchanged.
  16: () => {},
  // 18: optional `percent` on plan icons, any proportional size of a symbol (decision 0071).
  // Existing icons keep their S, M or L; older clients stay read-only and cannot drop the field.
  17: () => {},
  // 19: `mention` and `noteImage` nodes in note bodies (NOTE_BODY_FORMAT, decision 0074).
  // Existing notes stay unchanged; the bump keeps older editors, which would drop the unknown
  // nodes when they normalize a note, read-only.
  18: () => {},
  // 20: optional `background` on section headings (decision 0076). Existing headings stay
  // unchanged; older builds must not drop the field when copying a heading.
  19: () => {},
  // 21: optional `group` on images, links and colours, the moodboard's named groups (decision
  // 0077). Existing references stay ungrouped; older builds must not drop it when copying a card.
  20: () => {},
  // 22: optional `omitted` on scenes, a scene the latest draft of the script left out (decision
  // 0082). Existing scenes stay in; older clients stay read-only and cannot drop the mark.
  21: () => {},
  // 23: set plan v2 (decision 0104): the catalogue of 163 icon kinds, attachments, stacking
  // tiers, light, camera and actor fields, walls and openings, circuits, voltage, a background
  // picture (placed and hidden by hand, decision 0110), north, the sun's time and date and the
  // location link. All additive and optional, and every kind of version 22 stays valid; older
  // clients stay read-only and cannot drop what they do not know.
  22: () => {},
  // 24: optional `locked` on plan icons, strokes, shapes, walls and openings, an item locked on
  // its own (decision 0114). Nothing is locked by the migration; older clients stay read-only, so
  // they can neither move a locked item nor drop the lock when they copy it.
  23: () => {},
  // 25: a set plan's icons, steps, strokes, shapes and walls may lie beyond its 3:2 extent, up
  // to PLAN_REACH on every side (decision 0118). Every stored coordinate stays valid and means
  // what it meant; older clients stay read-only, since their check would drop an item that lies
  // beyond the extent.
  24: () => {},
  // 26: set plan parity (decision 0119): optional `stepNote` on plan icons, the note of the last
  // blocking position, apart from the item's `note`; optional `roomSizes` on plans; optional
  // `sun.day`, the shooting day the sun's date follows. An icon with blocking kept its last
  // position's note in `note`: it moves to `stepNote`, so the note means what it meant. Older
  // clients stay read-only: they would drop `stepNote` and the day when they copy a plan.
  25: (doc) => {
    for (const el of roots(doc).elements.values()) {
      if (el.get('type') !== 'plan') continue;
      const icons = el.get('icons');
      const moved = (icon: Record<string, unknown>) =>
        Array.isArray(icon.steps) &&
        icon.steps.length > 0 &&
        typeof icon.note === 'string' &&
        icon.stepNote === undefined;
      if (icons instanceof Y.Array) {
        for (const icon of icons.toArray()) {
          if (!(icon instanceof Y.Map) || !moved(icon.toJSON())) continue;
          icon.set('stepNote', icon.get('note'));
          icon.delete('note');
        }
      } else if (
        Array.isArray(icons) &&
        icons.some((i) => i && typeof i === 'object' && moved(i))
      ) {
        el.set(
          'icons',
          icons.map((i) => {
            if (!i || typeof i !== 'object' || !moved(i)) return i;
            const { note, ...rest } = i as Record<string, unknown>;
            return { ...rest, stepNote: note };
          }),
        );
      }
    }
  },
  // 27: optional `productionCard` in a project root's `meta`, the Production board whose card its
  // clients placed once (decision 0123, answer 2). Nothing is written by the migration. No card
  // edit of an older client touches `meta` (P11); older clients stay read-only all the same.
  26: () => {},
  // 28: a to-do list's `list` may be the UUID of a kind an administrator added to the instance
  // catalog (decision 0136). Nothing is written by the migration; older clients stay read-only,
  // since their check would refuse such a card.
  27: () => {},
  // 29: each mark of a frame drawing (a stroke, a shape) is a Y.Map of its own in the frame's
  // `strokes` and `shapes` Y.Arrays, so a move sets fields in place and composes with an erase
  // (decision 0147). Items written before stay plain objects and read as before; the conversion is
  // no step here, since a step never inserts into a Y.Array: the server converts them when it loads
  // a board (prepareFrameMarks). Older clients stay read-only: they cannot erase a mark stored as a
  // Y.Map, and their move would write a plain copy back.
  28: () => {},
};

/**
 * The one sound track of a storyboard's animatic: an uploaded audio file of the board's
 * project that starts with the first frame. `volume` is the level the team mixed (0 to 1);
 * muting is a choice of each viewer and is not stored.
 */
export const AnimaticAudio = z.object({
  assetId: z.uuid(),
  volume: z.number().min(0).max(1),
});
export type AnimaticAudio = z.infer<typeof AnimaticAudio>;

export function getAnimaticAudio(doc: Y.Doc): AnimaticAudio | null {
  const parsed = AnimaticAudio.safeParse(roots(doc).meta.get('animaticAudio'));
  return parsed.success ? parsed.data : null;
}

export function setAnimaticAudio(doc: Y.Doc, audio: AnimaticAudio | null, origin?: unknown): void {
  const { meta } = roots(doc);
  doc.transact(() => {
    if (audio === null) meta.delete('animaticAudio');
    else meta.set('animaticAudio', AnimaticAudio.parse(audio));
  }, origin);
}

export function getBoardAspect(doc: Y.Doc): AspectRatio | null {
  const parsed = AspectRatio.safeParse(roots(doc).meta.get('aspect'));
  return parsed.success ? parsed.data : null;
}

export function setBoardAspect(doc: Y.Doc, aspect: AspectRatio | null, origin?: unknown): void {
  const { meta } = roots(doc);
  doc.transact(() => {
    if (aspect === null) meta.delete('aspect');
    else meta.set('aspect', AspectRatio.parse(aspect));
  }, origin);
}

export class SchemaTooNewError extends Error {
  constructor(readonly version: number) {
    super(
      `Board document version ${version} is newer than this build (${CURRENT_SCHEMA_VERSION}).`,
    );
  }
}

/** Upgrades the document in place. Returns the versions it went through. */
export function migrateBoardDoc(doc: Y.Doc, boardId: string): number[] {
  let version = getSchemaVersion(doc);
  if (version > CURRENT_SCHEMA_VERSION) throw new SchemaTooNewError(version);
  const steps: number[] = [];
  if (version === 0) {
    initBoardDoc(doc, boardId);
    return [CURRENT_SCHEMA_VERSION];
  }
  while (version < CURRENT_SCHEMA_VERSION) {
    const step = migrations[version];
    if (!step) throw new Error(`Missing board document migration from version ${version}.`);
    doc.transact(() => {
      step(doc);
      roots(doc).meta.set('schemaVersion', version + 1);
    });
    version += 1;
    steps.push(version);
  }
  return steps;
}

const ID_ALPHABET = 'ModuleSymbhasOwnPr-0123456789ABCDEFGHNRVfgctiUvz_KqYTJkLxpZXIjQW';

export function newElementId(size = 21): string {
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  let id = '';
  for (const b of bytes) id += ID_ALPHABET[b & 63];
  return id;
}

/** Adds an element; rich text for notes and the strokes of frames are created empty. */
export function addElement(doc: Y.Doc, element: Element): Y.Map<unknown> {
  const parsed = Element.parse(element);
  const map = new Y.Map<unknown>();
  doc.transact(() => {
    for (const [key, value] of Object.entries(parsed)) {
      if (value === undefined) continue;
      map.set(key, toYValue(key, value, parsed.type));
    }
    if (parsed.type === 'note') map.set('body', new Y.XmlFragment());
    // Created with the frame, so two people drawing on a new frame add to the same arrays
    // instead of each replacing the field with their own.
    if (parsed.type === 'frame' && !parsed.strokes) map.set('strokes', new Y.Array());
    if (parsed.type === 'frame' && !parsed.shapes) map.set('shapes', new Y.Array());
    if (parsed.type === 'plan') {
      if (!parsed.strokes) map.set('strokes', new Y.Array());
      if (!parsed.shapes) map.set('shapes', new Y.Array());
      if (!parsed.icons) map.set('icons', new Y.Array());
      if (!parsed.walls) map.set('walls', new Y.Array());
      if (!parsed.openings) map.set('openings', new Y.Array());
      if (!parsed.circuits) map.set('circuits', new Y.Array());
    }
    roots(doc).elements.set(parsed.id, map);
  });
  return map;
}

function toYMap(value: object): Y.Map<unknown> {
  return new Y.Map(Object.entries(value));
}

/** A table row as Yjs stores it: its cells in a Y.Map of their own. */
export function tableRowMap(row: TableRow): Y.Map<unknown> {
  return new Y.Map<unknown>([
    ['id', row.id],
    ['cells', new Y.Map(Object.entries(row.cells))],
  ]);
}

/**
 * A mark of a frame drawing (a stroke, a shape) as frames store it since schema 29: its fields in
 * a Y.Map of its own, so a move sets them in place and an erase deletes the whole mark (decision
 * 0147). Undefined fields are left out.
 */
export function frameMarkMap(mark: object): Y.Map<unknown> {
  return new Y.Map(Object.entries(mark).filter(([, v]) => v !== undefined));
}

/** The id of a stored mark or list entry: a Y.Map, or a plain object as written before. */
export function storedItemId(value: unknown): unknown {
  if (value instanceof Y.Map) return value.get('id');
  return typeof value === 'object' && value !== null ? (value as { id?: unknown }).id : undefined;
}

/**
 * To-do items, table columns, plan icons, walls, openings and circuits are Y.Maps in a Y.Array so two
 * people can edit different items, or different fields of one (decisions 0062, 0104); table rows
 * too, with their cells in a nested Y.Map; so are the marks of a frame drawing, strokes and shapes,
 * since schema 29 (decision 0147). A set plan's strokes and shapes, and an image's strokes, are
 * plain objects in a Y.Array so two people can draw on them. Everything else is a plain value
 * that a write replaces.
 */
function toYValue(key: string, value: unknown, type: string): unknown {
  if (
    key === 'items' ||
    key === 'columns' ||
    key === 'icons' ||
    key === 'walls' ||
    key === 'openings' ||
    key === 'circuits'
  )
    return Y.Array.from((value as object[]).map(toYMap));
  if (key === 'rows') return Y.Array.from((value as TableRow[]).map(tableRowMap));
  if ((key === 'strokes' || key === 'shapes') && type === 'frame')
    return Y.Array.from((value as object[]).map(frameMarkMap));
  if (key === 'strokes' || key === 'shapes') return Y.Array.from(value as object[]);
  return value;
}

/**
 * Lists as toYValue stores them, with the most items any element allows in them. `plainToo`:
 * items may also be plain objects, as walls, openings and circuits were first written (decision
 * 0104).
 */
const STORED_LISTS: Record<string, { maps: boolean; max: number; plainToo?: true }> = {
  items: { maps: true, max: Number.POSITIVE_INFINITY },
  columns: { maps: true, max: MAX_TABLE_COLUMNS },
  icons: { maps: true, max: MAX_PLAN_ICONS },
  rows: { maps: true, max: MAX_TABLE_ROWS },
  strokes: { maps: false, max: MAX_STROKES },
  shapes: { maps: false, max: MAX_SHAPES },
  walls: { maps: true, max: MAX_PLAN_WALLS, plainToo: true },
  openings: { maps: true, max: MAX_PLAN_OPENINGS, plainToo: true },
  circuits: { maps: true, max: MAX_PLAN_CIRCUITS, plainToo: true },
};
const FRAME_MARK_LIST = {
  strokes: { maps: true, max: MAX_STROKES, plainToo: true },
  shapes: { maps: true, max: MAX_SHAPES, plainToo: true },
} as const;
const ELEMENT_KEYS = new Map<unknown, Set<string>>(
  Element.options.map((option) => [option.shape.type.value, new Set(Object.keys(option.shape))]),
);

function isPlain(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return true;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === Array.prototype;
}

/**
 * Whether the fields this build knows are stored as addElement stores them: its lists as
 * Y.Arrays (of Y.Maps, of plain objects) within the limits of any element, a table row's cells
 * as a Y.Map, a note's body as rich text, every other field as a plain JSON value. Fields it
 * does not know are not looked at. Cards pasted as stored are checked with it (decision 0101),
 * as readElement reads lists and nested maps through toJSON and would not notice.
 */
export function hasStoredShape(map: Y.Map<unknown>): boolean {
  const type = map.get('type');
  const known = ELEMENT_KEYS.get(type);
  if (!known) return false;
  for (const [key, value] of map.entries()) {
    if (key === 'body') {
      if (type !== 'note' || !(value instanceof Y.XmlFragment)) return false;
      continue;
    }
    if (!known.has(key)) continue;
    // A frame's marks are Y.Maps since schema 29, plain objects before (decision 0147).
    const list =
      type === 'frame' && (key === 'strokes' || key === 'shapes')
        ? FRAME_MARK_LIST[key]
        : STORED_LISTS[key];
    if (!list) {
      if (value instanceof Y.AbstractType || !isPlain(value)) return false;
      continue;
    }
    if (!(value instanceof Y.Array) || value.length > list.max) return false;
    for (const item of value.toArray()) {
      if (!list.maps || (list.plainToo && !(item instanceof Y.Map))) {
        if (item instanceof Y.AbstractType || !isPlain(item)) return false;
        continue;
      }
      if (!(item instanceof Y.Map)) return false;
      for (const [k, v] of item.entries()) {
        const plain = (x: unknown) => !(x instanceof Y.AbstractType) && isPlain(x);
        if (key === 'rows' && k === 'cells') {
          if (!(v instanceof Y.Map) || ![...v.values()].every(plain)) return false;
        } else if (!plain(v)) return false;
      }
    }
  }
  return true;
}

type ListSpec = {
  item: z.ZodType;
  max: number;
  /** Invalid items are left out instead of failing the element. */
  lenient: boolean;
  /** Items past `max` are cut instead of failing the element. */
  slice: boolean;
};

/**
 * The lists that grow large, read item by item (decision 0094): strict lists fail the whole
 * element on one bad item or past `max`, as `z.array(item).max(max)` does; `frame.shapes` leaves
 * bad items out while still failing past `max`; lenient plan lists leave bad items out and cut
 * at `max`, as the plan's lists do (elements.ts).
 */
const ITEM_LISTS = new Map<string, ReadonlyMap<string, ListSpec>>([
  [
    'frame',
    new Map<string, ListSpec>([
      ['strokes', { item: Stroke, max: MAX_STROKES, lenient: false, slice: false }],
      ['shapes', { item: FrameShape, max: MAX_SHAPES, lenient: true, slice: false }],
    ]),
  ],
  [
    'image',
    new Map<string, ListSpec>([
      ['strokes', { item: Stroke, max: MAX_STROKES, lenient: false, slice: false }],
    ]),
  ],
  [
    'plan',
    new Map<string, ListSpec>([
      ['strokes', { item: PlanStroke, max: MAX_STROKES, lenient: true, slice: true }],
      ['shapes', { item: PlanShape, max: MAX_SHAPES, lenient: true, slice: true }],
      ['icons', { item: PlanIcon, max: MAX_PLAN_ICONS, lenient: true, slice: true }],
      ['walls', { item: PlanWall, max: MAX_PLAN_WALLS, lenient: true, slice: true }],
      ['openings', { item: PlanOpening, max: MAX_PLAN_OPENINGS, lenient: true, slice: true }],
      ['circuits', { item: PlanCircuit, max: MAX_PLAN_CIRCUITS, lenient: true, slice: true }],
    ]),
  ],
  [
    'table',
    new Map<string, ListSpec>([
      ['rows', { item: TableRow, max: MAX_TABLE_ROWS, lenient: false, slice: false }],
    ]),
  ],
]);
const INVALID = Symbol('invalid');
/**
 * Parsed plain items (strokes) by identity. Yjs hands out the stored object for as long as the
 * item lives, and an edit stores a new one, so an object is checked once: when it was written
 * or arrived. Callers must not mutate what they read, as with every other read.
 */
const parsedItems = new WeakMap<z.ZodType, WeakMap<object, unknown>>();
/**
 * Parsed Y.Map items (table rows); dirty rows compare content before reusing a parse. A row is
 * dirty after a transaction changed it or a type inside it, and when it was last checked
 * inside an open transaction: Yjs does not record changes to types created in the same
 * transaction, so only a content compare after the transaction can trust such a parse.
 */
const parsedMaps = new WeakMap<
  Y.Map<unknown>,
  { item: z.ZodType; plain: Record<string, unknown>; data: unknown; dirty: boolean }
>();
const activeTransactions = new WeakMap<Y.Doc, Set<Y.Transaction>>();

/**
 * Transactions whose changes are not yet in the dirty flags: open, or cleaning up (Yjs clears
 * _transaction before observers). Also the first transaction if its read installs the hooks.
 */
function pendingTransactions(doc: Y.Doc): Y.Transaction[] {
  let active = activeTransactions.get(doc);
  if (!active) {
    const transactions = new Set<Y.Transaction>();
    active = transactions;
    activeTransactions.set(doc, transactions);
    doc.on('beforeTransaction', (transaction) => transactions.add(transaction));
    doc.on('afterAllTransactions', () => {
      for (const transaction of transactions) invalidateMaps(transaction);
      transactions.clear();
    });
  }
  const pending = [...active];
  if (doc._transaction && !active.has(doc._transaction)) pending.push(doc._transaction);
  return pending;
}

/**
 * Whether a pending transaction changed this row or a type inside it (its cell map), never
 * walking all changed types per read: a move of thousands of cards stays linear (decision
 * 0100). A finished transaction no longer changes, so its types are collected once.
 */
function changedWithin(row: Y.Map<unknown>, pending: Y.Transaction[]): boolean {
  for (const transaction of pending) {
    const changed =
      transaction === row.doc?._transaction
        ? null
        : (finishedChanges.get(transaction) ?? changedTypes(transaction));
    if (changed ? changed.has(row) : changedInside(row, transaction)) return true;
  }
  return false;
}

/** For the open transaction, still growing: walk the row's own types (a note's body too). */
function changedInside(type: object, transaction: Y.Transaction): boolean {
  if (transaction.changed.has(type as never)) return true;
  const children =
    type instanceof Y.Map
      ? type.values()
      : type instanceof Y.Array
        ? type
        : type instanceof Y.XmlFragment
          ? type.toArray()
          : [];
  for (const child of children)
    if (child instanceof Y.AbstractType && changedInside(child, transaction)) return true;
  return false;
}

/** Types a finished transaction changed, with their ancestors (a cell map marks its row). */
const finishedChanges = new WeakMap<Y.Transaction, Set<object>>();

function changedTypes(transaction: Y.Transaction): Set<object> {
  const changed = new Set<object>();
  for (const type of transaction.changed.keys()) {
    for (let current: typeof type | null = type; current; current = current.parent)
      changed.add(current);
  }
  finishedChanges.set(transaction, changed);
  return changed;
}

function invalidateMaps(transaction: Y.Transaction) {
  for (const type of finishedChanges.get(transaction) ?? changedTypes(transaction)) {
    const cached = parsedMaps.get(type as Y.Map<unknown>);
    if (cached) cached.dirty = true;
    for (const cache of mapCaches) {
      const entry = cache.get(type as Y.Map<unknown>);
      if (entry) entry.dirty = true;
    }
  }
}

const mapCaches: WeakMap<Y.Map<unknown>, { dirty: boolean }>[] = [];

/**
 * Remembers `compute(map)` until a transaction changes the map or a type inside it, with the
 * same bookkeeping as the parsed table rows: a result computed inside an open transaction, or on
 * a map not attached to a document, is not trusted for the next call.
 */
export function cachedPerMap<T>(compute: (map: Y.Map<unknown>) => T): (map: Y.Map<unknown>) => T {
  const cache = new WeakMap<Y.Map<unknown>, { value: T; dirty: boolean }>();
  mapCaches.push(cache);
  return (map) => {
    const cached = cache.get(map);
    const pending = map.doc ? pendingTransactions(map.doc) : [];
    if (cached && !cached.dirty && !(pending.length && changedWithin(map, pending)))
      return cached.value;
    const value = compute(map);
    cache.set(map, { value, dirty: map.doc?._transaction != null || !map.doc });
    return value;
  };
}

function parseItem(item: z.ZodType, value: unknown): unknown {
  // Strokes take a hand-written check equivalent to their schema; Zod decides the rest.
  const check = fastCheckOf(item);
  if (check) {
    const data = check(value);
    if (data !== UNSURE) return data;
  }
  const result = item.safeParse(value);
  return result.success ? result.data : INVALID;
}

/** Whether a Y.Map still holds what its toJSON() gave: same keys, same values. */
function sameContent(map: Y.Map<unknown>, plain: Record<string, unknown>): boolean {
  let size = 0;
  for (const [key, value] of map.entries()) {
    size += 1;
    if (!Object.hasOwn(plain, key)) return false;
    const was = plain[key];
    if (value instanceof Y.Map) {
      if (
        typeof was !== 'object' ||
        was === null ||
        Array.isArray(was) ||
        !sameContent(value, was as Record<string, unknown>)
      )
        return false;
    } else if (value instanceof Y.AbstractType || value !== was) return false;
  }
  return size === Object.keys(plain).length;
}

function readItem(item: z.ZodType, value: unknown): unknown {
  if (value instanceof Y.Map) {
    const cached = parsedMaps.get(value);
    const pending = value.doc ? pendingTransactions(value.doc) : [];
    // Yjs records no changes before a type is attached: a detached row is not trusted either.
    const open = value.doc?._transaction != null || !value.doc;
    if (cached?.item === item) {
      if (!cached.dirty && !(pending.length && changedWithin(value, pending))) return cached.data;
      if (sameContent(value, cached.plain)) {
        cached.dirty = open;
        return cached.data;
      }
    }
    const plain = value.toJSON();
    const data = parseItem(item, plain);
    parsedMaps.set(value, { item, plain, data, dirty: open });
    return data;
  }
  if (value instanceof Y.AbstractType) return parseItem(item, value.toJSON());
  if (typeof value !== 'object' || value === null) return parseItem(item, value);
  let parsed = parsedItems.get(item);
  if (!parsed) {
    parsed = new WeakMap();
    parsedItems.set(item, parsed);
  }
  if (parsed.has(value)) return parsed.get(value);
  const data = parseItem(item, value);
  parsed.set(value, data);
  return data;
}

/** Plain JSON view of an element (without rich text), or null if it does not validate. */
export function readElement(map: Y.Map<unknown>): Element | null {
  const steps = readElementSteps(map, false);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/**
 * Cooperative initial reads: each step checks at most one large-list item or converts one
 * nested Yjs field; plain fields are copied between steps. Only the return value is a
 * validated element. If the element changes between steps, discard the read.
 */
export function* readElementSteps(
  map: Y.Map<unknown>,
  cooperative = true,
): Generator<void, Element | null> {
  const lists = ITEM_LISTS.get(map.get('type') as string);
  let parsedLists: Map<string, unknown[]> | undefined;
  const plain: Record<string, unknown> = {};
  for (const [key, value] of map.entries()) {
    if (value instanceof Y.XmlFragment) continue;
    const spec = lists?.get(key);
    const raw =
      spec && (value instanceof Y.Array ? value.toArray() : Array.isArray(value) ? value : null);
    if (spec && raw) {
      if (!spec.slice && raw.length > spec.max) return null;
      const items: unknown[] = [];
      for (const item of raw) {
        const data = readItem(spec.item, item);
        if (data !== INVALID) {
          items.push(data);
          if (spec.slice && items.length >= spec.max) break;
        } else if (!spec.lenient) return null;
        if (cooperative) yield;
      }
      parsedLists ??= new Map();
      parsedLists.set(key, items);
      // The rest of the element is checked with an empty list, then gets the items back.
      plain[key] = [];
      if (cooperative) yield;
    } else if (value instanceof Y.AbstractType) {
      plain[key] = value.toJSON();
      if (cooperative) yield;
    } else plain[key] = value;
  }
  const result = Element.safeParse(plain);
  if (!result.success) return null;
  if (parsedLists) {
    const data = result.data as Record<string, unknown>;
    for (const [key, items] of parsedLists) data[key] = items;
  }
  return result.data;
}

export interface ValidationIssue {
  elementId: string;
  message: string;
}

/** Checks every element; used by the server before persisting and by tests. */
export function validateBoardDoc(doc: Y.Doc): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const { elements } = roots(doc);
  for (const [id, map] of elements.entries()) {
    const element = readElement(map);
    if (!element) issues.push({ elementId: id, message: 'Element does not match the schema.' });
    else if (element.id !== id) issues.push({ elementId: id, message: 'Key and id differ.' });
  }
  const aspect = roots(doc).meta.get('aspect');
  if (aspect !== undefined && !AspectRatio.safeParse(aspect).success) {
    issues.push({ elementId: '', message: 'meta.aspect is not a known aspect ratio.' });
  }
  const audio = roots(doc).meta.get('animaticAudio');
  if (audio !== undefined && !AnimaticAudio.safeParse(audio).success) {
    issues.push({ elementId: '', message: 'meta.animaticAudio is not a valid sound track.' });
  }
  for (const name of doc.share.keys()) {
    // Tiptap collaboration stores per-item position migration markers alongside our roots.
    // Keep these CRDT markers intact; unrelated roots still fail at the import boundary.
    if (
      name !== 'meta' &&
      name !== 'elements' &&
      !/^__tiptap_position_migrations:item:\d+:\d+$/.test(name)
    ) {
      issues.push({ elementId: '', message: `Unknown root type "${name}".` });
    }
  }
  return issues;
}

export function countByType(doc: Y.Doc): Partial<Record<ElementType, number>> {
  const counts: Partial<Record<ElementType, number>> = {};
  for (const map of roots(doc).elements.values()) {
    const type = map.get('type') as ElementType;
    counts[type] = (counts[type] ?? 0) + 1;
  }
  return counts;
}
