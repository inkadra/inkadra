// SPDX-License-Identifier: AGPL-3.0-only
// What was opened without a network loads on its own when the network is back.
import { expect, type Page, test } from '@playwright/test';
import { signIn } from './perf/seed.ts';

const admin = { name: 'Giulia', email: 'giulia@example.com', password: 'correct-horse-battery' };

async function newProject(page: Page, base: string) {
  const cookie = await signIn(base, admin);
  await page.context().addCookies(
    cookie.split('; ').map((part) => {
      const at = part.indexOf('=');
      return { name: part.slice(0, at), value: part.slice(at + 1), url: base };
    }),
  );
  const created = await page.request.post('/api/v1/projects', {
    headers: { origin: base },
    data: { name: `Back online ${Date.now()}` },
  });
  return ((await created.json()) as { name: string }).name;
}

test('Home loads its sections', async ({ page, baseURL }) => {
  await newProject(page, baseURL as string);
  // The page itself is loaded before the network goes: only its data is missing.
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Giulia$/ })).toBeVisible();
  await page.getByRole('link', { name: 'Progetti', exact: true }).click();
  await expect(page).toHaveURL('/projects');
  await page.context().setOffline(true);
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  const errors = page.getByText('Ricarica la pagina per riprovare', { exact: false });
  await expect(errors.first()).toBeVisible();
  await page.context().setOffline(false);
  await expect(errors).toHaveCount(0);
});

test('a board shows Share', async ({ page, baseURL }) => {
  const name = await newProject(page, baseURL as string);
  await page.goto('/');
  const link = page.getByRole('link', { name, exact: true }).first();
  await link.click();
  await expect(page.getByTestId('canvas')).toBeVisible();
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await expect(page.getByTestId('canvas')).toHaveCount(0);
  await page.context().setOffline(true);
  await link.click();
  await expect(page.getByTestId('canvas')).toBeVisible();
  const share = page.getByRole('button', { name: 'Condividi', exact: true });
  await expect(share).toHaveCount(0);
  await page.context().setOffline(false);
  await expect(share).toBeVisible();
});

test('a board shows Share when the server comes back after the network', async ({
  page,
  baseURL,
}) => {
  const name = await newProject(page, baseURL as string);
  await page.goto('/');
  const link = page.getByRole('link', { name, exact: true }).first();
  await link.click();
  await expect(page.getByTestId('canvas')).toBeVisible();
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await expect(page.getByTestId('canvas')).toHaveCount(0);
  await page.context().setOffline(true);
  await link.click();
  await expect(page.getByTestId('canvas')).toBeVisible();
  const share = page.getByRole('button', { name: 'Condividi', exact: true });
  await expect(share).toHaveCount(0);
  // The browser is online, the server not yet: the read made then fails.
  let refused = 0;
  await page.route(/\/api\/v1\/boards\/[^/]+$/, async (route) => {
    refused += 1;
    if (refused > 1) return route.fallback();
    await route.fulfill({ status: 503, json: {} });
  });
  await page.context().setOffline(false);
  await expect(page.getByRole('status').getByText('Sincronizzato')).toBeVisible();
  await expect(share).toBeVisible();
  // Once is enough: no loop.
  expect(refused).toBe(2);
});
