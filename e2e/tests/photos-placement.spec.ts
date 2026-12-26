// SPDX-License-Identifier: AGPL-3.0-only
// Pictures added together, wide and tall, each get their own place on the board.
import { type Browser, expect, type Page, test } from '@playwright/test';
import { setViews } from '../helpers/views.ts';
import { png, signIn } from './perf/seed.ts';
import { signUpViaInvite } from './support/accounts.ts';

const admin = { name: 'Giulia', email: 'giulia@example.com', password: 'correct-horse-battery' };

async function useCookie(page: Page, base: string, cookie: string) {
  await page.context().addCookies(
    cookie.split('; ').map((part) => {
      const at = part.indexOf('=');
      return { name: part.slice(0, at), value: part.slice(at + 1), url: base };
    }),
  );
}

/** Signs in and makes a project of its own. */
async function newProject(page: Page, base: string) {
  const cookie = await signIn(base, admin);
  await useCookie(page, base, cookie);
  const created = await page.request.post('/api/v1/projects', {
    headers: { origin: base },
    data: { name: `Photos ${Date.now()}` },
  });
  return {
    cookie,
    project: (await created.json()) as { id: string; name: string; rootBoardId: string },
  };
}

const synced = (page: Page) =>
  expect(page.getByRole('status').getByText('Sincronizzato')).toBeVisible();
const photos = (page: Page) => page.locator('.card--free[data-type="image"]');
let seed = 0;
const addPhotos = (page: Page, sizes: Array<[number, number]>) =>
  page.locator('input[type="file"][multiple]').setInputFiles(
    sizes.map(([w, h]) => {
      seed += 1;
      return { name: `photo-${seed}.png`, mimeType: 'image/png', buffer: png(seed, w, h) };
    }),
  );

/** Holds the server's reading of the files until the returned call: the cards show as 4:3. */
async function holdReading(page: Page) {
  let release = () => {};
  const read = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/api\/v1\/assets\/(lookup|[^/]+)$/, async (route) => {
    await read;
    await route.continue();
  });
  return release;
}

const boxes = (page: Page) =>
  photos(page).evaluateAll((els) =>
    els.map((el) => {
      const { left, top, width, height } = el.getBoundingClientRect();
      return { left, top, width, height };
    }),
  );
type Box = Awaited<ReturnType<typeof boxes>>[number];
const overlaps = (a: Box, b: Box) =>
  a.left < b.left + b.width &&
  b.left < a.left + a.width &&
  a.top < b.top + b.height &&
  b.top < a.top + a.height;
const overlapping = (all: Box[]) =>
  all.filter((a, i) => all.some((b, j) => i !== j && overlaps(a, b))).length;
/** Waits until each card has the shape of its picture, height over width. */
const shaped = (page: Page, ratios: number[]) =>
  expect
    .poll(
      async () =>
        (await boxes(page))
          .map((b) => Math.round((b.height / b.width) * 10) / 10)
          .sort((a, b) => a - b),
      { timeout: 30_000 },
    )
    .toEqual([...ratios].sort((a, b) => a - b));

test('pictures of different shapes added together fill even columns', async ({ page, baseURL }) => {
  // Tall enough for all of them: the board draws only the cards near the screen.
  await page.setViewportSize({ width: 1440, height: 2200 });
  const { project } = await newProject(page, baseURL as string);
  await page.goto(`/p/${project.id}`);
  await synced(page);
  const release = await holdReading(page);
  // Wide and tall in turn: 4:3 is too tall for the first and too short for the second.
  await addPhotos(
    page,
    Array.from({ length: 12 }, (_, i) => (i % 2 ? [40, 100] : [100, 40])),
  );
  await expect(photos(page)).toHaveCount(12, { timeout: 30_000 });
  const places = async () => (await boxes(page)).map((b) => [b.left, b.top]);
  const before = await places();
  release();
  await shaped(page, [...Array(6).fill(0.4), ...Array(6).fill(2.5)]);
  // Nothing moves by itself once it is on the board.
  expect(await places()).toEqual(before);

  const all = await boxes(page);
  // All in view, though the pictures were added at the middle of the screen.
  for (const b of all) expect(b.left + b.width).toBeLessThanOrEqual(1440);
  const lefts = [...new Set(all.map((b) => Math.round(b.left)))].sort((a, b) => a - b);
  expect(lefts).toHaveLength(4);
  // 240 wide, 16 apart, at whatever zoom the board has.
  const unit = (all[0]?.width ?? 0) / 240;
  for (const [i, left] of lefts.entries())
    expect(Math.abs(left - (lefts[0] ?? 0) - i * 256 * unit)).toBeLessThan(2);
  for (const left of lefts) {
    const column = all.filter((b) => Math.round(b.left) === left).sort((a, b) => a.top - b.top);
    for (const [i, below] of column.slice(1).entries()) {
      const above = column[i] as Box;
      expect(Math.abs(below.top - above.top - above.height - 16 * unit)).toBeLessThan(2);
    }
  }
});

test('pictures added while the server still reads others stay clear of them', async ({
  page,
  baseURL,
}) => {
  const { project } = await newProject(page, baseURL as string);
  await page.goto(`/p/${project.id}`);
  await synced(page);
  const release = await holdReading(page);
  await addPhotos(page, [
    [40, 100],
    [40, 100],
  ]);
  await expect(photos(page)).toHaveCount(2, { timeout: 30_000 });
  await addPhotos(page, [
    [100, 40],
    [100, 40],
  ]);
  await expect(photos(page)).toHaveCount(4, { timeout: 30_000 });
  release();
  await shaped(page, [0.4, 0.4, 2.5, 2.5]);
  expect(overlapping(await boxes(page))).toBe(0);
});

test.describe('while the pictures are measured', () => {
  /** Opens the project's board with every local picture held until `release`. */
  async function open(page: Page, base: string, projectId: string) {
    await page.addInitScript(() => {
      const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
      const held: Array<() => void> = [];
      let open = false;
      Object.defineProperty(HTMLImageElement.prototype, 'src', {
        ...src,
        set(this: HTMLImageElement, url: string) {
          const load = () => src?.set?.call(this, url);
          if (open || !url.startsWith('blob:')) load();
          else held.push(load);
        },
      });
      Object.assign(window, {
        heldPictures: () => held.length,
        releasePictures: () => {
          open = true;
          for (const load of held.splice(0)) load();
        },
      });
    });
    let uploads = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url() === `${base}/api/v1/uploads`) uploads += 1;
    });
    await page.goto(`/p/${projectId}`);
    await synced(page);
    await addPhotos(page, [
      [100, 40],
      [40, 100],
    ]);
    await page.waitForFunction('heldPictures() > 0');
    return { uploads: () => uploads, release: () => page.evaluate('releasePictures()') };
  }
  async function newPage(browser: Browser, base: string, cookie: string) {
    const page = await (await browser.newContext({ baseURL: base, locale: 'it-IT' })).newPage();
    await useCookie(page, base, cookie);
    return page;
  }
  /** Two more pictures, added and shown: whatever the first ones did is done by then. */
  async function addMore(page: Page) {
    await addPhotos(page, [
      [100, 40],
      [40, 100],
    ]);
    await expect(photos(page)).toHaveCount(2, { timeout: 30_000 });
  }

  test('another view of the board loses none', async ({ page, baseURL }) => {
    const base = baseURL as string;
    const { project } = await newProject(page, base);
    await setViews(page.request, base, project.rootBoardId, ['moodboard']);
    const { release } = await open(page, base, project.id);
    await page.getByRole('tab', { name: 'Moodboard', exact: true }).click();
    await expect(page.getByTestId('canvas')).toHaveCount(0);
    await release();
    await page.getByRole('tab', { name: 'Lavagna', exact: true }).click();
    await expect(photos(page)).toHaveCount(2, { timeout: 30_000 });
  });

  test('leaving the board sends nothing', async ({ page, baseURL }) => {
    const { project } = await newProject(page, baseURL as string);
    const { release, uploads } = await open(page, baseURL as string, project.id);
    // Within the app, so the page and its waiting pictures live on.
    await page.getByRole('link', { name: 'Home', exact: true }).click();
    await expect(page.getByTestId('canvas')).toHaveCount(0);
    await release();
    await page.getByRole('link', { name: project.name, exact: true }).first().click();
    await synced(page);
    await addMore(page);
    expect(uploads()).toBe(2);
  });

  test('losing write access sends nothing', async ({ page, browser, baseURL }) => {
    const base = baseURL as string;
    const { project, cookie } = await newProject(page, base);
    const luca = {
      name: 'Luca Foto',
      email: `luca-photos-${Date.now()}@example.com`,
      password: 'another-horse-battery',
    };
    const other = await newPage(
      browser,
      base,
      await signUpViaInvite(base, cookie, project.id, 'editor', luca),
    );
    const { release, uploads } = await open(other, base, project.id);
    const me = (await (await other.request.get('/api/v1/me')).json()) as { id: string };
    const role = (value: string) =>
      page.request.put(`/api/v1/projects/${project.id}/members/${me.id}`, {
        headers: { origin: base },
        data: { role: value },
      });
    expect((await role('viewer')).ok()).toBe(true);
    await expect(other.getByText('Il tuo ruolo è cambiato: ora puoi solo guardare')).toBeVisible();
    await release();
    expect((await role('editor')).ok()).toBe(true);
    await expect(other.getByText('Il tuo ruolo è cambiato: ora puoi modificare')).toBeVisible();
    // The page reads the role again before it offers its tools.
    await expect(
      other.locator('.canvas .toolbar').getByRole('button', { name: 'Nota', exact: true }),
    ).toBeVisible();
    await addMore(other);
    expect(uploads()).toBe(2);
    await other.context().close();
  });
});
