import { createDatabase } from './db/client.ts';
import { mediaTools } from './media/tools.ts';
import { missingTestEnv } from './test-env.ts';
import { SERVER_TEST_WORKERS, workerDatabaseName } from './test-worker-env.ts';

export default async function checkTestEnv() {
  const missing = missingTestEnv(process.env, await mediaTools());
  if (missing.length) {
    throw new Error(
      `CI must not skip the server suites: missing ${missing.join(', ')}. Set them in .github/workflows/ci.yml.`,
    );
  }
  const url = process.env.DATABASE_URL;
  if (!url) return;
  const names = Array.from({ length: SERVER_TEST_WORKERS }, (_, i) =>
    workerDatabaseName(url, i + 1),
  );
  const { sql } = createDatabase(url, 1);
  try {
    for (const name of names) {
      await sql.unsafe(`drop database if exists "${name}" with (force)`);
      await sql.unsafe(`create database "${name}"`);
    }
  } finally {
    await sql.end({ timeout: 2 });
  }
  return async () => {
    const cleanup = createDatabase(url, 1);
    try {
      const rows = await cleanup.sql<{ datname: string }[]>`
        select datname from pg_database where not datistemplate
      `;
      const prefixes = names.map((n) => `${n}_`);
      const targets = rows
        .map((r) => r.datname)
        .filter((d) => names.includes(d) || prefixes.some((p) => d.startsWith(p)));
      for (const name of targets) {
        await cleanup.sql.unsafe(`drop database if exists "${name}" with (force)`);
      }
    } finally {
      await cleanup.sql.end({ timeout: 2 });
    }
  };
}
