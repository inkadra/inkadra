// Which jobs of ci.yml a run may skip, and whether the skips it ends with are those (decision 0152).
// `node scripts/ci-plan.mjs plan` writes the outputs of the `plan` job, `gate` is **All checks**.
// Anything unexpected (an error, an unknown event) skips nothing.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

/** The jobs **All checks** needs besides `plan`; ci-plan.test.mjs compares them with ci.yml. */
export const GATES = [
  'tests',
  'server-coverage',
  'e2e',
  'e2e-browsers',
  'web-time-zones',
  'relay',
  'perf',
  'secrets',
  'audit',
  'workflows',
  'image',
  'proxy',
  'data-dir',
  'compose',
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

const isMainPush = ({ event, ref }) => event === 'push' && ref === 'refs/heads/main';

/** `queueRuns` lists the merge queue's runs of a commit. */
export async function plan(context, { queueRuns }) {
  const everything = (reason) => ({ skip: [], proven: false, reason });
  try {
    if (isMainPush(context)) {
      const run = provenRun(await queueRuns(context.sha), context.sha);
      return run
        ? {
            skip: GATES,
            proven: true,
            reason: `the merge queue passed this commit: ${run.html_url}`,
          }
        : everything('no green merge queue run of this commit');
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const context = {
    event: process.env.GITHUB_EVENT_NAME,
    ref: process.env.GITHUB_REF,
    sha: process.env.GITHUB_SHA,
  };
  if (process.argv[2] === 'plan') {
    const { skip, proven, reason } = await plan(context, { queueRuns });
    console.log(`${reason}\nSkipped: ${skip.join(', ') || 'nothing'}`);
    appendFileSync(process.env.GITHUB_OUTPUT, `skip=${JSON.stringify(skip)}\nproven=${proven}\n`);
  } else if (process.argv[2] === 'gate') {
    const needs = JSON.parse(process.env.NEEDS);
    for (const [job, { result }] of Object.entries(needs)) console.log(`${job}: ${result}`);
    const problems = gateProblems(needs, context);
    for (const problem of problems) console.log(`::error::${problem}`);
    process.exitCode = problems.length ? 1 : 0;
  } else throw new Error('Usage: ci-plan.mjs plan|gate');
}
