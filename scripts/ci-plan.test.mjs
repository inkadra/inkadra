import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { GATES, gateProblems, plan, unaffected } from './ci-plan.mjs';

const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
const jobs = Object.fromEntries(
  ci
    .slice(ci.indexOf('\njobs:\n') + 7)
    .split(/^ {2}(?=[a-z0-9-]+:$)/m)
    .map((block) => [block.slice(0, block.indexOf(':')), block]),
);

const sha = 'a'.repeat(40);
const push = { event: 'push', ref: 'refs/heads/main', sha };
const queued = {
  event: 'merge_group',
  head_sha: sha,
  head_branch: 'gh-readonly-queue/main/pr-1-b',
  path: '.github/workflows/ci.yml',
  status: 'completed',
  conclusion: 'success',
  html_url: 'https://example.com/run',
};
const planPush = (runs, context = push) => plan(context, { queueRuns: async () => runs });
const planDiff = (files) =>
  plan({ event: 'pull_request', sha }, { changedFiles: async () => files });
/** What All checks sees: every gate green, but for `results`. */
const needs = (skip, results = {}, planResult = 'success') => ({
  plan: { result: planResult, outputs: { skip: JSON.stringify(skip) } },
  ...Object.fromEntries(
    GATES.map((job) => [
      job,
      { result: results[job] ?? (skip.includes(job) ? 'skipped' : 'success') },
    ]),
  ),
});

test('All checks needs the plan and exactly the gates it knows', () => {
  const listed = jobs.all.match(/needs:\n((?: {6}- .+\n)+)/)[1];
  const names = [...listed.matchAll(/- (.+)/g)].map((m) => m[1]);
  assert.deepEqual(names.sort(), ['plan', ...GATES].sort());
});

test('every gate reads the plan under its own name', () => {
  for (const job of GATES) {
    assert.match(jobs[job], /needs: (plan$|\[plan, )/m, job);
    const asked = [
      ...jobs[job].matchAll(
        /contains\(fromJSON\(needs\.plan\.outputs\.skip \|\| '\[\]'\), '(.+?)'\)/g,
      ),
    ];
    assert.deepEqual(
      asked.map((m) => m[1]),
      [job],
    );
  }
});

test('a push to main skips the gates only after a green merge queue run of that commit', async () => {
  assert.deepEqual((await planPush([queued])).skip, GATES);
  for (const change of [
    { event: 'pull_request' },
    { head_sha: 'b'.repeat(40) },
    { head_branch: 'gh-readonly-queue/other/pr-1-b' },
    { path: '.github/workflows/other.yml' },
    { status: 'in_progress', conclusion: null },
    { conclusion: 'failure' },
    { conclusion: 'cancelled' },
  ])
    assert.deepEqual((await planPush([{ ...queued, ...change }])).skip, [], JSON.stringify(change));
  assert.deepEqual((await planPush([])).skip, []);
  // The last run counts, not an earlier green one; "Re-run all jobs" asks for the tests.
  const red = { ...queued, conclusion: 'failure' };
  const at = (run, run_number) => ({ ...run, run_number });
  assert.deepEqual((await planPush([at(queued, 1), at(red, 2)])).skip, []);
  assert.deepEqual((await planPush([at(red, 1), at(queued, 2)])).skip, GATES);
  assert.deepEqual((await planPush([queued], { ...push, attempt: 2 })).skip, []);
});

test('a lookup that fails runs everything', async () => {
  const failed = await plan(push, { queueRuns: () => Promise.reject(new Error('HTTP 502')) });
  assert.deepEqual([failed.skip, failed.proven], [[], false]);
  assert.match(failed.reason, /HTTP 502/);
});

test('tags, the nightly, manual runs and the merge queue are always full', async () => {
  for (const context of [
    { event: 'push', ref: 'refs/tags/v1.0.0', sha },
    { event: 'schedule', ref: 'refs/heads/main', sha },
    { event: 'workflow_dispatch', ref: 'refs/heads/main', sha },
    { event: 'merge_group', ref: 'refs/heads/gh-readonly-queue/main/pr-1-b', sha },
  ]) {
    assert.deepEqual((await planPush([queued], context)).skip, []);
    // Even a plan that said otherwise would not pass.
    assert.equal(gateProblems(needs(GATES), context).length, GATES.length);
  }
});

test('All checks takes a skip from the plan, never from a failed dependency', () => {
  assert.deepEqual(gateProblems(needs([]), push), []);
  assert.deepEqual(gateProblems(needs(GATES), push), []);
  assert.deepEqual(gateProblems(needs([], { image: 'failure', proxy: 'skipped' }), push), [
    'image: failure',
    'proxy: skipped, but not by the plan',
  ]);
  assert.deepEqual(gateProblems(needs(['proxy'], { image: 'cancelled' }), push), [
    'image: cancelled',
  ]);
  // The plan's own failure lets no skip through.
  assert.ok(gateProblems(needs(['proxy'], {}, 'failure'), push).length === 2);
  assert.throws(() => gateProblems(needs('proxy'), push), /no list/);
});

test('a pull request that touches the Office sandbox, or an unreadable diff, converts a document', async () => {
  assert.equal((await planDiff(['apps/server/src/media/office.ts'])).office, true);
  assert.equal((await planDiff(['apps/server/src/media/worker.ts'])).office, false);
  const unread = await plan({ event: 'pull_request' }, { changedFiles: () => assert.fail('git') });
  assert.deepEqual([unread.skip, unread.office], [[], true]);
});

const pr = { event: 'pull_request', sha };
const always = ['quick', 'checks'];
/** The gates a diff runs. */
const runs = (...files) => GATES.filter((job) => !unaffected(files).includes(job));

test('documentation runs only the checks that read it', () => {
  assert.deepEqual(runs('docs/self-hosting/upgrades.md', 'README.md'), always);
  // The release notes are in the image, and the server reads them.
  assert.deepEqual(runs('docs/releases/1.0.0.en.md'), [
    ...always,
    'server',
    'server-coverage',
    'image',
    'proxy',
  ]);
});

test('the clipper runs only the checks that build and test it', () => {
  assert.deepEqual(runs('apps/clipper/src/popup.ts'), always);
});

test('accepted contract breaks run only quick and checks', () => {
  assert.deepEqual(runs('scripts/contract-breaks.json'), always);
});

test('the web app runs neither the server suites nor the upgrades', () => {
  assert.deepEqual(unaffected(['apps/web/src/App.tsx']), [
    'server',
    'server-coverage',
    'data-dir',
    'postgres-upgrade',
    'release-upgrade',
    'scan',
  ]);
});

test('the server runs everything but the web unit tests', () => {
  assert.deepEqual(unaffected(['apps/server/src/main.ts']), ['web-time-zones']);
  assert.deepEqual(unaffected(['apps/server/src/main.ts', 'apps/web/src/App.tsx']), []);
});

test('shared code, configuration, the workflows and unknown paths run everything', () => {
  for (const file of [
    'packages/shared/src/index.ts',
    '.github/workflows/ci.yml',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'turbo.json',
    'Dockerfile',
    'scripts/ci-plan.mjs',
    'apps/web/package.json',
    'relay/package.json',
    'apps/new/src/index.ts',
    'compose.yaml.new',
    'docs.md',
  ])
    assert.deepEqual(unaffected(['docs/guide.md', file]), [], file);
  assert.deepEqual(unaffected([]), []);
});

test('a gate that runs has the gate it waits for', () => {
  for (const file of [
    'apps/web/a',
    'apps/server/a',
    'apps/clipper/a',
    'e2e/a',
    'relay/a',
    'deploy/a',
    'docs/releases/a',
    'docs/assets/a',
    'docs/a',
  ]) {
    const running = runs(file);
    for (const job of running) {
      const waits = jobs[job].match(/needs: \[plan, (.+)\]/)?.[1];
      if (waits) assert.ok(running.includes(waits), `${file}: ${job} without ${waits}`);
    }
  }
});

test('a suite runs when a file it reads from another folder changes', () => {
  const root = new URL('../', import.meta.url);
  const suites = {
    'apps/server/src': 'server',
    'apps/web/src': 'web-time-zones',
    'e2e/tests': 'e2e-shard',
  };
  let seen = 0;
  for (const [dir, gate] of Object.entries(suites))
    for (const name of readdirSync(new URL(dir, root), { recursive: true })) {
      if (!/\.tsx?$/.test(name)) continue;
      const source = readFileSync(new URL(`${dir}/${name}`, root), 'utf8');
      for (const [, app, path] of source.matchAll(
        /['"`](?:\.\.\/)+(?:apps\/)?(?:(web|server|clipper)\/(?=src|public|demo|scripts)|(?=(?:docs|relay|deploy)\/))([^'"`$]+)/g,
      )) {
        const file = app ? `apps/${app}/${path}` : path;
        seen++;
        assert.ok(runs(file).includes(gate), `${dir}/${name} reads ${file}: add it to AFFECTS`);
      }
    }
  assert.ok(seen >= 8, `only ${seen} found: the pattern no longer matches`);
});

test('All checks accepts the skips of a pull request only as planned', async () => {
  const { skip } = await planDiff(['apps/web/src/App.tsx']);
  assert.deepEqual(gateProblems(needs(skip), pr), []);
  assert.deepEqual(gateProblems(needs(skip, { 'e2e-shard': 'skipped' }), pr), [
    'e2e-shard: skipped, but not by the plan',
  ]);
  assert.deepEqual(gateProblems(needs(skip, { image: 'failure', proxy: 'skipped' }), pr), [
    'image: failure',
    'proxy: skipped, but not by the plan',
  ]);
});

test('the tests that skip their timings while coverage is measured run again without it', () => {
  const root = new URL('../', import.meta.url);
  const timed = [
    'apps/web',
    'apps/clipper',
    ...readdirSync(new URL('packages', root)).map((name) => `packages/${name}`),
  ].flatMap((dir) =>
    readdirSync(new URL(`${dir}/src`, root), { recursive: true })
      .filter((name) => /\.test\.tsx?$/.test(name))
      .map((name) => `src/${name.replaceAll('\\', '/')}`)
      .filter((name) =>
        /INKADRA_COVERAGE|performance\.now\(\)/.test(
          readFileSync(new URL(`${dir}/${name}`, root), 'utf8'),
        ),
      ),
  );
  const step = jobs.checks.match(/name: Timed tests[\s\S]*?(?=\n {6}- )/)[0];
  assert.deepEqual([...step.matchAll(/src\/\S+/g)].map((m) => m[0]).sort(), timed.sort());
});
