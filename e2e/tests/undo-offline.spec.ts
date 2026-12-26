// SPDX-License-Identifier: AGPL-3.0-only
// Work done while the network is away is never lost once it is back: a card two people moved at
// the same moment survives the undo of one of them, and so do the edits of a tab closed offline
// when another tab has the same board open.
import {
  type BrowserContext,
  expect,
  type Page,
  test,
  type WebSocketRoute,
} from '@playwright/test';
import { signIn } from './perf/seed.ts';

const account = { name: 'Giulia', email: 'giulia@example.com', password: 'correct-horse-battery' };

test.use({ viewport: { width: 1280, height: 800 } });

/** Signs a browser in, its boards' sockets under a switch: `cut` drops them until `mend`. */
async function join(context: BrowserContext, base: string) {
  const cookie = await signIn(base, account);
  await context.addCookies(
    cookie.split('; ').map((pair) => {
      const i = pair.indexOf('=');
      return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base };
    }),
  );
  const open = new Set<WebSocketRoute>();
  let away = false;
  await context.routeWebSocket(/\/collab/, async (ws) => {
    if (away) return ws.close();
    ws.connectToServer();
    open.add(ws);
  });
  return {
    cut: async () => {
      away = true;
      await Promise.all([...open].map((ws) => ws.close().catch(() => {})));
      open.clear();
    },
    mend: () => {
      away = false;
    },
  };
}

async function newProject(context: BrowserContext, base: string) {
  const response = await context.request.post(`${base}/api/v1/projects`, {
    headers: { origin: base },
    data: { name: `Undo offline ${Date.now()}` },
  });
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { id: string }).id;
}

const status = (page: Page) => page.locator('.sync');
const synced = async (page: Page) => {
  await expect(status(page)).toHaveAttribute('data-status', 'synced', { timeout: 30_000 });
  await expect(status(page)).toContainText('Sincronizzato');
};
const note = (page: Page, text: string) =>
  page.locator('.canvas [data-el]').filter({ hasText: text });

async function addNote(page: Page, text: string, y: number) {
  await page.getByTestId('canvas').dblclick({ position: { x: 320, y } });
  await expect(page.locator('[data-type="note"] [contenteditable="true"]')).toBeFocused();
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
}

/** Where the card is on the board, whatever part of it each window shows. */
const at = (page: Page, text: string) =>
  note(page, text).evaluate((el) => {
    const { left, top } = (el as HTMLElement).style;
    return `${left} ${top}`;
  });

async function drag(page: Page, text: string, dx: number, dy: number) {
  const box = await note(page, text).boundingBox();
  if (!box) throw new Error('No card to move');
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
}

test('a card two people moved at the same moment stays when one of them undoes', async ({
  browser,
  baseURL,
}) => {
  const base = baseURL as string;
  const people = await Promise.all(
    [1, 2].map(async () => {
      const context = await browser.newContext({ baseURL: base });
      return { context, network: await join(context, base), page: await context.newPage() };
    }),
  );
  const [first, second] = people as [(typeof people)[0], (typeof people)[0]];
  const project = await newProject(first.context, base);
  await first.page.goto(`/p/${project}`);
  await synced(first.page);
  await addNote(first.page, 'Moved by two', 250);
  await synced(first.page);
  await second.page.goto(`/p/${project}`);
  await synced(second.page);
  await expect(note(second.page, 'Moved by two')).toBeVisible();
  const start = await at(first.page, 'Moved by two');

  for (const { network } of people) await network.cut();
  for (const { page } of people)
    await expect(status(page)).toHaveAttribute('data-status', 'offline');
  await drag(first.page, 'Moved by two', 200, 60);
  await drag(second.page, 'Moved by two', -120, 180);
  const moved = await Promise.all(people.map(({ page }) => at(page, 'Moved by two')));
  expect(moved[0]).not.toBe(moved[1]);
  for (const { network } of people) network.mend();
  for (const { page } of people) await synced(page);
  await expect
    .poll(
      async () =>
        new Set(await Promise.all(people.map(({ page }) => at(page, 'Moved by two')))).size,
    )
    .toBe(1);

  // Whose move stayed is up to Yjs: undoing that one is what took the card away.
  const final = await at(first.page, 'Moved by two');
  const winner = final === moved[0] ? first : second;
  await winner.page.keyboard.press('ControlOrMeta+z');
  for (const { page } of people) {
    await expect(note(page, 'Moved by two')).toBeVisible();
    await expect.poll(() => at(page, 'Moved by two')).toBe(start);
  }
  await synced(winner.page);
  await first.page.reload();
  await expect(note(first.page, 'Moved by two')).toBeVisible();
  for (const { context } of people) await context.close();
});

test('the offline edits of a closed tab are sent by the tab still open', async ({
  browser,
  baseURL,
}) => {
  const base = baseURL as string;
  const context = await browser.newContext({ baseURL: base });
  const network = await join(context, base);
  const project = await newProject(context, base);
  const [closed, open] = [await context.newPage(), await context.newPage()];
  for (const page of [closed, open]) {
    await page.goto(`/p/${project}`);
    await synced(page);
  }
  await network.cut();
  for (const page of [closed, open])
    await expect(status(page)).toHaveAttribute('data-status', 'offline');
  await closed.bringToFront();
  await addNote(closed, 'From the closed tab', 200);
  await expect(note(closed, 'From the closed tab')).toBeVisible();
  await open.bringToFront();
  await addNote(open, 'From the open tab', 450);
  await closed.close();

  network.mend();
  await synced(open);
  await expect(note(open, 'From the closed tab')).toBeVisible();
  await synced(open);
  await context.close();

  // The server has both: another device, with no copy of the board, shows them.
  const elsewhere = await browser.newContext({ baseURL: base });
  await join(elsewhere, base);
  const page = await elsewhere.newPage();
  await page.goto(`/p/${project}`);
  await synced(page);
  await expect(note(page, 'From the open tab')).toBeVisible();
  await expect(note(page, 'From the closed tab')).toBeVisible();
  await elsewhere.close();
});
