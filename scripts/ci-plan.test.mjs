import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { GATES, gateProblems, plan } from './ci-plan.mjs';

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
});

test('a pull request that touches the Office sandbox, or an unreadable diff, converts a document', async () => {
  assert.equal((await planDiff(['apps/server/src/media/office.ts'])).office, true);
  assert.equal((await planDiff(['apps/server/src/media/worker.ts'])).office, false);
  const unread = await plan({ event: 'pull_request' }, { changedFiles: () => assert.fail('git') });
  assert.deepEqual([unread.skip, unread.office], [[], true]);
});
