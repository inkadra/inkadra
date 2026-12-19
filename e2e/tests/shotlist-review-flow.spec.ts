// SPDX-License-Identifier: AGPL-3.0-only
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { addFrame, addScene } from '@inkadra/canvas-core';
import { initBoardDoc } from '@inkadra/doc-schema';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as Y from 'yjs';
import { chooseSelect } from '../helpers/select.ts';
import { addStoryboard } from '../helpers/views.ts';
import { pushBoardDoc, uploadFile, waitForAssets } from './perf/seed.ts';

// One shot from the storyboard to the client and back: a guest approves it, and the table, the
// Kanban, the review, the CSV and the PDF each say so in their own terms. Runs after
// first-run.spec.ts. FLOW_SHOTS=<dir> also saves light and dark screenshots.
const shotsDir = process.env.FLOW_SHOTS;

async function shoot(page: Page, name: string, inView?: Locator) {
  if (!shotsDir) return;
  mkdirSync(shotsDir, { recursive: true });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await page.mouse.move(1, 1);
      if (await inView?.count()) await inView?.first().scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(shotsDir, `${name}-${colorScheme}-${width}.png`) });
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

/** Exports from the open dialog and reads the text of the PDF that was downloaded. */
async function exportPdf(page: Page, dialog: Locator, path: string) {
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Esporta', exact: true }).click();
  await (await download).saveAs(path);
  const pdf = await getDocument({ data: new Uint8Array(readFileSync(path)) }).promise;
  let text = '';
  for (let n = 1; n <= pdf.numPages; n++) {
    const content = await (await pdf.getPage(n)).getTextContent();
    text += `${content.items.map((item) => ('str' in item ? item.str : '')).join(' ')} `;
  }
  return text;
}

test('a client approval reaches the table, the Kanban, the review and the exports', async ({
  page,
  browser,
  baseURL,
}, info) => {
  const origin = baseURL as string;
  await page.setViewportSize({ width: 1280, height: 800 });
  const signIn = await page.request.post('/api/auth/sign-in/email', {
    headers: { origin },
    data: { email: 'giulia@example.com', password: 'correct-horse-battery' },
  });
  expect(signIn.ok()).toBe(true);
  const made = await page.request.post('/api/v1/projects', {
    headers: { origin },
    data: { name: 'Dal set al cliente' },
  });
  const project = await made.json();
  const board = await addStoryboard(page.request, origin, project);

  const cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  const picture = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 1280, height: 720 });
    const c = canvas.getContext('2d') as CanvasRenderingContext2D;
    c.fillStyle = '#2040d0';
    c.fillRect(0, 0, 1280, 720);
    return canvas.toDataURL('image/png').split(',')[1] as string;
  });
  const assetId = await uploadFile(origin, cookie, project.id, {
    body: Buffer.from(picture, 'base64'),
    name: 'bar.png',
    type: 'image/png',
  });
  if (!assetId) throw new Error('Upload failed');
  await waitForAssets(origin, cookie, [assetId]);

  const doc = new Y.Doc();
  initBoardDoc(doc, board.id);
  const o = { userId: null };
  const scene = addScene(doc, { number: '2', title: 'Bar' }, o);
  const shape = { kind: 'rect' as const, color: '#FF0000', width: 8 };
  addFrame(
    doc,
    scene.id,
    null,
    {
      action: 'Rosa entra',
      status: 'shot',
      location: 'Porto',
      cast: ['Rosa'],
      assetId,
      referenceOpacity: 0.35,
      shapes: [{ ...shape, id: 'shapeAAAAAAA', x0: 200, y0: 100, x1: 800, y1: 400 }],
    },
    o,
  );
  addFrame(doc, scene.id, null, { action: 'Il banco', status: 'ready' }, o);
  addFrame(doc, scene.id, null, { action: 'La tazza', status: 'shot', approved: true }, o);
  await pushBoardDoc(origin, cookie, board.id, doc);

  // The client approves the first shot from the link.
  const link = await page.request.post(`/api/v1/boards/${board.id}/share-links`, {
    headers: { origin },
    data: { role: 'guest_approve', label: 'Cliente' },
  });
  const guest = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const client = await guest.newPage();
  await client.goto((await link.json()).url);
  const approve = client.getByRole('button', { name: 'Approva', exact: true });
  await expect(client.locator('.guest-review__picture .frame-pic__ink > *')).toHaveCount(1);
  // The reference is as faint as the team set it, for the client too.
  await expect(client.locator('.guest-review__picture img')).toHaveCSS('opacity', '0.35');
  await approve.click();
  const asked = client.getByRole('dialog', { name: 'Come ti chiami?' });
  await asked.getByLabel('Il tuo nome').fill('Marta');
  await asked.getByRole('button', { name: 'Continua' }).click();
  await expect(approve).toHaveAttribute('aria-pressed', 'true');
  await guest.close();

  // Table: the production status. The shot is still "shot".
  const url = `/p/${project.id}/b/${board.id}`;
  await page.goto(`${url}?view=shotlist`);
  const total = page.locator('.shots__footer b');
  const totals = page.locator('.shots__footer-dots');
  const chips = page.locator('.shots__chips');
  await expect(total).toHaveText('3 inquadrature');
  await expect(totals).toHaveText('Stato di produzione1 girata1 pronta1 approvata');
  const filter = async (name: string, choice: string) => {
    await page.getByRole('button', { name: /^Filtri/ }).click();
    const panel = page.getByRole('dialog', { name: 'Filtri' });
    await chooseSelect(panel.getByRole('combobox', { name, exact: true }), { label: choice });
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
  };
  await filter('Scena', '2. Bar');
  await filter('Location', 'Porto');
  await filter('Personaggi', 'Rosa');
  await filter('Stato di produzione', 'Girata');
  await expect(total).toHaveText('1 di 3 inquadrature');
  await shoot(page, 'table-filters');
  const remove = (what: string) => chips.getByRole('button', { name: `Rimuovi filtro ${what}` });
  await remove('Scena: 2. Bar').press('Enter');
  await expect(remove('Location: Porto')).toBeFocused();
  await remove('Location: Porto').press('Enter');
  await remove('Personaggi: Rosa').press('Enter');
  await expect(remove('Stato di produzione: Girata')).toBeFocused();

  // Kanban: the approval comes first, and the same filter says so.
  await page.getByRole('tab', { name: 'Kanban' }).click();
  await expect(chips).toContainText('Stato con approvazioni del cliente: Girata');
  await expect(total).toHaveText('0 di 3 inquadrature');
  await remove('Stato con approvazioni del cliente: Girata').press('Enter');
  await expect(page.getByRole('button', { name: 'Filtri', exact: true })).toBeFocused();
  const approved = page.getByRole('region', { name: 'Approvata' });
  await expect(approved.locator('.kanban__cnt')).toHaveText('2');
  await expect(approved.locator('.kanban__card').first()).toContainText(
    'Stato di produzione: Girata',
  );
  await expect(totals).toHaveText('Stato con approvazioni del cliente1 pronta2 approvata');
  await shoot(page, 'kanban', approved.locator('.kanban__card'));

  // CSV: every shot, with the production status, whatever the filters.
  await page.getByRole('tab', { name: 'Tabella' }).click();
  await shoot(page, 'table', page.locator('td:last-child .film-chip'));
  await filter('Stato di produzione', 'Pronta');
  await expect(total).toHaveText('1 di 3 inquadrature');
  await page.getByRole('button', { name: 'Esporta', exact: true }).click();
  const csv = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /^CSV/ }).click();
  const rows = readFileSync(await (await csv).path(), 'utf8')
    .trim()
    .split('\r\n');
  expect(rows).toHaveLength(4);
  expect(rows[1]).toContain('Girata');
  expect(rows[2]).toContain('Pronta');
  expect(rows[3]).toContain('Approvata');

  // PDF, as downloaded: "approved only" takes the client's approval and the team's.
  await page.getByRole('button', { name: 'Esporta', exact: true }).click();
  await page.getByRole('menuitem', { name: /^PDF/ }).click();
  const dialog = page.getByRole('dialog', { name: /Esporta/ });
  await expect(dialog.locator('.export__paper')).toHaveAttribute('data-status', 'ready');
  const all = await exportPdf(page, dialog, info.outputPath('all.pdf'));
  for (const action of ['Rosa entra', 'Il banco', 'La tazza']) expect(all).toContain(action);
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'Esporta', exact: true }).click();
  await page.getByRole('menuitem', { name: /^PDF/ }).click();
  await dialog.getByText('Solo inquadrature approvate').click();
  await expect(dialog.locator('.export__paper')).toHaveAttribute('data-status', 'ready');
  await shoot(page, 'export');
  const approvedOnly = await exportPdf(page, dialog, info.outputPath('approved.pdf'));
  expect(approvedOnly).toContain('Rosa entra');
  expect(approvedOnly).toContain('La tazza');
  expect(approvedOnly).not.toContain('Il banco');
  await page.keyboard.press('Escape');

  // Review: only the client's decision counts, over the same three shots and their drawings.
  await page.goto(`${url}?view=review`);
  await expect(page.getByText('1 di 3 inquadrature approvate')).toBeVisible();
  await expect(page.locator('.client-review__stage .frame-pic__ink > *')).toHaveCount(1);
  for (const place of ['.client-review__frame', '.client-review__stage'])
    await expect(page.locator(`${place} .frame-pic img`)).toHaveCSS('opacity', '0.35');
  await shoot(page, 'review');
});
