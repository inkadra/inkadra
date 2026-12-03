import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * review.css is loaded by the components that import it, not by the app: a screen that uses its
 * classes without importing it renders them unstyled until a board has loaded the sheet
 * (in-app report 31, the Inbox's "Mark all as read").
 */
const src = fileURLToPath(new URL('../', import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return /\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name) ? [path] : [];
  });
}

describe('review.css', () => {
  it('or review-link.css is imported by every component that uses review-link or review-error', () => {
    const missing = files(src).filter((path) => {
      const code = readFileSync(path, 'utf8');
      return (
        /["'`][^"'`\n]*\breview-(link|error)\b/.test(code) &&
        !/^import\s+['"][^'"]*review(-link)?\.css['"]/m.test(code)
      );
    });
    expect(missing).toEqual([]);
  });
});
