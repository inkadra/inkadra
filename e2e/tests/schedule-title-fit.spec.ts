// SPDX-License-Identifier: AGPL-3.0-only
// The schedule's bar beside the sidebar, in every language: one row, its title whole, and the same
// height while saving and saved; a status folded to its mark has its text in the tooltip. What
// needs attention (not saved, a conflict) always shows its text, on a second row if it must, as
// everything does beside the comments. Uses the account of first-run.spec.ts. Set E2E_SHOTS to a folder to capture it.
import { expect, type Page, test } from '@playwright/test';

const shots = process.env.E2E_SHOTS;
const LANGUAGES = ['it', 'en', 'es', 'de', 'fr', 'pt'];
/** 1702: the bar is just wide enough for the full title. */
const WIDTHS = [1280, 1366, 1440, 1702, 1920];

/** What is wrong with the bar as it is now, and its height. */
const measure = (page: Page) =>
  page.locator('.schedule__bar').evaluate((bar) => {
    const texts = [...bar.querySelectorAll<HTMLElement>('.schedule__range span')];
    const title = texts.find((span) => span.offsetWidth > 1);
    const heading = bar.querySelector('.schedule__range')?.getBoundingClientRect();
    const row = [...bar.children]
      .map((el) => el.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0);
    const text = title?.getBoundingClientRect();
    const label = bar.querySelector<HTMLElement>('.schedule__status-text');
    const status = label?.parentElement?.getBoundingClientRect();
    const labelBox = label?.getBoundingClientRect();
    // The text is whole on the status's line, or wrapped out of it beside an icon.
    const wrapped = !!labelBox && !!status && labelBox.top >= status.bottom;
    const edge = bar.getBoundingClientRect();
    const cut =
      !!labelBox &&
      !wrapped &&
      (labelBox.right > Math.min(edge.right, (status?.right ?? 0) + 1) ||
        labelBox.bottom > edge.bottom);
    return {
      whole:
        !!text &&
        !!heading &&
        text.right <= heading.right + 7 &&
        row.every(
          (box) =>
            box.top >= heading.bottom ||
            box.left >= heading.right - 1 ||
            box.right <= heading.left + 1 ||
            box.left === heading.left,
        ),
      form: title?.className.includes('short') ? 'short' : 'long',
      rows: row.some((a) => row.some((b) => b.top >= a.bottom)) ? 2 : 1,
      overflow: bar.scrollWidth > bar.clientWidth,
      height: (bar as HTMLElement).offsetHeight,
      room: status?.width ?? 0,
      text: labelBox?.width ?? 0,
      slack: bar.querySelector('.ink-header__spacer')?.getBoundingClientRect().width ?? 0,
      status: !label ? 'none' : wrapped ? 'icon' : cut ? 'cut' : 'text',
    };
  });

test('the schedule bar keeps one row and its whole title, saved or not', async ({ page }) => {
  test.setTimeout(360_000);
  await page.goto('/login');
  await page.getByLabel('Email').fill('giulia@example.com');
  await page.getByLabel('Password').fill('correct-horse-battery');
  await page.getByRole('button', { name: 'Accedi' }).click();
  await expect(page.getByRole('heading', { name: /Giulia$/ })).toBeVisible();
  const headers = { origin: new URL(page.url()).origin };
  const post = async (path: string, data: object) =>
    (await page.request.post(`/api/v1${path}`, { headers, data })).json();

  const setTheme = async (theme: string) => {
    await page.evaluate((value) => {
      localStorage.setItem('inkadra.theme', value);
      window.dispatchEvent(new Event('inkadra-theme-change'));
    }, theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  };

  const wrong: string[] = [];
  const bands: string[] = [];
  let language = 'it';
  // The account's language, for this page only.
  await page.route('**/api/v1/me', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), locale: language } });
  });
  for (const locale of LANGUAGES) {
    language = locale;
    const words = (
      await import(`../../apps/web/src/i18n/${locale}.json`, { with: { type: 'json' } })
    ).default.schedule;
    const project = await post('/projects', { name: `Titolo ${locale}` });
    const board = await post(`/projects/${project.id}/boards`, {
      parentBoardId: project.rootBoardId,
      kind: 'production',
      title: 'Produzione',
    });
    // A long day, in a week across two months.
    await post(`/boards/${board.id}/schedule`, {
      date: '2027-09-29',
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
    const status = bar.locator('.schedule__status');
    const heights = new Map<string, number>();
    /** The status shows its text on hover. */
    const tooltip = async () => {
      await status.hover();
      await expect(page.locator('#ink-tooltip-layer')).toBeVisible();
      await expect(page.locator('#ink-tooltip-layer')).toHaveText(
        (await status.locator('.schedule__status-text').textContent()) ?? '',
      );
      await page.mouse.move(0, 0);
    };
    const check = async (state: string, comments = false) => {
      for (const side of ['open', 'closed']) {
        const isOpen = (await page.locator('.schedule__queue').count()) > 0;
        if (isOpen !== (side === 'open'))
          await page
            .locator(isOpen ? '.schedule__collapse' : '.schedule__rail button')
            .first()
            .click();
        for (const view of ['week', 'day']) {
          await bar
            .getByRole('radio')
            .nth(view === 'day' ? 0 : 1)
            .check();
          for (const width of WIDTHS) {
            await page.setViewportSize({ width, height: 900 });
            const at = `${locale} ${view} ${width} ${side} ${state}`;
            const found = await measure(page);
            if (process.env.E2E_VERBOSE) console.log(at, JSON.stringify(found));
            if (!found.whole || found.overflow) wrong.push(`${at}: title or bar cut`);
            if (comments) continue;
            if (found.status === 'cut') wrong.push(`${at}: status cut`);
            if (state === 'statusUnsaved' || state === 'statusConflict') {
              if (found.status !== 'text') wrong.push(`${at}: its text is hidden`);
              continue;
            }
            if (found.rows > 1) wrong.push(`${at}: two rows`);
            if (found.status === 'icon') await tooltip();
            const key = `${view} ${width}`;
            const before = heights.get(key) ?? found.height;
            heights.set(key, before);
            if (before !== found.height) wrong.push(`${at}: ${before} → ${found.height} px`);
          }
        }
      }
    };
    await expect(bar.locator('.schedule__add-block, .schedule__callsheet').first()).toBeEnabled();
    await check('before saving');
    await bar.locator('.schedule__add-block').click();
    await expect(status).toContainText(/\d/);
    if (shots)
      for (const theme of ['light', 'dark']) {
        await setTheme(theme);
        for (const width of theme === 'dark' ? [1280, 1440] : [1280, 1440, 1920]) {
          await page.setViewportSize({ width, height: 900 });
          await page.mouse.move(0, 0);
          await page.waitForTimeout(300);
          await page.screenshot({ path: `${shots}/${locale}-${width}-${theme}.png` });
        }
      }
    await check('saved');
    // Room for the text but not for the icon beside it: the text is hidden, the tooltip has it.
    await page.setViewportSize({ width: 1400, height: 900 });
    const roomy = await measure(page);
    expect(roomy.status, `${locale} at 1400`).toBe('text');
    const narrow = 1400 - Math.floor(roomy.slack) - 10;
    // Under 1262 px the bar takes two rows, as beside the comments: some languages never get there.
    if (narrow >= 1262) {
      await page.setViewportSize({ width: narrow, height: 900 });
      const band = await measure(page);
      expect(band, `${locale} at ${narrow}`).toMatchObject({ status: 'icon', rows: 1 });
      expect(band.room).toBeGreaterThan(band.text);
      await tooltip();
      bands.push(locale);
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    /** Puts another text of the status in the place of the one shown. */
    const show = (text: string, tone: string) =>
      status.evaluate(
        (el, [text, tone]) => {
          el.setAttribute('class', `schedule__status ${tone}`);
          if (tone) el.removeAttribute('data-ink-tooltip');
          else el.setAttribute('data-ink-tooltip', text);
          const mark = document.createElement('span');
          mark.textContent = '●';
          el.firstElementChild?.replaceWith(mark);
          const label = el.querySelector('.schedule__status-text');
          if (label) label.textContent = text;
        },
        [text, tone] as const,
      );
    await show(words.statusSaving, '');
    await check('statusSaving');

    // The day saved elsewhere while it is edited here: a conflict.
    await page.reload();
    await expect(bar.locator('.schedule__add-block, .schedule__callsheet').first()).toBeEnabled();
    await bar.getByRole('radio').first().check();
    const path = `/api/v1/boards/${board.id}/schedule`;
    const [day] = (await (await page.request.get(path)).json()).items;
    const { date, callTime, wrap, location, blocks, revision } = day;
    const elsewhere = await page.request.put(`${path}/${day.id}`, {
      headers,
      data: { date, callTime, wrap, location, blocks, notes: 'Binario 3', revision },
    });
    expect(elsewhere.ok(), await elsewhere.text()).toBe(true);
    await bar.locator('.schedule__add-block').click();
    await expect(status).toHaveText(`●${words.statusConflict}`);
    if (shots)
      for (const theme of ['light', 'dark']) {
        await setTheme(theme);
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.mouse.move(0, 0);
        await page.waitForTimeout(300);
        await page.screenshot({ path: `${shots}/${locale}-1280-conflict-${theme}.png` });
      }
    await check('statusConflict');
    await show(words.statusUnsaved, 'is-alert');
    await check('statusUnsaved');
    await page.locator('.comments-button').click();
    await check('with comments', true);
    if (shots) {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.screenshot({ path: `${shots}/${locale}-1280-comments-dark.png` });
    }
  }
  expect(wrong).toEqual([]);
  expect(bands).toContain('fr');
});
