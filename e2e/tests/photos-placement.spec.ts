// SPDX-License-Identifier: AGPL-3.0-only
// Pictures added together, wide and tall, each get their own place on the board.
import { expect, test } from '@playwright/test';
import { png, signIn } from './perf/seed.ts';

const admin = { name: 'Giulia', email: 'giulia@example.com', password: 'correct-horse-battery' };

test('pictures of different shapes added together do not overlap', async ({ page, baseURL }) => {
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
    data: { name: `Photos ${Date.now()}` },
  });
  const project = (await created.json()) as { id: string };
  await page.goto(`/p/${project.id}`);
  await expect(page.getByRole('status').getByText('Sincronizzato')).toBeVisible();
  // Until every card is there the server's reading of the files waits: the cards show as 4:3.
  let release = () => {};
  const read = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/api\/v1\/assets\/(lookup|[^/]+)$/, async (route) => {
    await read;
    await route.continue();
  });
  // Wide and tall in turn: 4:3 is too tall for the first and too short for the second.
  const sizes = Array.from({ length: 12 }, (_, i) =>
    i % 2 ? { w: 40, h: 100 } : { w: 100, h: 40 },
  );
  await page.locator('input[type="file"][multiple]').setInputFiles(
    sizes.map(({ w, h }, i) => ({
      name: `photo-${i}.png`,
      mimeType: 'image/png',
      buffer: png(i + 1, w, h),
    })),
  );
  const cards = page.locator('.card--free[data-type="image"]');
  await expect(cards).toHaveCount(sizes.length, { timeout: 30_000 });
  const places = () =>
    cards.evaluateAll((els) =>
      els.map((el) => {
        const box = el.getBoundingClientRect();
        return [box.left, box.top];
      }),
    );
  const before = await places();
  release();
  // Each card has the shape of its picture once the server has read it.
  const ratios = () =>
    cards.evaluateAll((els) =>
      els.map((el) => {
        const box = el.getBoundingClientRect();
        return Math.round((box.height / box.width) * 10) / 10;
      }),
    );
  await expect
    .poll(async () => (await ratios()).sort((a, b) => a - b), { timeout: 30_000 })
    .toEqual([...Array(6).fill(0.4), ...Array(6).fill(2.5)]);
  // Nothing moves by itself once it is on the board.
  expect(await places()).toEqual(before);
  const overlapping = await cards.evaluateAll((els) => {
    const boxes = els.map((el) => el.getBoundingClientRect());
    return boxes.filter((a, i) =>
      boxes.some(
        (b, j) =>
          i !== j && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom,
      ),
    ).length;
  });
  expect(overlapping).toBe(0);
});
