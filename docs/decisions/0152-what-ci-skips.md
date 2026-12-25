# 0152 · What CI skips, and how the skip is checked

Accepted, 2026-12-25.

## Context

GitHub runs 20 jobs of the organisation at once, and one run of CI asked for more than that: with
a few pull requests open, most of the wait was a queue. The merge queue tests the very commit that
lands on `main`, and the push then ran every gate again on it before publishing the image.

## Decision

**One job plans, one job checks.** `plan` lists the gates a run may skip, and **All checks** accepts
a skipped gate only if it is on that list: a gate skipped because the job before it failed, or
because the plan itself failed, is red. Both are `scripts/ci-plan.mjs`, with tests. An error skips
nothing.

**A push to `main` skips every gate when the merge queue passed that exact commit**: its last run
of `ci.yml` completed green. A commit without one (a direct push) runs everything, and so does a
run started again with "Re-run all jobs". The image is built,
tried and scanned by the publishing jobs as before. Pull requests cannot read the caches of the
merge queue, so such a push refreshes those of `main` in a job that nothing waits for.

**A pull request skips the gates its diff cannot affect.** A table in the script gives the gates of
each folder: documentation runs the lint, the unit tests and the short checks; the web app skips
the server suites and the upgrades. A path the table does not know (packages, the lockfile, root
configuration, workflows, scripts, any `package.json`) runs everything. A test finds the files a
suite reads from another folder, such as the release notes, and fails if the table misses one. The
merge queue runs everything, so nothing reaches `main` on the table's word alone.

**One runner for the short checks.** The secret scan, the workflow lint, the advisories, the Compose
files and the relay share the job `quick`; the browser smoke tests and the projects that need
another server configuration share two runners, each project on its own database; both extra time
zones share one. Each check stays a step or an error line of its own and runs after another failed.

**Unit tests run once, measured.** Coverage slows them down, so their limit is 20 s instead of 5 s:
the few files that assert on time run again without it.

**Always in full:** the merge queue, tags, the nightly run and manual runs. **All checks** refuses a
skip there, whatever the plan says.
