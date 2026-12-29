// @vitest-environment happy-dom
import { createElement, listElements, type PlanElement } from '@inkadra/canvas-core';
import { createBoardDoc } from '@inkadra/doc-schema';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PlanEditor } from './plan/PlanEditor.tsx';
import { PlanViewer } from './plan/PlanViewer.tsx';
import { ShortcutsDialog } from './ShortcutsDialog.tsx';
import { BoardStore } from './store.ts';

const modules = vi.hoisted(() => ({ off: [] as string[] }));
vi.mock('react-i18next', () => {
  const translation = { t: (key: string) => key, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
vi.mock('../lib/preferences.ts', async (original) => {
  const real = await original<typeof import('../lib/preferences.ts')>();
  return {
    ...real,
    usePreferences: () => ({ ...real.getPreferences(), modulesOff: modules.off }),
  };
});
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

let app: HTMLElement;
let root: Root;
const close = vi.fn();
beforeEach(() => {
  modules.off = [];
  close.mockReset();
  app = document.createElement('div');
  app.id = 'root';
  document.body.append(app);
  root = createRoot(app);
});
afterEach(async () => {
  await act(async () => root.unmount());
  app.remove();
  vi.restoreAllMocks();
});

const render = (node: ReactNode) => act(async () => root.render(node));
const sheet = () => document.querySelector<HTMLElement>('.shortcuts');
const tabs = () => [...document.querySelectorAll<HTMLElement>('.shortcuts [role="tab"]')];
const selected = () =>
  tabs().find((tab) => tab.getAttribute('aria-selected') === 'true')?.textContent;
const labels = () => [...(sheet()?.querySelectorAll('dt') ?? [])].map((dt) => dt.textContent);
const general = () =>
  [...(sheet()?.querySelectorAll('.shortcuts__general dt') ?? [])].map((dt) => dt.textContent);
const capsOf = (label: string) => {
  const dt = [...(sheet()?.querySelectorAll('dt') ?? [])].find((el) => el.textContent === label);
  return [...(dt?.parentElement?.querySelectorAll('kbd') ?? [])].map((kbd) => kbd.textContent);
};
const press = async (target: Element, key = '?') => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  await act(async () => target.dispatchEvent(event));
};

it('opens on the view the person is in, marked, and only shows the others', async () => {
  await render(<ShortcutsDialog view="shotlist" readOnly={false} onClose={close} />);
  expect(selected()).toBe('film.views.shotlist shortcuts.here');
  expect(document.activeElement).toBe(
    tabs().find((tab) => tab.getAttribute('aria-selected') === 'true'),
  );
  expect(labels()).toEqual(
    expect.arrayContaining(['shortcuts.walkRows', 'shortcuts.togglePanel', 'shortcuts.moveColumn']),
  );
  await act(async () => tabs()[0]?.click());
  expect(selected()).toBe('film.views.canvas');
  // The mark stays on the view underneath.
  expect(document.querySelectorAll('.shortcuts__here')).toHaveLength(1);
  expect(tabs()[2]?.querySelector('.shortcuts__here')).not.toBeNull();
  expect(labels()).toContain('board.types.note');
  expect(close).not.toHaveBeenCalled();
});

it('shows the general shortcuts alone where no view is open', async () => {
  await render(<ShortcutsDialog view={null} readOnly onClose={close} />);
  expect(tabs()).toEqual([]);
  // On the list, not on Close, whose tooltip would show.
  expect(document.activeElement?.className).toBe('shortcuts__body');
  expect(labels()).toEqual([
    'shortcuts.searchAll',
    'board.palette.title',
    'shortcuts.title',
    'shortcuts.toggleNavigation',
    'shortcuts.contextMenu',
    'feedback.title',
  ]);
});

it('marks no tab in Crew and Client review, which have no keys of their own', async () => {
  await render(<ShortcutsDialog view="troupe" readOnly={false} onClose={close} />);
  expect(selected()).toBe('film.views.schedule');
  expect(document.querySelector('.shortcuts__here')).toBeNull();
});

it('leaves out what only editors can do in read-only, with the sections it empties', async () => {
  await render(<ShortcutsDialog view="canvas" readOnly onClose={close} />);
  expect(labels()).toEqual(expect.arrayContaining(['board.tools.hand', 'shortcuts.copy']));
  for (const gone of ['board.types.note', 'board.palette.undo', 'shortcuts.paste'])
    expect(labels()).not.toContain(gone);
  const titles = [...(sheet()?.querySelectorAll('h3') ?? [])].map((h) => h.textContent);
  expect(titles).not.toContain('search.groups.add');
});

it('hides the tabs and tools of modules that are off, not the view on screen', async () => {
  modules.off = ['storyboard', 'production', 'moodboard', 'plan'];
  await render(<ShortcutsDialog view="canvas" readOnly={false} onClose={close} />);
  expect(tabs().map((tab) => tab.textContent)).toEqual(['film.views.canvas shortcuts.here']);
  expect(labels()).toContain('board.types.note');
  expect(labels()).not.toContain('board.types.frame');
  await act(async () => root.unmount());
  root = createRoot(app);
  await render(<ShortcutsDialog view="schedule" readOnly onClose={close} />);
  expect(selected()).toBe('film.views.schedule shortcuts.here');
});

it.each([
  ['MacIntel', ['⌘', 'Z'], ['⌫'], ['⌥', '←', '⌥', '→']],
  ['Win32', ['Ctrl', 'Z'], ['shortcuts.keys.delete'], ['Alt', '←', 'Alt', '→']],
])('writes the keys of %s', async (platform, undo, del, alt) => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
  await render(<ShortcutsDialog view="canvas" readOnly={false} onClose={close} />);
  expect(capsOf('board.palette.undo')).toEqual(undo);
  expect(capsOf('board.menu.delete')).toEqual(del);
  await act(async () => tabs()[2]?.click());
  expect(capsOf('shortcuts.moveColumn')).toEqual(alt);
});

function planOnBoard() {
  const doc = createBoardDoc('0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a10');
  const { id } = createElement(doc, 'plan', { x: 0, y: 0 }, {}, { userId: null });
  return {
    store: new BoardStore(doc),
    plan: listElements(doc).find((e) => e.id === id) as PlanElement,
  };
}

it('opens with "?" inside the set plan editor, outside the inert app', async () => {
  const { store, plan } = planOnBoard();
  await render(
    <PlanEditor
      store={store}
      plan={plan}
      phone={false}
      scenes={[]}
      onOpenScene={() => {}}
      onClose={close}
    />,
  );
  expect(app.inert).toBe(true);
  const editor = document.querySelector('.plan-editor') as HTMLElement;
  await press(editor.querySelector('.plan-top__title') as HTMLElement);
  expect(sheet()).toBeNull();
  // A menu or panel of the editor keeps the key; its start panel does not.
  expect(editor.querySelector('.plan-start')).not.toBeNull();
  const menu = editor.appendChild(document.createElement('div'));
  menu.setAttribute('role', 'menu');
  await press(editor);
  expect(sheet()).toBeNull();
  menu.remove();
  await press(editor);
  expect(selected()).toBe('board.types.plan shortcuts.here');
  expect(editor.contains(sheet())).toBe(true);
  expect(sheet()?.closest('[inert]')).toBeNull();
  expect(general()).toEqual(['shortcuts.title', 'feedback.title']);
  // The editor's own keys wait: Escape on the page never closes the plan behind.
  await press(document.body, 'Escape');
  await press(document.body, 'Escape');
  expect(close).not.toHaveBeenCalled();
});

it('opens with "?" in the read-only plan, without the editing tools', async () => {
  const { store, plan } = planOnBoard();
  await render(<PlanViewer plan={plan} phone={false} guest store={store} onClose={close} />);
  await press(document.querySelector('.plan-view') as HTMLElement);
  expect(selected()).toBe('board.types.plan shortcuts.here');
  expect(labels()).toContain('board.plan.zoomFit');
  expect(labels()).not.toContain('board.plan.tool.walls');
  expect(general()).toEqual(['shortcuts.title']);
  // Its Escape is the dialog's, not the plan's.
  await press(sheet() as HTMLElement, 'Escape');
  expect(close).not.toHaveBeenCalled();
});
