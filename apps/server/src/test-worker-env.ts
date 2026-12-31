// Per-worker database and Valkey isolation so server test files run in parallel across Vitest
// forks without stepping on each other's tables, migrations, freshDatabase() suffixes, or queues.

export const SERVER_TEST_WORKERS = 4;

/** Database name for Vitest worker `poolId` (1..SERVER_TEST_WORKERS), derived from `url`. */
export function workerDatabaseName(url: string, poolId: number): string {
  const parsed = new URL(url);
  const base = parsed.pathname.slice(1).replace(/_w\d+$/, '');
  return `${base}_w${poolId}`.replace(/[^a-z0-9_]/gi, '_');
}

/** Rewrites `url` to point at this Vitest worker's own database. */
export function workerDatabaseUrl(url: string, poolId: string | undefined): string {
  const id = Number(poolId);
  if (!Number.isInteger(id) || id < 1) return url;
  const parsed = new URL(url);
  parsed.pathname = `/${workerDatabaseName(url, id)}`;
  return parsed.toString();
}

/** Rewrites `url` to point at this Vitest worker's own Valkey/Redis logical database (1..15). */
export function workerRedisUrl(url: string, poolId: string | undefined): string {
  const id = Number(poolId);
  if (!Number.isInteger(id) || id < 1) return url;
  const parsed = new URL(url);
  parsed.pathname = `/${((id - 1) % 15) + 1}`;
  return parsed.toString();
}

/** Applies per-worker DATABASE_URL and REDIS_URL inside a Vitest fork worker. */
export function applyWorkerEnv(env: NodeJS.ProcessEnv): void {
  const poolId = env.VITEST_POOL_ID;
  if (!poolId) return;
  if (env.DATABASE_URL) env.DATABASE_URL = workerDatabaseUrl(env.DATABASE_URL, poolId);
  if (env.REDIS_URL) env.REDIS_URL = workerRedisUrl(env.REDIS_URL, poolId);
}
