// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import type { Measure } from './ops.ts';
import { ellipsize, missingGlyphs, textBlock, wrapText } from './text.ts';

// Every character is half the font size wide.
const measure: Measure = (text, size) => [...text].length * size * 0.5;

describe('wrapText', () => {
  it('breaks at spaces and keeps line breaks', () => {
    // 10 pt text, 50 pt wide: 10 characters per line.
    expect(wrapText('il treno entra in stazione', 50, 10, 400, measure)).toEqual([
      'il treno',
      'entra in',
      'stazione',
    ]);
    expect(wrapText('uno\ndue', 50, 10, 400, measure)).toEqual(['uno', 'due']);
  });

  it('cuts a word longer than a line', () => {
    expect(wrapText('abcdefghijklmnop', 25, 10, 400, measure)).toEqual([
      'abcde',
      'fghij',
      'klmno',
      'p',
    ]);
  });

  it('ends the last kept line with an ellipsis', () => {
    const lines = wrapText('uno due tre quattro cinque sei sette', 40, 10, 400, measure, 2);
    expect(lines).toHaveLength(2);
    expect(lines[1]?.endsWith('…')).toBe(true);
    expect(measure(lines[1] ?? '', 10, 400)).toBeLessThanOrEqual(40);
  });

  it('returns one empty line for empty text', () => {
    expect(wrapText('', 50, 10, 400, measure)).toEqual(['']);
  });

  it('always terminates for narrow or non-positive widths without losing characters', () => {
    let calls = 0;
    const guarded: Measure = (text, size, weight) => {
      calls += 1;
      if (calls > 200) throw new Error('Infinite loop detected in wrapText');
      return measure(text, size, weight);
    };
    expect(wrapText('W', 8, 20, 700, guarded)).toEqual(['W']);
    expect(wrapText('ab\ncd', 0, 10, 400, guarded)).toEqual(['a', 'b', 'c', 'd']);
    expect(wrapText('xyz', -5, 10, 400, guarded)).toEqual(['x', 'y', 'z']);
  });

  it('never splits UTF-16 surrogate pairs when wrapping emoji', () => {
    const hasLoneSurrogate = (s: string) => {
      try {
        encodeURIComponent(s);
        return false;
      } catch {
        return true;
      }
    };
    let calls = 0;
    const guarded: Measure = (text, size, weight) => {
      calls += 1;
      if (calls > 200) throw new Error('Infinite loop detected in wrapText');
      return measure(text, size, weight);
    };
    const wrapped = wrapText('🎬🎥', 4, 10, 400, guarded);
    expect(wrapped).toEqual(['🎬', '🎥']);
    expect(wrapped.some(hasLoneSurrogate)).toBe(false);
  });

  it('handles maxLines edge cases and stops measuring once maxLines is exceeded', () => {
    expect(wrapText('uno\ndue\ntre', 50, 10, 400, measure, 0)).toEqual([]);
    expect(wrapText('', 50, 10, 400, measure, 0)).toEqual([]);
    expect(wrapText('uno\ndue', 50, 10, 400, measure, -1)).toEqual([]);
    expect(wrapText('uno\ndue', 50, 10, 400, measure, Number.NEGATIVE_INFINITY)).toEqual([]);
    expect(wrapText('uno\ndue', 50, 10, 400, measure, Number.NaN)).toEqual([]);
    expect(wrapText('uno\ndue\ntre', 50, 10, 400, measure, 1.9)).toEqual(['uno…']);
    // Exact fit with trailing blank lines does not add an ellipsis.
    expect(wrapText('uno\ndue\n\n\n', 50, 10, 400, measure, 2)).toEqual(['uno', 'due']);
    expect(wrapText('uno\n', 50, 10, 400, measure, 1)).toEqual(['uno']);
    // Content after blank lines past maxLines still triggers ellipsis on the last kept line.
    expect(wrapText('uno\n\n\ndue', 50, 10, 400, measure, 2)).toEqual(['uno', '…']);
    expect(wrapText('uno\n\ndue', 50, 10, 400, measure, 1)).toEqual(['uno…']);
    expect(wrapText('uno\ndue\ntre', 50, 10, 400, measure, 3)).toEqual(['uno', 'due', 'tre']);

    // Stops early on very long text with small maxLines: measure() calls stay bounded.
    let calls = 0;
    const counted: Measure = (text, size, weight) => {
      calls += 1;
      return measure(text, size, weight);
    };
    const longText = Array.from({ length: 500 }, (_, i) => `parola${i}`).join(' ');
    const lines = wrapText(longText, 50, 10, 400, counted, 3);
    expect(lines).toHaveLength(3);
    expect(lines[2]?.endsWith('…')).toBe(true);
    expect(calls).toBeLessThan(40);

    // Also stops early on a single huge word cut across lines.
    calls = 0;
    const hugeWord = 'a'.repeat(4000);
    const wordLines = wrapText(hugeWord, 25, 10, 400, counted, 2);
    expect(wordLines).toEqual(['aaaaa', 'aaaa…']);
    expect(calls).toBeLessThan(40);
  });
});

describe('ellipsize', () => {
  it('keeps text that fits and cuts text that does not', () => {
    expect(ellipsize('corto', 50, 10, 400, measure)).toBe('corto');
    expect(ellipsize('molto più lungo', 40, 10, 400, measure)).toBe('molto p…');
    expect(ellipsize('', 50, 10, 400, measure)).toBe('');
    expect(ellipsize('a', 4, 10, 400, measure)).toBe('');
    expect(ellipsize('a', 5, 10, 400, measure)).toBe('a');
    expect(ellipsize('ab   ', 15, 10, 400, measure)).toBe('ab…');
    expect(ellipsize('   abcdef', 10, 10, 400, measure)).toBe('');
    expect(ellipsize('molto…', 20, 10, 400, measure)).toBe('mol…');
  });

  it('never splits UTF-16 surrogate pairs when ellipsizing', () => {
    expect(ellipsize('🎬🎥🎞', 10, 10, 400, measure)).toBe('🎬…');
    expect(ellipsize('🎬', 4, 10, 400, measure)).toBe('');
    // Room for one UTF-16 unit after the first emoji: half of the second one must not be kept.
    expect(ellipsize('🎬🎥🎞', 20, 10, 400, (text) => text.length * 5)).toBe('🎬…');
  });

  it('uses O(log L) measure calls on long strings', () => {
    let calls = 0;
    const counted: Measure = (text, size, weight) => {
      calls += 1;
      return measure(text, size, weight);
    };
    const long = `${'x'.repeat(30)} ${'y'.repeat(4000)}`;
    const out = ellipsize(long, 175, 10, 400, counted);
    expect(out).toBe(`${'x'.repeat(30)} yyy…`);
    // 1 initial check + ceil(log2(4032)) = 13 calls.
    expect(calls).toBeLessThanOrEqual(20);
  });
});

describe('textBlock', () => {
  it('places baselines one leading apart and skips empty lines', () => {
    const { ops, bottom } = textBlock(['a', '', 'b'], 10, 100, {
      size: 10,
      weight: 400,
      color: '#000000',
      leading: 14,
    });
    expect(ops).toHaveLength(2);
    const [first, second] = ops;
    if (first?.kind !== 'text' || second?.kind !== 'text') throw new Error('expected text');
    expect(second.y - first.y).toBe(28);
    expect(bottom).toBe(142);
  });
});

describe('missingGlyphs', () => {
  it('finds characters the font cannot draw, inside clips too, a few at most', () => {
    const latin = (ch: string) => ch.charCodeAt(0) < 0x250;
    const text = (value: string) =>
      ({ kind: 'text', x: 0, y: 0, text: value, size: 10, weight: 400, color: '#000000' }) as const;
    const pages = [
      {
        width: 10,
        height: 10,
        ops: [
          text('Città è già'),
          { kind: 'clip', x: 0, y: 0, w: 1, h: 1, ops: [text('東京 Привет')] },
        ],
      },
    ] as const;
    expect(missingGlyphs(pages as never, latin)).toEqual(['東', '京', 'П', 'р', 'и', 'в']);
    expect(missingGlyphs([{ width: 1, height: 1, ops: [text('Ciao')] }], latin)).toEqual([]);
  });
});
