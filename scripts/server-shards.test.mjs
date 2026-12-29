import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { assignShards } from './e2e-shards.mjs';
import { durations } from './server-durations.mjs';
import { testFiles } from './server-shards.mjs';

const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');

test('every server test file runs in one shard, and its name selects only itself', () => {
  const files = testFiles();
  assert.ok(files.length > 100);
  for (const count of [2, 3])
    assert.deepEqual(assignShards(files, durations, count).flat().sort(), files);
  // vitest takes a file whose path contains the argument.
  for (const file of files)
    assert.deepEqual(
      files.filter((other) => `/repo/apps/server/${other}`.includes(file)),
      [file],
    );
});

test('CI runs every shard of each PostgreSQL', () => {
  const rows = [...ci.matchAll(/\{ postgres: (\d+), shard: (\d+), shards: (\d+) \}/g)];
  for (const [postgres, count] of [
    ['19', 3],
    ['16', 2],
  ]) {
    const shards = rows.filter((row) => row[1] === postgres);
    assert.deepEqual(
      shards.map((row) => [Number(row[2]), Number(row[3])]),
      Array.from({ length: count }, (_, i) => [i + 1, count]),
    );
  }
});
