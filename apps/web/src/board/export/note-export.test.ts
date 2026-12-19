// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
import { createElement } from '@inkadra/canvas-core';
import { initBoardDoc, roots } from '@inkadra/doc-schema';
import type { TFunction } from 'i18next';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { resetAssetCache } from '../assets.ts';
import { BoardStore } from '../store.ts';
import { ExportCache } from './cache.ts';
import { buildPages, type ExportEnv, type ExportRequest, exportFile } from './engine.ts';
import { noteBlocks } from './note-text.ts';
import type { Op } from './pages.ts';
import { FLOOR_PLAN_JPEG, fileFetch } from './plan-sheet-node.fixture.ts';

/**
 * The pictures and numbered lists of a note, from its document to the exported file (decisions
 * 0038 and 0074). The decoder exists only in a browser: every picture is the fixture's 48 × 32.
 */

type Spec = [name: string, attrs: Record<string, unknown>, ...children: (Spec | string)[]];
const p = (text: string): Spec => ['paragraph', {}, text];
const picture = (assetId: string): Spec => ['noteImage', { assetId }];
const item = (...children: Spec[]): Spec => ['listItem', {}, ...children];

function node([name, attrs, ...children]: Spec): Y.XmlElement {
  const el = new Y.XmlElement(name);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value as string);
  el.insert(
    0,
    children.map((c) => (typeof c === 'string' ? new Y.XmlText(c) : node(c))),
  );
  return el;
}

function write(doc: Y.Doc, noteId: string, body: Spec[]) {
  const fragment = roots(doc).elements.get(noteId)?.get('body');
  if (!(fragment instanceof Y.XmlFragment)) throw new Error('Not a note');
  fragment.insert(0, body.map(node));
}

const PAD = 12;
/** Files the server has: 480 × 320, with a thumbnail unless they are still uploading. */
const files = new Map<string, 'ready' | 'pending'>();

beforeEach(() => {
  resetAssetCache();
  files.clear();
  files.set('photo', 'ready');
  files.set('other', 'ready');
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/thumb/')) return new Response(FLOOR_PLAN_JPEG as BlobPart);
    const id = /\/assets\/([^/]+)$/.exec(url)?.[1];
    const status = id && files.get(id);
    if (!status) return fileFetch(input, init);
    return Response.json({
      id,
      kind: 'image',
      status,
      filename: `${id}.jpg`,
      size: 10,
      url: `/api/v1/assets/${id}/file`,
      width: 480,
      height: 320,
      variants: status === 'ready' ? [{ width: 480, height: 320, url: `/thumb/${id}` }] : [],
    });
  });
  vi.stubGlobal('createImageBitmap', async () => ({ width: 48, height: 32, close() {} }));
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      getContext = () => ({ fillRect() {}, drawImage() {} });
      convertToBlob = async () => new Blob([FLOOR_PLAN_JPEG as BlobPart]);
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

function board(...notes: { body: Spec[]; w?: number; hidden?: boolean }[]) {
  const doc = new Y.Doc();
  initBoardDoc(doc, 'b1');
  const ids = notes.map(({ body, w = 264, hidden }, i) => {
    const at = { x: i * 400, y: 0 };
    const { id } = createElement(
      doc,
      'note',
      at,
      { w, ...(hidden ? { guestHidden: true } : {}) } as never,
      { userId: null },
    );
    write(doc, id, body);
    return id;
  });
  return { doc, ids, store: new BoardStore(doc) };
}

const request = (extra: Partial<ExportRequest> = {}): ExportRequest => ({
  format: 'pdf',
  what: 'board',
  paper: 'a4',
  orientation: 'landscape',
  framesPerPage: 4,
  titlePage: false,
  logo: null,
  comments: false,
  audience: 'team',
  hideGuestHidden: false,
  approvedOnly: false,
  callSheet: false,
  ...extra,
});
const environment = (store: BoardStore, selection: string[] = []): ExportEnv => ({
  store,
  selection: new Set(selection),
  visible: null,
  projectName: 'Harbour',
  boardTitle: 'Notes',
  boards: null,
  threads: [],
  t: ((key: string) => key) as unknown as TFunction,
  language: 'en',
  cache: new ExportCache(),
});

type Flat = Exclude<Op, { kind: 'clip' }> & { bottom: number };
/** Every operation with the bottom of the tightest clip around it. */
const flat = (ops: readonly Op[], bottom = Number.POSITIVE_INFINITY): Flat[] =>
  ops.flatMap((op) =>
    op.kind === 'clip' ? flat(op.ops, Math.min(bottom, op.y + op.h)) : [{ ...op, bottom } as Flat],
  );
const of = <K extends Flat['kind']>(ops: Flat[], kind: K) =>
  ops.filter((op): op is Extract<Flat, { kind: K }> => op.kind === kind);

/** The note alone on its page, in board units, 24 from the edges. */
async function alone(body: Spec[], w?: number) {
  const { store, ids } = board({ body, ...(w ? { w } : {}) });
  const built = await buildPages(
    request({ format: 'png', what: 'selection' }),
    environment(store, ids),
  );
  expect(built.pages).toHaveLength(1);
  return { built, page: built.pages[0]!, ops: flat(built.pages[0]!.ops) };
}

describe('a picture in a note', () => {
  it('prints between the text before and after it, whole, on a note never measured', async () => {
    const { ops, built } = await alone([p('Before'), picture('photo'), p('After')]);
    const [image] = of(ops, 'image');
    expect(image).toMatchObject({ key: 'photo', x: 24 + PAD, w: 240, h: 160 });
    const [before, after] = of(ops, 'text');
    expect(before).toMatchObject({ text: 'Before' });
    expect(after).toMatchObject({ text: 'After' });
    expect(before!.y).toBeLessThan(image!.y);
    expect(after!.y).toBeGreaterThan(image!.y + image!.h);
    // Nothing is cut: the canvas guesses 64 for a note it has not drawn yet.
    expect(after!.y).toBeLessThan(after!.bottom);
    expect(built).toMatchObject({ notReady: 0, unavailable: 0 });
  });

  it('is never drawn larger than the file, as on the board', async () => {
    const { ops } = await alone([picture('photo')], 800);
    expect(of(ops, 'image')[0]).toMatchObject({ w: 480, h: 320 });
  });

  it.each([
    ['a list', ['bulletList', {}, item(p('Item'), picture('photo'))]],
    ['a quote', ['blockquote', {}, p('Quote'), picture('photo')]],
  ] as [string, Spec][])('prints inside %s, indented', async (_, block) => {
    const { ops } = await alone([block]);
    expect(of(ops, 'image')[0]).toMatchObject({ x: 24 + PAD + 16, w: 224 });
  });

  it('is in the PDF, with the text, for the team and for clients', async () => {
    const { store } = board(
      { body: [p('Before'), picture('photo'), p('After')] },
      { body: [picture('other')], hidden: true },
    );
    for (const [audience, pictures] of [
      ['team', 2],
      ['client', 1],
    ] as const) {
      const { blob } = await exportFile(request({ audience }), environment(store));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const pdf = await PDFDocument.load(bytes);
      const images = pdf.context
        .enumerateIndirectObjects()
        .filter(
          ([, o]) =>
            o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype')) === PDFName.of('Image'),
        );
      expect(images).toHaveLength(pictures);
      const page = await (await getDocument({ data: bytes.slice() }).promise).getPage(1);
      const text = (await page.getTextContent()).items.map((i) => ('str' in i ? i.str : ''));
      expect(text.join(' ')).toMatch(/Before.*After/);
    }
  });

  it('sets the height of a note stacked in a column', async () => {
    const { doc } = board();
    const column = createElement(doc, 'column', { x: 0, y: 0 }, { title: '' }, { userId: null });
    for (const body of [[picture('photo')], [p('Next')]] as Spec[][]) {
      const { id } = createElement(doc, 'note', { x: 0, y: 0 }, { parent: column.id } as never, {
        userId: null,
      });
      write(doc, id, body);
    }
    const built = await buildPages(request({ format: 'png' }), environment(new BoardStore(doc)));
    const ops = flat(built.pages[0]!.ops);
    const image = of(ops, 'image')[0]!;
    expect(image.y + image.h).toBeLessThanOrEqual(image.bottom);
    expect(of(ops, 'text').find((op) => op.text === 'Next')!.y).toBeGreaterThan(image.bottom);
  });

  it('leaves a placeholder and is counted when the file is gone or still uploading', async () => {
    files.set('late', 'pending');
    const { ops, built } = await alone([
      p('Before'),
      picture('gone'),
      picture('late'),
      ['noteImage', {}],
      p('After'),
    ]);
    expect(of(ops, 'image')).toEqual([]);
    expect(of(ops, 'text').map((op) => op.text)).toEqual([
      'Before',
      ...Array(3).fill('board.note.pictureMissing'),
      'After',
    ]);
    expect(of(ops, 'text').every((op) => op.y < op.bottom)).toBe(true);
    expect(built).toMatchObject({ notReady: 1, unavailable: 1 });
  });
});

describe('lists in a note', () => {
  const body = (...blocks: Spec[]) => {
    const fragment = new Y.Doc().getXmlFragment('body');
    fragment.insert(0, blocks.map(node));
    return fragment;
  };

  it('numbers an ordered list from its start, and restarts a nested one', async () => {
    const list: Spec = [
      'orderedList',
      { start: 9 },
      item(p('Nine'), p('More'), ['orderedList', {}, item(p('Inner'))]),
      item(p('Ten'), ['bulletList', {}, item(p('Dot'))]),
    ];
    expect(noteBlocks(body(list))).toEqual([
      { kind: 'li', text: 'Nine', depth: 1, marker: '9.' },
      { kind: 'li', text: 'More', depth: 1 },
      { kind: 'li', text: 'Inner', depth: 2, marker: '1.' },
      { kind: 'li', text: 'Ten', depth: 1, marker: '10.' },
      { kind: 'li', text: 'Dot', depth: 2, marker: '•' },
    ]);
    const { ops } = await alone([list]);
    expect(of(ops, 'text').map((op) => op.text)).toEqual([
      '9.',
      'Nine',
      'More',
      '1.',
      'Inner',
      '10.',
      'Ten',
      '•',
      'Dot',
    ]);
  });

  it('keeps the items of a list inside a quote apart', () => {
    const quote: Spec = [
      'blockquote',
      {},
      p('Said'),
      ['orderedList', {}, item(p('A')), item(p('B'))],
    ];
    expect(noteBlocks(body(quote)).map((b) => 'text' in b && b.text)).toEqual(['Said', 'A', 'B']);
  });

  it('gives a list item the height of its wrapped lines', async () => {
    // Wraps only at the narrower width of a list item.
    const words = Array(60).fill('wide').join(' ');
    const { ops } = await alone([['bulletList', {}, item(p(words))], p('Last')]);
    const last = of(ops, 'text').at(-1)!;
    expect(last.text).toBe('Last');
    expect(last.y).toBeLessThan(last.bottom);
  });
});
