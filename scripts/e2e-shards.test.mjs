import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  demoProjects,
  demoSpecs,
  needsOptionalServer,
  parsePlaywrightArgs,
  viteProjects,
  viteSpecs,
} from '../e2e/scripts/web-servers.ts';
import { durations } from './e2e-durations.mjs';
import { assignShards, fileFilter, shuffledShards, specFiles } from './e2e-shards.mjs';

test('longest files go to the lightest shard, with a median for unknown files', () => {
  const weights = { a: 10, b: 6, c: 2 };
  assert.deepEqual(assignShards(['c', 'new', 'a', 'b'], weights, 2), [
    ['a', 'c'],
    ['b', 'new'],
  ]);
  assert.deepEqual(assignShards(['b', 'a'], {}, 2), [['a'], ['b']]);
  assert.throws(() => assignShards(['a'], {}, 0));
  assert.throws(() => assignShards(['a'], {}, 2));
});

test('every normal spec runs exactly once and CLI regexes match only its full path', () => {
  const files = specFiles();
  const shards = assignShards(files, durations, 7);
  assert.deepEqual(shards.flat().sort(), files);
  assert.ok(shards.every((shard) => shard.length > 0));
  assert.ok(
    !files.some(
      (file) =>
        file.includes('/perf/') ||
        file.endsWith('/first-run.spec.ts') ||
        file.endsWith('/password-reset.spec.ts') ||
        file.endsWith('/oidc-sign-in.spec.ts'),
    ),
  );
  const fileSet = new Set(files);
  assert.deepEqual(
    Object.keys(durations).filter((file) => !fileSet.has(file)),
    [],
  );
  for (const file of files) {
    const filter = new RegExp(fileFilter(file));
    assert.deepEqual(
      files.filter((candidate) => filter.test(`/repo/e2e/${candidate}`)),
      [file],
    );
    assert.ok(filter.test(`H:\\repo\\e2e\\${file.replaceAll('/', '\\')}`));
    assert.ok(!filter.test(`/repo/e2e/other-${file}`));
    assert.ok(!filter.test(`/repo/e2e/${file}.bak`));
    assert.ok(!filter.test(`/repo/e2e/${file.replaceAll('.', 'x')}`));
  }
});

test('a seed deals every spec once, the same way each time, differently from another seed', () => {
  const files = specFiles();
  const shards = shuffledShards(files, 7, 42);
  assert.deepEqual(shards.flat().sort(), files);
  assert.deepEqual(shuffledShards(files, 7, 42), shards);
  assert.notDeepEqual(shuffledShards(files, 7, 43), shards);
  assert.ok(shards.every((shard) => shard.length > 0));
});

test('optional E2E servers start only when the project or selected specs use them', () => {
  const testsDir = '/repo/e2e/tests/';
  const check = (args, env = {}) => {
    const parsed = parsePlaywrightArgs(['node', 'playwright', 'test', ...args]);
    return {
      vite: needsOptionalServer(env.E2E_VITE, viteProjects, viteSpecs, parsed, testsDir),
      demo: needsOptionalServer(env.E2E_DEMO, demoProjects, demoSpecs, parsed, testsDir),
    };
  };
  // Default full run starts both.
  assert.deepEqual(check([]), { vite: true, demo: true });
  assert.deepEqual(check(['--project=chromium']), { vite: true, demo: true });
  // Shard with ordinary specs starts neither.
  assert.deepEqual(
    check([
      '--project=chromium',
      fileFilter('tests/home.spec.ts'),
      fileFilter('tests/axe.spec.ts'),
    ]),
    { vite: false, demo: false },
  );
  // Shard containing demo.spec.ts or a Vite spec starts only the matching server.
  assert.deepEqual(check(['--project=chromium', fileFilter('tests/demo.spec.ts')]), {
    vite: false,
    demo: true,
  });
  assert.deepEqual(check(['--project=chromium', fileFilter('tests/toolbar-layout.spec.ts')]), {
    vite: true,
    demo: false,
  });
  assert.deepEqual(check(['--project=chromium', 'tests/demo.spec.ts:42']), {
    vite: false,
    demo: true,
  });
  // Browser/config projects never start demo; only those running date-field.spec.ts start Vite.
  for (const project of ['firefox-smoke', 'webkit-smoke', 'dates-los-angeles']) {
    assert.deepEqual(check([`--project=${project}`]), { vite: true, demo: false }, project);
  }
  for (const project of ['managed-limits', 'auth-providers', 'perf']) {
    assert.deepEqual(check([`--project=${project}`]), { vite: false, demo: false }, project);
  }
  // Value flags must not be misread as spec filters, and --project matches case-insensitively with *.
  assert.deepEqual(check(['-G', 'pdf']), { vite: true, demo: true });
  assert.deepEqual(check(['--add-reporter', 'json']), { vite: true, demo: true });
  assert.deepEqual(check(['--project=*smoke']), { vite: true, demo: false });
  assert.deepEqual(check(['--project=Chromium']), { vite: true, demo: true });
  // Explicit env overrides win.
  assert.deepEqual(check(['--project=perf'], { E2E_VITE: '1', E2E_DEMO: '1' }), {
    vite: true,
    demo: true,
  });
  assert.deepEqual(check(['--project=chromium'], { E2E_VITE: '0', E2E_DEMO: '0' }), {
    vite: false,
    demo: false,
  });
});
