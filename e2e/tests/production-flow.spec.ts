// SPDX-License-Identifier: AGPL-3.0-only
// The film modules as one chain, across two people: a frame planned on the Production board and
// edited afterwards reaches the call sheet and its PDF, someone who can only view reads the same
// day without a way to change it (on a phone too), and an editor with modules off loses what
// creates, for themselves only. Runs after first-run.spec.ts, on a project of its own.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { addFrame, addScene, createElement } from '@inkadra/canvas-core';
import { createBoardDoc } from '@inkadra/doc-schema';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { addProductionAs, setViewsAs } from '../helpers/views.ts';
import { account as admin, api } from '../scripts/sample-project.ts';
import { pushBoardDoc, signIn } from './perf/seed.ts';
import { signUpViaInvite } from './support/accounts.ts';

test.describe.configure({ mode: 'serial' });

const opts = { userId: null };
const password = 'correct-horse-battery';
let seed: { projectId: string; root: string; storyboard: string; production: string };
let cookies: { owner: string; editor: string; viewer: string };

async function open(browser: Browser, base: string, cookie: string, phone = false) {
  const context = await browser.newContext({
    baseURL: base,
    locale: 'it-IT',
    reducedMotion: 'reduce',
    viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    hasTouch: phone,
  });
  await context.addCookies(
    cookie.split('; ').map((pair) => {
      const index = pair.indexOf('=');
      return { name: pair.slice(0, index), value: pair.slice(index + 1), url: base };
    }),
  );
  return context.newPage();
}

const productionUrl = () => `/p/${seed.projectId}/b/${seed.production}?view=schedule`;
const storyboardUrl = () => `/p/${seed.projectId}/b/${seed.storyboard}`;
const schedule = (page: Page) => page.getByRole('region', { name: 'Piano riprese', exact: true });

test.beforeAll(async ({ baseURL }) => {
  const base = baseURL as string;
  const owner = await signIn(base, admin);
  const project = await api<{ id: string; rootBoardId: string }>(base, owner, '/projects', {
    name: 'Catena di produzione',
  });
  const storyboard = await api<{ id: string }>(base, owner, `/projects/${project.id}/boards`, {
    parentBoardId: project.rootBoardId,
    title: 'Notte in stazione',
    kind: 'storyboard',
  });
  const doc = createBoardDoc(storyboard.id);
  const scene = addScene(doc, { number: '7', title: 'Binario', location: 'Stazione' }, opts);
  const frame = addFrame(doc, scene.id, null, { action: 'Azione iniziale', lens: '35mm' }, opts);
  createElement(
    doc,
    'plan',
    { x: 900, y: 0 },
    { w: 400, title: 'Binario 4', sceneIds: [scene.id], icons: [] },
    opts,
  );
  await pushBoardDoc(base, owner, storyboard.id, doc);
  await setViewsAs(base, owner, storyboard.id, ['shotlist']);
  const production = await addProductionAs(base, owner, project);
  await api(base, owner, `/boards/${production.id}/schedule`, {
    date: '2031-05-12',
    callTime: '18:30',
    wrap: null,
    location: 'Stazione Centrale',
    notes: '',
    blocks: [
      {
        id: randomUUID(),
        type: 'shot',
        title: '',
        start: null,
        duration: 45,
        shotId: frame.id,
        shotBoardId: storyboard.id,
        shotLabel: '7A',
        cast: [],
        departments: [],
      },
    ],
  });
  const person = (role: 'viewer' | 'editor', name: string) =>
    signUpViaInvite(base, owner, project.id, role, {
      name,
      email: `${role}-${randomUUID()}@example.com`,
      password,
    });
  cookies = {
    owner,
    editor: await person('editor', 'Edo Montatore'),
    viewer: await person('viewer', 'Lia Lettrice'),
  };
  seed = {
    projectId: project.id,
    root: project.rootBoardId,
    storyboard: storyboard.id,
    production: production.id,
  };
});

test('a frame edited after it was planned reaches the call sheet and its PDF', async ({
  browser,
  baseURL,
}, info) => {
  const page = await open(browser, baseURL as string, cookies.editor);
  await page.goto(storyboardUrl());
  await expect(page.getByRole('status').getByText('Sincronizzato')).toBeVisible();
  await page.getByRole('button', { name: '7A', exact: true }).click();
  const action = page
    .getByRole('complementary', { name: 'Dettagli' })
    .getByLabel('Azione', { exact: true });
  await expect(action).toHaveValue('Azione iniziale');
  await action.fill('Elena corre sul binario');
  await action.press('Tab');
  await expect(page.getByRole('status').getByText('Sincronizzato')).toBeVisible();
  await page.context().close();

  // The other person, who planned the day, reads the new text without touching the day.
  const owner = await open(browser, baseURL as string, cookies.owner);
  await owner.goto(productionUrl());
  await schedule(owner).getByRole('button', { name: 'Ordine del giorno' }).first().click();
  const sheet = owner.getByRole('dialog', { name: 'Ordine del giorno' });
  await expect(sheet).toContainText('Elena corre sul binario');
  await expect(sheet).toContainText('7A');
  await expect(sheet).not.toContainText('Azione iniziale');

  await owner.goto(productionUrl());
  await expect(schedule(owner)).toBeVisible();
  await owner.getByRole('button', { name: 'Menu della board', exact: true }).click();
  await owner.getByRole('menuitem', { name: 'Ordini del giorno', exact: true }).click();
  const dialog = owner.getByRole('dialog');
  await expect(dialog.locator('.export__paper')).toHaveAttribute('data-status', 'ready');
  const [download] = await Promise.all([
    owner.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Esporta', exact: true }).click(),
  ]);
  const path = info.outputPath('call-sheet.pdf');
  await download.saveAs(path);
  const pdf = await getDocument({ data: new Uint8Array(await readFile(path)) }).promise;
  let text = '';
  for (let n = 1; n <= pdf.numPages; n++) {
    const content = await (await pdf.getPage(n)).getTextContent();
    text += content.items.map((item) => ('str' in item ? item.str : '')).join(' ');
  }
  expect(text).toContain('Elena corre sul binario');
  expect(text).toContain('Stazione Centrale');
  await owner.context().close();
});

for (const phone of [false, true]) {
  test(`a viewer reads the day and can change nothing${phone ? ' (phone)' : ''}`, async ({
    browser,
    baseURL,
  }) => {
    const page = await open(browser, baseURL as string, cookies.viewer, phone);
    await page.goto(productionUrl());
    await expect(schedule(page)).toContainText('7A');
    await expect(page.getByRole('button', { name: 'Aggiungi giorno di riprese' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Ordine del giorno' }).first().click();
    const sheet = page.getByRole('dialog', { name: 'Ordine del giorno' });
    await expect(sheet).toContainText('Elena corre sul binario');
    await page.goto(storyboardUrl());
    await expect(page.locator('.story__tile')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Nuova scena' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Nuova inquadratura' })).toHaveCount(0);

    // What the screen does not offer, the server refuses.
    const headers = { origin: baseURL as string };
    const day = { date: '2031-05-13', callTime: null, wrap: null, location: '', notes: '' };
    const refused = await Promise.all([
      page.request.post(`/api/v1/boards/${seed.production}/schedule`, {
        headers,
        data: { ...day, blocks: [] },
      }),
      page.request.post(`/api/v1/projects/${seed.projectId}/boards`, {
        headers,
        data: { parentBoardId: seed.root, title: 'No', kind: 'storyboard' },
      }),
      page.request.patch(`/api/v1/boards/${seed.storyboard}`, { headers, data: { title: 'No' } }),
    ]);
    expect(refused.map((r) => r.status())).toEqual([403, 403, 403]);
    await page.context().close();
  });
}

test('modules off take away what creates, for that editor only', async ({ browser, baseURL }) => {
  const page = await open(browser, baseURL as string, cookies.editor);
  await page.goto('/settings?section=modules');
  for (const name of ['Produzione', 'Moodboard', 'Revisione clienti', 'Pianta del set']) {
    const toggle = page.getByRole('switch', { name, exact: true });
    await toggle.click();
    await expect(toggle).not.toBeChecked();
  }

  // The storyboard keeps its frames and the scene's plan; its menu and export follow the modules.
  await page.goto(storyboardUrl());
  await expect(page.locator('.story__tile')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Pianta del set' }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Menu della board', exact: true }).click();
  await expect(
    page.getByRole('menuitemcheckbox', { name: 'Shot list', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('menuitemcheckbox', { name: 'Revisione', exact: true })).toHaveCount(
    0,
  );
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Esporta PDF' }).click();
  const dialog = page.getByRole('dialog', { name: 'Esporta' });
  await expect(dialog.locator('.export__paper')).toHaveAttribute('data-status', 'ready');
  await expect(dialog.getByText('Includi i commenti')).toBeVisible();
  await expect(dialog.getByText('Solo inquadrature approvate')).toHaveCount(0);
  await dialog.getByRole('combobox', { name: 'Contenuto' }).click();
  await expect(page.getByRole('option', { name: 'Shot list', exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name: 'Fogli per scena', exact: true })).toHaveCount(0);

  // The Production board opens, says its module is off and still shows the day.
  await page.goto(productionUrl());
  const line = page.locator('.board-module-off');
  await expect(line).toContainText('Modulo Produzione spento');
  await expect(schedule(page)).toContainText('7A');

  // Nobody else sees a change.
  const owner = await open(browser, baseURL as string, cookies.owner);
  await owner.goto(productionUrl());
  await expect(schedule(owner)).toContainText('7A');
  await expect(owner.locator('.board-module-off')).toHaveCount(0);
  await owner.goto(storyboardUrl());
  await owner.getByRole('button', { name: 'Esporta PDF' }).click();
  const full = owner.getByRole('dialog', { name: 'Esporta' });
  await expect(full.getByText('Solo inquadrature approvate')).toBeVisible();
  await full.getByRole('combobox', { name: 'Contenuto' }).click();
  await expect(owner.getByRole('option', { name: 'Fogli per scena', exact: true })).toBeVisible();
  await owner.context().close();

  await line.getByRole('button', { name: 'Accendi', exact: true }).click();
  await expect(line).toHaveCount(0);
  await page.goto('/settings?section=modules');
  await expect(page.getByRole('switch', { name: 'Produzione', exact: true })).toBeChecked();
  await expect(page.getByRole('switch', { name: 'Moodboard', exact: true })).not.toBeChecked();
  await page.context().close();
});

test('someone removed from the project loses its boards and its day at once', async ({
  browser,
  baseURL,
}) => {
  const page = await open(browser, baseURL as string, cookies.viewer);
  await page.goto(productionUrl());
  await expect(schedule(page)).toContainText('7A');
  const me = (await (await page.request.get('/api/v1/me')).json()) as { id: string };
  const removed = await fetch(`${baseURL}/api/v1/projects/${seed.projectId}/members/${me.id}`, {
    method: 'DELETE',
    headers: { cookie: cookies.owner, origin: baseURL as string },
  });
  expect(removed.ok).toBe(true);
  const gone = await Promise.all(
    [
      `/boards/${seed.production}/schedule`,
      `/boards/${seed.storyboard}`,
      `/projects/${seed.projectId}/crew`,
    ].map((path) => page.request.get(`/api/v1${path}`)),
  );
  for (const res of gone) expect([403, 404]).toContain(res.status());
  // The open screen closes by itself, and stays closed.
  const closed = page.getByText('Non puoi aprire questa board');
  await expect(closed).toBeVisible({ timeout: 15_000 });
  await expect(schedule(page)).toHaveCount(0);
  await page.reload();
  await expect(closed).toBeVisible();
  await page.context().close();
});
