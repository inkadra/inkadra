import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const DECISIONS_DIR = new URL('../docs/decisions/', import.meta.url);

// The records whose numbers were given twice before this check; cited by number and slug
// (docs/decisions/README.md). Every other number belongs to one record only.
const SHARED = {
  '0025': ['0025-classification-catalogs.md', '0025-instance-administration.md'],
  '0054': ['0054-design-previews.md', '0054-todo-assignments.md'],
  '0069': ['0069-in-app-feedback.md', '0069-richer-character-sheet.md'],
  '0071': ['0071-simpler-set-plan.md', '0071-storyboard-catalogs.md'],
  '0077': ['0077-moodboard-groups.md', '0077-removed-assignees-are-corrected.md'],
  '0104': ['0104-hand-checked-strokes.md', '0104-set-plan-v2.md'],
  '0124': ['0124-home-inbox-projects.md', '0124-settings-redesign.md'],
};

test('a new decision takes a number no other decision has', () => {
  const byNumber = {};
  for (const name of readdirSync(DECISIONS_DIR).sort()) {
    if (!/^\d{4}-.+\.md$/.test(name)) continue;
    const number = name.slice(0, 4);
    byNumber[number] = [...(byNumber[number] ?? []), name];
  }
  const shared = Object.fromEntries(
    Object.entries(byNumber).filter(([, files]) => files.length > 1),
  );
  assert.deepEqual(shared, SHARED);
});

test('every decision is listed in docs/decisions/README.md and relative links resolve', () => {
  const readme = readFileSync(new URL('README.md', DECISIONS_DIR), 'utf8');
  const files = readdirSync(DECISIONS_DIR).sort();
  const decisions = files.filter((name) => /^\d{4}-.+\.md$/.test(name));
  const unindexed = decisions.filter((name) => !readme.includes(`(${name})`));
  assert.deepEqual(unindexed, []);

  const broken = [];
  for (const name of files.filter((file) => file.endsWith('.md'))) {
    const fileUrl = new URL(name, DECISIONS_DIR);
    const content = readFileSync(fileUrl, 'utf8');
    for (const match of content.matchAll(/\[[^\]]*\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
      const target = match[1];
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      if (!existsSync(new URL(target, fileUrl))) broken.push(`${name} -> ${target}`);
    }
  }
  assert.deepEqual(broken, []);
});
