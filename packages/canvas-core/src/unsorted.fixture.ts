// SPDX-License-Identifier: MPL-2.0
import { addElement, createBoardDoc, type Element, roots, UNSORTED } from '@inkadra/doc-schema';
import * as Y from 'yjs';

/**
 * For the tests of whoever says what waits in Unsorted (listElements, the web app's board and the
 * server's count for Home): one board with a card for each case, and the ids that wait there.
 */
export function unsortedFixture(): { doc: Y.Doc; unsorted: string[] } {
  const doc = createBoardDoc('0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a10');
  const { elements } = roots(doc);
  const add = (id: string, parent: string | null, rest: object = { type: 'note' }) => {
    const base = { id, x: 0, y: 0, w: 200, z: 'a0', parent, createdBy: null, createdAt: 1 };
    addElement(doc, { ...base, ...rest } as Element);
  };
  const frame = { type: 'frame', caption: '' };
  add('column-here', null, { type: 'column', title: '' });
  add('column-damaged', null, { type: 'column', title: '' });
  elements.get('column-damaged')?.delete('x');
  elements.set('unknown-type', new Y.Map(Object.entries({ id: 'unknown-type', type: 'hologram' })));

  add('note-canvas', null);
  add('note-in-column', 'column-here');
  // Its container is there: this build cannot read it, or does not know what it is.
  add('note-in-damaged', 'column-damaged');
  add('note-in-unknown', 'unknown-type');
  // Loose in the storyboard, where it shows already.
  add('frame-scene-gone', 'scene-gone', frame);
  // Not shown anywhere, wherever it says it is.
  for (const parent of [UNSORTED, 'column-gone']) {
    add(`damaged-in-${parent}`, parent, { type: 'image', assetId: 'asset-0' });
    elements.get(`damaged-in-${parent}`)?.delete('x');
  }

  add('frame-unsorted', UNSORTED, frame);
  add('image-unsorted', UNSORTED, { type: 'image', assetId: 'asset-1' });
  add('note-column-gone', 'column-gone');
  add('note-in-image', 'image-unsorted');
  add('note-in-itself', 'note-in-itself');
  add('note-in-note', 'note-canvas');
  return {
    doc,
    unsorted: [
      'frame-unsorted',
      'image-unsorted',
      'note-column-gone',
      'note-in-image',
      'note-in-itself',
      'note-in-note',
    ],
  };
}
