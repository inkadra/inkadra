// The server's test files of one CI shard, dealt by duration like the end-to-end specs: vitest's
// own --shard ignores how long a file takes. Usage: node scripts/server-shards.mjs <shard> <count>
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { assignShards } from './e2e-shards.mjs';
import { durations } from './server-durations.mjs';

export function testFiles() {
  return readdirSync(new URL('../apps/server/', import.meta.url), { recursive: true })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => /\.test\.ts$/.test(file) && !/(^|\/)(node_modules|dist)\//.test(file))
    .sort();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [index, count] = process.argv.slice(2).map(Number);
  const shard = assignShards(testFiles(), durations, count)[index - 1];
  if (!shard) throw new Error('Shard index must be between 1 and the shard count');
  console.log(shard.join('\n'));
}
