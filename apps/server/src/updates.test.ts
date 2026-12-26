import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { and, eq, inArray, sql } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDatabase, runMigrations } from './db/client.ts';
import { instanceSetting, notification, notificationPreference, user } from './db/schema.ts';
import { memoryMailer, noMailer } from './mailer.ts';
import { EMAIL_GROUP_DELAY_MS, sendImmediateEmails } from './notifications.ts';
import {
  availableRelease,
  CHECK_NOW_MS,
  checkForUpdates,
  parseNotes,
  parseReleases,
  readUpdates,
  updateSource,
  updatesView,
  withNotes,
} from './updates.ts';

const body = [
  'Image: `ghcr.io/inkadra/inkadra:1.1.0`. Install: [docs](https://example.com/docs).',
  '',
  '## Highlights',
  '',
  '- **Phones:** Inkadra in the [browser](https://example.com/b) <img src=x onerror=alert(1)>',
  '- Crew confirm <script>alert(1)</script>from their phone https://evil.example/x',
  '',
  '## Read before upgrading',
  '',
  '- **Reports:** set `FEEDBACK_RELAY_URL=` first.',
  '',
  '---',
  '',
  "## What's Changed",
  '* Never shown by @someone in https://github.com/inkadra/inkadra/pull/1',
].join('\n');

const github = [
  {
    tag_name: 'v1.0.0',
    published_at: '2026-11-01T10:00:00Z',
    body: "## What's Changed\n* feat(web): Fix uploads by @a in https://github.com/x/pull/2\n* build(deps): Bump vite by @dependabot[bot] in https://x",
  },
  { tag_name: 'v1.1.0-rc.1', prerelease: true, published_at: '2026-11-05T10:00:00Z', body },
  {
    tag_name: 'v1.1.0',
    published_at: 'not a date',
    body,
    html_url: 'https://evil.example',
    assets: [
      { name: 'release-notes.it.md', browser_download_url: 'https://evil.example/it.md' },
      { name: 'release-notes.en.md' },
      { name: 'release-notes.xx.md' },
      { name: 'release-notes.it.md.exe' },
      { name: 'inkadra.tar.gz' },
    ],
  },
  { tag_name: 'v2.0.0', draft: true, body },
  { tag_name: 'nightly', body },
  'garbage',
];

const notesFile = (name: string) =>
  readFileSync(new URL(`../../../docs/releases/${name}`, import.meta.url), 'utf8');

describe('release notes', () => {
  it('read the hand-written notes in every language they are written in', () => {
    for (const lang of ['it', 'en']) {
      const notes = parseNotes(notesFile(`0.9.0.${lang}.md`));
      expect(notes.highlights).toHaveLength(5);
      expect(notes.beforeUpdating).toHaveLength(4);
      expect(JSON.stringify(notes)).not.toMatch(/\*\*|`|\]\(|https?:/);
    }
    const italian = parseNotes(notesFile('0.9.0.it.md'));
    // "Altre novità" is not "Novità".
    expect(italian.highlights[0]).toMatch(/^Inkadra su telefono/);
    expect(italian.beforeUpdating[0]).toMatch(/^Segnalazioni/);
    // 0.8.0 has nothing to read before upgrading.
    expect(parseNotes(notesFile('0.8.0.it.md')).beforeUpdating).toEqual([]);
  });

  it('are fetched once per language for the newest releases, as plain text', async () => {
    const fetch = vi.spyOn(updateSource, 'fetchNotes').mockImplementation(async (version, lang) => {
      if (lang === 'en') throw new Error('offline');
      return `## Novità\n- [${version}](https://evil.example) <img src=x onerror=alert(1)>**ok**\n## Prima di aggiornare\n- <script>alert(1)</script>Backup`;
    });
    const [latest, rc] = await withNotes(parseReleases(github), []);
    expect(fetch.mock.calls).toEqual([
      ['1.1.0', 'it'],
      ['1.1.0', 'en'],
    ]);
    // A failed language is left out, to be asked again next time.
    expect(latest?.notes).toEqual({
      it: { highlights: ['1.1.0 ok'], beforeUpdating: ['Backup'] },
    });
    expect(latest && 'noteLangs' in latest).toBe(false);
    expect(rc?.notes).toBeUndefined();
    fetch.mockClear();
    const again = await withNotes(parseReleases(github), [latest!]);
    expect(fetch.mock.calls).toEqual([['1.1.0', 'en']]);
    expect(again[0]?.notes?.it).toEqual(latest?.notes?.it);
    fetch.mockRestore();
  });

  it('are read for the ten newest releases only', async () => {
    const fetch = vi.spyOn(updateSource, 'fetchNotes').mockResolvedValue('## Highlights\n- x');
    const many = Array.from({ length: 12 }, (_, i) => ({
      tag_name: `v1.${i}.0`,
      assets: [{ name: 'release-notes.en.md' }],
    }));
    const releases = await withNotes(parseReleases(many), []);
    expect(fetch).toHaveBeenCalledTimes(10);
    expect(releases.at(-1)?.notes).toBeUndefined();
    fetch.mockRestore();
  });
});

describe('releases from GitHub (#515)', () => {
  it('keep plain text only, newest first, with links built from the version', () => {
    const releases = parseReleases(github);
    expect(releases.map((r) => r.version)).toEqual(['1.1.0', '1.1.0-rc.1', '1.0.0']);
    const [latest, rc, old] = releases;
    expect(latest).toEqual({
      version: '1.1.0',
      publishedAt: null,
      prerelease: false,
      url: 'https://github.com/inkadra/inkadra/releases/tag/v1.1.0',
      highlights: ['Phones: Inkadra in the browser', 'Crew confirm from their phone'],
      beforeUpdating: ['Reports: set FEEDBACK_RELAY_URL= first.'],
      // Only the assets named for a language the server speaks.
      noteLangs: ['it', 'en'],
    });
    expect(rc?.prerelease).toBe(true);
    expect(rc?.publishedAt).toBe('2026-11-05T10:00:00.000Z');
    expect(rc?.noteLangs).toEqual([]);
    // Notes without highlights show none: pull request titles are never news.
    expect(old?.highlights).toEqual([]);
    expect(JSON.stringify(releases)).not.toMatch(/Fix uploads|Never shown|Bump/);
    expect(parseReleases({ message: 'rate limited' })).toEqual([]);
    const long = parseReleases([
      { tag_name: 'v3.0.0', body: `## Highlights\n- ${'word '.repeat(80)}` },
    ]);
    expect(long[0]?.highlights[0]).toMatch(/^.{1,279}…$/);
  });

  it('announce stable releases only, unless the channel takes previews', () => {
    const releases = parseReleases(github);
    expect(availableRelease(releases, '1.0.0', 'stable')?.version).toBe('1.1.0');
    expect(availableRelease(releases.slice(1), '1.0.0', 'stable')).toBeNull();
    expect(availableRelease(releases.slice(1), '1.0.0', 'preview')?.version).toBe('1.1.0-rc.1');
    expect(availableRelease(releases, '1.1.0', 'preview')).toBeNull();
    // Edge builds are not compared.
    expect(availableRelease(releases, 'edge', 'preview')).toBeNull();
  });

  it('list no earlier versions and no update for an edge build', () => {
    const stored = {
      checkedAt: null,
      failed: false,
      releases: parseReleases(github),
      notified: null,
    };
    const settings = { enabled: true, channel: 'stable' as const };
    const edge = updatesView(stored, settings, 'edge');
    expect(edge).toMatchObject({ edge: true, available: null, earlier: [] });
    const release = updatesView(stored, settings, '1.0.0');
    expect(release.edge).toBe(false);
    expect(release.available?.version).toBe('1.1.0');
    expect(release.earlier.map((r) => r.version)).toEqual(['1.0.0']);
  });
});

const url = process.env.DATABASE_URL;
describe.skipIf(!url)('the update check', () => {
  const { db, sql: client } = createDatabase(url ?? 'postgres://unused');
  const admin = randomUUID();
  beforeAll(async () => {
    await runMigrations(url!, fileURLToPath(new URL('../drizzle', import.meta.url)));
    await db
      .insert(user)
      .values({ id: admin, name: 'Updates', email: `${admin}@example.com`, role: 'admin' });
    await db.delete(instanceSetting).where(eq(instanceSetting.key, 'updates'));
    await db.delete(instanceSetting).where(eq(instanceSetting.key, 'administration'));
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    // Left pending, these would reach the emails of the other suites.
    await db.delete(notification).where(eq(notification.type, 'update_available'));
    await db.delete(user).where(eq(user.id, admin));
    await db.delete(instanceSetting).where(eq(instanceSetting.key, 'updates'));
    await db.delete(instanceSetting).where(eq(instanceSetting.key, 'administration'));
    await client.end();
  });

  it('caches the answer, notifies administrators once per version and survives a failure', async () => {
    const fetch = vi
      .spyOn(updateSource, 'fetchReleases')
      .mockResolvedValue([{ tag_name: 'v999.0.0', published_at: '2026-11-06T10:00:00Z', body }]);
    await checkForUpdates(db);
    await checkForUpdates(db);
    expect(fetch).toHaveBeenCalledTimes(1);
    fetch.mockRejectedValueOnce(new Error('offline'));
    await checkForUpdates(db, 0);
    const updates = await readUpdates(db);
    expect(updates.failed).toBe(true);
    expect(updates.available?.version).toBe('999.0.0');
    await checkForUpdates(db, 0);
    expect((await readUpdates(db)).failed).toBe(false);
    const sent = await db
      .select()
      .from(notification)
      .where(and(eq(notification.userId, admin), eq(notification.type, 'update_available')));
    expect(sent).toHaveLength(1);
  });

  const sentCount = async () =>
    (
      await db
        .select()
        .from(notification)
        .where(and(eq(notification.userId, admin), eq(notification.type, 'update_available')))
    ).length;
  const channel = (updateChannel: 'stable' | 'preview') =>
    db
      .insert(instanceSetting)
      .values({ key: 'administration', value: { updateChannel } })
      .onConflictDoUpdate({ target: instanceSetting.key, set: { value: { updateChannel } } });

  it('does not announce an older release again after the channel goes back to stable', async () => {
    vi.spyOn(updateSource, 'fetchReleases').mockResolvedValue([
      { tag_name: 'v999.0.0', body },
      { tag_name: 'v999.1.0-rc.1', prerelease: true, body },
    ]);
    const before = await sentCount();
    await channel('preview');
    await checkForUpdates(db, 0);
    expect(await sentCount()).toBe(before + 1);
    await channel('stable');
    await checkForUpdates(db, 0);
    expect((await readUpdates(db)).available?.version).toBe('999.0.0');
    expect(await sentCount()).toBe(before + 1);
  });

  it('retries a failed check after 15 minutes, not 6 hours', async () => {
    const fetch = vi.spyOn(updateSource, 'fetchReleases').mockRejectedValue(new Error('offline'));
    const failedAt = async (minutesAgo: number) => {
      await checkForUpdates(db, 0);
      await db.execute(
        sql`update instance_setting set value = jsonb_set(value, '{checkedAt}', to_jsonb(${new Date(Date.now() - minutesAgo * 60_000).toISOString()}::text)) where key = 'updates'`,
      );
      fetch.mockClear();
    };
    await failedAt(10);
    await checkForUpdates(db);
    expect(fetch).not.toHaveBeenCalled();
    await failedAt(16);
    await checkForUpdates(db);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('emails each administrator who allows notification emails, once per release', async () => {
    const quiet = randomUUID();
    const gone = randomUUID();
    await db.insert(user).values([
      { id: quiet, name: 'Quiet', email: `${quiet}@example.com`, role: 'admin' },
      {
        id: gone,
        name: 'Gone',
        email: `${gone}@example.com`,
        role: 'admin',
        deactivatedAt: new Date(),
      },
    ]);
    await db.insert(notificationPreference).values({ userId: quiet, email: 'off' });
    await db.delete(notification).where(eq(notification.type, 'update_available'));
    await channel('preview');
    vi.spyOn(updateSource, 'fetchReleases').mockResolvedValue([
      {
        tag_name: 'v999.2.0-rc.1',
        prerelease: true,
        published_at: '2026-11-17T10:00:00Z',
        body: '## Highlights\n- **Phones:** a [new](https://evil.example) view',
      },
    ]);
    await checkForUpdates(db, 0);
    const ours = [admin, quiet, gone];
    const rows = () =>
      db
        .select()
        .from(notification)
        .where(and(eq(notification.type, 'update_available'), inArray(notification.userId, ours)));
    expect((await rows()).map((r) => r.userId).sort()).toEqual([admin, quiet].sort());

    const mailDeps = {
      db,
      log: pino({ level: 'silent' }),
      publicUrl: 'https://ink.example',
      instanceName: 'Studio',
    };
    const due = new Date(Date.now() + EMAIL_GROUP_DELAY_MS + 1000);
    const mine = (to: string) => ours.some((id) => to === `${id}@example.com`);
    // Without SMTP nothing is sent and the Inbox notice stays.
    await sendImmediateEmails({ ...mailDeps, mailer: noMailer }, due);
    expect((await rows()).every((r) => r.emailedAt === null)).toBe(true);

    const mailer = memoryMailer();
    await sendImmediateEmails({ ...mailDeps, mailer }, due);
    const sent = mailer.sent.filter((m) => mine(m.to));
    expect(sent.map((m) => m.to)).toEqual([`${admin}@example.com`]);
    const [mail] = sent;
    expect(mail?.subject).toBe('Inkadra 999.2.0-rc.1 is available for Studio');
    expect(mail?.text).toContain('Preview (release candidate)');
    expect(mail?.text).toContain('Phones: a new view');
    expect(mail?.text).toContain('https://ink.example/settings?section=updates');
    expect(mail?.text).toContain('https://github.com/inkadra/inkadra/releases/tag/v999.2.0-rc.1');
    expect(mail?.html).not.toContain('evil.example');

    // The same release, checked again, is not sent again.
    await checkForUpdates(db, 0);
    await sendImmediateEmails({ ...mailDeps, mailer }, due);
    expect(mailer.sent.filter((m) => mine(m.to))).toHaveLength(1);
    await db.delete(user).where(inArray(user.id, [quiet, gone]));
  });

  it('does not hold a database transaction or advisory lock open while fetching releases', async () => {
    let openTxDuringFetch = -1;
    let heldLockDuringFetch = -1;
    const fetch = vi.spyOn(updateSource, 'fetchReleases').mockImplementation(async () => {
      const txRows = await db.execute<{ n: string }>(
        sql`select count(*)::text as n from pg_stat_activity where datname = current_database() and state = 'idle in transaction'`,
      );
      const lockRows = await db.execute<{ n: string }>(
        sql`select count(*)::text as n from pg_locks where locktype = 'advisory' and classid = 377 and objid = 3 and granted`,
      );
      openTxDuringFetch = Number(txRows[0]?.n ?? -1);
      heldLockDuringFetch = Number(lockRows[0]?.n ?? -1);
      return [{ tag_name: 'v999.0.0', published_at: '2026-11-06T10:00:00Z', body }];
    });
    await checkForUpdates(db, 0);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(openTxDuringFetch).toBe(0);
    expect(heldLockDuringFetch).toBe(0);
    // An active lease from another process prevents a second fetch when maxAge > 0.
    fetch.mockClear();
    await db.execute(
      sql`update instance_setting
        set value = jsonb_set(
          jsonb_set(value, '{checkedAt}', 'null'::jsonb),
          '{checkingUntil}',
          to_jsonb(${new Date(Date.now() + 60_000).toISOString()}::text)
        )
        where key = 'updates'`,
    );
    await checkForUpdates(db);
    expect(fetch).not.toHaveBeenCalled();
    // "Check now" does not wait for that process nor answer with its old result: it asks itself.
    await checkForUpdates(db, CHECK_NOW_MS);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(Date.parse((await readUpdates(db)).checkedAt!)).toBeGreaterThan(Date.now() - 60_000);
    fetch.mockRestore();
  });

  const lease = async () =>
    (
      await db.execute<{ until: string | null }>(
        sql`select value->>'checkingUntil' as until from instance_setting where key = 'updates'`,
      )
    )[0]?.until;

  it('gives the check back when it fails, so the next one does not wait', async () => {
    const fetch = vi.spyOn(updateSource, 'fetchReleases').mockRejectedValue(new Error('offline'));
    await checkForUpdates(db, 0);
    expect(await lease()).toBeNull();
    // The answer arrives but cannot be stored.
    fetch.mockResolvedValue([]);
    const transaction = db.transaction.bind(db);
    const broken = vi
      .spyOn(db, 'transaction')
      .mockImplementationOnce(transaction)
      .mockRejectedValueOnce(new Error('database went away'));
    await expect(checkForUpdates(db, 0)).rejects.toThrow('database went away');
    broken.mockRestore();
    expect(await lease()).toBeNull();
  });

  it('keeps the answer another check stored meanwhile when this one fails', async () => {
    const fetch = vi.spyOn(updateSource, 'fetchReleases').mockImplementation(async () => {
      await db.execute(sql`update instance_setting
        set value = value || ${JSON.stringify({ checkedAt: new Date().toISOString(), failed: false })}::jsonb
        where key = 'updates'`);
      throw new Error('offline');
    });
    await checkForUpdates(db, 0);
    expect((await readUpdates(db)).failed).toBe(false);
    fetch.mockRestore();
  });
});
