// SPDX-License-Identifier: MPL-2.0
import { createBoardDoc, roots, validateBoardDoc } from '@inkadra/doc-schema';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createElement, deleteElements, listElements, updateElement } from './board.ts';
import { addScenes, type NewScene, type SceneElement, storyboardOf } from './film.ts';
import { lostScenes, recoverScenes, recoveryNumbers, savedSceneNumbers } from './lost-scenes.ts';
import { matchRevision } from './screenplay/revision.ts';

const opts = { userId: 'u' };
const draft = (...places: string[]): NewScene[] =>
  places.map((p) => ({
    title: p,
    location: p.toUpperCase(),
    setting: 'int',
    time: 'day',
    synopsis: `${p}.`,
    frames: [{ action: `A beat in ${p}` }, { action: `Then ${p} again` }],
  }));
const PLACES = ['Kitchen', 'Street', 'Rooftop', 'Corridor'];
const scenes = (doc: Y.Doc) =>
  storyboardOf(listElements(doc)).flatMap((g) => (g.scene ? [g.scene] : []));
const numbersOf = (doc: Y.Doc) => scenes(doc).map((s) => s.number);
const bytes = (doc: Y.Doc) => Y.encodeStateAsUpdate(doc).join();
const copyOf = (doc: Y.Doc) => {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
};

/** Four numbered scenes, their numbers unlike those a new count would give. */
function board(places = PLACES) {
  const doc = createBoardDoc('0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a10');
  addScenes(
    doc,
    draft(...places).map((s, i) => ({ ...s, number: `${11 + i}A` })),
    opts,
  );
  return doc;
}

/**
 * The scene writes of `applyRevision` before #1132 (be3b74d4), which compared `number` with ''
 * when the draft had none and deleted it from every scene it matched.
 */
function oldRevision(doc: Y.Doc, next: NewScene[], options = { details: true, omit: true }) {
  const before = scenes(doc);
  const rows = matchRevision(next, before);
  doc.transact(() => {
    for (const row of rows) {
      const map = roots(doc).elements.get(row.sceneId ?? '');
      if (!map) continue;
      const from = next[row.draft ?? -1];
      if (from && options.details) {
        for (const field of row.changes) map.set(field, from[field]);
        if (from.number === undefined && map.get('number') !== '') map.delete('number');
      }
      if (options.omit && row.status === 'omitted') map.set('omitted', true);
      if (options.omit && row.restored) map.delete('omitted');
    }
    const added = rows.flatMap((r) => (r.status === 'new' ? [next[r.draft ?? -1]!] : []));
    if (added.length) addScenes(doc, added, opts);
  });
}

function recover(doc: Y.Doc, version?: Y.Doc) {
  const lost = lostScenes(doc);
  const saved = version
    ? savedSceneNumbers(
        version,
        lost.map((l) => l.scene.id),
      )
    : new Map<string, string>();
  return recoverScenes(doc, recoveryNumbers(lost, saved, scenes(doc)));
}

describe('scenes lost to a script without numbers', () => {
  it('come back as they were, with their frames and what points at them', () => {
    const doc = board();
    const [first] = scenes(doc) as [SceneElement];
    const plan = createElement(doc, 'plan', { x: 0, y: 0 }, { sceneIds: [first.id] }, opts);
    const version = copyOf(doc);
    const before = listElements(doc);
    oldRevision(doc, draft(...PLACES));

    // The damage: no scene is read, nothing else is gone, and the old number is not stored.
    expect(scenes(doc)).toEqual([]);
    expect(validateBoardDoc(doc)).toHaveLength(4);
    expect(storyboardOf(listElements(doc))[0]).toMatchObject({ scene: null });
    // As Yjs stores a text, after its length: a random id may hold the same characters.
    const stored = '\u000311A';
    expect(new TextDecoder().decode(Y.encodeStateAsUpdate(version))).toContain(stored);
    expect(new TextDecoder().decode(Y.encodeStateAsUpdate(doc))).not.toContain(stored);
    expect(lostScenes(doc).map((l) => [l.scene.title, l.frames])).toEqual(
      PLACES.map((p) => [p, 2]),
    );

    expect(recover(doc, version)).toHaveLength(4);
    expect(listElements(doc)).toEqual(before);
    expect(listElements(doc)).toContainEqual(expect.objectContaining({ id: plan.id }));
    expect(validateBoardDoc(doc)).toEqual([]);
  });

  it('come back beside new and omitted scenes, which stay as they are', () => {
    const doc = board();
    const version = copyOf(doc);
    oldRevision(doc, draft('Kitchen', 'Harbour', 'Street', 'Rooftop'));
    const others = scenes(doc);
    expect(others.map((s) => [s.title, !!s.omitted])).toEqual([
      ['Corridor', true],
      ['Harbour', false],
    ]);
    expect(recover(doc, version)).toHaveLength(3);
    for (const other of others) expect(scenes(doc)).toContainEqual(other);
    expect(scenes(doc).filter((s) => s.omitted)).toHaveLength(1);
  });

  it('keep the omitted mark the update left on them, and its lifting', () => {
    for (const omit of [false, true]) {
      const doc = board();
      updateElement(doc, scenes(doc)[3]!.id, { omitted: true });
      const version = copyOf(doc);
      oldRevision(doc, draft(...PLACES), { details: true, omit });
      expect(lostScenes(doc)).toHaveLength(4);
      recover(doc, version);
      expect(scenes(doc).map((s) => !!s.omitted)).toEqual([false, false, false, !omit]);
    }
  });

  it('get new numbers after the highest one when no version has theirs', () => {
    const doc = board();
    oldRevision(doc, draft(...PLACES));
    const some = copyOf(doc);
    recover(doc);
    expect(numbersOf(doc)).toEqual(['1', '2', '3', '4']);

    const lost = lostScenes(some);
    const known = new Map([[lost[1]!.scene.id, '12A']]);
    expect([...recoveryNumbers(lost, known, []).values()]).toEqual(['13', '12A', '14', '15']);
  });

  it('keep an empty number, which never made a scene disappear', () => {
    const doc = board();
    updateElement(doc, scenes(doc)[0]!.id, { number: '' });
    const version = copyOf(doc);
    oldRevision(doc, draft(...PLACES));
    expect(lostScenes(doc)).toHaveLength(3);
    recover(doc, version);
    expect(numbersOf(doc)).toEqual(['', '12A', '13A', '14A']);
  });

  it('come back on a board edited since, without touching the edits', () => {
    const doc = board();
    const version = copyOf(doc);
    oldRevision(doc, draft(...PLACES));
    // The script imported again, a frame of a lost scene moved into a new one, one deleted.
    const made = addScenes(doc, draft(...PLACES), opts);
    const lost = lostScenes(doc);
    const [moved, gone] = listElements(doc).filter((e) => e.parent === lost[0]!.scene.id);
    updateElement(doc, moved!.id, { parent: made[0]!.id });
    deleteElements(doc, [gone!.id]);
    const edited = listElements(doc);
    expect(lostScenes(doc)[0]!.frames).toBe(0);
    recover(doc, version);
    expect(scenes(doc)).toHaveLength(8);
    for (const el of edited) expect(listElements(doc)).toContainEqual(el);
    expect(numbersOf(doc).sort()).toEqual(['1', '11A', '12A', '13A', '14A', '2', '3', '4']);
  });

  it('keep fields this build does not know', () => {
    const doc = board();
    const map = roots(doc).elements.get(scenes(doc)[0]!.id)!;
    map.set('fromLater', { a: 1 });
    oldRevision(doc, draft(...PLACES));
    const stored = map.toJSON();
    recover(doc);
    expect(map.toJSON()).toEqual({ ...stored, number: '1' });
  });
});

describe('what is not a lost scene', () => {
  it('leaves a healthy board byte for byte, omitted and deleted scenes included', () => {
    const doc = board();
    const [a, b] = scenes(doc) as [SceneElement, SceneElement];
    updateElement(doc, a.id, { omitted: true });
    deleteElements(doc, [b.id]);
    const before = bytes(doc);
    let updates = 0;
    doc.on('update', () => updates++);
    expect(lostScenes(doc)).toEqual([]);
    expect(recoverScenes(doc, new Map([a, b].map((s) => [s.id, '1'])))).toEqual([]);
    expect(bytes(doc)).toBe(before);
    expect(updates).toBe(0);
  });

  it('leaves a lost scene deleted meanwhile, other damage and newer schemas alone', () => {
    const doc = board();
    oldRevision(doc, draft(...PLACES));
    const [gone, broken, wrongId] = lostScenes(doc).map((l) => l.scene.id);
    const numbers = recoveryNumbers(lostScenes(doc), new Map(), []);
    roots(doc).elements.delete(gone!);
    roots(doc).elements.get(broken!)!.delete('title');
    roots(doc).elements.get(wrongId!)!.set('id', 'another');
    expect(recoverScenes(copyOf(doc), numbers)).toHaveLength(1);
    roots(doc).meta.set('schemaVersion', 9999);
    expect(recoverScenes(doc, numbers)).toEqual([]);
  });
});

it('writes no number a scene cannot have', () => {
  const doc = board();
  oldRevision(doc, draft(...PLACES));
  const [long, missing, padded] = lostScenes(doc).map((l) => l.scene.id);
  const numbers = new Map([
    [long!, 'far too long for it'],
    [padded!, ' 13 '],
  ]);
  expect(recoverScenes(doc, numbers)).toEqual([padded]);
  expect(numbersOf(doc)).toEqual(['13']);
  expect(roots(doc).elements.get(missing!)!.has('number')).toBe(false);
});

describe('recovering more than once', () => {
  it('does nothing the second time', () => {
    const doc = board();
    oldRevision(doc, draft(...PLACES));
    recover(doc);
    const after = bytes(doc);
    expect(recover(doc)).toEqual([]);
    expect(bytes(doc)).toBe(after);
  });

  it('gives one result when two people recover at once', () => {
    const one = board();
    const version = copyOf(one);
    oldRevision(one, draft(...PLACES));
    const two = copyOf(one);
    recover(one, version);
    // The second one also deleted a scene for good right after recovering it.
    recover(two, version);
    deleteElements(two, [scenes(two)[3]!.id]);
    Y.applyUpdate(one, Y.encodeStateAsUpdate(two));
    Y.applyUpdate(two, Y.encodeStateAsUpdate(one));
    expect(listElements(one)).toEqual(listElements(two));
    expect(numbersOf(one)).toEqual(['11A', '12A', '13A']);
    expect(lostScenes(one)).toEqual([]);
  });

  it('is one step to undo', () => {
    const doc = board();
    oldRevision(doc, draft(...PLACES));
    const origin = Symbol('local');
    const undo = new Y.UndoManager(roots(doc).elements, { trackedOrigins: new Set([origin]) });
    recoverScenes(doc, recoveryNumbers(lostScenes(doc), new Map(), []), origin);
    undo.undo();
    expect(lostScenes(doc)).toHaveLength(4);
    undo.redo();
    expect(numbersOf(doc)).toEqual(['1', '2', '3', '4']);
  });
});

it('reads and recovers 500 scenes with their frames quickly', () => {
  const places = Array.from({ length: 500 }, (_, i) => `Place ${i}`);
  const doc = board(places);
  const time = (run: () => void) => {
    const start = performance.now();
    run();
    return performance.now() - start;
  };
  const healthy = time(() => expect(lostScenes(doc)).toEqual([]));
  for (const { id } of scenes(doc)) roots(doc).elements.get(id)!.delete('number');
  const repair = time(() => expect(recover(doc)).toHaveLength(500));
  console.info(`500 scenes: healthy ${healthy.toFixed(1)} ms, recovery ${repair.toFixed(1)} ms`);
  expect(scenes(doc)).toHaveLength(500);
  // Wide of what it takes, for a busy machine: it only catches a quadratic slip.
  expect(healthy).toBeLessThan(100);
  expect(repair).toBeLessThan(2000);
});
