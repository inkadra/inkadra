import { addFrame, addScene, createElement, updateElement } from '@inkadra/canvas-core';
import { roots } from '@inkadra/doc-schema';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { boardCounts, projectBoard, projectPreview, unsortedOf } from './board-preview.ts';

describe('persisted board preview', () => {
  it('handles empty boards and rejects corrupt persisted state', () => {
    expect(projectPreview()).toEqual({ assetIds: [], excerpts: [], elementCount: 0, drawing: [] });
    expect(() => projectPreview(new Uint8Array([255]))).toThrow();
  });
  it('projects actual rich text, orders deterministically and bounds output', () => {
    const doc = new Y.Doc();
    const { elements } = roots(doc);
    for (let i = 10; i >= 0; i--) {
      const map = new Y.Map<unknown>();
      elements.set(`element-${i}`, map);
      map.set('type', 'note');
      map.set('x', 0);
      map.set('y', i);
      map.set('assetId', `asset-${i}`);
      const fragment = new Y.XmlFragment();
      map.set('body', fragment);
      const paragraph = new Y.XmlElement('paragraph');
      fragment.insert(0, [paragraph]);
      const text = new Y.XmlText();
      paragraph.insert(0, [text]);
      text.insert(0, `Real note ${i} ${'a'.repeat(200)}`);
    }
    const state = Y.encodeStateAsUpdate(doc);
    const result = projectPreview(state);
    expect(result.elementCount).toBe(11);
    expect(result.assetIds).toEqual(['asset-0', 'asset-1', 'asset-2', 'asset-3']);
    expect(result.excerpts).toHaveLength(3);
    expect(result.excerpts[0]).toMatch(/^Real note 0/);
    expect(result.excerpts[0]).toHaveLength(160);
    result.assetIds.push('tampered');
    expect(projectPreview(state).assetIds).not.toContain('tampered');
    elements.clear();
    expect(projectPreview(Y.encodeStateAsUpdate(doc)).elementCount).toBe(0);
    doc.destroy();
  });
  it('keeps rich-text marks out of excerpts and projects validated real frame drawings', () => {
    const doc = new Y.Doc();
    const el = new Y.Map<unknown>();
    roots(doc).elements.set('frame', el);
    el.set('type', 'frame');
    const body = new Y.XmlFragment();
    el.set('body', body);
    const text = new Y.XmlText();
    body.insert(0, [text]);
    text.insert(0, 'Actual bold note', { bold: {} });
    el.set(
      'strokes',
      Y.Array.from([
        { id: 'stroke01', tool: 'pencil', color: '#FF0000', width: 10, points: [0, 0, 4096, 4096] },
        { id: 'invalid', points: ['unsafe'] },
      ]),
    );
    el.set(
      'shapes',
      Y.Array.from([
        {
          id: 'shape001',
          kind: 'rect',
          color: '#00FF00',
          width: 10,
          x0: 0,
          y0: 0,
          x1: 4096,
          y1: 4096,
        },
      ]),
    );
    const preview = projectPreview(Y.encodeStateAsUpdate(doc));
    expect(preview.excerpts).toEqual(['Actual bold note']);
    expect(preview.drawing).toHaveLength(2);
    expect(preview.drawing[0]?.path).toMatch(/^M0 0 L4096 4096/);
    expect(preview.drawing[1]?.path).toBe('M0 0 H4096 V4096 H0 Z');
    // Marks stored as Y.Maps since schema 29 (decision 0147) are drawn the same.
    for (const key of ['strokes', 'shapes']) {
      const list = el.get(key) as Y.Array<object>;
      const marks = list.toArray();
      list.delete(0, list.length);
      list.push(marks.map((mark) => new Y.Map(Object.entries(mark))));
    }
    expect(projectPreview(Y.encodeStateAsUpdate(doc)).drawing).toEqual(preview.drawing);
    doc.destroy();
  });
});

describe('the preview of a board card (decision 0121)', () => {
  it('projects the first frames in shooting order and what the Review view lists', () => {
    const doc = new Y.Doc();
    const opts = { userId: null };
    roots(doc).meta.set('aspect', '2.39');
    const s2 = addScene(doc, { number: '2' }, opts, { x: 0, y: 0 });
    const s1 = addScene(doc, { number: '1' }, opts, { x: 900, y: 0 });
    const ids: string[] = [];
    for (let i = 0; i < 4; i++)
      ids.push(addFrame(doc, s1.id, null, { lens: `${24 + i}mm`, shot: 'MS' }, opts).id);
    addFrame(doc, s2.id, null, { label: '2-X', assetId: 'asset-late' }, opts);
    addFrame(doc, s2.id, null, { aspect: '4:3' }, opts);
    const first = roots(doc).elements.get(ids[0] ?? '');
    first?.set(
      'strokes',
      Y.Array.from([
        { id: 'stroke01', tool: 'pencil', color: '#112233', width: 2, points: [0, 0, 4096, 4096] },
      ]),
    );
    roots(doc)
      .elements.get(ids[1] ?? '')
      ?.set('assetId', 'asset-1b');
    const { preview, reviewable } = projectBoard(Y.encodeStateAsUpdate(doc));
    // Scenes follow their order on the storyboard, not their numbers or places.
    expect(preview.frames?.map((f) => f.label)).toEqual(['2-X', '2B', '1A', '1B', '1C']);
    expect(preview.frames?.[0]).toMatchObject({ assetId: 'asset-late', ratio: 2.39 });
    expect(preview.frames?.[1]?.ratio).toBeCloseTo(4 / 3);
    expect(preview.frames?.[2]).toMatchObject({ shot: 'MS', lens: '24mm' });
    expect(preview.frames?.[2]?.drawing).toEqual([
      { path: 'M0 0 L4096 4096 L4096 4096', color: '#112233', width: 2 * 4.096 },
    ]);
    // Only the first three frames carry a picture.
    expect(preview.frames?.[3]?.assetId).toBeUndefined();
    expect(preview.frames?.[3]?.drawing).toEqual([]);
    expect(reviewable).toHaveLength(6);
    doc.destroy();
  });
  it('leaves the frames of omitted scenes out of the review until they are restored', () => {
    const doc = new Y.Doc();
    const opts = { userId: null };
    const kept = addScene(doc, { number: '1' }, opts);
    const omitted = addScene(doc, { number: '2', omitted: true }, opts);
    const a = addFrame(doc, kept.id, null, {}, opts).id;
    const b = addFrame(doc, omitted.id, null, {}, opts).id;
    const left = projectBoard(Y.encodeStateAsUpdate(doc));
    expect(left.reviewable).toEqual([a]);
    expect(left.preview.frames?.map((f) => f.label)).toEqual(['1A']);
    updateElement(doc, omitted.id, { omitted: undefined });
    expect(projectBoard(Y.encodeStateAsUpdate(doc)).reviewable).toEqual([a, b]);
    // With every scene omitted there is nothing to review: the note does not take the shots' place.
    createElement(doc, 'note', { x: 0, y: 0 }, {}, opts);
    for (const { id } of [kept, omitted]) updateElement(doc, id, { omitted: true });
    expect(projectBoard(Y.encodeStateAsUpdate(doc)).reviewable).toEqual([]);
    doc.destroy();
  });
  it('lists the cards for review when a board has no frames, and no frames field', () => {
    const doc = new Y.Doc();
    const opts = { userId: null };
    const note = createElement(doc, 'note', { x: 0, y: 0 }, {}, opts);
    createElement(doc, 'column', { x: 300, y: 0 }, { title: 'Col' }, opts);
    const colors = ['#AA0000', '#00BB00', '#AA0000', '#0000CC'].map(
      (hex, i) => createElement(doc, 'color', { x: i * 130, y: 400 }, { hex }, opts).id,
    );
    const { preview, reviewable } = projectBoard(Y.encodeStateAsUpdate(doc));
    expect(preview.frames).toBeUndefined();
    // The palette of a moodboard: its colour cards in reading order, each hex once.
    expect(preview.colors).toEqual(['#AA0000', '#00BB00', '#0000CC']);
    expect([...reviewable].sort()).toEqual([note.id, ...colors].sort());
    doc.destroy();
  });
});

describe('board counts for the navigation', () => {
  it('counts elements, frames and frames still to shoot; tolerates bad state', () => {
    const zero = {
      elementCount: 0,
      frameCount: 0,
      framesToShoot: 0,
      cardCount: 0,
      fileCount: 0,
      boardCount: 0,
      referenceCount: 0,
      looseCount: 0,
    };
    expect(boardCounts()).toEqual(zero);
    expect(boardCounts(new Uint8Array([255]))).toEqual(zero);
    const doc = new Y.Doc();
    const { elements } = roots(doc);
    const add = (id: string, type: string, status?: string, sceneIds?: string[]) => {
      const map = new Y.Map<unknown>();
      elements.set(id, map);
      map.set('type', type);
      if (status) map.set('status', status);
      if (sceneIds) map.set('sceneIds', sceneIds);
      return map;
    };
    add('scene', 'scene');
    add('a', 'frame');
    add('b', 'frame', 'todo');
    add('c', 'frame', 'shot');
    add('note', 'note');
    add('pdf', 'file');
    add('photo', 'image');
    add('scene-plan', 'plan', undefined, ['scene']);
    add('loose-plan', 'plan');
    // A scene's typed list shows in its To bring, not outside the storyboard.
    const list = add('scene-list', 'todo');
    list.set('list', 'props');
    list.set('sceneId', 'scene');
    // References feed the moodboard; loose cards are what a storyboard keeps outside it (0121).
    expect(boardCounts(Y.encodeStateAsUpdate(doc))).toEqual({
      elementCount: 10,
      frameCount: 3,
      framesToShoot: 2,
      cardCount: 8,
      fileCount: 1,
      boardCount: 0,
      referenceCount: 1,
      looseCount: 4,
    });
    doc.destroy();
  });
  it('counts the cards directly in the unsorted tray', () => {
    expect(unsortedOf()).toEqual({ count: 0, assetIds: [] });
    expect(unsortedOf(new Uint8Array([255]))).toEqual({ count: 0, assetIds: [] });
    const doc = new Y.Doc();
    const { elements } = roots(doc);
    const add = (id: string, parent: string | null, assetId?: string) => {
      const map = new Y.Map<unknown>();
      elements.set(id, map);
      map.set('type', assetId ? 'image' : 'note');
      map.set('parent', parent);
      if (assetId) map.set('assetId', assetId);
    };
    add('a', 'unsorted', 'asset-a');
    add('b', 'unsorted');
    add('c', null, 'asset-c');
    add('column-1', null);
    add('d', 'column-1');
    expect(unsortedOf(Y.encodeStateAsUpdate(doc))).toEqual({ count: 2, assetIds: ['asset-a'] });
    // A card whose column is gone waits there too; a frame shows as loose in the storyboard.
    elements.delete('column-1');
    add('e', 'scene-1');
    elements.get('e')!.set('type', 'frame');
    expect(unsortedOf(Y.encodeStateAsUpdate(doc))).toEqual({ count: 3, assetIds: ['asset-a'] });
    doc.destroy();
  });
});
