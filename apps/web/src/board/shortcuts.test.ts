// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  canSpacePan,
  commandFor,
  focusBack,
  insideDialog,
  isTyping,
  type KeyInput,
} from './shortcuts.ts';

const key = (name: string, partial: Partial<KeyInput> = {}): KeyInput => ({
  key: name,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...partial,
});

describe('canvas keyboard shortcuts', () => {
  it('maps F2 to the rename command without modifiers', () => {
    expect(commandFor(key('F2'), false)).toEqual({ kind: 'rename' });
    expect(commandFor(key('F2'), true)).toEqual({ kind: 'rename' });

    // Modifiers suppress rename
    expect(commandFor(key('F2', { shiftKey: true }))).toBeNull();
    expect(commandFor(key('F2', { metaKey: true }))).toBeNull();
    expect(commandFor(key('F2', { ctrlKey: true }))).toBeNull();
    expect(commandFor(key('F2', { altKey: true }))).toBeNull();
  });

  it('keeps Enter as the edit command to open elements', () => {
    expect(commandFor(key('Enter'))).toEqual({ kind: 'edit' });
  });
});

it('maps X to the crop command', () => {
  expect(commandFor(key('x'), false)).toEqual({ kind: 'crop' });
  expect(commandFor(key('x', { ctrlKey: true }), false)).toBeNull();
});

it('maps G to the snap-to-grid toggle, without modifiers', () => {
  expect(commandFor(key('g'), false)).toEqual({ kind: 'snap' });
  expect(commandFor(key('G', { shiftKey: true }), false)).toBeNull();
  expect(commandFor(key('g', { ctrlKey: true }), false)).toBeNull();
  expect(commandFor(key('g', { altKey: true }), false)).toBeNull();
});

it('maps Shift+T to tidying into a mosaic and leaves T to the to-do', () => {
  expect(commandFor(key('T', { shiftKey: true }), false)).toEqual({ kind: 'tidy' });
  expect(commandFor(key('t'), false)).toEqual({ kind: 'add', type: 'todo' });
  expect(commandFor(key('T', { shiftKey: true, ctrlKey: true }), false)).toBeNull();
});

it('leaves the keys pressed in a menu to the menu, not to the board', () => {
  document.body.innerHTML =
    '<div role="menu"><button role="menuitem">Rows</button></div><button>Card</button>';
  const [item, card] = [...document.querySelectorAll('button')];
  expect(insideDialog(item)).toBe(true);
  expect(insideDialog(card)).toBe(false);
});

it('gives the focus back to where a menu was opened, or to the board when that is gone', () => {
  document.body.innerHTML = '<div tabindex="-1" id="board"><button id="card">Card</button></div>';
  const board = document.getElementById('board');
  const card = document.getElementById('card');
  focusBack(card, board);
  expect(document.activeElement).toBe(card);
  card?.remove();
  focusBack(card, board);
  expect(document.activeElement).toBe(board);
  focusBack(null, board);
  expect(document.activeElement).toBe(board);
});

it('treats non-text inputs as not typing while keeping Space off focused controls', () => {
  for (const type of ['checkbox', 'button', 'submit', 'reset', 'image', 'file']) {
    const input = document.createElement('input');
    input.type = type;
    if (type === 'checkbox') input.setAttribute('role', 'switch');
    expect(isTyping(input), type).toBe(false);
    expect(canSpacePan(input), type).toBe(false);
  }
  for (const type of [
    'text',
    'search',
    'email',
    'number',
    'password',
    // Their arrow keys are theirs.
    'range',
    'radio',
    'color',
  ]) {
    const input = document.createElement('input');
    input.type = type;
    expect(isTyping(input), type).toBe(true);
    expect(canSpacePan(input), type).toBe(false);
  }
  expect(isTyping(document.createElement('textarea'))).toBe(true);
  expect(isTyping(document.createElement('select'))).toBe(true);
  const canvas = document.createElement('div');
  expect(isTyping(canvas)).toBe(false);
  expect(canSpacePan(canvas)).toBe(true);
});
