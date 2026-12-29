// @vitest-environment happy-dom
import { initBoardDoc } from '@inkadra/doc-schema';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { Canvas } from './Canvas.tsx';
import { type BoardConnection, createSaveStore } from './connection.ts';
import { NO_PEERS } from './presence.ts';
import { BoardStore } from './store.ts';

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
const screen = vi.hoisted(() => ({ phone: true }));
vi.mock('../lib/phone.ts', () => ({
  useIsPhone: () => screen.phone,
  useIsPhoneOrTouch: () => screen.phone,
}));
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const VIEW = 'inkadra.viewport.b1';
let doc: Y.Doc;
let store: BoardStore;
let host: HTMLElement;
let root: Root;

beforeEach(() => {
  screen.phone = true;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(700);
  doc = new Y.Doc();
  initBoardDoc(doc, 'b1');
  store = new BoardStore(doc);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  store.destroy();
  host.remove();
  localStorage.clear();
  vi.restoreAllMocks();
});

/** Opens the board at a zoom and makes a note with its tool. */
async function newNoteAt(zoom: number) {
  localStorage.setItem(VIEW, JSON.stringify({ x: 0, y: 0, zoom }));
  const conn = {
    store,
    provider: { awareness: null },
    status: 'synced',
    readOnly: false,
    accessChangedAt: null,
    saves: createSaveStore(),
  } as unknown as BoardConnection;
  await act(async () =>
    root.render(
      <MemoryRouter>
        <Canvas
          conn={conn}
          projectId="p1"
          boardId="b1"
          userId="u1"
          boards={[]}
          canEdit
          peers={NO_PEERS}
          onOpenBoard={() => {}}
        />
      </MemoryRouter>,
    ),
  );
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n' })));
}
const sheet = () => host.querySelector('.note-sidesheet--phone');
const inline = () => host.querySelector('.card .note-text--editing');
const notes = () => store.getSnapshot().canvas.filter((el) => el.type === 'note');
const close = () =>
  act(async () =>
    host.querySelector<HTMLElement>('.note-sidesheet [aria-label="shells.close"]')?.click(),
  );
const world = () => host.querySelector<HTMLElement>('.canvas__world')?.style.transform;
function write(text: string) {
  const body = store.map(notes()[0]?.id ?? '')?.get('body') as Y.XmlFragment;
  const line = new Y.XmlElement('paragraph');
  line.insert(0, [new Y.XmlText(text)]);
  body.insert(0, [line]);
}

it('opens a new note full screen when its text would be too small to read', async () => {
  await newNoteAt(0.68);
  expect(sheet()).not.toBeNull();
  expect(inline()).toBeNull();
  const before = world();
  await act(async () => write('Bring the red coat'));
  await close();
  expect(sheet()).toBeNull();
  expect(notes()).toHaveLength(1);
  expect(world()).toBe(before);
});

it('drops the new note closed while still empty', async () => {
  await newNoteAt(0.3);
  expect(notes()).toHaveLength(1);
  await close();
  expect(sheet()).toBeNull();
  expect(notes()).toHaveLength(0);
});

it('writes in the card when the text is readable, and on a desktop at any zoom', async () => {
  await newNoteAt(0.7);
  expect(sheet()).toBeNull();
  expect(inline()).not.toBeNull();
  await act(async () => root.unmount());
  root = createRoot(host);
  screen.phone = false;
  await newNoteAt(0.3);
  expect(host.querySelector('.note-sidesheet')).toBeNull();
  expect(inline()).not.toBeNull();
});
