import type { ModulePart } from '@inkadra/shared';
import type { BoardView } from './views.ts';

/**
 * The keyboard shortcuts the "?" sheet lists, view by view. The keys themselves live where they
 * are handled (shortcuts.ts for the canvas, TOOL_KEYS for the set plan, the views for theirs):
 * change one there and change its row here; shortcut-list.test.ts compares the two.
 */
export interface Shortcut {
  /** An i18n key. */
  label: string;
  values?: { degrees: number };
  /**
   * Alternatives, each a list of keys separated by spaces: `Mod` is ⌘ or Ctrl, `Arrows` the four
   * of them, `Drag` and `Click` what the pointer does. Letters as on the key cap.
   */
  keys: string[];
  /** Only for who can edit. */
  edit?: true;
  /** The canvas tool it adds: left out while the tool's module is off. */
  tool?: string;
}
export interface ShortcutSection {
  title: string;
  rows: Shortcut[];
}

const row = (label: string, ...keys: string[]): Shortcut => ({ label, keys });
const edit = (label: string, ...keys: string[]): Shortcut => ({ label, keys, edit: true });
const add = (tool: string, key: string): Shortcut => ({
  ...edit(`board.types.${tool}`, key),
  tool,
});

const HISTORY = [
  edit('board.palette.undo', 'Mod Z'),
  edit('board.palette.redo', 'Mod Shift Z', 'Mod Y'),
];
const PRESENTING: ShortcutSection = {
  title: 'shortcuts.sections.presenting',
  rows: [
    row('shortcuts.forward', 'ArrowRight', 'Space'),
    row('shortcuts.back', 'ArrowLeft'),
    row('viewer.close', 'Escape'),
  ],
};

export type ShortcutTab =
  Extract<BoardView, 'canvas' | 'storyboard' | 'shotlist' | 'schedule' | 'moodboard'> | 'setplan';

/** The tabs in their order, with the name in the module registry that turns each one off. */
export const SHORTCUT_TABS: Array<{
  id: ShortcutTab;
  label: string;
  module?: [ModulePart, string];
}> = [
  { id: 'canvas', label: 'film.views.canvas' },
  { id: 'storyboard', label: 'film.views.storyboard', module: ['kinds', 'storyboard'] },
  { id: 'shotlist', label: 'film.views.shotlist', module: ['views', 'shotlist'] },
  { id: 'schedule', label: 'film.views.schedule', module: ['kinds', 'production'] },
  { id: 'setplan', label: 'board.types.plan', module: ['tools', 'plan'] },
  { id: 'moodboard', label: 'film.views.moodboard', module: ['views', 'moodboard'] },
];

export const SHORTCUTS: Record<ShortcutTab, ShortcutSection[]> = {
  canvas: [
    {
      title: 'film.pen.tools',
      rows: [
        row('board.tools.select', 'V'),
        row('board.tools.hand', 'H'),
        edit('board.tools.arrow', 'A'),
      ],
    },
    {
      title: 'search.groups.add',
      rows: [
        add('note', 'N'),
        add('image', 'I'),
        add('link', 'L'),
        add('todo', 'T'),
        add('column', 'C'),
        add('board', 'B'),
        add('color', 'K'),
        add('frame', 'F'),
        add('storyboard', 'S'),
      ],
    },
    {
      title: 'search.groups.view',
      rows: [
        row('board.zoom.in', '+', 'Mod +'),
        row('board.zoom.out', '-', 'Mod -'),
        row('board.zoom.reset', 'Shift 0', 'Mod 0'),
        row('board.zoom.fit', 'Shift 1'),
        row('board.zoom.selection', 'Shift 2'),
        row('shortcuts.pan', 'Space Drag'),
      ],
    },
    {
      title: 'search.groups.edit',
      rows: [
        ...HISTORY,
        row('shortcuts.copy', 'Mod C'),
        edit('shortcuts.cut', 'Mod X'),
        edit('shortcuts.paste', 'Mod V'),
        edit('board.menu.duplicate', 'Mod D'),
        edit('board.menu.delete', 'Delete'),
        row('shortcuts.openCard', 'Enter'),
        edit('shortcuts.renameBoard', 'F2'),
        edit('shortcuts.crop', 'X'),
      ],
    },
    {
      title: 'shortcuts.sections.arrange',
      rows: [
        row('shortcuts.selectAll', 'Mod A'),
        row('moodboard.clearSelection', 'Escape'),
        edit('shortcuts.nudge', 'Arrows'),
        edit('shortcuts.nudgeFar', 'Shift Arrows'),
        edit('shortcuts.lock', 'Mod L'),
        edit('board.menu.front', 'Mod ]'),
        edit('board.menu.back', 'Mod ['),
        edit('board.arrange.mosaic', 'Shift T'),
        edit('board.snap.label', 'G'),
      ],
    },
  ],
  storyboard: [
    { title: 'film.views.storyboard', rows: HISTORY },
    PRESENTING,
    {
      title: 'shortcuts.sections.drawing',
      rows: [
        edit('film.pen.pencil', 'P'),
        edit('film.pen.brush', 'B'),
        edit('film.pen.marker', 'M'),
        edit('film.pen.eraser', 'E'),
        edit('film.pen.shape', 'R'),
        edit('film.pen.text', 'T'),
        edit('film.pen.reference', 'I'),
        row('shortcuts.previousNextFrame', 'ArrowLeft ArrowRight'),
        row('shortcuts.zoomInOut', '+', '-'),
        row('board.zoom.reset', '0'),
        row('shortcuts.panSheet', 'Space Drag'),
        row('shortcuts.closeDrawing', 'Escape'),
      ],
    },
  ],
  shotlist: [
    {
      title: 'film.list.table',
      rows: [
        row('shortcuts.walkRows', 'ArrowUp ArrowDown'),
        row('shortcuts.togglePanel', 'Space'),
        edit('shortcuts.duplicateRows', 'Mod D'),
        row('shortcuts.clearThenClose', 'Escape'),
      ],
    },
    { title: 'search.groups.edit', rows: HISTORY },
    {
      title: 'shortcuts.sections.statusColumns',
      rows: [edit('shortcuts.moveColumn', 'Alt ArrowLeft', 'Alt ArrowRight')],
    },
  ],
  schedule: [
    {
      title: 'calendar.title',
      rows: [
        row('schedule.today', 'T'),
        row('shortcuts.dayView', 'D'),
        row('shortcuts.weekView', 'W'),
        row('shortcuts.previous', 'K'),
        row('shortcuts.next', 'J'),
      ],
    },
    {
      title: 'search.groups.edit',
      rows: [...HISTORY, edit('shortcuts.newBlock', 'N'), edit('shortcuts.newBlockType', '1–5')],
    },
    {
      title: 'shortcuts.sections.block',
      rows: [
        row('board.menu.open', 'Enter', 'Space'),
        row('shortcuts.walkBlocks', 'ArrowUp ArrowDown'),
        row('shortcuts.walkDays', 'ArrowLeft ArrowRight'),
        edit('shortcuts.reorderBlock', 'Alt ArrowUp', 'Alt ArrowDown'),
        edit('shortcuts.blockToDay', 'Alt ArrowLeft', 'Alt ArrowRight'),
        edit('shortcuts.blockLength', 'Shift ArrowUp', 'Shift ArrowDown'),
        edit('schedule.duplicate', 'Mod D'),
        edit('board.menu.delete', 'Delete'),
      ],
    },
    {
      title: 'shortcuts.sections.dayTitle',
      rows: [edit('shortcuts.moveDay', 'Alt ArrowLeft', 'Alt ArrowRight')],
    },
  ],
  setplan: [
    {
      title: 'film.pen.tools',
      rows: [
        edit('board.plan.tool.select', 'V'),
        edit('board.plan.tool.walls', 'W'),
        edit('board.plan.tool.openings', 'D'),
        edit('board.plan.tool.pencil', 'P'),
        edit('board.plan.tool.line', 'L'),
        edit('board.plan.tool.arrow', 'A'),
        edit('board.plan.tool.rect', 'Q'),
        edit('board.plan.tool.ellipse', 'O'),
        edit('board.plan.tool.text', 'T'),
        edit('board.plan.tool.measure', 'U'),
      ],
    },
    {
      title: 'search.groups.view',
      rows: [
        row('shortcuts.zoomInOut', '+', '-'),
        row('board.plan.zoomFit', '0', 'Shift 1'),
        row('shortcuts.panEmpty', 'Arrows'),
        edit('shortcuts.pan', 'Space Drag'),
        edit('board.plan.snap', 'G'),
        row('shortcuts.backThenClose', 'Escape'),
      ],
    },
    {
      title: 'shortcuts.sections.objects',
      rows: [
        edit('board.plan.search', '/'),
        edit('shortcuts.move', 'Arrows'),
        edit('shortcuts.nudgeFar', 'Shift Arrows'),
        { ...edit('board.plan.rotateBy', 'R'), values: { degrees: 45 } },
        { ...edit('shortcuts.rotateBack', 'Shift R'), values: { degrees: 45 } },
        edit('board.plan.forward', ']'),
        edit('board.plan.backward', '['),
        edit('shortcuts.route', 'M'),
        edit('shortcuts.group', 'Mod G'),
        edit('board.plan.duplicate', 'Mod D'),
        edit('board.plan.delete', 'Delete'),
        edit('shortcuts.editText', 'Enter'),
      ],
    },
    {
      title: 'search.groups.edit',
      rows: [...HISTORY, edit('shortcuts.selectAll', 'Mod A'), edit('shortcuts.renameSetup', 'F2')],
    },
  ],
  // No ⌘Z: the moodboard has no undo of its own on the keyboard.
  moodboard: [
    {
      title: 'moodboard.title',
      rows: [
        edit('shortcuts.selectReference', 'Mod Click'),
        edit('shortcuts.closeThenClear', 'Escape'),
      ],
    },
    {
      title: 'shortcuts.sections.viewer',
      rows: [
        row('shortcuts.previousOrNext', 'ArrowLeft ArrowRight'),
        row('frameGrab.grab', 'G'),
        row('shortcuts.stepFrame', ',', '.'),
        row('viewer.close', 'Escape'),
      ],
    },
    PRESENTING,
  ],
};

const COMMANDS = row('board.palette.title', '/');
const HELP = row('shortcuts.title', '?');
const MENU = row('shortcuts.contextMenu', 'Shift F10');
const REPORT = row('feedback.title', 'Mod Shift B');

export const GENERAL: Shortcut[] = [
  row('shortcuts.searchAll', 'Mod K'),
  COMMANDS,
  HELP,
  row('shortcuts.toggleNavigation', 'Mod \\'),
  MENU,
  REPORT,
];
/** The set plan covers the app and keeps the other keys for itself. */
export const GENERAL_SET_PLAN: Shortcut[] = [HELP, REPORT];
/** The page of a shared link has no search, no navigation and no reports. */
export const GENERAL_GUEST: Shortcut[] = [COMMANDS, HELP, MENU];
