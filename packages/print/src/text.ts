// SPDX-License-Identifier: MPL-2.0
import type { FontWeight, Measure, Op, Page } from './ops.ts';

export interface TextStyle {
  size: number;
  weight: FontWeight;
  color: string;
  /** Distance between baselines; defaults to 1.35 × size. */
  leading?: number;
}

const ELLIPSIS = '…';

/**
 * Lines of `text` no wider than `width`: breaks at spaces, keeps the person's line breaks and
 * splits a word longer than a line. With `maxLines`, the last kept line ends with an ellipsis.
 */
export function wrapText(
  text: string,
  width: number,
  size: number,
  weight: FontWeight,
  measure: Measure,
  maxLines = Number.POSITIVE_INFINITY,
): string[] {
  const limit = Number.isFinite(maxLines) ? Math.floor(maxLines) : Number.POSITIVE_INFINITY;
  if (!(limit > 0)) return [];
  const fits = (s: string) => measure(s, size, weight) <= width;
  const lines: string[] = [];
  let overflow = false;
  outer: for (const paragraph of text.replace(/\r\n?/g, '\n').split('\n')) {
    const words = paragraph.split(/[ \t]+/).filter(Boolean);
    if (words.length === 0) {
      if (lines.length < limit) lines.push('');
      continue;
    }
    if (lines.length >= limit) {
      overflow = true;
      break;
    }
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (fits(candidate)) {
        line = candidate;
        continue;
      }
      if (line) {
        lines.push(line);
        if (lines.length >= limit) {
          overflow = true;
          break outer;
        }
      }
      line = '';
      let rest = [...word];
      // A word wider than the line is cut where it stops fitting, by code point so surrogate pairs
      // stay intact and every iteration advances by at least one code point.
      while (rest.length > 1 && !fits(rest.join(''))) {
        let lo = 1;
        let hi = rest.length - 1;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (fits(rest.slice(0, mid).join(''))) lo = mid;
          else hi = mid - 1;
        }
        lines.push(rest.slice(0, lo).join(''));
        rest = rest.slice(lo);
        if (lines.length >= limit) {
          overflow = true;
          break outer;
        }
      }
      line = rest.join('');
    }
    lines.push(line);
  }
  if (!overflow) {
    while (lines.length > 1 && lines.at(-1) === '') lines.pop();
    return lines;
  }
  const kept = lines.slice(0, limit);
  kept[kept.length - 1] = ellipsize(`${kept.at(-1)}${ELLIPSIS}`, width, size, weight, measure);
  return kept;
}

/** The text cut to `width`, ending with an ellipsis when it was cut. */
export function ellipsize(
  text: string,
  width: number,
  size: number,
  weight: FontWeight,
  measure: Measure,
): string {
  if (measure(text, size, weight) <= width) return text;
  const chars = [...(text.endsWith(ELLIPSIS) ? text.slice(0, -1) : text)];
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measure(`${chars.slice(0, mid).join('').trimEnd()}${ELLIPSIS}`, size, weight) <= width)
      lo = mid;
    else hi = mid - 1;
  }
  const kept = chars.slice(0, lo).join('').trimEnd();
  return kept ? `${kept}${ELLIPSIS}` : '';
}

/**
 * Text operations for a block whose first line's top sits at `top`. Returns the operations
 * and the y just below the last line.
 */
export function textBlock(
  lines: readonly string[],
  x: number,
  top: number,
  style: TextStyle,
): { ops: Op[]; bottom: number } {
  const leading = style.leading ?? style.size * 1.35;
  // Inter's ascent is about 0.97 em; the baseline of the first line sits that far below the top
  // of the line box, centred in the leading.
  const first = top + (leading - style.size) / 2 + style.size * 0.8;
  const ops: Op[] = lines.map((text, i) => ({
    kind: 'text',
    x,
    y: first + i * leading,
    text,
    size: style.size,
    weight: style.weight,
    color: style.color,
  }));
  return {
    ops: ops.filter((op) => op.kind !== 'text' || op.text !== ''),
    bottom: top + lines.length * leading,
  };
}

export function lineHeight(style: TextStyle): number {
  return style.leading ?? style.size * 1.35;
}

/** A few characters of the pages' texts that the font cannot draw (they print as boxes). */
export function missingGlyphs(pages: readonly Page[], covers: (ch: string) => boolean, max = 6) {
  const found = new Set<string>();
  const walk = (ops: readonly Op[]) => {
    for (const op of ops) {
      if (found.size >= max) return;
      if (op.kind === 'clip') walk(op.ops);
      if (op.kind !== 'text') continue;
      for (const ch of op.text) {
        if (!covers(ch)) found.add(ch);
        if (found.size >= max) return;
      }
    }
  };
  for (const page of pages) walk(page.ops);
  return [...found];
}
