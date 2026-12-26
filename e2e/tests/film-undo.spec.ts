// SPDX-License-Identifier: AGPL-3.0-only
// A delete in the storyboard and in the shot list is taken back from its notice.
import { expect, test } from '@playwright/test';
import { addSceneWithFrames } from '../helpers/storyboard.ts';
import { addStoryboard } from '../helpers/views.ts';
import { signIn } from './perf/seed.ts';

const admin = { name: 'Giulia', email: 'giulia@example.com', password: 'correct-horse-battery' };

test('a deleted scene and deleted shots come back with Undo', async ({ page, baseURL }) => {
  const base = baseURL as string;
  const cookie = await signIn(base, admin);
  await page.context().addCookies(
    cookie.split('; ').map((part) => {
      const at = part.indexOf('=');
      return { name: part.slice(0, at), value: part.slice(at + 1), url: base };
    }),
  );
  const created = await page.request.post('/api/v1/projects', {
    headers: { origin: base },
    data: { name: `Film undo ${Date.now()}` },
  });
  const project = (await created.json()) as { id: string; rootBoardId: string };
  const board = await addStoryboard(page.request, base, project);
  await page.goto(`/p/${project.id}/b/${board.id}?view=storyboard`);
  await expect(page.getByRole('status').getByText('Sincronizzato')).toBeVisible();
  await addSceneWithFrames(page);
  const scene = page.getByRole('region', { name: 'Scena 1', exact: true });
  const undo = page.locator('.ink-toast').getByRole('button', { name: 'Annulla', exact: true });

  await scene.getByRole('button', { name: 'Elimina la scena', exact: true }).click();
  await expect(scene).toHaveCount(0);
  await undo.click();
  await expect(scene.locator('.story__tile')).toHaveCount(3);
  await expect(page.locator('.ink-toast')).toHaveCount(0);

  await page.getByRole('tab', { name: 'Shot list', exact: true }).click();
  const rows = page.locator('td.shots__select-col input[type="checkbox"]');
  await expect(rows).toHaveCount(3);
  await rows.nth(0).check();
  await rows.nth(1).check();
  await page.locator('.shots__bulk-btn--danger').click();
  await expect(rows).toHaveCount(1);
  await undo.click();
  await expect(rows).toHaveCount(3);
});
