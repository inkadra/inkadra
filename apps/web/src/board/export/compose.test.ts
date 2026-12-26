import type { Element } from '@inkadra/doc-schema';
import { light } from '@inkadra/ui/tokens';
import { describe, expect, it } from 'vitest';
import { type CardContext, cardHeight, drawCard } from './board-render.ts';
import {
  commentPages,
  finish,
  type Shot,
  sectionPages,
  shotColumns,
  shotListPages,
  storyboardPages,
  titlePage,
  type Words,
} from './compose.ts';
import { contentBox, pageSize } from './layout.ts';
import type { Op, Page } from './pages.ts';

const ctx: CardContext = {
  measure: (text, size) => [...text].length * size * 0.5,
  colors: light,
  noteBlocks: () => [],
  notePicture: () => null,
  image: () => null,
  fileName: () => 'file.pdf',
  boardTitle: () => 'Board',
  frameLabel: () => '1A',
  frameAspect: () => 16 / 9,
  frameMeta: () => '',
  slugline: () => 'EXT. STAZIONE – NOTTE',
  characterLine: (el) => el.role ?? '',
  storyMeta: (el) => (el.type === 'character' ? (el.actor ?? '') : 'INT.'),
  words: { board: 'Board', file: 'File' },
  language: 'en',
};

const words: Words = {
  pageOf: (n, total) => `${n} of ${total}`,
  madeWith: 'Made with Inkadra',
  scene: 'Sc.',
  noFrames: 'No frames',
  comments: 'Comments',
  onBoard: 'On the board',
  onCard: (label) => `On ${label}`,
  removedCard: 'On a removed card',
  dialogue: 'Dialogue',
  notes: 'Notes',
  columns: {
    shot: 'Shot',
    picture: 'Picture',
    size: 'Size',
    angle: 'Angle',
    movement: 'Movement',
    lens: 'Lens',
    action: 'Action',
    location: 'Location',
    cast: 'Cast',
    status: 'Status',
  },
};

const scene = {
  id: 'scene001',
  type: 'scene',
  number: '1',
  title: 'Binario 21',
  x: 0,
  y: 0,
  w: 300,
  z: 'a0',
  parent: null,
  createdBy: null,
  createdAt: 0,
} as Extract<Element, { type: 'scene' }>;

function shots(n: number, notes?: string): Shot[] {
  return Array.from({ length: n }, (_, i) => ({
    frame: {
      id: `frame${String(i).padStart(4, '0')}`,
      type: 'frame',
      x: 0,
      y: 0,
      w: 240,
      z: 'a0',
      parent: 'scene001',
      createdBy: null,
      createdAt: 0,
      action: `Azione ${i}`,
      ...(notes ? { notes } : {}),
    } as Extract<Element, { type: 'frame' }>,
    label: `1${String.fromCharCode(65 + (i % 26))}`,
    scene,
    size: 'Primo piano',
    angle: '',
    movement: '',
  }));
}

function texts(ops: readonly Op[]): string[] {
  return ops.flatMap((op) =>
    op.kind === 'text' ? [op.text] : op.kind === 'clip' ? texts(op.ops) : [],
  );
}
const allText = (pages: readonly Page[]) => pages.flatMap((p) => texts(p.ops)).join('\n');

const a4 = { paper: 'a4', orientation: 'landscape' } as const;

describe('storyboard pages', () => {
  it('puts the chosen number of frames on each page', () => {
    expect(storyboardPages(a4, shots(9), 4, ctx, words, true)).toHaveLength(3);
    expect(storyboardPages(a4, shots(9), 6, ctx, words, true)).toHaveLength(2);
    expect(storyboardPages(a4, shots(9), 1, ctx, words, true)).toHaveLength(9);
    expect(storyboardPages(a4, [], 4, ctx, words, true)).toHaveLength(1);
  });

  it('fills each column with its picture and lines the text up with it', () => {
    for (const perPage of [2, 4, 6] as const) {
      const [page] = storyboardPages(a4, shots(perPage), perPage, ctx, words, true);
      // framePicture draws a border rect the size of the picture after its clip.
      const borders = (page?.ops ?? []).filter(
        (op): op is Extract<Op, { kind: 'rect' }> => op.kind === 'rect' && !!op.stroke,
      );
      expect(borders).toHaveLength(perPage);
      const widths = new Set(borders.map((b) => b.w.toFixed(2)));
      expect(widths.size).toBe(1);
      const xs = [...new Set(borders.map((b) => b.x.toFixed(2)))].map(Number).sort((a, b) => a - b);
      const w = borders[0]?.w ?? 0;
      // Consistent gutters between columns, grid centred on the page.
      for (let i = 1; i < xs.length; i++)
        expect((xs[i] ?? 0) - (xs[i - 1] ?? 0) - w).toBeCloseTo(18, 1);
      const right = (xs.at(-1) ?? 0) + w;
      expect((xs[0] ?? 0) - 0).toBeCloseTo((page?.width ?? 0) - right, 1);
      const labels = texts(page?.ops ?? []).filter((t) => /^1[A-F]$/.test(t));
      expect(labels).toHaveLength(perPage);
    }
  });

  it('draws a text on a frame on its baseline and on one line, as the editor does', () => {
    for (const ratio of [16 / 9, 2.39, 1]) {
      const [shot] = shots(1) as [Shot];
      const at = { id: 'text0001', color: '#1570EF', width: 48, x0: 200, x1: 200, y0: 3980 };
      const shapes = [{ ...at, kind: 'text' as const, y1: 3980, text: 'Bottom\nedge' }];
      const framed = { ...shot, frame: { ...shot.frame, shapes } };
      const sized = { ...ctx, frameAspect: () => ratio };
      for (const page of [
        ...storyboardPages(a4, [framed], 4, sized, words, true),
        ...shotListPages(a4, [framed], sized, words, true),
      ]) {
        const clips = (ops: readonly Op[]): Array<Extract<Op, { kind: 'clip' }>> =>
          ops.flatMap((op) => (op.kind === 'clip' ? [op, ...clips(op.ops)] : []));
        const picture = clips(page.ops).find((op) =>
          op.ops.some((inner) => inner.kind === 'text' && inner.text === 'Bottom edge'),
        );
        const drawn = picture?.ops.find((op) => op.kind === 'text');
        expect(drawn).toMatchObject({ text: 'Bottom edge', weight: 400 });
        expect(drawn?.kind === 'text' && drawn.y).toBeCloseTo(
          (picture?.y ?? 0) + (3980 / 4096) * (picture?.h ?? 0),
        );
      }
    }
  });

  it('cuts the scene heading before the status of the shot', () => {
    const long = { ...ctx, slugline: () => 'EXT. ABANDONED INDUSTRIAL TRAIN STATION, NIGHT' };
    for (const perPage of [4, 6] as const) {
      const [shot] = shots(1) as [Shot];
      const team = [{ ...shot, status: 'Changes requested' }];
      const ops = storyboardPages(a4, team, perPage, long, words, true)[0]?.ops ?? [];
      const find = (start: string) =>
        ops.find((op) => op.kind === 'text' && op.text.startsWith(start)) as Extract<
          Op,
          { kind: 'text' }
        >;
      const slug = find('Sc. 1');
      expect(slug.x + ctx.measure(slug.text, slug.size, 500)).toBeLessThan(find('Changes').x - 4);
    }
  });

  it('centres a single frame on a 16:9 slide, clear of the header, and leaves paper pages as they were', () => {
    const border = (page: Page | undefined) =>
      (page?.ops ?? []).find(
        (op): op is Extract<Op, { kind: 'rect' }> => op.kind === 'rect' && !!op.stroke,
      );
    const slide = { paper: 'slide', orientation: 'landscape' } as const;
    const [page] = storyboardPages(slide, shots(1, 'Luce fredda'), 1, ctx, words, true);
    const box = contentBox(960, 540);
    const pic = border(page);
    expect(pic?.y).toBeGreaterThanOrEqual(box.y + 18 - 0.001);
    const bottom = Math.max(
      ...(page?.ops ?? []).flatMap((op) => (op.kind === 'text' ? [op.y] : [])),
    );
    // The caption ends about as far above the content box's bottom as the picture starts below
    // its top (the last baseline sits a few points above the block's end).
    const above = (pic?.y ?? 0) - box.y;
    const below = box.y + box.h - bottom;
    expect(Math.abs(above - below)).toBeLessThan(12);
    // The caption is all there, notes included.
    expect(allText(page ? [page] : [])).toContain('Luce fredda');
    // A4 keeps the picture at the top of the content box.
    const [paper] = storyboardPages(a4, shots(1), 1, ctx, words, true);
    expect(border(paper)?.y).toBeCloseTo(contentBox(paper?.width ?? 0, paper?.height ?? 0).y);
  });

  it("prints the director's notes only for the team", () => {
    expect(allText(storyboardPages(a4, shots(1, 'Luce fredda'), 2, ctx, words, true))).toContain(
      'Luce fredda',
    );
    expect(
      allText(storyboardPages(a4, shots(1, 'Luce fredda'), 2, ctx, words, false)),
    ).not.toContain('Luce fredda');
  });

  it('keeps every drawing inside the page', () => {
    for (const page of storyboardPages(
      { paper: 'letter', orientation: 'portrait' },
      shots(6),
      6,
      ctx,
      words,
      true,
    )) {
      for (const op of page.ops) {
        if (op.kind === 'text') {
          expect(op.x).toBeGreaterThanOrEqual(0);
          expect(op.y).toBeLessThanOrEqual(page.height);
        }
      }
    }
  });
});

describe('shot list pages', () => {
  it('repeats the table head and spreads long lists over pages', () => {
    const pages = shotListPages(a4, shots(60), ctx, words, true);
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect(texts(page.ops)).toContain('Shot');
    const labels = allText(pages);
    expect(labels).toContain('Azione 0');
    expect(labels).toContain('Azione 59');
  });

  it('drops the status column for clients', () => {
    expect(shotColumns(700, true).map((c) => c.key)).toContain('status');
    expect(shotColumns(700, false).map((c) => c.key)).not.toContain('status');
    const cols = shotColumns(700, false);
    const last = cols.at(-1);
    expect((last?.x ?? 0) + (last?.w ?? 0)).toBeCloseTo(700);
  });
});

describe('narrow and long pages', () => {
  const portrait = { paper: 'a4', orientation: 'portrait' } as const;

  it('keeps the words of a portrait shot list whole', () => {
    const list = shots(1).map((shot) => ({
      ...shot,
      label: '12A-A',
      frame: { ...shot.frame, lens: '24-70mm', cast: ['Giovannini'] },
      size: 'Supertotale',
      angle: 'Augenhöhe',
      movement: 'Handkamera',
      status: 'Freigegeben',
    }));
    const shown = texts(shotListPages(portrait, list, ctx, words, true)[0]?.ops ?? []);
    expect(shown).toEqual(
      expect.arrayContaining([
        ...Object.values(words.columns).filter((name) => name !== 'Action'),
        '12A-A',
        '24-70mm',
        'Giovannini',
        'Supertotale',
        'Augenhöhe',
        'Handkamera',
        'Freigegeben',
      ]),
    );
  });

  it('never makes the columns wider than the page, whatever their minimums', () => {
    const min = Object.fromEntries(shotColumns(500, true).map((c) => [c.key, 90]));
    const cols = shotColumns(500, true, min);
    expect((cols.at(-1)?.x ?? 0) + (cols.at(-1)?.w ?? 0)).toBeCloseTo(500);
    for (const col of cols) expect(col.w).toBeCloseTo(50);
  });

  it('keeps a scene heading with its first shot, and a card with its first comment', () => {
    for (let n = 1; n < 30; n++) {
      const next = { ...scene, id: 'scene002', number: '2', title: 'Next' };
      const list = [...shots(n), ...shots(1).map((shot) => ({ ...shot, scene: next }))];
      for (const page of shotListPages(portrait, list, ctx, words, true))
        expect(texts(page.ops).at(-1)).not.toContain('Next');
      const entry = { target: 'On 1A', author: 'Mara', date: 'today', body: 'Yes', replies: [] };
      for (const page of commentPages(portrait, Array(n).fill(entry), ctx, words))
        expect(texts(page.ops).at(-1)).toBe('Yes');
    }
  });

  it('cuts a long comment author so that the date stays on the page', () => {
    const author = 'Massimiliano Alessandro '.repeat(8);
    const body = { author, date: '26 Dec 2026', body: 'Yes' };
    const pages = commentPages(
      portrait,
      [{ target: 'On 1A', ...body, replies: [body] }],
      ctx,
      words,
    );
    const box = contentBox(pageSize('a4', 'portrait').width, pageSize('a4', 'portrait').height);
    const dates = (pages[0]?.ops ?? []).filter((op) => op.kind === 'text' && op.text === body.date);
    expect(dates).toHaveLength(2);
    for (const op of dates)
      if (op.kind === 'text')
        expect(op.x + ctx.measure(op.text, op.size, 400)).toBeLessThanOrEqual(box.x + box.w + 0.01);
  });
});

describe('finish', () => {
  it('counts the title page in the numbers but prints none on it', () => {
    const info = {
      projectName: 'Ultima corsa',
      boardTitle: 'Binario 21',
      date: '30 ottobre 2026',
      kind: 'storyboard',
      kindLabel: 'Storyboard',
      summary: '',
    } as const;
    const pages = finish(
      [titlePage(a4, info, ctx, words), ...storyboardPages(a4, shots(5), 4, ctx, words, true)],
      info,
      ctx,
      words,
      true,
    );
    expect(pages).toHaveLength(3);
    expect(texts(pages[0]?.ops ?? []).some((t) => t.endsWith('of 3'))).toBe(false);
    expect(texts(pages[1]?.ops ?? [])).toContain('2 of 3');
    expect(texts(pages[2]?.ops ?? [])).toContain('3 of 3');
    expect(texts(pages[0]?.ops ?? [])).toContain('Binario 21');
  });
});

describe('story bible cards in exports', () => {
  const common = { x: 0, y: 0, w: 240, z: 'a0', parent: null, createdBy: null, createdAt: 0 };
  const flat = (ops: readonly Op[]): Op[] =>
    ops.flatMap((op) => (op.kind === 'clip' ? [op, ...flat(op.ops)] : [op]));
  const words = (ops: readonly Op[]) =>
    flat(ops).flatMap((op) => (op.kind === 'text' ? [op.text] : []));

  it('draws the face of a character, never its contact or notes', () => {
    const marta = {
      ...common,
      id: 'marta0001',
      type: 'character',
      name: 'Marta',
      role: 'Capotreno',
      actor: 'Giulia Neri',
      contact: 'agenzia@example.com',
      notes: 'Provino il 12',
    } as Element;
    const h = cardHeight(marta, 240, ctx) ?? 0;
    expect(h).toBeGreaterThanOrEqual(76);
    const shown = words(drawCard({ el: marta, x: 0, y: 0, w: 240, h }, ctx)).join(' ');
    expect(shown).toContain('Marta');
    expect(shown).toContain('Capotreno');
    expect(shown).toContain('Giulia Neri');
    expect(shown).not.toContain('agenzia');
    expect(shown).not.toContain('Provino');
  });

  it('draws a location with its setting and light, without the address', () => {
    const cabin = {
      ...common,
      id: 'cabin0001',
      type: 'location',
      name: 'Cabina del guardiano',
      setting: 'int',
      light: 'Neon verde',
      address: 'Via dei Binari 4',
    } as Element;
    const h = cardHeight(cabin, 240, ctx) ?? 0;
    const shown = words(drawCard({ el: cabin, x: 0, y: 0, w: 240, h }, ctx)).join(' ');
    expect(shown).toContain('Cabina del guardiano');
    expect(shown).toContain('INT.');
    expect(shown).toContain('Neon verde');
    expect(shown).not.toContain('Binari');
  });
});

describe('section pages', () => {
  it('heads the first page and continues long sections on the next ones', () => {
    const setup = { paper: 'slide', orientation: 'landscape' } as const;
    const rows = Array.from({ length: 80 }, (_, i) => [`09:${i}`, `Shot ${i}`, 'Anna']);
    const pages = sectionPages(
      setup,
      'Call sheet',
      [
        { title: 'Schedule', columns: [1.3, 4, 2], rows, empty: 'No blocks' },
        { title: 'Cast', columns: [2, 3], rows: [], empty: 'Nothing yet' },
      ],
      ctx,
    );
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect([page.width, page.height]).toEqual([960, 540]);
    const texts = (page: Page) => page.ops.flatMap((op) => (op.kind === 'text' ? [op.text] : []));
    expect(texts(pages[0] as Page)[0]).toBe('Call sheet');
    expect(texts(pages[1] as Page)).not.toContain('Call sheet');
    const all = pages.flatMap(texts);
    expect(all).toContain('Shot 79');
    expect(all).toContain('Nothing yet');
  });
});
