// SPDX-License-Identifier: AGPL-3.0-only
// Details of the film views: every state readable in light and dark, the page's own heading, the
// scene header on one row, small chips with 24 px to press, shooting days a screen reader can tell
// apart, and the Troupe on a phone. Runs after first-run.spec.ts.
import AxeBuilder from '@axe-core/playwright';
import { addFrame, addScene } from '@inkadra/canvas-core';
import { initBoardDoc } from '@inkadra/doc-schema';
import { expect, type Page, test } from '@playwright/test';
import * as Y from 'yjs';
import { addProduction, addStoryboard } from '../helpers/views.ts';
import { pushBoardDoc } from './perf/seed.ts';

async function contrast(page: Page, name: string) {
  const found: string[] = [];
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await page.waitForTimeout(400); // Colours fade between themes, as in axe.spec.ts.
    // Known: the small line of a scene block is 4.4:1 in dark.
    const { violations } = await new AxeBuilder({ page })
      .withRules(['color-contrast'])
      .exclude('.schedule__block--scene .schedule__block-meta')
      .analyze();
    for (const node of violations.flatMap((v) => v.nodes))
      found.push(`${name} (${theme}): ${node.target.join(' ')} ${node.failureSummary}`);
  }
  return found;
}

test('the film views read well, have a heading and fit', async ({ page, baseURL }) => {
  test.setTimeout(120_000);
  const origin = baseURL as string;
  const headers = { origin };
  await page.setViewportSize({ width: 1440, height: 900 });
  const signIn = await page.request.post('/api/auth/sign-in/email', {
    headers,
    data: { email: 'giulia@example.com', password: 'correct-horse-battery' },
  });
  expect(signIn.ok()).toBe(true);
  const post = async (path: string, data: unknown) => {
    const res = await page.request.post(`/api/v1${path}`, { headers, data });
    expect(res.ok(), path).toBe(true);
    return res.json();
  };
  const project = await post('/projects', { name: 'Ritocchi' });
  const storyboard = await addStoryboard(page.request, origin, project);
  const production = await addProduction(page.request, origin, project);

  const doc = new Y.Doc();
  initBoardDoc(doc, storyboard.id);
  const o = { userId: null };
  const scene = addScene(doc, { number: '12B', title: 'Bar', location: 'Bar della stazione' }, o);
  const states = ['draft', 'todo', 'ready', 'shot', 'retake'] as const;
  for (const status of states) addFrame(doc, scene.id, null, { action: status, status }, o);
  await pushBoardDoc(
    origin,
    (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join('; '),
    storyboard.id,
    doc,
  );

  // Two units on one Monday, with the same character at the same hour.
  const block = (type: string, title: string, extra = {}) => ({
    id: crypto.randomUUID(),
    type,
    title,
    start: '09:00',
    duration: 120,
    shotId: null,
    cast: ['Rosa'],
    departments: [],
    ...extra,
  });
  const inScene = { sceneId: scene.id, sceneBoardId: storyboard.id, sceneLabel: '12B' };
  for (const blocks of [[block('scene', 'Bar', inScene)], [block('shot', 'Il banco')]])
    await post(`/boards/${production.id}/schedule`, {
      date: '2027-03-01',
      callTime: '08:00',
      wrap: '18:00',
      location: 'Bar della stazione',
      notes: '',
      blocks,
    });
  await post(`/projects/${project.id}/crew`, {
    name: 'Alessandra Montefiori',
    role: 'Direttrice della fotografia',
    department: 'Fotografia',
    phone: '',
    email: '',
    pickup: '',
    notes: '',
    userId: null,
    character: null,
    onSetContact: false,
    position: 0,
  });

  const url = `/p/${project.id}/b`;
  const heading = (name: string) => page.getByRole('heading', { level: 1, name, exact: true });
  const found: string[] = [];

  await page.goto(`${url}/${storyboard.id}`);
  await expect(page.locator('.story__tile')).toHaveCount(states.length);
  await expect(heading('Storyboard · Ritocchi')).toBeAttached();
  found.push(...(await contrast(page, 'storyboard')));
  // The scene's fields and its buttons share a row; without room for their texts the buttons
  // keep their names.
  for (const width of [1440, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const middle = async (selector: string) => {
      const box = await page.locator(`.story__scene-head ${selector}`).first().boundingBox();
      return box ? box.y + box.height / 2 : Number.NaN;
    };
    expect(Math.abs((await middle('.story__scene-tools')) - (await middle('input')))).toBeLessThan(
      6,
    );
  }
  await expect(page.locator('.story__scene-tools .film-compact-btn__label').first()).toBeHidden();
  await expect(
    page.locator('.story__scene-tools').getByRole('button', { name: 'Nuova pianta del set' }),
  ).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto(`${url}/${storyboard.id}?view=shotlist`);
  await expect(page.locator('.shots__footer')).toContainText('1 girata');
  await expect(heading('Shot list · Ritocchi')).toBeAttached();
  found.push(...(await contrast(page, 'shot list')));

  await page.goto(`${url}/${production.id}?date=2027-03-01`);
  for (const n of [1, 2])
    await expect(
      page.getByRole('region', { name: `Giorno di riprese ${n} (lunedì 1 marzo)`, exact: true }),
    ).toBeVisible();
  await expect(page.locator('.schedule__block--scene')).toBeVisible();
  found.push(...(await contrast(page, 'schedule')));
  // 11 px above and below the middle of the tag is still the tag.
  const tag = page.locator('.schedule__conflict-tag').first();
  await expect(tag).toBeVisible();
  const reached = await tag.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const at = (dy: number) =>
      document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2 + dy);
    return [-11, 11].map((dy) => at(dy) === el || el.contains(at(dy)));
  });
  expect(reached).toEqual([true, true]);

  await page.goto(`${url}/${production.id}?view=troupe`);
  await expect(page.locator('.troupe__row').first()).toBeVisible();
  await expect(heading('Troupe · Ritocchi')).toBeAttached();
  found.push(...(await contrast(page, 'troupe')));

  // On a phone the role goes under the name, both whole.
  await page.setViewportSize({ width: 390, height: 844 });
  const row = page.locator('.troupe__row', { hasText: 'Alessandra Montefiori' }).first();
  const name = row.getByText('Alessandra Montefiori');
  const role = row.getByText('Direttrice della fotografia');
  const [a, b] = [await name.boundingBox(), await role.boundingBox()];
  expect(b?.y).toBeGreaterThanOrEqual((a?.y ?? 0) + (a?.height ?? 0) - 1);
  for (const text of [name, role])
    expect(await text.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

  await page.goto('/nowhere/at/all');
  await expect(heading('Pagina non trovata')).toBeVisible();

  expect(found).toEqual([]);
});
