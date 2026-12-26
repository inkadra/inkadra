import { randomUUID } from 'node:crypto';
import { AnimaticAudio, ImageCrop, roots, VideoFrameSource } from '@inkadra/doc-schema';
import * as Y from 'yjs';

export interface IdMaps {
  boards: ReadonlyMap<string, string>;
  /** Only files that were stored: a card of a skipped file is shown as a missing file. */
  assets: ReadonlyMap<string, string>;
  /** Archive person id to an account here (always the importer); null keeps no author. */
  person(id: string): string | null;
  /** Catalog ids of frame fields unknown to this instance, with the text that replaces them. */
  shotText?: ReadonlyMap<string, string>;
  /**
   * The kind a to-do list's kind becomes here (decision 0136): `list` to keep or swap, or none and
   * the `title` the card takes if it has none.
   */
  todoList?(list: string): { list?: string; title?: string };
}

const ASSET_FIELDS = ['assetId', 'imageAssetId'] as const;
/** Where a picture is optional (a frame's reference, a link's preview, a portrait), a missing one goes. */
const OPTIONAL_ASSET: Record<string, string> = {
  frame: 'assetId',
  link: 'imageAssetId',
  map: 'imageAssetId',
  character: 'assetId',
  location: 'assetId',
};

/**
 * Rewrites the ids a board document refers to (decision 0037). A reference to a file that was
 * not stored (missing, refused or damaged) is removed where the picture is optional; where it
 * is required (image and file cards) it gets a fresh id that matches nothing, so the card
 * stays and shows a missing file. Either way an imported card can never reach a file or board
 * of another project on this server, whether it can be read or not. Element ids stay.
 */
export function remapDoc(doc: Y.Doc, boardId: string, maps: IdMaps): void {
  const { meta, elements } = roots(doc);
  doc.transact(() => {
    meta.set('boardId', boardId);
    // The animatic's sound track is optional: it goes with its file when the file was skipped.
    if (meta.has('animaticAudio')) {
      const audio = AnimaticAudio.safeParse(meta.get('animaticAudio'));
      const to = audio.success ? maps.assets.get(audio.data.assetId) : undefined;
      if (audio.success && to) meta.set('animaticAudio', { ...audio.data, assetId: to });
      else meta.delete('animaticAudio');
    }
    for (const el of elements.values()) {
      let pictureMissing = false;
      for (const field of ASSET_FIELDS) {
        if (!el.has(field)) continue;
        const to = maps.assets.get(el.get(field) as string);
        if (to) el.set(field, to);
        else if (OPTIONAL_ASSET[el.get('type') as string] === field) {
          el.delete(field);
          if (field === 'assetId') pictureMissing = true;
        } else el.set(field, randomUUID());
      }
      // The picture under a set plan is optional too: it goes with its file.
      const under = el.get('background');
      const { assetId } = (under instanceof Y.Map ? under.toJSON() : (under ?? {})) as {
        assetId?: unknown;
      };
      if (assetId !== undefined && !maps.assets.has(assetId as string)) el.delete('background');
      if (el.has('source')) {
        const source = VideoFrameSource.safeParse(el.get('source'));
        if (pictureMissing || !el.has('assetId') || !source.success) el.delete('source');
        else if (source.data.kind === 'uploaded-video') {
          const to = maps.assets.get(source.data.assetId);
          if (to) el.set('source', { ...source.data, assetId: to });
          else el.delete('source');
        } else el.set('source', source.data);
      }
      if (el.has('crop')) {
        const crop = ImageCrop.safeParse(el.get('crop'));
        if (crop.success) el.set('crop', crop.data);
        else el.delete('crop');
      }
      if (el.has('rotation')) {
        const rotation = el.get('rotation');
        if (
          typeof rotation !== 'number' ||
          !Number.isFinite(rotation) ||
          rotation < -360 ||
          rotation > 360
        ) {
          el.delete('rotation');
        }
      }
      if (el.get('type') === 'frame')
        for (const field of ['shot', 'angle', 'movement']) {
          const text = maps.shotText?.get(el.get(field) as string);
          if (text) el.set(field, text);
        }
      const list = el.get('list');
      if (el.get('type') === 'todo' && typeof list === 'string' && maps.todoList) {
        const kind = maps.todoList(list);
        if (kind.list) {
          if (kind.list !== list) el.set('list', kind.list);
        } else {
          el.delete('list');
          if (kind.title && !el.get('title')) el.set('title', kind.title);
        }
      }
      if (el.get('type') === 'board' && !el.has('boardId')) el.set('boardId', randomUUID());
      const by = el.get('createdBy');
      if (typeof by === 'string') el.set('createdBy', maps.person(by));
      remapFields(el, maps, DONE);
    }
  });
}

/** Fields of a card remapDoc has rewritten already. */
const DONE: ReadonlySet<string> = new Set([...ASSET_FIELDS, 'source', 'createdBy']);

function remapFields(map: Y.Map<unknown>, maps: IdMaps, done?: ReadonlySet<string>) {
  for (const [key, value] of [...map.entries()]) {
    if (done?.has(key)) continue;
    const next = remapField(key, value, maps);
    if (next === undefined) map.delete(key);
    else if (next !== value) map.set(key, next);
  }
}

/**
 * A field with the ids it holds rewritten, found by the names of the fields and not by the card's
 * type: a card that cannot be read is kept too, and must not point outside this project either.
 * Shared types are changed in place; the same value when nothing changes, undefined to remove it.
 */
function remapField(key: string, value: unknown, maps: IdMaps): unknown {
  switch (key) {
    case 'assetId':
    case 'imageAssetId':
      return maps.assets.get(value as string) ?? randomUUID();
    case 'boardId':
      return maps.boards.get(value as string) ?? randomUUID();
    case 'assigneeId':
      return maps.person(value as string) ?? undefined;
    case 'references': {
      const list = value instanceof Y.Array ? value.toArray() : Array.isArray(value) ? value : [];
      return list.flatMap((id) => maps.assets.get(id) ?? []);
    }
    default:
      return remapValue(value, maps);
  }
}

function remapValue(value: unknown, maps: IdMaps): unknown {
  if (value instanceof Y.XmlFragment) remapNoteBody(value, maps);
  else if (value instanceof Y.Map) remapFields(value, maps);
  else if (value instanceof Y.Array) {
    for (const [i, item] of value.toArray().entries()) {
      const next = remapValue(item, maps);
      if (next === item) continue;
      value.delete(i);
      value.insert(i, [next]);
    }
  } else if (Array.isArray(value)) {
    const next = value.map((item) => remapValue(item, maps));
    return next.some((item, i) => item !== value[i]) ? next : value;
  } else if (value && Object.getPrototypeOf(value) === Object.prototype) {
    const before = Object.entries(value);
    const next = before.map(([key, item]) => [key, remapField(key, item, maps)] as const);
    if (next.some(([, item], i) => item !== before[i]?.[1]))
      return Object.fromEntries(next.filter(([, item]) => item !== undefined));
  }
  return value;
}

/**
 * Pictures in a note's text (schema 19) follow their file, or go when it was not stored, so a
 * note can never reach a file of another project. Mentions become plain `@Name`, as in
 * comments: people are never matched to accounts here (decision 0037).
 */
function remapNoteBody(node: Y.XmlFragment | Y.XmlElement, maps: IdMaps) {
  for (let i = node.length - 1; i >= 0; i--) {
    const child = node.get(i);
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.nodeName === 'noteImage') {
      const to = maps.assets.get(child.getAttribute('assetId') ?? '');
      if (to) child.setAttribute('assetId', to);
      else node.delete(i, 1);
    } else if (child.nodeName === 'mention') {
      const text = `@${child.getAttribute('label') ?? '?'}`;
      node.delete(i, 1);
      node.insert(i, [new Y.XmlText(text)]);
    } else remapNoteBody(child, maps);
  }
}

const MENTION = /@\{([0-9a-f-]{36})\}/gi;

/**
 * Mentions `@{id}` become plain `@Name` with the names of the archive: people are never
 * matched to accounts here (decision 0037), so the text reads the same and notifies nobody.
 */
export function remapMentions(body: string, names: ReadonlyMap<string, string>): string {
  return body.replace(MENTION, (_all, id: string) => `@${names.get(id.toLowerCase()) ?? '?'}`);
}
