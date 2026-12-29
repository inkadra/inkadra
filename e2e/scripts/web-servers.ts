// Decides whether Playwright needs the optional Vite dev server or demo server for a given CLI
// invocation, so shards and browser projects that never touch those specs skip starting them.
export const viteSpecs = [
  'date-field.spec.ts',
  'map-dialog.spec.ts',
  'office-layout.spec.ts',
  'toolbar-layout.spec.ts',
  'viewer-layout.spec.ts',
] as const;

export const demoSpecs = ['demo.spec.ts'] as const;

export const viteProjects = new Set([
  'chromium',
  'firefox-smoke',
  'webkit-smoke',
  'dates-los-angeles',
]);

export const demoProjects = new Set(['chromium']);

const playwrightValueFlags = new Set([
  '-c',
  '--config',
  '-g',
  '--grep',
  '-G',
  '--grep-invert',
  '--reporter',
  '--add-reporter',
  '--output',
  '--shard',
  '--timeout',
  '--global-timeout',
  '-j',
  '--workers',
  '--retries',
  '--repeat-each',
  '--max-failures',
  '--trace',
  '--ui-host',
  '--ui-port',
  '--tsconfig',
  '--test-list',
  '--test-list-invert',
  '--last-failed-file',
  '--run-agents',
  '--update-source-method',
  '--browser',
  '--channel',
]);

export function parsePlaywrightArgs(argv: string[]) {
  const projects: string[] = [];
  const fileArgs: string[] = [];
  let afterDash = false;
  const raw = argv.slice(2);
  const start = raw[0] === 'test' || raw[0] === 'list' ? 1 : 0;
  for (let i = start; i < raw.length; i++) {
    const arg = raw[i];
    if (!arg) continue;
    if (afterDash) {
      fileArgs.push(arg);
    } else if (arg === '--') {
      afterDash = true;
    } else if (arg.startsWith('--project=')) {
      projects.push(arg.slice('--project='.length));
    } else if (arg === '--project') {
      const next = raw[i + 1];
      if (next) {
        projects.push(next);
        i++;
      }
    } else if (arg.startsWith('-')) {
      if (!arg.includes('=') && playwrightValueFlags.has(arg)) i++;
    } else {
      fileArgs.push(arg);
    }
  }
  return { projects, fileArgs };
}

function matchesAnySpec(fileArgs: string[], specs: readonly string[], testsDir: string) {
  return fileArgs.some((arg) => {
    const pattern = arg.replace(/:\d+(?::\d+)?$/, '');
    try {
      const re = new RegExp(pattern, 'i');
      return specs.some((spec) => re.test(`${testsDir}${spec}`));
    } catch {
      return specs.some((spec) => `${testsDir}${spec}`.includes(pattern));
    }
  });
}

function matchesProject(pattern: string, allowedProjects: ReadonlySet<string>) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*');
  const re = new RegExp(`^${escaped}$`, 'i');
  for (const project of allowedProjects) {
    if (re.test(project)) return true;
  }
  return false;
}

export function needsOptionalServer(
  envValue: string | undefined,
  allowedProjects: ReadonlySet<string>,
  specs: readonly string[],
  parsed: { projects: string[]; fileArgs: string[] },
  testsDir: string,
) {
  if (envValue === '1') return true;
  if (envValue === '0') return false;
  if (
    parsed.projects.length > 0 &&
    !parsed.projects.some((p) => matchesProject(p, allowedProjects))
  ) {
    return false;
  }
  if (parsed.fileArgs.length > 0) return matchesAnySpec(parsed.fileArgs, specs, testsDir);
  return true;
}
