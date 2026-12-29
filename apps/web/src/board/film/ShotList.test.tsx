// @vitest-environment happy-dom
import { addFrame, addScene, createElement } from '@inkadra/canvas-core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import mockEn from '../../i18n/en.json';
import { chooseSelect } from '../../test/select.ts';

/** Opens the Filters panel of the bar, where the filter Selects are. */
function openFilters(host: HTMLElement) {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  const button = host.querySelector<HTMLButtonElement>('.filter-bar__button');
  if (button?.getAttribute('aria-expanded') !== 'true') button?.click();
}

import { walkTabs } from '../../test/tabs.ts';
import { resetReviews } from '../review-store.ts';
import { BoardStore } from '../store.ts';
import { ShotList } from './ShotList.tsx';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      let node: unknown = mockEn;
      const plural = params && 'count' in params ? (params.count === 1 ? '_one' : '_other') : '';
      const parts = key.split('.');
      const last = parts.length - 1;
      for (const [i, part] of parts.entries()) {
        if (i === last && plural && typeof node === 'object' && node !== null) {
          const forms = node as Record<string, unknown>;
          if (`${part}${plural}` in forms) {
            node = forms[`${part}${plural}`];
            break;
          }
        }
        if (typeof node !== 'object' || node === null || !(part in node)) return key;
        node = (node as Record<string, unknown>)[part];
      }
      let text = typeof node === 'string' ? node : key;
      for (const [name, value] of Object.entries(params ?? {})) {
        text = text.replaceAll(`{{${name}}}`, String(value));
      }
      return text;
    },
  }),
}));

const disposals: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dispose of disposals.splice(0).reverse()) dispose();
});

async function mount(element: React.ReactNode) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(element));
  disposals.push(() => {
    act(() => root.unmount());
    host.remove();
  });
  return host;
}

function board() {
  const doc = new Y.Doc();
  const store = new BoardStore(doc);
  disposals.push(() => {
    store.destroy();
    doc.destroy();
  });
  return { doc, store };
}

it('renders table with Cast column, footer totals and add-shot buttons', async () => {
  const { doc, store } = board();
  const scene = addScene(doc, { number: '1', title: 'Bar' }, { userId: null });
  addFrame(
    doc,
    scene.id,
    null,
    {
      label: '1A',
      cast: ['Antonio', 'Barista'],
      location: 'Bar Lume',
      status: 'ready',
      durationMs: 10_000,
    },
    { userId: null },
  );

  const host = await mount(<ShotList store={store} boardTitle="Test Board" readOnly={false} />);

  // Cast column header
  const headers = Array.from(host.querySelectorAll('th')).map((th) => th.textContent?.trim());
  expect(headers).toContain('Cast');

  // Cast input field in row
  const castCell = host.querySelector<HTMLInputElement>('input[aria-label="Cast"]');
  expect(castCell).not.toBeNull();
  expect(castCell?.value).toBe('Antonio, Barista');

  // Footer totals
  const footer = host.querySelector('.shots__footer');
  expect(footer).not.toBeNull();
  expect(footer?.textContent).toMatch(/\b1 shot(?!s)/);

  // The toolbar button carries a plus icon, so its label has no "+" of its own.
  const addButtons = host.querySelectorAll('button');
  const addBtnTexts = Array.from(addButtons).map((b) => b.textContent?.trim());
  expect(addBtnTexts).toContain('Shot');
  expect(addBtnTexts).not.toContain('+ Shot');
});

it('supports row multi-selection and bulk actions (change status and delete)', async () => {
  const { doc, store } = board();
  const scene = addScene(doc, { number: '1', title: 'Bar' }, { userId: null });
  const f1 = addFrame(doc, scene.id, null, { label: '1A', status: 'todo' }, { userId: null });
  const f2 = addFrame(doc, scene.id, null, { label: '1B', status: 'todo' }, { userId: null });

  const host = await mount(<ShotList store={store} boardTitle="Test Board" readOnly={false} />);

  // Select all checkbox in thead
  const selectAll = host.querySelector<HTMLInputElement>(
    'th.shots__select-col input[type="checkbox"]',
  );
  expect(selectAll).not.toBeNull();

  await act(async () => {
    selectAll?.click();
  });

  // Bulk actions toolbar should appear
  const toolbar = host.querySelector('.shots__bulk-toolbar');
  expect(toolbar).not.toBeNull();
  expect(toolbar?.textContent).toContain('2 selected');

  // Change status to 'shot'
  const statusSelect = toolbar?.querySelector<HTMLButtonElement>(
    '.ink-select[aria-label="Change status"]',
  );
  const moveSelect = toolbar?.querySelector<HTMLButtonElement>(
    '.ink-select[aria-label="Move to scene"]',
  );
  expect(statusSelect?.textContent).toBe('Change status');
  expect(moveSelect?.textContent).toBe('Move to scene');
  expect(
    toolbar?.querySelector('.shots__bulk-close.ink-iconbtn[aria-label="Deselect"]'),
  ).not.toBeNull();

  await act(async () => {
    if (statusSelect) {
      chooseSelect(statusSelect, 'shot');
    }
  });

  const elementsMap = doc.getMap('elements');
  expect((elementsMap.get(f1.id) as Y.Map<unknown> | undefined)?.get('status')).toBe('shot');
  expect((elementsMap.get(f2.id) as Y.Map<unknown> | undefined)?.get('status')).toBe('shot');

  // Bulk delete
  const deleteBtn = toolbar?.querySelector<HTMLButtonElement>('.shots__bulk-btn--danger');
  expect(deleteBtn).not.toBeNull();

  await act(async () => {
    deleteBtn?.click();
  });

  expect(elementsMap.has(f1.id)).toBe(false);
  expect(elementsMap.has(f2.id)).toBe(false);

  // One notice takes them all back.
  const notice = host.querySelector('.ink-toast');
  expect(notice?.textContent).toContain('Deleted 2 items');
  await act(async () => notice?.querySelector<HTMLButtonElement>('.ink-toast__action')?.click());
  expect(elementsMap.has(f1.id)).toBe(true);
  expect(elementsMap.has(f2.id)).toBe(true);
});

it('applies bulk actions only to visible rows, prunes selection on filter change, and shows affected count', async () => {
  const { doc, store } = board();
  const scene = addScene(doc, { number: '1', title: 'Bar' }, { userId: null });
  const f1 = addFrame(doc, scene.id, null, { label: '1A', status: 'todo' }, { userId: null });
  const f2 = addFrame(doc, scene.id, null, { label: '1B', status: 'ready' }, { userId: null });

  const host = await mount(<ShotList store={store} boardTitle="Test Board" readOnly={false} />);

  // Select all visible rows (1A and 1B)
  const selectAll = host.querySelector<HTMLInputElement>(
    'th.shots__select-col input[type="checkbox"]',
  );
  await act(async () => {
    selectAll?.click();
  });

  const toolbar = host.querySelector('.shots__bulk-toolbar');
  expect(toolbar?.textContent).toContain('2 selected');

  // Filter to show only ready status (frame 1B)
  await act(async () => openFilters(host));
  const filterSelect = host.querySelector<HTMLButtonElement>(
    '.ink-select[aria-label="Production status"]',
  );
  expect(filterSelect).not.toBeNull();
  await act(async () => {
    if (filterSelect) {
      chooseSelect(filterSelect, 'ready');
    }
  });

  // Toolbar should now show only 1 selected (the visible one)
  expect(toolbar?.textContent).toContain('1 selected');
  // The footer says the list is filtered instead of reading as the whole count.
  expect(host.querySelector('.shots__footer b')?.textContent).toBe('1 of 2 shots');

  // Bulk delete should only affect the visible frame 1B, not the hidden frame 1A
  const deleteBtn = toolbar?.querySelector<HTMLButtonElement>('.shots__bulk-btn--danger');
  await act(async () => {
    deleteBtn?.click();
  });

  const elementsMap = doc.getMap('elements');
  expect(elementsMap.has(f2.id)).toBe(false);
  expect(elementsMap.has(f1.id)).toBe(true);
});

it('guards Cmd+D / Ctrl+D against editable targets, open dialogs, and lack of focus/selection', async () => {
  const { doc, store } = board();
  const scene = addScene(doc, { number: '1', title: 'Bar' }, { userId: null });
  const f1 = addFrame(doc, scene.id, null, { label: '1A', status: 'todo' }, { userId: null });

  const host = await mount(<ShotList store={store} boardTitle="Test Board" readOnly={false} />);
  const elementsMap = doc.getMap('elements');

  // Case 1: No selection -> Cmd+D should not duplicate
  const eventNoSelection = new KeyboardEvent('keydown', {
    key: 'd',
    metaKey: true,
    bubbles: true,
    cancelable: true,
  });
  window.dispatchEvent(eventNoSelection);
  expect(eventNoSelection.defaultPrevented).toBe(false);
  expect(elementsMap.size).toBe(2); // scene + f1

  // Select frame f1
  const rowCheckbox = host.querySelector<HTMLInputElement>(
    'td.shots__select-col input[type="checkbox"]',
  );
  await act(async () => {
    rowCheckbox?.click();
  });

  // Case 2: Focus is outside the shot list container
  const outsideBtn = document.createElement('button');
  document.body.appendChild(outsideBtn);
  outsideBtn.focus();

  const eventOutside = new KeyboardEvent('keydown', {
    key: 'd',
    metaKey: true,
    bubbles: true,
    cancelable: true,
  });
  window.dispatchEvent(eventOutside);
  expect(eventOutside.defaultPrevented).toBe(false);
  expect(elementsMap.size).toBe(2);
  outsideBtn.remove();

  // Case 3: Focus inside an editable input inside the shot list
  const searchInput = host.querySelector<HTMLInputElement>('input.shots__filter');
  expect(searchInput).not.toBeNull();
  searchInput?.focus();

  const eventInput = new KeyboardEvent('keydown', {
    key: 'd',
    metaKey: true,
    bubbles: true,
    cancelable: true,
  });
  searchInput?.dispatchEvent(eventInput);
  expect(eventInput.defaultPrevented).toBe(false);
  expect(elementsMap.size).toBe(2);

  // Case 4: An open dialog is present in document
  const dialog = document.createElement('dialog');
  dialog.open = true;
  document.body.appendChild(dialog);
  const dialogInput = document.createElement('input');
  dialog.appendChild(dialogInput);
  dialogInput.focus();

  const eventDialog = new KeyboardEvent('keydown', {
    key: 'd',
    metaKey: true,
    bubbles: true,
    cancelable: true,
  });
  window.dispatchEvent(eventDialog);
  expect(eventDialog.defaultPrevented).toBe(false);
  expect(elementsMap.size).toBe(2);
  dialog.remove();

  // Case 5: Focus is inside shot list and has selection -> duplicates
  rowCheckbox?.focus();
  const eventValid = new KeyboardEvent('keydown', {
    key: 'd',
    metaKey: true,
    bubbles: true,
    cancelable: true,
  });
  rowCheckbox?.dispatchEvent(eventValid);
  expect(eventValid.defaultPrevented).toBe(true);
  expect(elementsMap.size).toBe(3); // scene + f1 + duplicated frame
  expect(elementsMap.has(f1.id)).toBe(true);
});

it('shows each shot as a card on a phone and edits it in the frame panel', async () => {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: query === '(width < 768px)',
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
  const { doc, store } = board();
  const scene = addScene(doc, { number: '4', title: 'Bar' }, { userId: null });
  addFrame(
    doc,
    scene.id,
    null,
    { label: '4C', shot: 'cu', lens: '85mm', durationMs: 4000, action: 'Neon on half his face' },
    { userId: null },
  );
  addFrame(doc, scene.id, null, { label: '4D', status: 'shot', approved: true }, { userId: null });

  const host = await mount(<ShotList store={store} boardTitle="Test Board" readOnly={false} />);

  // No wide table and no inline field editors: one card with the shot's summary.
  expect(host.querySelector('.shots__table')).toBeNull();
  expect(host.querySelector('input[aria-label="Lens"]')).toBeNull();
  const card = host.querySelector('.shot-card');
  expect(card?.querySelector('.shot-card__label')?.textContent).toBe('4C');
  expect(card?.querySelector('.shot-card__meta')?.textContent).toBe('Close-up · 85mm');
  expect(card?.querySelector('.shot-card__action')?.textContent).toBe('Neon on half his face');
  expect(card?.querySelector('.film-chip')).not.toBeNull();
  // The chip counts an approved shot as approved, like the scene pills and the footer.
  expect(host.querySelectorAll('.shot-card')[1]?.querySelector('.film-chip')?.textContent).toBe(
    'Approved',
  );

  // Scene heading, selection checkbox and "Add shot in scene" stay.
  expect(host.querySelector('.shot-cards__scene')?.textContent).toContain('4');
  expect(card?.querySelector('input[aria-label="Select shot 4C"]')).not.toBeNull();
  expect(host.querySelector('.shot-cards__add button')?.textContent).toContain('4');

  // "Select all" is reachable without the table header.
  const selectAll = host.querySelector<HTMLInputElement>('.shot-cards__select-all input');
  await act(async () => {
    selectAll?.click();
  });
  expect(card?.querySelector<HTMLInputElement>('input[aria-label="Select shot 4C"]')?.checked).toBe(
    true,
  );
  await act(async () => {
    selectAll?.click();
  });

  // Tapping the card opens the frame panel with every field and moves focus into it;
  // closing it gives focus back to the card.
  const body = card?.querySelector<HTMLButtonElement>('.shot-card__body');
  await act(async () => {
    body?.click();
  });
  const panel = host.querySelector<HTMLElement>('.film-panel');
  expect(panel).not.toBeNull();
  expect(body?.getAttribute('aria-expanded')).toBe('true');
  expect(body?.getAttribute('aria-controls')).toBe(panel?.id);
  expect(document.activeElement).toBe(panel);
  await act(async () => {
    panel?.querySelector<HTMLButtonElement>('button[aria-label="Close the details"]')?.click();
  });
  expect(host.querySelector('.film-panel')).toBeNull();
  expect(document.activeElement).toBe(body);
});

it('walks the view tabs by keyboard and switches only on a choice', async () => {
  const { doc, store } = board();
  const scene = addScene(doc, { number: '1', title: 'Bar' }, { userId: null });
  addFrame(doc, scene.id, null, { label: '1A' }, { userId: null });
  const host = await mount(<ShotList store={store} boardTitle="Test Board" readOnly={false} />);
  await walkTabs(host.querySelector('[role="tablist"]'));
  // Focus is on Kanban, the table is still shown; a click (or Enter, Space) chooses it.
  expect(host.querySelector('.shots__table')).not.toBeNull();
  await act(async () => (document.activeElement as HTMLElement).click());
  const kanban = host.querySelector('[role="tab"][aria-selected="true"]');
  expect(kanban?.textContent).toBe('Kanban');
  expect(host.querySelector('[role="tabpanel"]')?.getAttribute('aria-labelledby')).toBe(kanban?.id);
});

it('counts and filters a shot approved in review as approved in the Kanban only', async () => {
  const { doc, store } = board();
  const scene = addScene(doc, { number: '1', title: 'Bar' }, { userId: null });
  const o = { userId: null };
  const client = addFrame(doc, scene.id, null, { label: '1A', status: 'shot' }, o);
  addFrame(doc, scene.id, null, { label: '1B', status: 'shot', approved: true }, o);
  addFrame(doc, scene.id, null, { label: '1C', status: 'shot' }, o);
  resetReviews({ reviews: new Map([[client.id, { status: 'approved' } as never]]) });
  disposals.push(() => resetReviews());

  const host = await mount(<ShotList store={store} boardTitle="Test Board" readOnly={false} />);
  const dots = () =>
    [...host.querySelectorAll('.shots__footer-dot-item')].map((d) => d.textContent?.trim());
  const filterTo = async (value: string) => {
    await act(async () => openFilters(host));
    const filter = host.querySelector<HTMLButtonElement>(
      '.filter-bar__layer .ink-select[aria-label*="tatus"]',
    );
    await act(async () => {
      if (filter) chooseSelect(filter, value);
    });
  };

  // Table: the production status, as before.
  expect(dots()).toEqual(['2 shot', '1 approved']);
  await filterTo('approved');
  expect(host.querySelector('.shots__footer b')?.textContent).toBe('1 of 3 shots');

  // Kanban: the same classification as the columns.
  const kanbanTab = [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (tab) => tab.textContent === 'Kanban',
  );
  await act(async () => kanbanTab?.click());
  expect(host.querySelector('.shots__footer b')?.textContent).toBe('2 of 3 shots');
  expect(
    [...host.querySelectorAll('.kanban__card-label')].map((b) => b.textContent).sort(),
  ).toEqual(['1A', '1B']);
  await filterTo('shot');
  expect([...host.querySelectorAll('.kanban__card-label')].map((b) => b.textContent)).toEqual([
    '1C',
  ]);
  await filterTo('');
  expect(dots()).toEqual(['1 shot', '2 approved']);
});

it('lists a shot under each of its setups but counts it once', async () => {
  const { doc, store } = board();
  const scene = addScene(doc, { number: '2', title: 'Diner' }, { userId: null });
  const frame = addFrame(doc, scene.id, null, { action: 'Master' }, { userId: null });
  const cam = { kind: 'camera' as const, color: '#9DB8F2', x: 10, y: 10, frameId: frame.id };
  const plan = createElement(
    doc,
    'plan',
    { x: 0, y: 0 },
    { icons: [{ ...cam, id: 'camAAAAAAAAAA' }] },
    { userId: null },
  );
  createElement(
    doc,
    'plan',
    { x: 0, y: 0 },
    { variantOf: plan.id, variant: 'Close', icons: [{ ...cam, id: 'camBBBBBBBBBB' }] },
    { userId: null },
  );
  const host = await mount(<ShotList store={store} boardTitle="Test Board" readOnly={false} />);
  // Group by is in the View menu.
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  await act(async () => host.querySelector<HTMLButtonElement>('.filter-bar__menu-button')?.click());
  const setup = [...host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
    (item) => item.textContent === 'Setup',
  );
  expect(setup?.getAttribute('aria-checked')).toBe('false');
  await act(async () => setup?.click());
  // Under both setups…
  expect(host.querySelectorAll('tr.shots__scene')).toHaveLength(2);
  // …but one shot in the totals and one box to select.
  expect(host.querySelector('.shots__footer')?.textContent).toMatch(/\b1 shot(?!s)/);
});

/** Picks `value` in the filter whose name starts with `name`. */
async function filterBy(host: HTMLElement, name: string, value: string) {
  await act(async () => openFilters(host));
  const filter = host.querySelector<HTMLButtonElement>(
    `.filter-bar__layer .ink-select[aria-label^="${name}"]`,
  );
  await act(async () => {
    if (!filter) throw new Error(`no filter ${name}`);
    chooseSelect(filter, value);
  });
}
const showView = (host: HTMLElement, name: string) =>
  act(async () =>
    [...host.querySelectorAll<HTMLElement>('[role="tab"]')]
      .find((tab) => tab.textContent === name)
      ?.click(),
  );

it('names each filter it removes, and keeps the focus in the bar', async () => {
  const { doc, store } = board();
  const o = { userId: null };
  const scene = addScene(doc, { number: '2', title: 'Bar' }, o);
  const frame = { label: '2A', location: 'Porto', cast: ['Anna'], status: 'shot' as const };
  addFrame(doc, scene.id, null, frame, o);
  const host = await mount(<ShotList store={store} boardTitle="Test Board" readOnly={false} />);
  await filterBy(host, 'Scene', scene.id);
  await filterBy(host, 'Location', 'Porto');
  await filterBy(host, 'Cast', 'Anna');
  await filterBy(host, 'Production status', 'shot');
  const chips = () => [...host.querySelectorAll<HTMLButtonElement>('.shots__chip-remove')];
  expect(chips().map((b) => b.getAttribute('aria-label'))).toEqual([
    'Remove filter Scene: 2. Bar',
    'Remove filter Location: Porto',
    'Remove filter Cast: Anna',
    'Remove filter Production status: Shot',
  ]);
  const remove = (i: number) => act(async () => chips()[i]?.click());
  const focused = () => document.activeElement?.getAttribute('aria-label');
  // The next chip, then the one before when the last goes, then the Filters button.
  await remove(0);
  expect(focused()).toBe('Remove filter Location: Porto');
  await remove(2);
  expect(focused()).toBe('Remove filter Cast: Anna');
  await remove(1);
  await remove(0);
  expect(chips()).toHaveLength(0);
  expect(document.activeElement).toBe(host.querySelector('.filter-bar__button'));
  // Clear filters goes away with the chips too.
  await filterBy(host, 'Cast', 'Anna');
  await act(async () => host.querySelector<HTMLButtonElement>('.filter-bar__link')?.click());
  expect(document.activeElement).toBe(host.querySelector('.filter-bar__button'));
});

it('says which status the filter follows when a shot is both shot and approved', async () => {
  const { doc, store } = board();
  const o = { userId: null };
  const scene = addScene(doc, { number: '1', title: 'Bar' }, o);
  const client = addFrame(doc, scene.id, null, { label: '1A', status: 'shot' }, o);
  resetReviews({ reviews: new Map([[client.id, { status: 'approved' } as never]]) });
  disposals.push(() => resetReviews());
  const host = await mount(<ShotList store={store} boardTitle="Test Board" readOnly={false} />);
  const chip = () => host.querySelector('.shots__chip')?.textContent;
  const total = () => host.querySelector('.shots__footer b')?.textContent;

  await filterBy(host, 'Production status', 'shot');
  expect(chip()).toBe('Production status: Shot');
  expect(total()).toBe('1 of 1 shot');
  expect(host.querySelector('.shots__footer-dots')?.textContent).toContain('Production status');
  // Same filter, other criterion: the approval comes first in the Kanban, and the chip says so.
  await showView(host, 'Kanban');
  expect(chip()).toBe('Status with client approvals: Shot');
  expect(total()).toBe('0 of 1 shot');
  await filterBy(host, 'Status with client approvals', 'approved');
  expect(total()).toBe('1 of 1 shot');
  expect(host.querySelector('.kanban__card')?.textContent).toContain('Production status: Shot');
  await showView(host, 'Table');
  expect(chip()).toBe('Production status: Approved');
  expect(total()).toBe('0 of 1 shot');
});

it('shows in the table that a shot marked approved is approved, next to its status', async () => {
  const { doc, store } = board();
  const o = { userId: null };
  const scene = addScene(doc, { number: '1', title: 'Bar' }, o);
  addFrame(doc, scene.id, null, { label: '1A', status: 'shot', approved: true }, o);
  addFrame(doc, scene.id, null, { label: '1B', status: 'shot' }, o);
  const host = await mount(<ShotList store={store} boardTitle="Test Board" readOnly={false} />);
  expect([...host.querySelectorAll('td .film-chip')].map((c) => c.textContent)).toEqual([
    'Approved',
  ]);
});

it('counts ready shots apart from the ones to shoot, like the Kanban columns', async () => {
  const { doc, store } = board();
  const o = { userId: null };
  const scene = addScene(doc, { number: '1', title: 'Bar' }, o);
  addFrame(doc, scene.id, null, { label: '1A', status: 'ready' }, o);
  addFrame(doc, scene.id, null, { label: '1B', status: 'todo' }, o);
  const host = await mount(<ShotList store={store} boardTitle="Test Board" readOnly={false} />);
  const texts = (selector: string) =>
    [...host.querySelectorAll(selector)].map((d) => d.textContent?.trim());
  expect(texts('.shots__group-pill')).toEqual(['1 to shoot', '1 ready']);
  await showView(host, 'Kanban');
  expect(texts('.kanban__cnt')).toEqual(['1', '1', '0', '0', '0']);
  expect(texts('.shots__footer-dot-item')).toEqual(['1 to shoot', '1 ready']);
});

it('counts drafts as the rows and the filter do: apart in the table, to shoot in the Kanban', async () => {
  const { doc, store } = board();
  const o = { userId: null };
  const scene = addScene(doc, { number: '1', title: 'Bar' }, o);
  addFrame(doc, scene.id, null, { label: '1A' }, o);
  addFrame(doc, scene.id, null, { label: '1B', status: 'todo' }, o);
  const client = addFrame(doc, scene.id, null, { label: '1C' }, o);
  resetReviews({ reviews: new Map([[client.id, { status: 'approved' } as never]]) });
  disposals.push(() => resetReviews());
  const host = await mount(<ShotList store={store} boardTitle="Test Board" readOnly={false} />);
  const texts = (selector: string) =>
    [...host.querySelectorAll(selector)].map((d) => d.textContent?.trim());
  const total = () => host.querySelector('.shots__footer b')?.textContent;
  expect(texts('.shots__group-pill')).toEqual(['2 drafts', '1 to shoot']);
  expect(texts('.shots__footer-dot-item')).toEqual(['2 drafts', '1 to shoot']);
  await filterBy(host, 'Production status', 'todo');
  expect(total()).toBe('1 of 3 shots');

  // The Kanban has no column for drafts: "To shoot" holds them, so its filter finds them too.
  await showView(host, 'Kanban');
  expect(total()).toBe('2 of 3 shots');
  expect(texts('.kanban__cnt')).toEqual(['2', '0', '0', '0', '0']);
  expect(texts('.shots__footer-dot-item')).toEqual(['2 to shoot']);
  await filterBy(host, 'Status with client approvals', 'draft');
  expect(texts('.kanban__card-label')).toEqual(['1A']);
});

it('keeps the approved mark when one status changes; the bulk choice replaces it', async () => {
  const { doc, store } = board();
  const o = { userId: null };
  const scene = addScene(doc, { number: '1', title: 'Bar' }, o);
  const frame = addFrame(doc, scene.id, null, { label: '1A', status: 'shot', approved: true }, o);
  const reviews = new Map([[frame.id, { status: 'approved' } as never]]);
  resetReviews({ reviews });
  disposals.push(() => resetReviews());
  const host = await mount(<ShotList store={store} boardTitle="Test Board" readOnly={false} />);
  const saved = () => {
    const map = doc.getMap('elements').get(frame.id) as Y.Map<unknown>;
    return { status: map.get('status'), approved: !!map.get('approved') };
  };
  // The row offers the production statuses only, so it has nothing to say about the approval.
  const row = host.querySelector<HTMLButtonElement>('tbody td .ink-select[aria-label*="tatus"]');
  await act(async () => {
    if (row) chooseSelect(row, 'retake');
  });
  expect(saved()).toEqual({ status: 'retake', approved: true });
  // The bulk menu lists "Approved" among its choices, like the Kanban columns: one of them wins.
  await act(async () =>
    host.querySelector<HTMLInputElement>('td.shots__select-col input')?.click(),
  );
  const bulk = host.querySelector<HTMLButtonElement>('.ink-select[aria-label="Change status"]');
  await act(async () => {
    if (bulk) chooseSelect(bulk, 'ready');
  });
  expect(saved()).toEqual({ status: 'ready', approved: false });
  // The client's decision is another record: neither way touches it.
  expect(reviews.get(frame.id)).toEqual({ status: 'approved' });
});

it('exports CSV using active filters, sort order, and the Setup column when setups exist', async () => {
  const { doc, store } = board();
  const o = { userId: null };
  const s1 = addScene(doc, { number: '1', title: 'Track' }, o);
  const f1 = addFrame(doc, s1.id, null, { label: '1B', location: 'Track 21', cast: ['Mara'] }, o);
  const f2 = addFrame(doc, s1.id, null, { label: '1A', location: 'Track 21', cast: ['Mara'] }, o);
  addFrame(doc, s1.id, null, { label: '1C', location: 'Studio', cast: ['Luca'] }, o);
  createElement(
    doc,
    'plan',
    { x: 0, y: 0 },
    {
      title: 'Track plan',
      variant: 'Master',
      icons: [
        { id: 'camAAAAAAAAAA', kind: 'camera', color: '#9DB8F2', x: 10, y: 10, frameId: f1.id },
        { id: 'camBBBBBBBBBB', kind: 'camera', color: '#9DB8F2', x: 20, y: 10, frameId: f2.id },
      ],
    },
    o,
  );

  let exported = '';
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  const origClick = HTMLAnchorElement.prototype.click;
  URL.createObjectURL = vi.fn((blob: Blob) => {
    void blob.text().then((text) => {
      exported = text;
    });
    return 'blob:csv';
  });
  URL.revokeObjectURL = vi.fn();
  HTMLAnchorElement.prototype.click = vi.fn();
  disposals.push(() => {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
    HTMLAnchorElement.prototype.click = origClick;
  });

  const host = await mount(<ShotList store={store} boardTitle="Test Board" readOnly={false} />);
  // Filter to Location "Track 21" and sort by Shot number (1A before 1B).
  await filterBy(host, 'Location', 'Track 21');
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  const viewBtn = host.querySelector<HTMLButtonElement>('.filter-bar__menu-button');
  expect(viewBtn).not.toBeNull();
  await act(async () => viewBtn?.click());
  const sortLabel = [...host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((el) =>
    el.textContent?.includes('Shot number'),
  );
  expect(sortLabel).toBeDefined();
  await act(async () => sortLabel?.click());

  const exportBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
    b.textContent?.includes('Export'),
  );
  expect(exportBtn).toBeDefined();
  await act(async () => exportBtn?.click());
  const csvItem = [...host.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
    el.textContent?.includes('CSV'),
  );
  expect(csvItem).toBeDefined();
  await act(async () => csvItem?.click());
  await act(async () => Promise.resolve());

  const lines = exported.replace(/^\uFEFF/, '').split('\r\n');
  expect(lines).toHaveLength(3);
  expect(lines[0]).toContain('"Scene","Number","Setup",');
  expect(lines[1]).toContain(',"1A","1 · Master",');
  expect(lines[2]).toContain(',"1B","1 · Master",');
  expect(exported).not.toContain('"1C"');
});

it('exposes a keyboard-accessible button in each table row to open and close frame details', async () => {
  const { doc, store } = board();
  const scene = addScene(doc, { number: '1', title: 'Bar' }, { userId: null });
  addFrame(doc, scene.id, null, { label: '1A', action: 'Wide shot' }, { userId: null });

  const host = await mount(<ShotList store={store} boardTitle="Test Board" readOnly={false} />);
  const openBtn = host.querySelector<HTMLButtonElement>('.shots__label-btn');
  expect(openBtn).not.toBeNull();
  expect(openBtn?.textContent).toBe('1A');
  expect(openBtn?.getAttribute('title')).toContain('1A');
  expect(openBtn?.getAttribute('aria-expanded')).toBe('false');

  await act(async () => openBtn?.click());
  expect(openBtn?.getAttribute('aria-expanded')).toBe('true');

  await act(async () => openBtn?.click());
  expect(openBtn?.getAttribute('aria-expanded')).toBe('false');
});

/** Two scenes of two shots each, in the table, with the keys a person presses there. */
async function keyboardList() {
  const { doc, store } = board();
  for (const number of ['1', '2']) {
    const scene = addScene(doc, { number, title: `Scene ${number}` }, { userId: null });
    for (const letter of ['A', 'B'])
      addFrame(doc, scene.id, null, { label: `${number}${letter}` }, { userId: null });
  }
  const host = await mount(<ShotList store={store} boardTitle="Test Board" readOnly={false} />);
  const row = (label: string) =>
    [...host.querySelectorAll<HTMLButtonElement>('.shots__label-btn')].find(
      (b) => b.textContent === label,
    ) as HTMLButtonElement;
  const press = async (key: string, init: KeyboardEventInit = {}) => {
    const target = document.activeElement ?? document.body;
    const options = { key, bubbles: true, cancelable: true, ...init };
    const down = new KeyboardEvent('keydown', options);
    await act(async () => target.dispatchEvent(down));
    const up = new KeyboardEvent('keyup', options);
    await act(async () => target.dispatchEvent(up));
    return { down: down.defaultPrevented, up: up.defaultPrevented };
  };
  const open = () => host.querySelector('.film-panel .film-panel__label')?.textContent ?? null;
  return { host, row, press, open };
}

it('walks the shots with Up and Down across scenes, skipping collapsed ones', async () => {
  const { host, row, press, open } = await keyboardList();
  const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
  row('1B').focus();
  expect((await press('ArrowDown')).down).toBe(true);
  expect(document.activeElement).toBe(row('2A'));
  expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
  await press('ArrowUp');
  expect(document.activeElement).toBe(row('1B'));
  // Walking alone opens nothing, and past the first shot the key is the page's.
  expect(open()).toBeNull();
  await press('ArrowUp');
  expect((await press('ArrowUp')).down).toBe(false);
  expect(document.activeElement).toBe(row('1A'));

  const toggles = host.querySelectorAll<HTMLButtonElement>('.shots__group-toggle');
  await act(async () => toggles[0]?.click());
  row('2A').focus();
  await press('ArrowUp');
  expect(document.activeElement).toBe(row('2A'));
});

it('opens and closes the shot panel once per Space, and the open panel follows the arrows', async () => {
  const { host, row, press, open } = await keyboardList();
  row('1A').focus();
  // Both keys prevented: no scroll, and no click of the button when Space is released.
  expect(await press(' ')).toEqual({ down: true, up: true });
  expect(open()).toBe('1A');
  await press(' ', { repeat: true });
  expect(open()).toBe('1A');
  await press('ArrowDown');
  expect(open()).toBe('1B');
  expect(document.activeElement).toBe(row('1B'));
  await press(' ');
  expect(open()).toBeNull();
  expect(document.activeElement).toBe(row('1B'));
  // Enter stays the button's own click.
  expect((await press('Enter')).down).toBe(false);

  // A click on the row, outside its controls, is where the arrows go on from.
  await act(async () => host.querySelector<HTMLElement>('td.shots__pic-col')?.click());
  expect(open()).toBe('1A');
  await press('ArrowDown');
  expect(open()).toBe('1B');
});

it('leaves arrows and Space to fields, checkboxes, other buttons, the panel and dialogs', async () => {
  const { host, row, press, open } = await keyboardList();
  await act(async () => row('1A').click());
  for (const selector of [
    'input.shots__cell',
    'textarea.shots__cell',
    'td input[type="checkbox"]',
    'td .guest-toggle',
    '.shots__group-toggle',
    '.film-panel textarea',
    '.film-panel__head .ink-iconbtn',
  ]) {
    const control = host.querySelector<HTMLElement>(selector);
    control?.focus();
    expect(document.activeElement, selector).toBe(control);
    for (const key of ['ArrowDown', 'ArrowUp', ' '])
      expect(await press(key), `${selector} ${key}`).toEqual({ down: false, up: false });
    expect(document.activeElement, selector).toBe(control);
    expect(open(), selector).toBe('1A');
  }

  row('1A').focus();
  for (const init of [
    { metaKey: true },
    { ctrlKey: true },
    { altKey: true },
    { isComposing: true },
  ]) {
    await press('ArrowDown', init);
    await press(' ', init);
    expect(document.activeElement).toBe(row('1A'));
    expect(open()).toBe('1A');
  }

  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.tabIndex = -1;
  document.body.append(dialog);
  dialog.focus();
  await act(async () => {
    for (const key of ['ArrowDown', ' '])
      row('1A').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
  await press('Escape');
  dialog.remove();
  expect(open()).toBe('1A');
});

it('closes the shot panel with Escape and gives the focus back to its row', async () => {
  const { host, row, press, open } = await keyboardList();
  await act(async () => row('1B').click());
  const close = host.querySelector<HTMLElement>('.film-panel__head .ink-iconbtn');
  const field = host.querySelector<HTMLElement>('.film-panel textarea');
  // A field being typed in keeps the panel open.
  field?.focus();
  await press('Escape');
  expect(open()).toBe('1B');
  close?.focus();
  await press('Escape');
  expect(open()).toBeNull();
  expect(document.activeElement).toBe(row('1B'));

  // With rows selected, the selection goes first.
  await press(' ');
  await act(async () => host.querySelector<HTMLElement>('td input[type="checkbox"]')?.click());
  await press('Escape');
  expect(host.querySelector('.shots__bulk-toolbar')).toBeNull();
  // The click on the checkbox opened its own row.
  expect(open()).toBe('1A');
  await press('Escape');
  expect(open()).toBeNull();
});

it('clears the selection before the panel when Escape is pressed with the focus on the page', async () => {
  const { host, row, press, open } = await keyboardList();
  await act(async () => host.querySelector<HTMLElement>('td input[type="checkbox"]')?.click());
  expect(open()).toBe('1A');
  (document.activeElement as HTMLElement | null)?.blur();
  expect(document.activeElement).toBe(document.body);
  await press('Escape');
  expect(host.querySelector('.shots__bulk-toolbar')).toBeNull();
  expect(open()).toBe('1A');
  await press('Escape');
  expect(open()).toBeNull();
  expect(document.activeElement).toBe(row('1A'));
});

it('leaves Escape to an open dialog or popover when the focus is on the page', async () => {
  const { row, press, open } = await keyboardList();
  await act(async () => row('1A').click());
  const dialog = document.createElement('dialog');
  dialog.open = true;
  document.body.append(dialog);
  await press('Escape');
  expect(open()).toBe('1A');
  dialog.remove();

  // happy-dom has no top layer: the open popover is the answer to the selector.
  const query = document.querySelector.bind(document);
  const spy = vi
    .spyOn(document, 'querySelector')
    .mockImplementation((selector: string) =>
      selector.includes(':popover-open') ? document.body : query(selector),
    );
  await press('Escape');
  expect(open()).toBe('1A');
  spy.mockRestore();
  await press('Escape');
  expect(open()).toBeNull();
});

it('keeps the focus where it was when a row click selects text or lands on a control', async () => {
  const { host, row } = await keyboardList();
  const picture = host.querySelector<HTMLElement>('td.shots__pic-col');
  const selection = vi
    .spyOn(window, 'getSelection')
    .mockReturnValue({ toString: () => 'text' } as Selection);
  await act(async () => picture?.click());
  expect(document.activeElement).toBe(document.body);
  selection.mockRestore();
  await act(async () => host.querySelector<HTMLElement>('td .guest-toggle')?.click());
  expect(document.activeElement).toBe(document.body);
  await act(async () => picture?.click());
  expect(document.activeElement).toBe(row('1A'));
});
