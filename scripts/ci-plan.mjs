// Which jobs of ci.yml a run may skip, and whether the skips it ends with are those (decision 0152).
// `node scripts/ci-plan.mjs plan` writes the outputs of the `plan` job, `gate` is **All checks**.
// Anything unexpected (an error, an unknown event) skips nothing.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

/** The jobs **All checks** needs besides `plan`; ci-plan.test.mjs compares them with ci.yml. */
export const GATES = [
  'quick',
  'checks',
  'server',
  'server-coverage',
  'web-time-zones',
  'build-e2e',
  'e2e-shard',
  'e2e-browsers',
  'perf',
  'image',
  'proxy',
  'data-dir',
  'postgres-upgrade',
  'release-upgrade',
  'scan',
];

/** The last run of the merge queue that tested exactly this commit, if it passed. */
export function provenRun(runs, sha) {
  const [last] = runs
    .filter(
      (run) =>
        run.event === 'merge_group' &&
        run.head_sha === sha &&
        run.head_branch?.startsWith('gh-readonly-queue/main/') &&
        run.path === '.github/workflows/ci.yml',
    )
    .sort((a, b) => b.run_number - a.run_number);
  return last?.status === 'completed' && last.conclusion === 'success' ? last : undefined;
}

const SERVER = ['server', 'server-coverage'];
const E2E = ['build-e2e', 'e2e-shard', 'e2e-browsers', 'perf'];
const IMAGE = ['image', 'proxy'];
/** What a change of the server or the deployment files can break, and one of the web app cannot. */
const INSTALL = ['data-dir', 'scan', 'postgres-upgrade', 'release-upgrade'];

/**
 * The gates a changed path can affect, by its first matching prefix, besides `quick` and `checks`,
 * which every pull request runs (they read the whole repository). A path that matches none runs
 * everything: packages, the lockfile, root configuration, the workflows and scripts.
 */
const AFFECTS = [
  // Read by a server test too (plan-sheet.test.ts).
  ['apps/web/src/board/export/golden/', GATES],
  ['apps/web/', ['web-time-zones', ...E2E, ...IMAGE]],
  ['apps/server/', [...SERVER, ...E2E, ...IMAGE, ...INSTALL]],
  ['apps/clipper/', []], // Built and packaged in checks; merge_group and nightly run all gates.
  ['e2e/', E2E],
  ['relay/test/fixtures/', SERVER], // The report both sides agree on.
  ['relay/', []],
  ['deploy/', [...SERVER, ...IMAGE, ...INSTALL]], // The server tests start its RustFS.
  ['compose.yaml', [...SERVER, ...IMAGE, ...INSTALL]],
  ['.env.example', [...SERVER, ...IMAGE, ...INSTALL]],
  ['docs/releases/', [...SERVER, ...IMAGE]], // In the image, served by the server.
  ['docs/assets/', E2E],
  ['docs/', []],
  ['scripts/contract-breaks.json', []], // Read only by scripts/contract-check.mjs in checks.
  ['README.md', []],
  ['CONTRIBUTING.md', []],
  ['SECURITY.md', []],
  ['AGENTS.md', []],
  ['CLAUDE.md', []],
];

/** The gates none of the changed paths can affect. */
export function unaffected(files) {
  if (!files.length) return []; // Nothing to judge by.
  const run = new Set(['quick', 'checks']);
  for (const file of files) {
    // A manifest changes dependencies, wherever it is.
    const rule = file.endsWith('package.json')
      ? undefined
      : AFFECTS.find(([path]) => (path.endsWith('/') ? file.startsWith(path) : file === path));
    for (const job of rule?.[1] ?? GATES) run.add(job);
  }
  return GATES.filter((job) => !run.has(job));
}

/** A change to one of these runs a real conversion on the pull request (job office-sandbox). */
const OFFICE = [
  '.github/workflows/ci.yml',
  'scripts/ci-plan.mjs',
  'scripts/test-office.sh',
  'scripts/bwrap-apparmor.sh',
  'deploy/office-seccomp.json',
  'apps/server/src/media/office.ts',
  'apps/server/src/media/seccomp.ts',
];

const isMainPush = ({ event, ref }) => event === 'push' && ref === 'refs/heads/main';

/** `queueRuns` lists the merge queue's runs of a commit, `changedFiles` the paths of the diff. */
export async function plan(context, { queueRuns, changedFiles }) {
  const isPullRequest = context.event === 'pull_request';
  const everything = (reason) => ({ skip: [], proven: false, office: isPullRequest, reason });
  try {
    if (isMainPush(context)) {
      if (context.attempt > 1) return everything('a run started again is a full one');
      const run = provenRun(await queueRuns(context.sha), context.sha);
      return run
        ? {
            skip: GATES,
            proven: true,
            office: false,
            reason: `the merge queue passed this commit: ${run.html_url}`,
          }
        : everything('no green merge queue run of this commit');
    }
    if (isPullRequest) {
      const files = await changedFiles();
      return {
        skip: unaffected(files),
        proven: false,
        office: files.some((file) => OFFICE.includes(file)),
        reason: `the gates that ${files.length} changed files can affect`,
      };
    }
    return everything(`every ${context.event} run is a full one`);
  } catch (error) {
    return everything(`the plan failed (${error.message})`);
  }
}

/** One line per gate that neither passed nor was skipped by the plan. */
export function gateProblems(needs, context) {
  const { plan: planned, ...gates } = needs;
  // The merge queue, tags, the nightly and manual runs never skip, whatever the plan says.
  const maySkip =
    (isMainPush(context) || context.event === 'pull_request') && planned?.result === 'success';
  const skip = maySkip ? JSON.parse(planned.outputs.skip) : [];
  if (!Array.isArray(skip)) throw new Error('The plan names no list of skipped jobs');
  const problems = planned?.result === 'success' ? [] : [`plan: ${planned?.result}`];
  for (const [job, { result }] of Object.entries(gates)) {
    if (result === 'success' || (result === 'skipped' && skip.includes(job))) continue;
    problems.push(
      result === 'skipped' ? `${job}: skipped, but not by the plan` : `${job}: ${result}`,
    );
  }
  return problems;
}

async function queueRuns(sha) {
  const path = `repos/${process.env.GITHUB_REPOSITORY}/actions/workflows/ci.yml/runs?event=merge_group&head_sha=${sha}&per_page=100`;
  for (let attempt = 1; ; attempt++) {
    const runs = JSON.parse(
      execFileSync('gh', ['api', path], { encoding: 'utf8', timeout: 30_000 }),
    ).workflow_runs;
    // The queue merges on All checks, which can be moments before its run counts as completed.
    if (attempt === 4 || !runs.length || runs.every((run) => run.status === 'completed'))
      return runs;
    await sleep(10_000);
  }
}

function changedFiles() {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 26 });
  git('rev-parse', '--verify', 'HEAD^2'); // Fails unless HEAD is the merge commit.
  // Without renames, so a moved file counts at both paths.
  return git('diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD')
    .split('\0')
    .filter(Boolean);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const context = {
    event: process.env.GITHUB_EVENT_NAME,
    ref: process.env.GITHUB_REF,
    sha: process.env.GITHUB_SHA,
    attempt: Number(process.env.GITHUB_RUN_ATTEMPT),
  };
  if (process.argv[2] === 'plan') {
    const { skip, proven, office, reason } = await plan(context, { queueRuns, changedFiles });
    console.log(`${reason}\nSkipped: ${skip.join(', ') || 'nothing'}`);
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `skip=${JSON.stringify(skip)}\nproven=${proven}\noffice=${office}\n`,
    );
  } else if (process.argv[2] === 'gate') {
    const needs = JSON.parse(process.env.NEEDS);
    for (const [job, { result }] of Object.entries(needs)) console.log(`${job}: ${result}`);
    const problems = gateProblems(needs, context);
    for (const problem of problems) console.log(`::error::${problem}`);
    process.exitCode = problems.length ? 1 : 0;
  } else throw new Error('Usage: ci-plan.mjs plan|gate');
}
