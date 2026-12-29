// SPDX-License-Identifier: MPL-2.0
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import fontkit from '@pdf-lib/fontkit';
import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
} from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { measureFrom } from './measure.ts';
import type { FontWeight, Page } from './ops.ts';
import { type PdfImage, renderPdf } from './pdf.ts';

const require = createRequire(import.meta.url);

/** Inter as the web loads it, read from `@expo-google-fonts/inter` on disk (test-only). */
function inter(): Record<FontWeight, Uint8Array> {
  const file = (name: string) =>
    readFileSync(require.resolve(`@expo-google-fonts/inter/${name}/Inter_${name}.ttf`));
  const semibold = file('600SemiBold');
  return {
    400: file('400Regular'),
    500: file('500Medium'),
    600: semibold,
    700: file('700Bold'),
    heading: semibold,
  };
}

const bytesOf = (base64: string) => Uint8Array.from(Buffer.from(base64, 'base64'));

/** A 48 × 32 JPEG in colour. */
const JPEG = bytesOf(
  '/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYyLjExLjEwMAD/2wBDAAgQEBMQExYWFhYWFhoYGhsbGxoaGhobGxsdHR0iIiIdHR0bGx0dICAiIiUmJSMjIiMmJigoKDAwLi44ODpFRVP/xABrAAADAQEBAQAAAAAAAAAAAAAFBgABBAIHAQEBAQAAAAAAAAAAAAAAAAAAAQMQAAECAwQJBQEAAAAAAAAAAAECAwAEERVkk+IhBRNTQdGSURIxIrOCNHIRAQEAAAAAAAAAAAAAAAAAAACB/8AAEQgAIAAwAwEiAAIRAAMRAP/aAAwDAQACEQMRAD8A+tzD6ZZpTqwSlNK+NK6SBxI7wJtG6TuDmjdagqknQASfZ6f2mDG3Z3jfUnnGag1o3Sdwc0Vo3Sdwc0GduzvG+pPOLbs7xvqTziwBrRuk7g5oLS76ZlpLqAQlVaeVK6CRwJ7R727O8b6k84D6qBTJNAgg+/1/tUQZrf8AC99PkTDHHFMMJmWlNLJCVUr40roIPEHtAmzr3O42WCmOKFyzr3O42WKzr3O42WAY4XNUfhZ+/wAiorOvc7jZYLS7CZZpLSCSlNaeVK6STwA7wH//2Q==',
);

/** A 3 × 2 PNG in greys (the JPEG's shape), what the test's grey provider gives back. */
const GREY_PNG = bytesOf(
  'iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAAAAAC4HznGAAAADklEQVR4nGNocDjBAMQAC7gDEW8W+sAAAAAASUVORK5CYII=',
);

const META = { title: 'Pictures', author: '', subject: 'Test', language: 'en' };

/** Page 1 with a picture in colour and the same picture twice in greys, see-through. */
const PAGE: Page = {
  width: 200,
  height: 100,
  ops: [
    { kind: 'image', key: 'floor', x: 10, y: 10, w: 48, h: 32, fit: 'cover' },
    {
      kind: 'image',
      key: 'floor',
      x: 70,
      y: 10,
      w: 48,
      h: 32,
      fit: 'cover',
      grey: true,
      opacity: 0.6,
    },
    { kind: 'image', key: 'floor', x: 130, y: 10, w: 48, h: 32, fit: 'cover', grey: true },
    { kind: 'text', text: 'Floor', x: 10, y: 60, size: 10, weight: 400, color: '#202020' },
  ],
};

const IMAGES = new Map<string, PdfImage>([
  ['floor', { width: 48, height: 32, bytes: JPEG, type: 'jpeg' }],
]);

/**
 * The page's drawing operators, one per line, the resources' random numbers as `#`, and the
 * filter of each picture it draws: what is the same however often it is written (dates and
 * subset tags are not).
 */
async function written(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes);
  const node = pdf.getPage(0).node;
  const contents = node.Contents();
  if (!contents) throw new Error('A page without contents');
  const parts = contents instanceof PDFArray ? contents.asArray() : [contents];
  const ops = parts
    .map((part) => (part instanceof PDFRef ? pdf.context.lookup(part) : part))
    .map((stream) => {
      if (!(stream instanceof PDFRawStream)) throw new Error('Unexpected page contents');
      return new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode());
    })
    .join('\n')
    .replace(/\/([A-Za-z]+(?:-[A-Za-z]+)*)-\d+/g, '/$1-#')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const xObjects = node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  // pdf-lib names a picture once per drawing; each picture is one object.
  const refs = new Map((xObjects?.values() ?? []).map((ref) => [ref.toString(), ref]));
  const pictures = [...refs.values()]
    .map((ref) => pdf.context.lookup(ref))
    .map((stream) => (stream instanceof PDFRawStream ? stream.dict : null))
    .map((dict) =>
      [
        dict?.get(PDFName.of('Filter'))?.toString(),
        dict?.get(PDFName.of('ColorSpace'))?.toString(),
        `${dict?.get(PDFName.of('Width'))}x${dict?.get(PDFName.of('Height'))}`,
      ].join(' '),
    )
    .sort();
  return { ops, pictures };
}

describe('renderPdf', () => {
  it('draws the pictures in greys the provider gives, asking once per picture', async () => {
    const asked: PdfImage[] = [];
    const grey = async (img: PdfImage): Promise<PdfImage> => {
      asked.push(img);
      return { width: 3, height: 2, bytes: GREY_PNG, type: 'png' };
    };
    const bytes = await renderPdf([PAGE], inter(), IMAGES, META, { grey });
    expect(asked).toEqual([IMAGES.get('floor')]);
    const { ops, pictures } = await written(bytes);
    // The JPEG as given and the provider's PNG (pdf-lib writes it as RGB), nothing else.
    expect(pictures).toEqual(['/DCTDecode /DeviceRGB 48x32', '/FlateDecode /DeviceRGB 3x2']);
    expect(ops.filter((op) => op.endsWith(' Do'))).toEqual([
      '/Image-# Do',
      '/Image-# Do',
      '/Image-# Do',
    ]);
    expect(ops.join('\n')).toBe(OPERATORS);
    // Written again: the same operators, nothing random in them.
    expect((await written(await renderPdf([PAGE], inter(), IMAGES, META, { grey }))).ops).toEqual(
      ops,
    );
  });

  it('leaves out a picture in greys the provider cannot make', async () => {
    const bytes = await renderPdf([PAGE], inter(), IMAGES, META, { grey: async () => null });
    const { ops, pictures } = await written(bytes);
    expect(pictures).toEqual(['/DCTDecode /DeviceRGB 48x32']);
    expect(ops.filter((op) => op.endsWith(' Do'))).toEqual(['/Image-# Do']);
  });

  it('draws a picture in greys as given without a provider', async () => {
    const { ops, pictures } = await written(await renderPdf([PAGE], inter(), IMAGES, META));
    expect(pictures).toEqual(['/DCTDecode /DeviceRGB 48x32']);
    expect(ops.filter((op) => op.endsWith(' Do'))).toHaveLength(3);
  });

  it('embeds Inter subsets whose glyphs keep their outlines, Polish and Cyrillic too', async () => {
    // Google Fonts' TTFs have glyphs of odd length; as given, fontkit's subset truncates their
    // offsets and most letters print blank (`evenGlyphs` pads them first).
    const text = 'Przez okno, łagodne światło · Свет из окна, мягкий · NOTES';
    const fonts = inter();
    const page: Page = {
      width: 400,
      height: 100,
      ops: [
        { kind: 'text', text, x: 10, y: 20, size: 10, weight: 400, color: '#202020' },
        { kind: 'text', text, x: 10, y: 60, size: 10, weight: 600, color: '#202020' },
      ],
    };
    const pdf = await PDFDocument.load(await renderPdf([page], fonts, new Map(), META));
    const source = { Regular: fonts[400], SemiBold: fonts[600] };
    const checked: string[] = [];
    for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFDict) || obj.get(PDFName.of('Type')) !== PDFName.of('FontDescriptor'))
        continue;
      const name = /^\/Inter-(\w+)-\d+$/.exec(String(obj.get(PDFName.of('FontName'))))?.[1];
      // Every weight is embedded; the page draws two of them.
      if (name !== 'Regular' && name !== 'SemiBold') continue;
      const program = obj.lookup(PDFName.of('FontFile2'));
      if (!(program instanceof PDFRawStream)) throw new Error(`No font program for ${name}`);
      const subset = fontkit.create(Buffer.from(decodePDFRawStream(program).decode()));
      const whole = fontkit.create(Buffer.from(source[name]));
      // pdf-lib adds the glyphs in the order the text lays them out, after .notdef.
      const used = [...new Set(whole.layout(text).glyphs.map((g) => g.id))];
      const outline = (glyph: { path: { toSVG(): string } }) => glyph.path.toSVG();
      expect(used.map((_, n) => outline(subset.getGlyph(n + 1)))).toEqual(
        used.map((id) => outline(whole.getGlyph(id))),
      );
      expect(used.filter((id) => outline(whole.getGlyph(id)) !== '').length).toBeGreaterThan(30);
      checked.push(name);
    }
    expect(checked.sort()).toEqual(['Regular', 'SemiBold']);
  });

  it('refuses to write a PDF with zero pages', async () => {
    await expect(renderPdf([], inter(), new Map(), META)).rejects.toThrow(RangeError);
  });

  it('keeps RTL word order, readable LTR/digits, joiners, and non-overlapping missing glyphs', async () => {
    const fonts = inter();
    const measure = measureFrom(fonts);
    const size = 10;
    const rightMargin = 380;
    const lines = [
      'שלום, עולם.',
      'שלום, אב.',
      'מרדף 2026 שלום',
      'מרדף 2026 שלום עולם',
      'מרדף — Scene 12A',
      'Scene 12A — מרדף (לילה) END',
      '12 — مرحبا بالعالم — Very long English text',
      'מחר 12:30, רחוב הרצל 5',
      'مرحـبا',
      'می\u200cخواهم',
      'م\u200dرحبا',
      'שָׁלוֹם',
    ];
    const rightAligned = ['שלום, עולם.', 'מרדף 2026 שלום', 'מרדף — Scene 12A'];
    const pageHeight = 420;
    const page: Page = {
      width: 400,
      height: pageHeight,
      ops: [
        ...lines.map((text, i) => ({
          kind: 'text' as const,
          text,
          x: 10,
          y: 20 + i * 24,
          size,
          weight: 400 as const,
          color: '#202020',
        })),
        ...rightAligned.map((text, i) => ({
          kind: 'text' as const,
          text,
          x: rightMargin - measure(text, size, 400),
          y: 320 + i * 24,
          size,
          weight: 400 as const,
          color: '#202020',
        })),
      ],
    };
    const bytes = await renderPdf([page], fonts, new Map(), META);
    const pdf = await PDFDocument.load(bytes);

    // Read the embedded Regular ToUnicode CMap and CIDFont /W + /DW widths as a PDF viewer does.
    const toUnicode = new Map<number, string>();
    const cidWidths = new Map<number, number>();
    let defaultWidth = 1000;
    for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFDict) || obj.get(PDFName.of('Type')) !== PDFName.of('Font')) continue;
      const base = String(obj.get(PDFName.of('BaseFont')) ?? '');
      if (!base.includes('Inter-Regular')) continue;
      const subtype = obj.get(PDFName.of('Subtype'));
      if (subtype === PDFName.of('Type0')) {
        const cmapStream = obj.lookup(PDFName.of('ToUnicode'));
        if (cmapStream instanceof PDFRawStream) {
          const cmap = new TextDecoder('latin1').decode(decodePDFRawStream(cmapStream).decode());
          const section = /beginbfchar([\s\S]*?)endbfchar/.exec(cmap)?.[1] ?? '';
          for (const match of section.matchAll(/<([0-9A-Fa-f]{4})>\s*<([0-9A-Fa-f]+)>/g)) {
            const cid = Number.parseInt(match[1] ?? '0', 16);
            const units = (match[2] ?? '').match(/.{4}/g)?.map((u) => Number.parseInt(u, 16)) ?? [];
            toUnicode.set(cid, String.fromCharCode(...units));
          }
        }
        const descendants = obj.lookupMaybe(PDFName.of('DescendantFonts'), PDFArray);
        const cidFont = descendants?.lookupMaybe(0, PDFDict);
        const dw = cidFont?.lookupMaybe(PDFName.of('DW'), PDFNumber);
        if (dw) defaultWidth = dw.asNumber();
        const w = cidFont?.lookupMaybe(PDFName.of('W'), PDFArray);
        if (w) {
          for (let i = 0; i < w.size(); ) {
            const first = w.get(i);
            const second = w.get(i + 1);
            if (first instanceof PDFNumber && second instanceof PDFArray) {
              const startCid = first.asNumber();
              for (let k = 0; k < second.size(); k += 1) {
                const val = second.get(k);
                if (val instanceof PDFNumber) cidWidths.set(startCid + k, val.asNumber());
              }
              i += 2;
            } else {
              i += 1;
            }
          }
        }
      }
    }

    // CID 0 (.notdef) must declare Inter's real advance width (656.25), not default to 1000.
    expect(cidWidths.get(0)).toBeCloseTo(656.25, 2);

    const { ops } = await written(bytes);
    const drawn: Array<{ x: number; y: number; text: string; width: number }> = [];
    let currentX = 0;
    let currentY = 0;
    for (const op of ops) {
      const tm = /^1 0 0 1 ([0-9.+-]+) ([0-9.+-]+) Tm$/.exec(op);
      if (tm) {
        currentX = Number(tm[1]);
        currentY = Number(tm[2]);
        continue;
      }
      const tj = /^<([0-9A-Fa-f]+)> Tj$/.exec(op);
      if (tj) {
        const cids = ((tj[1] ?? '').match(/.{4}/g) ?? []).map((h) => Number.parseInt(h, 16));
        const text = cids.map((cid) => (cid === 0 ? '□' : (toUnicode.get(cid) ?? '?'))).join('');
        const width = cids.reduce(
          (sum, cid) => sum + ((cidWidths.get(cid) ?? defaultWidth) * size) / 1000,
          0,
        );
        drawn.push({ x: currentX, y: currentY, text, width });
      }
    }

    const lineAt = (i: number) => drawn.filter((d) => d.y === pageHeight - (20 + i * 24));

    // 0-1: "שלום, עולם." and asymmetric "שלום, אב." — single RTL run identical to main (second word on left).
    expect(lineAt(0).map((r) => r.text)).toEqual(['.□□□□ ,□□□□']);
    expect(lineAt(1).map((r) => r.text)).toEqual(['.□□ ,□□□□']);

    // 2-3: "מרדף 2026 שלום" and asymmetric "מרדף 2026 שלום עולם" — RTL word order with LTR 2026.
    expect(lineAt(2).map((r) => r.text)).toEqual(['□□□□ ', '2026', ' □□□□']);
    expect(lineAt(3).map((r) => r.text)).toEqual(['□□□□ □□□□ ', '2026', ' □□□□']);

    // 4: "מרדף — Scene 12A" — RTL base (first strong char is מ): Scene 12A LTR on left, מרדף on right.
    expect(lineAt(4).map((r) => r.text)).toEqual(['Scene 12A', ' — □□□□']);

    // 5: "Scene 12A — מרדף (לילה) END" — LTR base (first strong char is S): RTL phrase stays in middle.
    expect(lineAt(5).map((r) => r.text)).toEqual(['Scene 12A — ', '(□□□□) □□□□', ' END']);

    // 6: "12 — مرحبا بالعالم — Very long English text" — RTL base: English left, Arabic middle, 12 right.
    expect(lineAt(6).map((r) => r.text)).toEqual([
      'Very long English text',
      ' — □□□□□□□ □□□□□ — ',
      '12',
    ]);

    // 7: "מחר 12:30, רחוב הרצל 5" — RTL base with readable 12:30 and 5.
    expect(lineAt(7).map((r) => r.text)).toEqual(['5', ' □□□□ □□□□ ,', '12:30', ' □□□']);

    // 8-11: Joiners (tatweel, ZWNJ, ZWJ, combining marks) never split a word into multiple runs.
    expect(lineAt(8)).toHaveLength(1);
    expect(lineAt(9)).toHaveLength(1);
    expect(lineAt(10)).toHaveLength(1);
    expect(lineAt(11)).toHaveLength(1);

    // Consecutive runs on every line must never overlap when rendered with the PDF's /W widths.
    for (let i = 0; i < lines.length; i += 1) {
      const runs = lineAt(i);
      for (let r = 0; r + 1 < runs.length; r += 1) {
        const curr = runs[r]!;
        const next = runs[r + 1]!;
        expect(curr.x + curr.width).toBeLessThanOrEqual(next.x + 0.01);
      }
    }

    // Right-aligned lines containing missing glyphs must not run past the right margin.
    for (let i = 0; i < rightAligned.length; i += 1) {
      const runs = drawn.filter((d) => d.y === pageHeight - (320 + i * 24));
      expect(runs.length).toBeGreaterThan(0);
      const last = runs[runs.length - 1]!;
      expect(last.x + last.width).toBeLessThanOrEqual(rightMargin + 0.01);
    }
  });
});

/**
 * The page's operators: the colour picture, the grey one at 0.6 (its graphics state), the grey one
 * again from the same object, then the text.
 */
const OPERATORS = `1 j
q
1 0 0 1 10 58 cm
1 0 0 1 0 0 cm
48 0 0 32 0 0 cm
1 0 0 1 0 0 cm
/Image-# Do
Q
q
/GS-# gs
1 0 0 1 70 58 cm
1 0 0 1 0 0 cm
48 0 0 32 0 0 cm
1 0 0 1 0 0 cm
/Image-# Do
Q
q
1 0 0 1 130 58 cm
1 0 0 1 0 0 cm
48 0 0 32 0 0 cm
1 0 0 1 0 0 cm
/Image-# Do
Q
q
BT
0.12549019607843137 0.12549019607843137 0.12549019607843137 rg
/Inter-Regular-# 10 Tf
24 TL
1 0 0 1 10 40 Tm
<00010002000300030004> Tj
T*
ET
Q`;
