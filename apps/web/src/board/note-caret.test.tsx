// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom
import type { Editor } from '@tiptap/react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { NoteEditor } from './note.tsx';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it('starts at the end of the note, and keeps a selection made as soon as it opens', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  const fragment = new Y.Doc().getXmlFragment('body');
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText('Prima selezione dopo')]);
  fragment.insert(0, [paragraph]);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  let caret = 0;
  let editor: Editor | undefined;
  const ready = (next: Editor) => {
    editor = next;
    caret = next.state.selection.from;
    next.commands.selectAll();
  };
  await act(async () =>
    root.render(<NoteEditor fragment={fragment} onReady={ready} onExit={() => {}} />),
  );
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(editor?.state.selection.empty).toBe(false);
  expect(caret).toBe(1 + 'Prima selezione dopo'.length);
  expect(host.contains(document.activeElement)).toBe(true);
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});
