import { describe, expect, it } from 'vitest';
import {
  applyWorkerEnv,
  workerDatabaseName,
  workerDatabaseUrl,
  workerRedisUrl,
} from './test-worker-env.ts';

describe('test-worker-env', () => {
  it('derives an isolated database name and URL per pool worker', () => {
    const base = 'postgres://inkadra:inkadra@localhost:5432/inkadra';
    expect(workerDatabaseName(base, 1)).toBe('inkadra_w1');
    expect(workerDatabaseName(base, 4)).toBe('inkadra_w4');
    expect(workerDatabaseUrl(base, '2')).toBe(
      'postgres://inkadra:inkadra@localhost:5432/inkadra_w2',
    );
    // Idempotent if called again inside the same worker process.
    expect(workerDatabaseUrl(workerDatabaseUrl(base, '2'), '2')).toBe(
      'postgres://inkadra:inkadra@localhost:5432/inkadra_w2',
    );
    expect(workerDatabaseUrl(base, undefined)).toBe(base);
  });

  it('derives an isolated Valkey/Redis logical database (1..15) per pool worker', () => {
    const base = 'redis://localhost:6379';
    expect(workerRedisUrl(base, '1')).toBe('redis://localhost:6379/1');
    expect(workerRedisUrl(base, '4')).toBe('redis://localhost:6379/4');
    expect(workerRedisUrl(base, '16')).toBe('redis://localhost:6379/1');
    expect(workerRedisUrl(base, undefined)).toBe(base);
  });

  it('rewrites both env variables when VITEST_POOL_ID is set', () => {
    const env: NodeJS.ProcessEnv = {
      VITEST_POOL_ID: '3',
      DATABASE_URL: 'postgres://inkadra:inkadra@localhost:5432/inkadra',
      REDIS_URL: 'redis://localhost:6379',
    };
    applyWorkerEnv(env);
    expect(env.DATABASE_URL).toBe('postgres://inkadra:inkadra@localhost:5432/inkadra_w3');
    expect(env.REDIS_URL).toBe('redis://localhost:6379/3');
  });
});
