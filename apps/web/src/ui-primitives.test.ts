import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...tsxFiles(full));
    else if (entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx')) out.push(full);
  }
  return out;
}

describe('packages/ui primitive usage in apps/web', () => {
  const files = tsxFiles(__dirname);

  it('uses Button from @inkadra/ui instead of raw <button className="ink-btn ...">', () => {
    const violations: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      if (/<button\b[^>]*\bink-btn\b/s.test(source)) violations.push(file);
    }
    expect(violations).toEqual([]);
  });

  it('uses Switch from @inkadra/ui instead of raw role="switch"', () => {
    const violations: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      if (/<[a-z][^>]*\brole\s*=\s*["']switch["']/s.test(source)) violations.push(file);
    }
    expect(violations).toEqual([]);
  });
});
