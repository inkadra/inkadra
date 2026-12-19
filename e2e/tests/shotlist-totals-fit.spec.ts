// SPDX-License-Identifier: AGPL-3.0-only
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { addFrame, addScene } from '@inkadra/canvas-core';
import { FRAME_STATUSES, initBoardDoc } from '@inkadra/doc-schema';
import { expect, type Page, test } from '@playwright/test';
import * as Y from 'yjs';
import { addStoryboard } from '../helpers/views.ts';
import { pushBoardDoc } from './perf/seed.ts';

// With every status in use, the totals under the shot list stay readable in every language, in
// the table and in the Kanban. Runs after first-run.spec.ts. FIT_SHOTS=<dir> saves screenshots.
const shotsDir = process.env.FIT_SHOTS;

async function setLocale(page: Page, origin: string, locale: string) {
  const res = await page.request.patch('/api/v1/me', { headers: { origin }, data: { locale } });
  expect(res.ok()).toBe(true);
}

/** The totals that are cut, covered or broken over two lines. */
const unreadable = (page: Page) =>
  page.locator('.shots__footer').evaluate((footer) => {
    const box = footer.getBoundingClientRect();
    const right = Math.min(box.right, window.innerWidth);
    const bottom = Math.min(box.bottom, window.innerHeight);
    const totals = footer.querySelectorAll(
      'b, .shots__footer-dots > span:first-child, .shots__footer-dot-item',
    );
    return [...totals].flatMap((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const r = range.getBoundingClientRect();
      const inside =
        r.left >= box.left - 0.5 &&
        r.right <= right + 0.5 &&
        r.top >= box.top - 0.5 &&
        r.bottom <= bottom + 0.5;
      const shown = footer.contains(
        document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2),
      );
      return inside && shown && r.height < 24 ? [] : [el.textContent];
    });
  });

test('the totals of every status fit under the shot list', async ({ page, baseURL }) => {
  test.setTimeout(120_000);
  const origin = baseURL as string;
  const signIn = await page.request.post('/api/auth/sign-in/email', {
    headers: { origin },
    data: { email: 'giulia@example.com', password: 'correct-horse-battery' },
  });
  expect(signIn.ok()).toBe(true);
  const made = await page.request.post('/api/v1/projects', {
    headers: { origin },
    data: { name: 'Totali' },
  });
  const project = await made.json();
  const board = await addStoryboard(page.request, origin, project);
  const doc = new Y.Doc();
  initBoardDoc(doc, board.id);
  const o = { userId: null };
  const scene = addScene(doc, { number: '2', title: 'Bar' }, o);
  for (const status of FRAME_STATUSES)
    for (let n = 0; n < 10; n++) addFrame(doc, scene.id, null, { action: 'Bar', status }, o);
  for (let n = 0; n < 10; n++) addFrame(doc, scene.id, null, { action: 'Bar', approved: true }, o);
  const cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  await pushBoardDoc(origin, cookie, board.id, doc);

  try {
    for (const locale of ['it', 'en', 'es', 'de', 'fr', 'pt']) {
      await setLocale(page, origin, locale);
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`/p/${project.id}/b/${board.id}?view=shotlist`);
      // Drafts are to shoot in the Kanban, so it has one total less.
      for (const [view, totals] of [
        ['table', 6],
        ['kanban', 5],
      ] as const) {
        await page
          .locator('.shots [role="tab"]')
          .nth(view === 'table' ? 0 : 1)
          .click();
        // "60 of 60 shots": the longest form of the count.
        await page.locator('input.shots__filter').fill('bar');
        for (const width of [390, 768, 910, 1280]) {
          await page.setViewportSize({ width, height: 800 });
          await expect(page.locator('.shots__footer-dot-item')).toHaveCount(totals);
          await expect
            .soft(
              async () => expect(await unreadable(page)).toEqual([]),
              `${locale} ${view} ${width}`,
            )
            .toPass({ timeout: 2000 });
          if (!shotsDir || !['it', 'de'].includes(locale)) continue;
          mkdirSync(shotsDir, { recursive: true });
          for (const colorScheme of ['light', 'dark'] as const) {
            await page.emulateMedia({ colorScheme });
            await page.mouse.move(1, 1);
            const name = `totals-${view}-${locale}-${colorScheme}-${width}.png`;
            await page.screenshot({ path: join(shotsDir, name), animations: 'disabled' });
          }
        }
      }
    }
    // The bar of the selected shots stays above totals that take more than one line.
    await setLocale(page, origin, 'de');
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/p/${project.id}/b/${board.id}?view=shotlist`);
    await page.locator('th.shots__select-col input').check();
    for (const width of [768, 910, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const bar = await page.locator('.shots__bulk-toolbar').boundingBox();
      const footer = await page.locator('.shots__footer').boundingBox();
      if (!bar || !footer) throw new Error(`${width}: no box`);
      expect.soft(bar.y + bar.height, `selection bar at ${width}`).toBeLessThanOrEqual(footer.y);
    }
  } finally {
    await setLocale(page, origin, 'it');
  }
});
