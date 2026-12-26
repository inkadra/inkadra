// SPDX-License-Identifier: AGPL-3.0-only
// The day in the schedule's bar is whole in every language, beside the sidebar and the status of
// the last save, with and without the comments. Uses the account created by first-run.spec.ts.
import { expect, test } from '@playwright/test';

/** The longest day of 2027 as each language writes it. */
const DAYS = {
  it: '2027-09-22',
  en: '2027-09-22',
  es: '2027-09-22',
  de: '2027-09-23',
  fr: '2027-09-22',
  pt: '2027-09-22',
};

test('the day title of the schedule is never cut', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/login');
  await page.getByLabel('Email').fill('giulia@example.com');
  await page.getByLabel('Password').fill('correct-horse-battery');
  await page.getByRole('button', { name: 'Accedi' }).click();
  await expect(page.getByRole('heading', { name: /Giulia$/ })).toBeVisible();
  const headers = { origin: new URL(page.url()).origin };
  const post = async (path: string, data: object) =>
    (await page.request.post(`/api/v1${path}`, { headers, data })).json();

  const cut: string[] = [];
  let language = 'it';
  // The account's language, for this page only.
  await page.route('**/api/v1/me', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), locale: language } });
  });
  for (const [locale, date] of Object.entries(DAYS)) {
    language = locale;
    const project = await post('/projects', { name: `Titolo ${locale}` });
    const board = await post(`/projects/${project.id}/boards`, {
      parentBoardId: project.rootBoardId,
      kind: 'production',
      title: 'Produzione',
    });
    await post(`/boards/${board.id}/schedule`, {
      date,
      callTime: '08:00',
      wrap: null,
      location: '',
      notes: '',
      blocks: [],
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/p/${project.id}/b/${board.id}`);
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    const bar = page.locator('.schedule__bar');
    await bar.getByRole('radio').first().check();
    // A block added: the bar also says when it was saved.
    await bar.locator('.schedule__add-block').click();
    await expect(bar.locator('.schedule__status')).toContainText(/\d/);
    for (const comments of [false, true]) {
      if (comments) await page.locator('.comments-button').click();
      for (const width of [1280, 1366, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        const fits = await bar.evaluate((el) => {
          const title = [...el.querySelectorAll('.schedule__range span')].find(
            (span) => (span as HTMLElement).offsetWidth > 1,
          );
          const heading = el.querySelector('.schedule__range')?.getBoundingClientRect();
          if (!title || !heading) return false;
          const range = document.createRange();
          range.selectNodeContents(title);
          const text = range.getBoundingClientRect();
          const inside = text.right <= heading.right + 1 && text.bottom <= heading.bottom + 4;
          return inside && text.height < 50 && el.scrollWidth <= el.clientWidth;
        });
        if (!fits) cut.push(`${locale} ${width}${comments ? ' with comments' : ''}`);
      }
    }
  }
  expect(cut).toEqual([]);
});
