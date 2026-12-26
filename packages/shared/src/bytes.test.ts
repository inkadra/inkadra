// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { formatBytes } from './bytes.ts';

describe('formatBytes', () => {
  it('prints whole bytes under 1 KB and clamps non-positive values', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(-50)).toBe('0 B');
    expect(formatBytes(999)).toBe('999 B');
  });

  it('steps by 1000 with one decimal under ten and none above', () => {
    expect(formatBytes(1000, 'en')).toBe('1 KB');
    expect(formatBytes(1500, 'en')).toBe('1.5 KB');
    expect(formatBytes(999_500, 'en')).toBe('1 MB');
    expect(formatBytes(4_200_000, 'it')).toBe('4,2 MB');
    expect(formatBytes(9_960_000, 'en')).toBe('10 MB');
    expect(formatBytes(148_600_000, 'en')).toBe('149 MB');
    expect(formatBytes(3_000_000_000, 'en')).toBe('3 GB');
    expect(formatBytes(2_000_000_000_000, 'en')).toBe('2 TB');
    expect(formatBytes(1_500_000_000_000_000, 'en')).toBe('1.5 PB');
  });

  it('stays in PB above it', () => {
    expect(formatBytes(2048 * 1000 ** 5, 'en')).toBe('2,048 PB');
  });
});
