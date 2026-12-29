// @vitest-environment happy-dom
// SPDX-License-Identifier: AGPL-3.0-only
import { createElement, moveIntoParent } from '@inkadra/canvas-core';
import { createBoardDoc, type Element, readElement, roots } from '@inkadra/doc-schema';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { Card } from './cards.tsx';
import { BoardContext, type BoardContextValue } from './context.ts';
import { BoardStore, LOCAL } from './store.ts';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

it('undoes the grouping from the empty title, and leaves typed text its own undo', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const doc = createBoardDoc('boardAAAAAAAA');
  const opts = { userId: null, origin: LOCAL };
  const store = new BoardStore(doc);
  const note = createElement(doc, 'note', { x: 0, y: 0 }, {}, opts).id;
  const group = () => {
    store.undo.stopCapturing();
    return doc.transact(() => {
      const column = createElement(doc, 'column', { x: 0, y: 0 }, { title: '' }, opts).id;
      moveIntoParent(doc, [note], column, 0, LOCAL);
      return column;
    }, LOCAL);
  };
  const parent = () => store.getSnapshot().byId.get(note)?.parent;
  const setEditing = vi.fn();
  const context = { store, readOnly: false, projectId: 'p', setEditing };
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const title = async (column: string) => {
    await act(async () =>
      root.render(
        <BoardContext.Provider value={context as unknown as BoardContextValue}>
          <Card
            key={column}
            element={readElement(roots(doc).elements.get(column)!) as Element}
            selected
            editing={column}
          />
        </BoardContext.Provider>,
      ),
    );
    // Not the copy of the last card, which fades out beside it.
    return host.querySelector(`[data-el="${column}"] input.column__title`) as HTMLInputElement;
  };
  const undo = (field: HTMLInputElement) => {
    const press = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => void field.dispatchEvent(press));
    return press.defaultPrevented;
  };

  const column = group();
  expect(parent()).toBe(column);
  expect(undo(await title(column))).toBe(true);
  expect(parent()).toBeNull();
  expect(setEditing).toHaveBeenCalledWith(null);

  // A later change is not the title's to undo: the shortcut does nothing to the board.
  const older = group();
  store.undo.stopCapturing();
  const other = createElement(doc, 'note', { x: 500, y: 0 }, {}, opts).id;
  undo(await title(older));
  expect(store.getSnapshot().byId.has(other)).toBe(true);
  expect(parent()).toBe(older);

  // Typed, even when erased again: the shortcut stays the field's.
  const again = group();
  const field = await title(again);
  for (const text of ['Luci', '']) {
    act(() => {
      field.value = text;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(undo(field)).toBe(false);
  }
  expect(parent()).toBe(again);
  await act(async () => root.unmount());
  host.remove();
});
