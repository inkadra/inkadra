import { expect, it } from 'vitest';
import en from '../i18n/en.json';
import { QUARTER_TURN } from './plan/editing.ts';
import { TOOL_KEYS } from './plan/PlanCanvas.tsx';
import {
  GENERAL,
  GENERAL_GUEST,
  GENERAL_SET_PLAN,
  SHORTCUTS,
  type Shortcut,
  type ShortcutSection,
} from './shortcut-list.ts';
import { type Command, commandFor } from './shortcuts.ts';

/** The event a listed combination sends, as `Mod Shift Z`; the first arrow stands for all four. */
function command(keys: string): Command | null {
  const parts = keys.split(' ');
  const last = parts.at(-1) ?? '';
  const key = last === 'Arrows' ? 'ArrowLeft' : last;
  return commandFor(
    {
      key,
      code: /^\d$/.test(key) ? `Digit${key}` : '',
      metaKey: parts.includes('Mod'),
      ctrlKey: false,
      shiftKey: parts.includes('Shift'),
      altKey: parts.includes('Alt'),
    },
    true,
  );
}
const rows = (sections: ShortcutSection[]) => sections.flatMap((s) => s.rows);
const text = (key: string) =>
  key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], en);
/** Handled outside commandFor: Space held, and the browser's own clipboard events. */
const NOT_COMMANDS = ['Space Drag', 'Mod C', 'Mod X', 'Mod V'];

it('lists canvas shortcuts that all run what their row says', () => {
  const runs = Object.fromEntries(
    rows(SHORTCUTS.canvas)
      .filter((r) => !r.keys.some((k) => NOT_COMMANDS.includes(k)))
      .map((r) => {
        const found = r.keys.map((k) => JSON.stringify(command(k)));
        // Alternatives are two ways to the same command.
        expect(new Set(found).size, r.label).toBe(1);
        const c = command(r.keys[0] ?? '');
        const what = c && ('type' in c ? c.type : 'tool' in c ? c.tool : 'to' in c ? c.to : '');
        return [r.label, what ? `${c?.kind} ${what}` : c?.kind];
      }),
  );
  expect(runs).toEqual({
    'board.tools.select': 'tool select',
    'board.tools.hand': 'tool hand',
    'board.tools.arrow': 'tool arrow',
    ...Object.fromEntries(
      ['note', 'image', 'link', 'todo', 'column', 'board', 'color', 'frame', 'storyboard'].map(
        (type) => [`board.types.${type}`, `add ${type}`],
      ),
    ),
    'board.zoom.in': 'zoom in',
    'board.zoom.out': 'zoom out',
    'board.zoom.reset': 'zoom reset',
    'board.zoom.fit': 'zoom fit',
    'board.zoom.selection': 'zoom selection',
    'board.palette.undo': 'undo',
    'board.palette.redo': 'redo',
    'board.menu.duplicate': 'duplicate',
    'board.menu.delete': 'delete',
    'shortcuts.openCard': 'edit',
    'shortcuts.renameBoard': 'rename',
    'shortcuts.crop': 'crop',
    'shortcuts.selectAll': 'selectAll',
    'moodboard.clearSelection': 'escape',
    'shortcuts.nudge': 'nudge',
    'shortcuts.nudgeFar': 'nudge',
    'shortcuts.lock': 'lock',
    'board.menu.front': 'front',
    'board.menu.back': 'back',
    'board.arrange.mosaic': 'tidy',
    'board.snap.label': 'snap',
  });
});

it('leaves no canvas command out', () => {
  const listed = new Set(
    [...rows(SHORTCUTS.canvas), ...GENERAL].flatMap((r) =>
      r.keys.map((k) => JSON.stringify(command(k))),
    ),
  );
  const chars = [...Array(94)].map((_, i) => String.fromCharCode(33 + i));
  const missing = [...chars, 'Enter', 'Escape', 'Delete', 'Backspace', 'F2'].flatMap((key) =>
    ['', 'Mod ', 'Shift ', 'Mod Shift ']
      .map((mods) => mods + key)
      .filter((keys) => command(keys) && !listed.has(JSON.stringify(command(keys)))),
  );
  expect(missing).toEqual([]);
});

it('lists the tools of the set plan with their keys, and its turn', () => {
  expect(SHORTCUTS.setplan[0]?.rows.map((r) => ({ tool: r.label, key: r.keys[0] }))).toEqual(
    TOOL_KEYS.map(({ tool, key }) => ({ tool: `board.plan.tool.${tool}`, key })),
  );
  const turns = rows(SHORTCUTS.setplan).filter((r) => r.values);
  expect(turns.map((r) => r.values?.degrees)).toEqual([QUARTER_TURN, QUARTER_TURN]);
});

it('lists no undo for the moodboard, which has none on the keyboard', () => {
  expect(rows(SHORTCUTS.moodboard).flatMap((r) => r.keys)).not.toContain('Mod Z');
});

it('has a text for every section and row, each once in its section', () => {
  const sections = Object.values(SHORTCUTS).flat();
  const all: Shortcut[] = [...rows(sections), ...GENERAL, ...GENERAL_SET_PLAN, ...GENERAL_GUEST];
  const labels = [...sections.map((s) => s.title), ...all.map((r) => r.label)];
  expect(labels.filter((key) => typeof text(key) !== 'string')).toEqual([]);
  for (const s of sections)
    expect(new Set(s.rows.map((r) => r.label)).size, s.title).toBe(s.rows.length);
});
