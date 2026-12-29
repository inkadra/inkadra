/** Keyboard commands of the canvas. Kept apart from the component so they can be tested. */
export type Command =
  | { kind: 'tool'; tool: 'select' | 'hand' | 'arrow' }
  | {
      kind: 'add';
      type:
        | 'note'
        | 'todo'
        | 'link'
        | 'column'
        | 'board'
        | 'color'
        | 'image'
        | 'frame'
        | 'storyboard';
    }
  | { kind: 'palette' }
  | { kind: 'delete' }
  | { kind: 'undo' }
  | { kind: 'redo' }
  | { kind: 'duplicate' }
  | { kind: 'selectAll' }
  | { kind: 'escape' }
  | { kind: 'edit' }
  | { kind: 'rename' }
  | { kind: 'crop' }
  | { kind: 'lock' }
  | { kind: 'front' }
  | { kind: 'back' }
  | { kind: 'nudge'; dx: number; dy: number }
  | { kind: 'zoom'; to: 'in' | 'out' | 'reset' | 'fit' | 'selection' }
  | { kind: 'snap' }
  | { kind: 'tidy' }
  | { kind: 'help' };

export interface KeyInput {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export const isMac = () =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export function commandFor(e: KeyInput, mac = isMac()): Command | null {
  const mod = mac ? e.metaKey : e.ctrlKey;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (mod) {
    if (key === 'z') return e.shiftKey ? { kind: 'redo' } : { kind: 'undo' };
    if (key === 'y') return { kind: 'redo' };
    if (key === 'd') return { kind: 'duplicate' };
    if (key === 'a') return { kind: 'selectAll' };
    if (key === 'l') return { kind: 'lock' };
    if (key === ']') return { kind: 'front' };
    if (key === '[') return { kind: 'back' };
    if (key === '=' || key === '+') return { kind: 'zoom', to: 'in' };
    if (key === '-') return { kind: 'zoom', to: 'out' };
    if (key === '0') return { kind: 'zoom', to: 'reset' };
    return null;
  }
  if (e.altKey) return null;
  // Shift + digit: the code is layout independent, the key is not (Shift+1 is "!").
  if (e.shiftKey && e.code === 'Digit0') return { kind: 'zoom', to: 'reset' };
  if (e.shiftKey && e.code === 'Digit1') return { kind: 'zoom', to: 'fit' };
  if (e.shiftKey && e.code === 'Digit2') return { kind: 'zoom', to: 'selection' };
  const step = e.shiftKey ? 10 : 1;
  switch (key) {
    case 'ArrowLeft':
      return { kind: 'nudge', dx: -step, dy: 0 };
    case 'ArrowRight':
      return { kind: 'nudge', dx: step, dy: 0 };
    case 'ArrowUp':
      return { kind: 'nudge', dx: 0, dy: -step };
    case 'ArrowDown':
      return { kind: 'nudge', dx: 0, dy: step };
    case 'Delete':
    case 'Backspace':
      return { kind: 'delete' };
    case 'Escape':
      return { kind: 'escape' };
    case 'Enter':
      return { kind: 'edit' };
    case '/':
      return { kind: 'palette' };
    case '?':
      return { kind: 'help' };
  }
  // Shift+T tidies the selection into a mosaic (#320).
  if (e.shiftKey && key === 't') return { kind: 'tidy' };
  if (e.shiftKey) return null;
  switch (key) {
    case 'F2':
      if (e.metaKey || e.ctrlKey) return null;
      return { kind: 'rename' };
    case 'v':
      return { kind: 'tool', tool: 'select' };
    case 'h':
      return { kind: 'tool', tool: 'hand' };
    case 'a':
      return { kind: 'tool', tool: 'arrow' };
    case 'f':
      return { kind: 'add', type: 'frame' };
    case 's':
      return { kind: 'add', type: 'storyboard' };
    case 'n':
      return { kind: 'add', type: 'note' };
    case 't':
      return { kind: 'add', type: 'todo' };
    case 'l':
      return { kind: 'add', type: 'link' };
    case 'c':
      return { kind: 'add', type: 'column' };
    case 'b':
      return { kind: 'add', type: 'board' };
    case 'i':
      return { kind: 'add', type: 'image' };
    case 'k':
      return { kind: 'add', type: 'color' };
    case 'x':
      return { kind: 'crop' };
    case 'g':
      return { kind: 'snap' };
    case '+':
    case '=':
      return { kind: 'zoom', to: 'in' };
    case '-':
      return { kind: 'zoom', to: 'out' };
  }
  return null;
}

/**
 * True when the key belongs to an open dialog, or to a menu it was pressed in: the menu walks
 * its items, and a key it has no use for (Delete, ⌘Z) never acts on the board behind it.
 */
export function insideDialog(target?: EventTarget | null): boolean {
  if (typeof document === 'undefined') return false;
  return (
    Boolean(document.activeElement?.closest('dialog[open], [role="dialog"]')) ||
    Boolean(document.querySelector('dialog:modal')) ||
    // The Inbox covers the page: it stays mounted, but no key reaches a board nobody can see.
    Boolean(document.querySelector('.view-stage[inert]')) ||
    (target instanceof Element &&
      Boolean(target.closest('dialog[open], [role="dialog"], [role="menu"]')))
  );
}

/**
 * What the person has open over the page, wherever the focus is: a menu, a field's list or
 * calendar, a panel. A tooltip and the notice of a new version show by themselves and don't count.
 */
export const OPEN_LAYER =
  'dialog[open], [role="menu"], [role="dialog"]:not(.update-popup), [popover]:not(#ink-tooltip-layer):popover-open';

/**
 * The same for a set plan, itself a dialog over the inert app: something open inside `surface`.
 * The start panel of an empty plan leaves the editor its keys.
 */
export function layerOver(surface: Element | null): boolean {
  return [...document.querySelectorAll(OPEN_LAYER)].some(
    (el) => el !== surface && !el.matches('.plan-start') && !el.closest('[inert]'),
  );
}

/** Inputs without text or keys of their own: a slider and radio buttons use the arrow keys. */
const NON_TEXT_INPUTS = new Set(['checkbox', 'button', 'submit', 'reset', 'image', 'file']);

/** True when the key belongs to a text field, slider or choice, not to the canvas. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest('[contenteditable="true"]')) return true;
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUTS.has(target.type);
  return target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';
}

/** Space belongs to focused controls; only the canvas background starts panning. */
export function canSpacePan(target: EventTarget | null): boolean {
  return (
    !isTyping(target) &&
    !(target instanceof Element && target.closest('button, input, a[href], [role="switch"]'))
  );
}

/** Elements that take the focus: a menu opened on one gives the focus back to it. */
export const FOCUSABLE =
  'button, a[href], input, textarea, select, [tabindex], [contenteditable="true"]';

/**
 * Gives the focus back to `origin`, where a menu was opened, when it is still in the page and
 * inside `surface`; otherwise to `surface` (the board), so the keyboard never lands on the page.
 */
export function focusBack(origin: HTMLElement | null, surface: HTMLElement | null) {
  const target = origin?.isConnected && surface?.contains(origin) ? origin : surface;
  target?.focus({ preventScroll: true });
}
