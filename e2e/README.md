# End-to-end tests

Playwright against the built server in all-in-one mode: `pnpm build`, then `pnpm test:e2e`.
They need Postgres (`DATABASE_URL`, an empty database) and Valkey or Redis (`REDIS_URL`); see
`playwright.config.ts`. The load tests run on their own with `pnpm test:perf`.

**Shards.** CI assigns whole spec files to seven runners by recorded duration (longest first,
then the lightest runner), using `node scripts/e2e-shards.mjs 1 7` to produce the exact-path
CLI filters for `pnpm test:e2e`. `scripts/e2e-durations.mjs` records seconds per file from CI
logs; new files use the median duration. See its comment to refresh the table. Perf specs stay
excluded. Playwright's `chromium` project dependency runs all of `first-run.spec.ts` first on
each empty database, even with CLI file filters. Specs may rely on its administrator Giulia
Bianchi (`giulia@example.com`), the project "Ultima corsa" and its board story (including the
notes "Sopralluogo al porto" and "Casting comparse"), never on another spec. The nightly CI run
deals the specs to the shards at random (`E2E_SHARD_SEED`, printed in the log; rerun a shard with
`E2E_SHARD_SEED=<seed> node scripts/e2e-shards.mjs <n> 7`), so a spec that needs another one's
data fails there.

**Browsers and time zones.** The `firefox-smoke` and `webkit-smoke` projects run a smoke subset
(sign-in, board, upload, export, guest link, date field) in Europe/Rome, and
`dates-los-angeles` runs the date-heavy specs in America/Los_Angeles: run one with
`pnpm --filter @inkadra/e2e exec playwright test --project=<name>` on an empty database. CI
runs each on its own database. Independent shell and upload regressions
live in `shell-and-uploads.spec.ts` and run once.

**Password reset and OIDC.** `password-reset.spec.ts` and `oidc-sign-in.spec.ts` run in the
`auth-providers` project, which CI runs on its own database. With `E2E_AUTH_PROVIDERS=1` the
config starts two local stand-ins, both plain Node with no container: `scripts/mail-sink.mjs`
(SMTP on `E2E_SMTP_PORT`, 3125; the mail as JSON at `E2E_MAIL_PORT`, 3126, `/messages?to=`) and
`scripts/oidc-provider.mjs` (an OpenID provider on `E2E_OIDC_PORT`, 3127, whose sign-in page
asks who you are), and gives the server `SMTP_URL` and `OIDC_*` for them. Run it locally on an
empty database:
`E2E_AUTH_PROVIDERS=1 pnpm --filter @inkadra/e2e exec playwright test --project=auth-providers`.
Without the variable the specs are skipped: mail turns the sign-in page to links by email first,
which the other specs don't expect.

**Service worker network events.** `playwright.config.ts` sets
`PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS=1` for every Chromium test, so that
`setOffline()` and `route()` also reach the requests of the service worker and of its script,
as a real outage or deploy would (`tests/pwa.spec.ts` relies on it). No other spec depends on
it. The flag is experimental: after a Playwright upgrade, check that `pwa.spec.ts` still
passes, and that its behaviour has not changed for the other specs.

## Review screenshots

Review captures go to `e2e/test-results/screenshots/` (already ignored by Git), never to
`docs/screenshots/`. Playwright clears `test-results` at the start of a run; keep any captures
you need privately before running it again. Documentation captures in `docs/screenshots/readme`
and `docs/screenshots/guide` still come from `pnpm --filter @inkadra/e2e screenshots`.

- Frame grab: `pnpm --filter @inkadra/e2e exec playwright test --config frame-grab.config.ts
  --project chromium`, with a unique `E2E_PORT`, disposable Postgres/Valkey URLs and
  `CSP_ENFORCE=true`.
- Choice controls: run `ui-controls.spec.ts` after `first-run.spec.ts`.
- Select controls: set `SELECT_SCREENSHOTS=1` when running `storyboard.spec.ts` and
  `pdf-export.spec.ts` after `first-run.spec.ts` on a fresh e2e instance.
