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

/** The run of the merge queue that tested exactly this commit and passed, if any. */
export function provenRun(runs, sha) {
  return runs.find(
    (run) =>
      run.event === 'merge_group' &&
      run.head_sha === sha &&
      run.head_branch?.startsWith('gh-readonly-queue/main/') &&
      run.path === '.github/workflows/ci.yml' &&
      run.status === 'completed' &&
      run.conclusion === 'success',
  );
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
      const office = (await changedFiles()).some((file) => OFFICE.includes(file));
      return { skip: [], proven: false, office, reason: 'a pull request runs every gate' };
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
  const maySkip = isMainPush(context) && planned?.result === 'success';
  const skip = maySkip ? JSON.parse(planned.outputs.skip) : [];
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
