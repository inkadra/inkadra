// SPDX-License-Identifier: AGPL-3.0-only
import { sql } from 'drizzle-orm';
import type { Database } from '../db/client.ts';

export async function database(db: Database) {
  try {
    const [row] = await db.execute<{ version: string; size: string; connections: number }>(sql`
      select current_setting('server_version') as version,
        pg_database_size(current_database())::text as size,
        (select count(*)::int from pg_stat_activity where datname = current_database()) as connections`);
    return {
      ok: true,
      version: row ? `PostgreSQL ${row.version.split(' ')[0]}` : null,
      size: row ? Number(row.size) : null,
      connections: row?.connections ?? null,
    };
  } catch {
    return { ok: false, version: null, size: null, connections: null };
  }
}
