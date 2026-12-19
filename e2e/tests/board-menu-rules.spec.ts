// SPDX-License-Identifier: AGPL-3.0-only
// What the card menu offers: one card, several, a board that can only be viewed, and with modules
// off. An entry that is offered does something. Runs after first-run.spec.ts.
import { randomUUID } from 'node:crypto';
import { addFrame, addScene, createElement, updateElement } from '@inkadra/canvas-core';
import { createBoardDoc } from '@inkadra/doc-schema';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { account as admin, api } from '../scripts/sample-project.ts';
import { png, pushBoardDoc, signIn, uploadFile, waitForAssets } from './perf/seed.ts';
import { signUpViaInvite } from './support/accounts.ts';

async function open(browser: Browser, base: string, cookie: string) {
  const context = await browser.newContext({
    baseURL: base,
    locale: 'it-IT',
    reducedMotion: 'reduce',
    viewport: { width: 1440, height: 900 },
  });
  await context.addCookies(
    cookie.split('; ').map((pair) => {
      const index = pair.indexOf('=');
      return { name: pair.slice(0, index), value: pair.slice(index + 1), url: base };
    }),
  );
  return context.newPage();
}

async function seed(base: string, withFrames: boolean) {
  const cookie = await signIn(base, admin);
  const project = await api<{ id: string; rootBoardId: string }>(base, cookie, '/projects', {
    name: withFrames ? 'Menu con inquadrature' : 'Menu senza inquadrature',
  });
  const asset = await uploadFile(base, cookie, project.id, {
    body: png(7),
    name: 'binario.png',
    type: 'image/png',
  });
  if (!asset) throw new Error('no upload');
  await waitForAssets(base, cookie, [asset]);
  const opts = { userId: null };
  const doc = createBoardDoc(project.rootBoardId);
  const image = createElement(doc, 'image', { x: 400, y: 200 }, { assetId: asset }, opts);
  const note = createElement(doc, 'note', { x: 400, y: 0 }, {}, opts);
  let locked = '';
  if (withFrames) {
    const scene = addScene(doc, { number: '1' }, opts);
    addFrame(doc, scene.id, null, {}, opts);
    locked = addFrame(doc, scene.id, null, {}, opts).id;
    updateElement(doc, locked, { locked: true });
  }
  await pushBoardDoc(base, cookie, project.rootBoardId, doc);
  return { cookie, url: `/p/${project.id}?view=canvas`, projectId: project.id, image, note };
}

const card = (page: Page, id: string) => page.locator(`.canvas [data-el="${id}"]`);
const intoFrame = 'Metti in un’inquadratura…';

test('a picture is offered a frame only where there is one to take it', async ({
  browser,
  baseURL,
}) => {
  const base = baseURL as string;
  const without = await seed(base, false);
  const page = await open(browser, base, without.cookie);
  await page.goto(without.url);
  await card(page, without.image.id).click({ button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Apri immagine', exact: true })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: intoFrame, exact: true })).toHaveCount(0);

  const withFrames = await seed(base, true);
  await page.goto(withFrames.url);
  await card(page, withFrames.image.id).click({ button: 'right' });
  await menu.getByRole('menuitem', { name: intoFrame, exact: true }).click();
  // The locked frame takes nothing, so it is not in the list.
  await expect(menu.getByRole('menuitem')).toHaveText(['1A']);
  await menu.getByRole('menuitem', { name: '1A', exact: true }).click();
  await expect(card(page, withFrames.image.id)).toHaveCount(0);
  await page.context().close();
});

test('the card menu follows the selection, the role and the modules', async ({
  browser,
  baseURL,
}) => {
  const base = baseURL as string;
  const { cookie, url, projectId, image, note } = await seed(base, true);
  const page = await open(browser, base, cookie);
  const menu = page.getByRole('menu');
  const item = (name: string) => menu.getByRole('menuitem', { name, exact: true });
  await page.goto(url);
  await expect(page.getByRole('status').getByText('Sincronizzato')).toBeVisible();
  // Several cards: what one card alone has is gone, what works on all of them stays.
  await card(page, image.id).click();
  await card(page, note.id).click({ modifiers: ['Shift'] });
  await card(page, note.id).click({ button: 'right' });
  await expect(menu.getByRole('menuitem', { name: /^Elimina/ })).toBeVisible();
  await expect(item('Apri immagine')).toHaveCount(0);
  await expect(item(intoFrame)).toHaveCount(0);
  await page.context().close();

  // Only viewing: opening and commenting, nothing that writes.
  const viewer = await signUpViaInvite(base, cookie, projectId, 'viewer', {
    name: 'Lia Lettrice',
    email: `menu-${randomUUID()}@example.com`,
    password: admin.password,
  });
  const reading = await open(browser, base, viewer);
  await reading.goto(url);
  await card(reading, image.id).click({ button: 'right' });
  await expect(reading.getByRole('menu').getByRole('menuitem')).toHaveText([
    'Apri immagine',
    'Commenti e revisione',
    'Esporta immagine…',
  ]);
  await reading.context().close();

  // Storyboard off, for someone else: the empty board offers no scene or frame to create.
  const editor = await signUpViaInvite(base, cookie, projectId, 'editor', {
    name: 'Edo Montatore',
    email: `menu-${randomUUID()}@example.com`,
    password: admin.password,
  });
  const off = await open(browser, base, editor);
  const create = off.getByRole('menuitem', { name: /Inquadratura|Nuova scena/ });
  await off.goto(url);
  await expect(off.getByRole('status').getByText('Sincronizzato')).toBeVisible();
  await off.getByTestId('canvas').click({ button: 'right', position: { x: 1250, y: 400 } });
  await expect(create).toHaveCount(2);
  await off.request.patch('/api/v1/me/preferences', {
    headers: { origin: base },
    data: { modulesOff: ['storyboard'] },
  });
  await off.reload();
  await expect(off.getByRole('status').getByText('Sincronizzato')).toBeVisible();
  await off.getByTestId('canvas').click({ button: 'right', position: { x: 1250, y: 400 } });
  await expect(off.getByRole('menuitem').first()).toBeVisible();
  await expect(create).toHaveCount(0);
  await off.context().close();
});
