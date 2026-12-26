// @vitest-environment happy-dom
import { keysAt, updateElement } from '@inkadra/canvas-core';
import { addElement, initBoardDoc } from '@inkadra/doc-schema';
import { act, type ComponentProps, createElement, memo, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { Canvas } from './Canvas.tsx';
import { type BoardConnection, createSaveStore } from './connection.ts';
import { plainText } from './note-text.ts';
import { NO_PEERS } from './presence.ts';
import { BoardStore } from './store.ts';

/** What was drawn again, because its props, its state or a context changed. */
const renders = vi.hoisted(() => ({ cards: [] as string[], arrows: 0, bars: 0 }));

vi.mock('./cards.tsx', async (original) => {
  const mod = await original<typeof import('./cards.tsx')>();
  const Card = memo((props: ComponentProps<typeof mod.Card>) =>
    createElement(
      Profiler,
      { id: 'card', onRender: () => renders.cards.push(props.element.id) },
      createElement(mod.Card, props),
    ),
  );
  return { ...mod, Card };
});
vi.mock('./arrows.tsx', async (original) => {
  const mod = await original<typeof import('./arrows.tsx')>();
  const ArrowLayer = memo((props: ComponentProps<typeof mod.ArrowLayer>) =>
    createElement(
      Profiler,
      { id: 'arrows', onRender: () => renders.arrows++ },
      createElement(mod.ArrowLayer, props),
    ),
  );
  return { ...mod, ArrowLayer };
});
vi.mock('./chrome.tsx', async (original) => {
  const mod = await original<typeof import('./chrome.tsx')>();
  const Toolbar = memo((props: ComponentProps<typeof mod.Toolbar>) =>
    createElement(
      Profiler,
      { id: 'bar', onRender: () => renders.bars++ },
      createElement(mod.Toolbar, props),
    ),
  );
  return { ...mod, Toolbar };
});
vi.mock('react-i18next', () => {
  const translation = { t: (key: string) => key, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
vi.mock('../lib/session.tsx', () => ({ useSession: () => ({ user: null, instance: null }) }));
vi.mock('../lib/classifications.ts', () => ({
  useTodoLists: () => ({ active: [], label: (key: string) => key }),
}));
vi.mock('../lib/api.ts', async (original) => ({
  ...(await original<typeof import('../lib/api.ts')>()),
  api: { get: async () => ({ items: [] }) },
}));
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const at = { w: 200, parent: null, createdBy: 'u1', createdAt: 0 } as const;
const [k1 = '', k2 = '', k3 = '', k4 = '', k5 = '', k6 = ''] = keysAt([], 0, 6);
const NEAR = 'note_near_001';
const NEXT = 'note_next_001';
const FAR = 'note_far_0001';
const FARTHER = 'note_far_0002';
const ATTACHED = 'arrow_near_01';
const AWAY = 'arrow_away_01';

let doc: Y.Doc;
let store: BoardStore;
let host: HTMLElement;
let root: Root;

/** Two notes on screen joined by an arrow, and two far away joined by another. */
beforeEach(async () => {
  localStorage.setItem('inkadra.viewport.b1', JSON.stringify({ x: 0, y: 0, zoom: 1 }));
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
  doc = new Y.Doc();
  initBoardDoc(doc, 'b1');
  doc.transact(() => {
    addElement(doc, { ...at, id: NEAR, type: 'note', x: 100, y: 100, z: k1 });
    addElement(doc, { ...at, id: NEXT, type: 'note', x: 500, y: 100, z: k2 });
    addElement(doc, { ...at, id: FAR, type: 'note', x: 5000, y: 5000, z: k3 });
    addElement(doc, { ...at, id: FARTHER, type: 'note', x: 5400, y: 5000, z: k4 });
    const arrow = { ...at, type: 'arrow', x: 0, y: 0, w: 1, h: 1 } as const;
    const end = (elementId: string) => ({ x: 0, y: 0, elementId });
    addElement(doc, { ...arrow, id: ATTACHED, from: end(NEAR), to: end(NEXT), z: k5 });
    addElement(doc, { ...arrow, id: AWAY, from: end(FAR), to: end(FARTHER), z: k6 });
  });
  store = new BoardStore(doc);
  const conn = {
    store,
    provider: { awareness: null },
    status: 'synced',
    readOnly: false,
    accessChangedAt: null,
    saves: createSaveStore(),
  } as unknown as BoardConnection;
  const boards: [] = [];
  const openBoard = () => {};
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <Canvas
          conn={conn}
          projectId="p1"
          boardId="b1"
          userId="u1"
          boards={boards}
          canEdit
          peers={NO_PEERS}
          onOpenBoard={openBoard}
        />
      </MemoryRouter>,
    ),
  );
  canvas().setPointerCapture = () => {};
  forget();
});
afterEach(async () => {
  await act(async () => root.unmount());
  store.destroy();
  host.remove();
  localStorage.clear();
  vi.restoreAllMocks();
});

const canvas = () => host.querySelector<HTMLElement>('[data-testid="canvas"]')!;
const card = (id: string) => host.querySelector<HTMLElement>(`.card[data-el="${id}"]`)!;
const arrow = (id: string) => host.querySelector(`g[data-el="${id}"]`);
const forget = () => {
  renders.cards = [];
  renders.arrows = 0;
  renders.bars = 0;
};
const pointer = (type: string, x: number, y: number, target: Element = canvas()) =>
  act(async () => {
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        button: 0,
        pointerId: 1,
        pointerType: 'mouse',
        clientX: x,
        clientY: y,
      }),
    );
  });
const pan = (deltaX: number, deltaY: number) =>
  act(async () => {
    canvas().dispatchEvent(
      new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX, deltaY }),
    );
  });

it('draws the arrows near the view, and again only when one of them changes', async () => {
  expect(arrow(ATTACHED)).not.toBeNull();
  expect(arrow(AWAY)).toBeNull();
  await pan(20, 10);
  expect(renders.arrows).toBe(0);
  await pan(4600, 4600);
  expect(arrow(ATTACHED)).toBeNull();
  expect(arrow(AWAY)).not.toBeNull();
});

it('lays one area under the cards when hundreds are drawn, so they share a layer', async () => {
  const area = () => host.querySelector<HTMLElement>('.canvas__world > .canvas__ground');
  expect(area()).toBeNull();
  const keys = keysAt([], 0, 500);
  await act(async () =>
    doc.transact(() => {
      for (const [i, z] of keys.entries()) {
        const id = `note_many_${String(i).padStart(4, '0')}`;
        addElement(doc, { ...at, id, type: 'note', x: 100 + i, y: 300, z });
      }
    }),
  );
  const { left, top, width } = area()!.style;
  expect([left, top, width]).toEqual(['100px', '100px', '699px']);
  // Before the cards: under them.
  expect(area()?.previousElementSibling).toBeNull();
  await pan(4600, 4600);
  expect(area()).toBeNull();
});

it('keeps a selected arrow drawn wherever the view goes, and arrows on the cards they join', async () => {
  const line = () => arrow(ATTACHED)?.querySelector('.arrows__line')?.getAttribute('d');
  const before = line();
  await pointer('pointerdown', 110, 110, card(NEAR));
  await pointer('pointermove', 110, 310);
  expect(line()).not.toBe(before);
  await pointer('pointerup', 110, 310);
  expect(store.getSnapshot().byId.get(NEAR)).toMatchObject({ x: 100, y: 300 });

  await pointer('pointerdown', 400, 200, arrow(ATTACHED)!);
  await pointer('pointerup', 400, 200);
  await pan(4600, 4600);
  expect(arrow(ATTACHED)).not.toBeNull();
});

it('starts editing by drawing that card alone, and draws none for a card added out of view', async () => {
  await act(async () => {
    card(NEAR).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  });
  expect(card(NEAR).className).toContain('is-editing');
  expect(new Set(renders.cards)).toEqual(new Set([NEAR]));
  forget();
  await act(async () => {
    addElement(doc, { ...at, id: 'note_far_0003', type: 'note', x: 5800, y: 5000, z: `${k6}V` });
  });
  expect(renders.cards).toEqual([]);
});

it('leaves the bar and the cards alone while the view moves or a marquee crosses no card', async () => {
  await pan(20, 10);
  expect(renders.bars).toBe(0);
  // The pointers of other people sit in a layer of their own, over the same place.
  const layer = (name: string) =>
    host.querySelector<HTMLElement>(`.canvas__${name}`)?.style.transform;
  expect(layer('peers')).toBe('translate(-20px, -10px) scale(1)');
  expect(layer('peers')).toBe(layer('world'));
  await pointer('pointerdown', 700, 600);
  await pointer('pointermove', 690, 590);
  forget();
  await pointer('pointermove', 680, 580);
  expect(host.querySelector('.canvas__marquee')).not.toBeNull();
  expect(renders).toEqual({ cards: [], arrows: 0, bars: 0 });
  await pointer('pointermove', 60, 60);
  expect(card(NEAR).className).toContain('is-selected');
  expect(new Set(renders.cards)).toEqual(new Set([NEAR, NEXT]));
  await pointer('pointerup', 60, 60);
});

it('moves dragged cards without drawing them, through a change from elsewhere, and lets go', async () => {
  await pointer('pointerdown', 700, 600);
  await pointer('pointermove', 60, 60);
  await pointer('pointerup', 60, 60);
  await pointer('pointerdown', 110, 110, card(NEAR));
  await pointer('pointermove', 130, 310);
  const shift = card(NEAR).style.transform;
  expect(shift).toMatch(/^translate/);
  forget();
  await pointer('pointermove', 130, 410);
  expect(renders.cards).toEqual([]);
  expect(card(NEAR).style.transform).not.toBe(shift);
  expect(card(NEXT).style.transform).toBe(card(NEAR).style.transform);

  const held = card(NEAR).style.transform;
  await act(async () => updateElement(doc, NEAR, { x: 140 }));
  expect(card(NEAR).style).toMatchObject({ left: '140px', transform: held });
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  await pointer('pointerup', 130, 410);
  expect(card(NEAR).className).not.toContain('is-moving');
  expect(card(NEAR).style.transform).toBe('');
});

it('leaves the other columns alone while a card is dragged out of one', async () => {
  const column = { ...at, type: 'column', title: '', collapsed: false, x: 100, h: 200 } as const;
  await act(async () =>
    doc.transact(() => {
      addElement(doc, { ...column, id: 'column_0001', y: 400, z: `${k6}W` });
      addElement(doc, { ...column, id: 'column_0002', x: 500, y: 400, z: `${k6}X` });
      addElement(doc, {
        ...at,
        id: 'note_in_0001',
        type: 'note',
        x: 0,
        y: 0,
        z: k1,
        parent: 'column_0001',
      });
    }),
  );
  await pointer('pointerdown', 110, 420, card('note_in_0001'));
  await pointer('pointermove', 300, 700);
  expect(host.querySelector('.canvas__ghost')).not.toBeNull();
  forget();
  await pointer('pointermove', 320, 720);
  expect(renders.cards.filter((id) => id.startsWith('column'))).toEqual([]);
  await pointer('pointerup', 320, 720);
});

it('shows the text of a note deleted and brought back in one update from elsewhere', async () => {
  const other = new Y.Doc();
  const body = () =>
    other.getMap<Y.Map<unknown>>('elements').get(NEAR)?.get('body') as Y.XmlFragment;
  Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
  const paragraph = new Y.XmlElement('paragraph');
  const text = new Y.XmlText('Sopralluogo al port');
  paragraph.insert(0, [text]);
  body().insert(0, [paragraph]);
  await act(async () => Y.applyUpdate(doc, Y.encodeStateAsUpdate(other)));
  expect(card(NEAR).textContent).toBe('Sopralluogo al port');

  const undo = new Y.UndoManager(other.getMap('elements'), { trackedOrigins: new Set(['me']) });
  text.insert(text.length, 'o');
  other.transact(() => other.getMap('elements').delete(NEAR), 'me');
  undo.undo();
  await act(async () => Y.applyUpdate(doc, Y.encodeStateAsUpdate(other, Y.encodeStateVector(doc))));
  expect(plainText(store.map(NEAR)?.get('body') as Y.XmlFragment)).toBe('Sopralluogo al porto');
  expect(card(NEAR).textContent).toBe('Sopralluogo al porto');
});
