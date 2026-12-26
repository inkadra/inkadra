// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { initials } from './initials.ts';

describe('initials', () => {
  it('uses the first letter or digit of the first two words', () => {
    expect(initials('Giulia Bianchi')).toBe('GB');
    expect(initials('  Giulia   Bianchi ')).toBe('GB');
    expect(initials('Giulia Maria Bianchi')).toBe('GM');
    expect(initials('123 Studio')).toBe('1S');
  });

  it('uses one character for a single word and empty for blank or punctuation-only names', () => {
    expect(initials('Matteo')).toBe('M');
    expect(initials('')).toBe('');
    expect(initials('   ')).toBe('');
    expect(initials(null)).toBe('');
    expect(initials(undefined)).toBe('');
    expect(initials('---')).toBe('');
  });

  it('skips leading punctuation and handles astral Unicode letters without splitting surrogate pairs', () => {
    expect(initials('Carla (cliente)')).toBe('CC');
    expect(initials('(ospite)')).toBe('O');
    expect(initials('(Elena) Rossi')).toBe('ER');
    expect(initials('😀 Alice')).toBe('A');
    expect(initials('𐐀lice Bob')).toBe('𐐀B');
  });
});
