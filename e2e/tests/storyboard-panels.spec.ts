// SPDX-License-Identifier: AGPL-3.0-only
// The storyboard keeps its bar and its panels on screen while the scenes scroll, and a comment
// leads to its shot.
import { addFrame, addScene } from '@inkadra/canvas-core';
import { createBoardDoc } from '@inkadra/doc-schema';
import { expect, type Page, test } from '@playwright/test';
import { addStoryboard } from '../helpers/views.ts';
import { pushBoardDoc, signIn } from './perf/seed.ts';

// The rows of the comments panel ease into place: with reduced motion nothing would move.
test.use({ reducedMotion: 'no-preference' });

const admin = { name: 'Giulia', email: 'giulia@example.com', password: 'correct-horse-battery' };

/** A storyboard with three scenes of six shots. */
async function seed(page: Page, base: string) {
  const cookie = await signIn(base, admin);
  await page.context().addCookies(
    cookie.split('; ').map((part) => {
      const at = part.indexOf('=');
      return { name: part.slice(0, at), value: part.slice(at + 1), url: base };
    }),
  );
  const created = await page.request.post('/api/v1/projects', {
    headers: { origin: base },
    data: { name: `Storyboard panels ${Date.now()}` },
  });
  const project = (await created.json()) as { id: string; rootBoardId: string };
  const board = await addStoryboard(page.request, base, project);
  const doc = createBoardDoc(board.id);
  const opts = { userId: null } as const;
  const frames: string[] = [];
  for (let s = 0; s < 3; s++) {
    const scene = addScene(doc, {}, opts);
    for (let i = 0; i < 6; i++) frames.push(addFrame(doc, scene.id, null, {}, opts).id);
  }
  await pushBoardDoc(base, cookie, board.id, doc);
  return { boardId: board.id, url: `/p/${project.id}/b/${board.id}`, frames };
}

const tile = (page: Page, id: string) => page.locator(`.story__tile-pic[data-story-frame="${id}"]`);

for (const [name, viewport] of [
  ['a desktop', { width: 1440, height: 900 }],
  ['a phone', { width: 390, height: 844 }],
] as const)
  test(`the last shot opens its panel in view on ${name}`, async ({ page, baseURL }) => {
    await page.setViewportSize(viewport);
    const { url, frames } = await seed(page, baseURL as string);
    await page.goto(url);
    const last = tile(page, frames.at(-1) as string);
    await last.scrollIntoViewIfNeeded();
    await last.click();
    await expect(page.locator('.film-panel')).toBeVisible();
    const close = page.locator('.film-panel').getByRole('button', { name: 'Chiudi' }).first();
    await expect(close).toBeInViewport();
    // The scenes scroll in their own pane: the page around them stays where it was.
    expect(await page.locator('.ink-main').evaluate((el) => el.scrollTop)).toBe(0);
  });

for (const view of ['storyboard', 'shotlist'])
  test(`a comment opens its shot from the ${view} view`, async ({ page, baseURL }) => {
    const { boardId, url, frames } = await seed(page, baseURL as string);
    const target = frames.at(-1) as string;
    for (const elementId of [target, frames[0]]) {
      const res = await page.request.post(`/api/v1/boards/${boardId}/comments`, {
        headers: { origin: baseURL as string },
        data: { elementId, body: `Nota su ${elementId}`, visibility: 'team' },
      });
      expect(res.ok()).toBe(true);
    }
    await page.goto(`${url}?view=${view}`);
    await page.getByRole('button', { name: /^Commenti:/ }).click();
    const panel = page.getByRole('complementary', { name: 'Commenti' });
    await panel
      .locator('.comment-thread', { hasText: `Nota su ${target}` })
      .getByRole('button', { name: /^Vai alla card/ })
      .click();
    await expect(tile(page, target)).toBeInViewport();
    await expect(panel).toContainText(`Nota su ${target}`);
    await expect(panel).not.toContainText(`Nota su ${frames[0]}`);
  });
