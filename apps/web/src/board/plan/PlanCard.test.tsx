// @vitest-environment happy-dom
// SPDX-License-Identifier: AGPL-3.0-only
import { createElement, type PlanElement, updateElement } from '@inkadra/canvas-core';
import { createBoardDoc } from '@inkadra/doc-schema';
import { act, Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoardContext, type BoardContextValue } from '../context.ts';
import { BoardStore, LOCAL } from '../store.ts';
import { PlanCard } from './PlanCard.tsx';
import { PlanDrawing } from './PlanDrawing.tsx';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number }) =>
      opts?.count !== undefined ? `${key}:${opts.count}` : key,
    i18n: { language: 'en' },
  }),
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const wrap = (store: BoardStore, children: React.ReactNode) => (
  <BoardContext.Provider value={{ store } as BoardContextValue}>{children}</BoardContext.Provider>
);

describe('PlanCard and PlanDrawing narrowed subscriptions', () => {
  it('does not re-render PlanCard or PlanDrawing when an unrelated note is edited', () => {
    const doc = createBoardDoc('board-plan-perf');
    const store = new BoardStore(doc);
    const by = { userId: null };
    const location = createElement(doc, 'location', { x: 0, y: 0 }, { name: 'Kitchen' }, by);
    const character = createElement(doc, 'character', { x: 0, y: 0 }, { name: 'Elena' }, by);
    const note = createElement(doc, 'note', { x: 100, y: 100 }, {}, by);
    const plan = createElement(
      doc,
      'plan',
      { x: 0, y: 0 },
      {
        locationId: location.id,
        icons: [
          {
            id: 'icon_actor_01',
            kind: 'actor',
            x: 200,
            y: 200,
            rotation: 0,
            color: '#111111',
            characterId: character.id,
          },
        ],
      },
      by,
    ) as PlanElement;

    let cardRenders = 0;
    let drawingRenders = 0;
    const onCardRender = () => {
      cardRenders += 1;
    };
    const onDrawingRender = () => {
      drawingRenders += 1;
    };

    const current = store.getSnapshot().byId.get(plan.id) as PlanElement;
    act(() =>
      root.render(
        wrap(
          store,
          <>
            <Profiler id="card" onRender={onCardRender}>
              <PlanCard element={current} />
            </Profiler>
            <Profiler id="drawing" onRender={onDrawingRender}>
              <PlanDrawing plan={current} />
            </Profiler>
          </>,
        ),
      ),
    );
    expect(cardRenders).toBe(1);
    expect(drawingRenders).toBe(1);
    expect(host.textContent).toContain('Kitchen');
    expect(host.textContent).toContain('Elena');

    // Editing an unrelated note on the board must not re-render either PlanCard or PlanDrawing.
    act(() => {
      updateElement(doc, note.id, { x: 420, y: 310 }, LOCAL);
    });
    expect(cardRenders).toBe(1);
    expect(drawingRenders).toBe(1);

    // Editing the linked location re-renders PlanCard (not the standalone PlanDrawing).
    act(() => {
      updateElement(doc, location.id, { name: 'Studio B' }, LOCAL);
    });
    expect(cardRenders).toBe(2);
    expect(drawingRenders).toBe(1);
    expect(host.textContent).toContain('Studio B');

    // Editing the linked character re-renders PlanDrawing with the new label.
    act(() => {
      updateElement(doc, character.id, { name: 'Marco' }, LOCAL);
    });
    expect(drawingRenders).toBe(2);
    expect(host.textContent).toContain('Marco');

    store.destroy();
    doc.destroy();
  });
});
