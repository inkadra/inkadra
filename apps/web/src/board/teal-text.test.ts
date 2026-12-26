// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { type ColorToken, dark, light } from '@inkadra/ui/tokens';
import { describe, expect, it } from 'vitest';
import { contrast } from './theme.ts';

/** The colour `rule` gives its text in `file`, on `theme`: a token, or a mix of two. */
function textColour(file: string, rule: string, theme: Record<ColorToken, string>): string {
  const css = readFileSync(new URL(file, import.meta.url), 'utf8');
  const body = css.split(`\n${rule} {`)[1]?.split('}')[0] ?? '';
  const value = body.match(/(?:^|\s)(?:color|--block-fg): ([^;]+);/)?.[1] ?? '';
  const [a, b] = [...value.matchAll(/var\(--ink-([a-z-]+)\)/g)].map(
    (m) => theme[m[1] as ColorToken],
  );
  if (!a) throw new Error(`No colour in ${rule}`);
  if (!b) return a;
  const share = Number(value.match(/(\d+)%/)?.[1]) / 100;
  const part = (hex: string, at: number) => Number.parseInt(hex.slice(at, at + 2), 16);
  const mixed = [1, 3, 5].map((at) => Math.round(part(a, at) * share + part(b, at) * (1 - share)));
  return `#${mixed.map((n) => n.toString(16).padStart(2, '0')).join('')}`;
}

describe.each([
  ['light', light],
  ['dark', dark],
] as const)('small text on the teal tag background, %s theme', (_, theme) => {
  it.each([
    ['./film/schedule.css', '.schedule__block--scene .schedule__block-meta'],
    ['./film/schedule.css', '.schedule__type--scene'],
    ['./film/needed.css', '.needed-kind--equipment'],
    ['./board.css', '.fbadge--image'],
  ])('%s %s reads at 4.5:1', (file, rule) => {
    expect(contrast(textColour(file, rule, theme), theme['tag-teal-bg'])).toBeGreaterThanOrEqual(
      4.5,
    );
  });
});
