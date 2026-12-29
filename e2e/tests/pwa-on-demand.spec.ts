// SPDX-License-Identifier: AGPL-3.0-only
// The service worker keeps what the app and a board need when it installs, and the rest from its
// first use (decision 0155): a board opens offline, after an update too, and a part that is not
// there never takes the page away.
import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addFrame, addScene, createElement } from '@inkadra/canvas-core';
import { createBoardDoc } from '@inkadra/doc-schema';
import { expect, type Page, test } from '@playwright/test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildScriptPdf } from '../../apps/web/src/board/film/screenplay/fixtures/script-pdf.ts';
import { signIn as apiSignIn, pushBoardDoc, uploadFile } from './perf/seed.ts';

const dist = () => process.env.E2E_WEB_DIST ?? '';
const worker = () => join(dist(), 'sw.js');
const asset = (pattern: RegExp) => {
  const name = readdirSync(join(dist(), 'assets')).find((file) => pattern.test(file));
  if (!name) throw new Error(`No ${pattern} in the build`);
  return name;
};
const italian = () => asset(/^it-[\w-]{8}\.js$/);
const engine = () => asset(/^engine-[\w-]{8}\.js$/);

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill('giulia@example.com');
  await page.getByLabel('Password').fill('correct-horse-battery');
  await page.getByRole('button', { name: 'Accedi' }).click();
  await expect(page.getByRole('heading', { name: /Giulia$/ })).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
}
const openBoard = async (page: Page) => {
  await page.getByRole('link', { name: 'Ultima corsa' }).first().click();
  await expect(page.getByTestId('canvas')).toBeVisible();
};
const openExport = async (page: Page) => {
  await page.getByRole('button', { name: 'Menu della board' }).click();
  await page.getByRole('menuitem', { name: 'Esporta…' }).click();
  await expect(page.locator('.export__preview').first()).toBeVisible();
};
/** The build files the worker keeps, by name. */
const kept = (page: Page) =>
  page.evaluate(async () => {
    const all = await Promise.all(
      (await caches.keys()).map(async (key) => (await caches.open(key)).keys()),
    );
    return all.flat().map((request) => new URL(request.url).pathname.split('/').at(-1) ?? '');
  });

test('a board opens and is edited offline, after an update too', async ({ page }) => {
  const [it, original] = [italian(), readFileSync(worker(), 'utf8')];
  const next = 'it-00000000.js';
  await signIn(page);
  // The language in use is kept from the first visit; nothing else that nobody used.
  await expect.poll(() => kept(page)).toContain(it);
  const files = await kept(page);
  expect(files.some((file) => file.startsWith('BoardPage-'))).toBe(true);
  for (const part of [/^engine-/, /^hls\.light-/, /^leaflet-/, /^fr-/, /^inter-greek-/])
    expect(files.filter((file) => part.test(file))).toEqual([]);

  try {
    // A new build, whose Italian is another file and whose entry is not this page's.
    // The server lists its files when it starts: this one is answered here.
    await page
      .context()
      .route(`**/assets/${next}`, (route) =>
        route.fulfill({ path: join(dist(), 'assets', it), contentType: 'text/javascript' }),
      );
    const entry = await page.locator('script[type="module"][src]').getAttribute('src');
    const changed = original.replace(it, next).replace(`,${entry}`, '');
    expect(changed).not.toContain(it);
    expect(changed).not.toContain(entry);
    writeFileSync(worker(), `${changed}\n// e2e ${Date.now()}\n`);
    await page.reload();
    await page.evaluate(async () => {
      await (await navigator.serviceWorker.getRegistration())?.update();
    });
    const prompt = page.getByRole('status').filter({ hasText: 'Nuova versione disponibile' });
    await expect(prompt).toBeVisible();
    // It came with the update, before anyone opened the new version.
    expect(await kept(page)).toContain(next);
    const reloaded = page.waitForEvent('load');
    await prompt.getByRole('button', { name: 'Aggiorna' }).click();
    await reloaded;
    await expect(page.getByRole('heading', { name: /Giulia$/ })).toBeVisible();

    await openBoard(page);
    await page.getByRole('link', { name: 'Home', exact: true }).click();
    await expect(page.getByTestId('canvas')).toHaveCount(0);
    await page.context().setOffline(true);
    await openBoard(page);
    await page.getByTestId('canvas').dblclick({ position: { x: 320, y: 500 } });
    await expect(page.locator('[data-type="note"] [contenteditable="true"]')).toBeFocused();
    await page.keyboard.type('Scritta offline');
    await page.keyboard.press('Escape');
    const note = page.locator('.canvas [data-el]').filter({ hasText: 'Scritta offline' });
    await expect(note).toBeVisible();

    // A part nobody used says it cannot be shown, and the board stays.
    await openExport(page);
    await expect(page.getByText('Impossibile disegnare l’anteprima.').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(note).toBeVisible();
    await page.context().setOffline(false);
    await expect(page.getByRole('status').getByText('Sincronizzato')).toBeVisible();
  } finally {
    writeFileSync(worker(), original);
  }
});

test('a tab open during an update reloads for a part that is gone, once', async ({ page }) => {
  await signIn(page);
  await openBoard(page);
  await expect(page.getByRole('status').getByText('Sincronizzato')).toBeVisible();
  // With its compressed copies, which the server answers with.
  const files = ['', '.br', '.gz'].map((ext) => join(dist(), 'assets', `${engine()}${ext}`));
  for (const file of files) renameSync(file, `${file}.gone`);
  try {
    const reloaded = page.waitForEvent('load');
    await openExport(page).catch(() => {});
    await reloaded;
  } finally {
    for (const file of files) renameSync(`${file}.gone`, file);
  }
  await expect(page.getByTestId('canvas')).toBeVisible();
  await openExport(page);
  await expect(page.locator('.export__paper[data-status="ready"]').first()).toBeVisible();
  // From here it is kept.
  await expect.poll(() => kept(page)).toContain(engine());
  await expect.poll(() => kept(page)).toContain(asset(/^Inter_400Regular-.*\.ttf$/));
});

test('a part used once works without a network, also one whose first try failed', async ({
  page,
  baseURL,
}) => {
  const pdf = Buffer.from(await buildScriptPdf());
  const cookie = await apiSignIn(baseURL!, {
    name: 'Giulia',
    email: 'giulia@example.com',
    password: 'correct-horse-battery',
  });
  const created = await page.request.post('/api/v1/projects', {
    headers: { origin: baseURL!, cookie },
    data: { name: 'Parti offline' },
  });
  const project = await created.json();
  const file = { name: 'copione.pdf', type: 'application/pdf' };
  const assetId = await uploadFile(baseURL!, cookie, project.id, { body: pdf, ...file });
  const doc = createBoardDoc(project.rootBoardId);
  createElement(doc, 'file', { x: 60, y: 60 }, { assetId: assetId!, w: 400 }, { userId: null });
  await pushBoardDoc(baseURL!, cookie, project.rootBoardId, doc);
  const board = `/p/${project.id}/b/${project.rootBoardId}`;

  const script = page.getByRole('dialog').filter({ has: page.getByLabel('Scegli un file') });
  const openImport = async () => {
    await page.locator('.toolbar__btn--canvas').click();
    await page.getByRole('menuitem', { name: 'Importa una sceneggiatura…' }).click();
  };
  const choose = () =>
    script
      .getByLabel('Scegli un file')
      .setInputFiles({ name: file.name, mimeType: file.type, buffer: pdf });
  const scenes = script.locator('.script-import__list input');
  const openPdf = async () => {
    await page.locator('.card--file').dblclick();
    await expect(page.getByRole('dialog').locator('canvas:not([hidden])')).toBeVisible();
    await page.keyboard.press('Escape');
  };

  // The first visit, never reloaded: the worker takes it over, and sees what web workers import.
  await signIn(page);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await expect(page.getByText('Nuova versione disponibile')).toHaveCount(0);
  await page.getByRole('link', { name: 'Parti offline' }).first().click();
  await expect(page.locator('.card--file')).toBeVisible();

  await openImport();
  await page.context().setOffline(true);
  await choose();
  await expect(script.getByRole('alert')).toHaveText('Il server non risponde');
  await page.context().setOffline(false);
  await choose();
  await expect(scenes.first()).toBeVisible();
  await script.getByRole('button', { name: 'Annulla', exact: true }).click();
  await script.getByRole('button', { name: 'Scarta', exact: true }).click();
  await openPdf();
  for (const part of [
    /^screenplay\.worker-.*\.js$/,
    /^worker-pdf-.*\.js$/,
    /^pdf-.*\.js$/,
    /^pdf\.worker\.min-.*\.mjs$/,
  ])
    await expect.poll(() => kept(page)).toContain(asset(part));

  // A new page has none of them in memory. The PDF itself is on the server; its reader is here.
  await page.goto(board);
  await expect(page.locator('.card--file')).toBeVisible();
  await page.context().route(`${baseURL}/assets/**`, (route) => route.abort());
  await openPdf();
  await page.context().setOffline(true);
  await openImport();
  await choose();
  await expect(scenes.first()).toBeVisible();
  await page.context().setOffline(false);
});

test('a PDF made offline keeps the heading font of the last one made online', async ({
  page,
  baseURL,
}, info) => {
  const cookie = await apiSignIn(baseURL!, {
    name: 'Giulia',
    email: 'giulia@example.com',
    password: 'correct-horse-battery',
  });
  const headers = { origin: baseURL!, cookie };
  const post = async (path: string, data: object) =>
    (await page.request.post(`/api/v1${path}`, { headers, data })).json();
  const project = await post('/projects', { name: 'Titoli offline' });
  const storyboard = await post(`/projects/${project.id}/boards`, {
    parentBoardId: project.rootBoardId,
    kind: 'storyboard',
    title: 'La salita',
  });
  const doc = createBoardDoc(storyboard.id);
  const scene = addScene(doc, { number: '2', title: 'La salita' }, { userId: null });
  addFrame(doc, scene.id, null, { action: 'Sentiero', shot: 'ws' }, { userId: null });
  await pushBoardDoc(baseURL!, cookie, storyboard.id, doc);
  const themed = await page.request.patch(`/api/v1/projects/${project.id}/export-settings`, {
    headers,
    data: { theme: { headingFont: 'fraunces' } },
  });
  expect(themed.ok()).toBe(true);

  const exporter = page.getByRole('dialog', { name: /Esporta/ });
  const open = async () => {
    await page.getByRole('button', { name: 'Esporta PDF' }).click();
    await expect(exporter.locator('.export__paper[data-status="ready"]').first()).toBeVisible();
  };
  const heading = exporter.getByRole('combobox', { name: 'Stile titoli' });
  const board = `/p/${project.id}/b/${storyboard.id}?view=storyboard`;
  await signIn(page);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const font = asset(/^fraunces-latin-600-normal-.*\.woff$/);
  expect(await kept(page)).not.toContain(font);
  await page.goto(board);
  await open();
  await expect.poll(() => kept(page)).toContain(font);

  // A new page has neither the settings nor the fonts in memory.
  await page.goto(board);
  await expect(page.getByRole('status').getByText('Sincronizzato')).toBeVisible();
  await page.context().setOffline(true);
  await open();
  await expect(heading).toContainText('Fraunces');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    exporter.getByRole('button', { name: 'Esporta', exact: true }).click(),
  ]);
  const path = info.outputPath('offline.pdf');
  await download.saveAs(path);
  const pdf = await getDocument({
    data: new Uint8Array(readFileSync(path)),
    fontExtraProperties: true,
  }).promise;
  const first = await pdf.getPage(1);
  await first.getOperatorList();
  const fonts = [...first.commonObjs].map(([, font]) => (font as { name?: string }).name);
  expect(fonts.join(' ')).toMatch(/Fraunces/);
  await page.context().setOffline(false);
});
