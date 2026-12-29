// SPDX-License-Identifier: AGPL-3.0-only
import { initBoardDoc } from '@inkadra/doc-schema';
import { expect, type Page, test } from '@playwright/test';
import * as Y from 'yjs';
import { pushBoardDoc, signIn } from './perf/seed.ts';

// The board's header gives up its secondary actions one at a time so the title can be read, by
// the room it really has. Runs after first-run.spec.ts: the administrator exists.
const admin = { name: 'Giulia', email: 'giulia@example.com', password: 'correct-horse-battery' };
const TITLE = 'Storyboard Stazione Centrale, notte';

async function measure(page: Page) {
  // Two frames: the resize reached the page and was painted.
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  return page.locator('.ink-shell > .ink-header').evaluate((header) => {
    const box = (selector: string) =>
      (header.querySelector(selector) as HTMLElement).getBoundingClientRect();
    const title = header.querySelector('.crumb--current') as HTMLElement;
    const tabs = header.querySelector('.view-tabs') as HTMLElement;
    const seen = Math.min(box('.crumb--current').right, box('.ink-header__crumbs').right);
    return {
      title: Math.round(seen - box('.crumb--current').left),
      whole: title.scrollWidth,
      tabsCut: tabs.scrollWidth - tabs.clientWidth,
      // Negative: the ⋯ button would stick out of the panel, or the panels overlap.
      menuRoom: box('.ink-header__start').right - box('#board-header-menu').right,
      gap: box('.ink-header__end').left - box('.ink-header__start').right,
      endRoom: innerWidth - box('.ink-header__end').right,
      steps: (header as HTMLElement).dataset.fold?.split(' ').filter(Boolean).length ?? -1,
    };
  });
}

test('the header folds to keep the title readable', async ({ page, baseURL }) => {
  const base = baseURL as string;
  const cookie = await signIn(base, admin);
  const send = async <T>(method: string, path: string, body: unknown) => {
    const res = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: { cookie, 'content-type': 'application/json', origin: base },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
    return (await res.json()) as T;
  };
  const project = await send<{ id: string; rootBoardId: string }>('POST', '/projects', {
    name: 'Last Train',
  });
  const unit = await send<{ id: string }>('POST', `/projects/${project.id}/boards`, {
    parentBoardId: project.rootBoardId,
    title: 'Seconda unità',
  });
  const board = await send<{ id: string }>('POST', `/projects/${project.id}/boards`, {
    parentBoardId: unit.id,
    kind: 'storyboard',
    title: TITLE,
  });
  await send('PATCH', `/boards/${board.id}`, { views: ['shotlist', 'review'] });
  const doc = new Y.Doc();
  initBoardDoc(doc, board.id);
  await pushBoardDoc(base, cookie, board.id, doc);
  await page.context().addCookies(
    cookie.split('; ').map((pair) => {
      const i = pair.indexOf('=');
      return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base };
    }),
  );
  await page.goto(`/p/${project.id}/b/${board.id}?view=shotlist`);
  await expect(page.locator('.sync')).toHaveAttribute('data-status', 'synced');
  await expect(page.locator('.board-share')).toBeVisible();

  const header = page.locator('.ink-shell > .ink-header');
  for (const navigation of ['open', 'collapsed']) {
    if (navigation === 'collapsed') {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole('button', { name: 'Riduci la navigazione' }).click();
    }
    let steps = -1;
    for (const width of [1440, 1360, 1280, 1200, 1100, 1024, 900, 768]) {
      await page.setViewportSize({ width, height: 900 });
      const at = `${navigation}, ${width} px`;
      const now = await measure(page);
      if (width >= 1024) expect(now.title, at).toBeGreaterThanOrEqual(Math.min(159, now.whole - 1));
      expect(now.tabsCut, at).toBeLessThanOrEqual(1);
      expect(now.menuRoom, at).toBeGreaterThanOrEqual(0);
      expect(now.gap, at).toBeGreaterThanOrEqual(11);
      expect(now.endRoom, at).toBeGreaterThanOrEqual(11);
      expect(now.steps, at).toBeGreaterThanOrEqual(steps);
      steps = now.steps;
      for (const kept of ['#board-header-menu', '.sync', '.comments-button', '.board-share'])
        await expect(header.locator(kept), at).toBeVisible();
    }
  }

  // The boards above are behind "…", which the keyboard opens and leaves.
  const more = page.getByRole('button', { name: 'Mostra il percorso' });
  await more.focus();
  await page.keyboard.press('Enter');
  const path = page.getByRole('menu', { name: 'Percorso' });
  await expect(path.getByRole('menuitem')).toHaveText(['Last Train', 'Seconda unità']);
  await expect(path.getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(path).toHaveCount(0);
  await expect(more).toBeFocused();

  // Measuring again unfolds the header for an instant: the focus of what stays is not lost.
  await page.setViewportSize({ width: 900, height: 900 });
  await expect(more).toBeFocused();
  await page.setViewportSize({ width: 890, height: 900 });
  await measure(page);
  await expect(more).toBeFocused();

  // A focused button that folds away leaves the focus on ⋯, where its action is.
  await page.setViewportSize({ width: 1440, height: 900 });
  const versions = header.getByRole('button', { name: 'Versioni della board' });
  await versions.focus();
  await page.setViewportSize({ width: 768, height: 900 });
  await expect(versions).toBeHidden();
  await expect(page.locator('#board-header-menu')).toBeFocused();

  // The phone header has no steps.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(header).not.toHaveAttribute('data-fold');
});
