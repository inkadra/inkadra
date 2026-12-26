// @vitest-environment node

import { type PdfPage, parseFountain, pdfPagesToFountain } from '@inkadra/canvas-core/screenplay';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it } from 'vitest';
import { buildScriptPdf } from './fixtures/script-pdf.ts';

/** The text layer as the import worker reads it, with pdf.js itself. */
async function pagesOf(bytes: Uint8Array): Promise<PdfPage[]> {
  const pdf = await getDocument({ data: bytes, useSystemFonts: true }).promise;
  const pages: PdfPage[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const { items } = await page.getTextContent();
    pages.push({
      width: 612,
      items: items.flatMap((i) =>
        'str' in i
          ? [
              {
                str: i.str,
                x: i.transform[4] ?? 0,
                y: i.transform[5] ?? 0,
                height: i.height,
                width: i.width,
              },
            ]
          : [],
      ),
    });
  }
  return pages;
}

it('imports a Celtx-style PDF as its six scenes, with the title page as metadata', async () => {
  const script = parseFountain(pdfPagesToFountain(await pagesOf(await buildScriptPdf())));
  expect(script.scenes.map((s) => [s.number, s.heading, s.prelude])).toEqual([
    ['1', 'EXT. STRADA FUORI CASA - NIGHT', undefined],
    ['2', 'INT. SCALE CONDOMINIO - NIGHT', undefined],
    ['3', 'INT. CASA LUCA - NIGHT', undefined],
    ['4', 'INT. INGRESSO CASA - NIGHT', undefined],
    ['5', 'INT. CAMERA DI LUCA - NIGHT', undefined],
    ['6', 'INT. SALOTTO FESTA - NIGHT', undefined],
  ]);
  expect(script.titlePage).toEqual({
    title: 'UNA FESTA DI PROVA.',
    credit: 'Written by',
    author: 'Anna Rossi, Luca Bianchi',
    revision: 'First Draft',
    'draft date': '01/02/2026',
  });
  expect(script.title).toBe('UNA FESTA DI PROVA.');
});

it('leaves no page numbers, footers or page-break splits in actions and dialogue', async () => {
  const script = parseFountain(pdfPagesToFountain(await pagesOf(await buildScriptPdf())));
  const text = JSON.stringify(script.scenes);
  expect(text).not.toContain('Celtx');
  expect(script.scenes.flatMap((s) => s.blocks).filter((b) => b.kind === 'action')).toSatisfy(
    (blocks: Array<{ text: string }>) => blocks.every((b) => !/^\d+\.$/.test(b.text)),
  );
  expect(script.scenes[0]?.blocks).toEqual([
    {
      kind: 'action',
      text: 'ESTABLISHING SHOT: Vediamo i fari di una macchina spegnersi, in un parcheggio fuori da un condominio. LUCA (25) scende frettolosamente e fa per entrare nel palazzo.',
    },
    { kind: 'transition', text: 'CUT TO' },
  ]);
  // A paragraph cut by a page break is one action; so is a speech.
  const four = script.scenes[3]?.blocks ?? [];
  expect(four.filter((b) => b.kind === 'action').at(-1)).toEqual({
    kind: 'action',
    text: 'Tutta l’attenzione degli invitati si concentra su ANNA e sul suo infortunio.',
  });
  const five = script.scenes[4]?.blocks ?? [];
  expect(five.at(-2)).toMatchObject({
    kind: 'dialogue',
    character: 'SEBASTIANO',
    lines: [{ text: 'Ma come hai fatto a salire con le scale e il gesso?' }],
  });
});

it('keeps a wrapped parenthetical in one piece', async () => {
  const script = parseFountain(pdfPagesToFountain(await pagesOf(await buildScriptPdf())));
  const giorgia = script.scenes[3]?.blocks.find(
    (b) => b.kind === 'dialogue' && b.character === 'GIORGIA' && b.lines.length > 1,
  );
  expect(giorgia).toMatchObject({
    lines: [
      { text: '(passando la stampella a Luca)', parenthetical: true },
      { text: 'Mettile da qualche parte!' },
    ],
  });
});

it('reads GIORGIA and GIORGIA V.O. as one character', async () => {
  const script = parseFountain(pdfPagesToFountain(await pagesOf(await buildScriptPdf())));
  expect(script.characters).toEqual(['TUTTI', 'ANNA', 'SEBASTIANO', 'GIORGIA']);
  const voices = script.scenes
    .flatMap((s) => s.blocks)
    .filter((b) => b.kind === 'dialogue' && b.character === 'GIORGIA');
  expect(voices.map((b) => (b.kind === 'dialogue' ? b.extension : 'x'))).toEqual([
    '(V.O.)',
    undefined,
    '(V.O.)',
  ]);
});

const page = (...lines: Array<[number, number, string]>): PdfPage => ({
  width: 612,
  items: lines.map(([x, y, str]) => ({ str, x, y, height: 12 })),
});

it('drops MORE and CONTINUED markers and lines repeated at the edge of the pages', () => {
  const header = (y = 750): [number, number, string] => [108, y, 'DRAFT 2 – CONFIDENTIAL'];
  const text = pdfPagesToFountain([
    page(
      header(),
      [108, 707, 'INT. KITCHEN - DAY'],
      [245, 681, 'ANNA'],
      [173, 668, 'Wait for me'],
      [245, 655, '(MORE)'],
    ),
    page(
      header(),
      [245, 707, "ANNA (CONT'D)"],
      [173, 694, 'at the door.'],
      [108, 30, '(CONTINUED)'],
    ),
    page(header(), [108, 707, 'INT. HALL - DAY'], [108, 681, 'Empty.']),
  ]);
  const script = parseFountain(text);
  expect(script.scenes.map((s) => s.heading)).toEqual(['INT. KITCHEN - DAY', 'INT. HALL - DAY']);
  expect(JSON.stringify(script)).not.toMatch(/MORE|CONFIDENTIAL|CONTINUED/);
  expect(script.characters).toEqual(['ANNA']);
});

it('does not take a first page with action for a title page', () => {
  const script = parseFountain(
    pdfPagesToFountain([
      page([108, 707, 'FADE IN'], [108, 681, 'A road at dawn.']),
      page([108, 707, 'EXT. ROAD - DAWN'], [108, 681, 'A car.']),
    ]),
  );
  expect(script.scenes[0]).toMatchObject({ prelude: true });
  expect(script.scenes).toHaveLength(2);
});

/** One heading a page, each with what the left and the right margin print beside it. */
async function headings(font: StandardFonts, rows: Array<[string, string, string]>) {
  const doc = await PDFDocument.create();
  const face = await doc.embedFont(font);
  for (const [left, heading, right] of rows) {
    const sheet = doc.addPage([612, 792]);
    if (left) sheet.drawText(left, { x: 54, y: 700, size: 12, font: face });
    sheet.drawText(heading, { x: 108, y: 700, size: 12, font: face });
    if (right) sheet.drawText(right, { x: 533, y: 700, size: 12, font: face });
    sheet.drawText('Mara waits.', { x: 108, y: 670, size: 12, font: face });
  }
  const pages = await pagesOf(await doc.save());
  // As a reader that does not say how wide a run is.
  const bare = pages.map((p) => ({ ...p, items: p.items.map(({ width: _, ...i }) => i) }));
  return [pages, bare].map((source) =>
    parseFountain(pdfPagesToFountain(source)).scenes.map((s) => [s.number, s.heading]),
  );
}

it.each([StandardFonts.Courier, StandardFonts.Helvetica])(
  'reads the scene numbers of a revised shooting script in either margin (%s)',
  async (font) => {
    const numbers = ['12', '12A', 'A1', 'AA12', '12AA', '12-A', '12.1'];
    const rows = numbers.flatMap(
      (n): Array<[string, string, string]> => [
        [n, 'INT. KITCHEN - NIGHT', n],
        [n, 'INT. KITCHEN - NIGHT', ''],
        ['', 'INT. KITCHEN - NIGHT', n],
      ],
    );
    const expected = rows.map(([left, heading, right]) => [left || right, heading]);
    for (const scenes of await headings(font, rows)) expect(scenes).toEqual(expected);
  },
);

/** A line as items, `[text, x]`, with a paragraph under it; heights as an exporter may give them. */
const lineOf = (runs: Array<[string, number]>, height = 12) =>
  parseFountain(
    pdfPagesToFountain([
      {
        width: 612,
        items: [
          ...runs.map(([str, x]) => ({ str, x, y: 700, height, width: str.length * 7.2 })),
          { str: 'Mara waits.', x: 108, y: 670, height, width: 79 },
        ],
      },
    ]),
  ).scenes.map((s) => [s.number, s.heading, s.time]);

it('leaves the marks of a revised line out of its heading and number', () => {
  const heading: [string, number] = ['INT. KITCHEN - NIGHT', 108];
  const read = [['12A', 'INT. KITCHEN - NIGHT', 'night']];
  for (const left of [[], [['12A', 54]]] as Array<Array<[string, number]>>) {
    expect(lineOf([...left, heading, ['12A', 500], ['*', 560]])).toEqual(read);
    expect(lineOf([...left, heading, ['12A', 500], ['*', 526]])).toEqual(read);
    expect(lineOf([...left, heading, ['12A *', 500]])).toEqual(read);
  }
  expect(lineOf([['12A', 54], heading, ['*', 560]])).toEqual(read);
  expect(lineOf([['12A INT. KITCHEN - NIGHT 12A *', 54]])).toEqual(read);
  // Only at the end of the line: one inside the heading is its text.
  expect(
    lineOf([
      ['INT. BAR *', 108],
      ['NOVA - NIGHT', 187],
      ['*', 560],
    ])[0]?.[1],
  ).toBe('INT. BAR * NOVA - NIGHT');
});

it.each([0, -12])('keeps the number beside the text when runs are %i high', (height) => {
  const rows = lineOf(
    [
      ['INT. ROOM', 108],
      ['12', 180],
    ],
    height,
  );
  expect(rows.map(([number, heading]) => [number, heading])).toEqual([[undefined, 'INT. ROOM 12']]);
});

it('reads a number in both margins when a long heading ends near the right one', () => {
  const heading = 'INT. THE OLD WAREHOUSE BY THE RIVER, SECOND FLOOR - NIGHT';
  const end = 108 + heading.length * 7.2;
  expect(
    lineOf([
      ['12A', 54],
      [heading, 108],
      ['12A', end + 22],
    ])[0]?.slice(0, 2),
  ).toEqual(['12A', heading]);
  // A place that shares the number of its scene, a space after the word before.
  expect(
    lineOf([
      ['12', 54],
      ['INT. ROOM', 108],
      ['12', 180],
    ])[0]?.slice(0, 2),
  ).toEqual(['12', 'INT. ROOM 12']);
});

it('keeps the numbers that belong to a heading', async () => {
  const rows: Array<[string, string, string]> = [
    ['', 'INT. ROOM 12', ''],
    ['', 'EXT. HIGHWAY 61', ''],
    ['', 'INT. APARTMENT 4B', ''],
    ['', 'INT. HOUSE - DAY 1', ''],
    ['', 'INT. OFFICE - 12:00', ''],
    ['12', 'INT. ROOM 12', ''],
    ['12', 'INT. ROOM 12', '12'],
    ['', 'INT. ROOM 12', '12A'],
    ['', 'EXT. ROAD TO THE OLD MILL BEHIND THE STATION, KM 12', '7'],
  ];
  const expected = rows.map(([left, heading, right]) => [left || right || undefined, heading]);
  for (const scenes of await headings(StandardFonts.Courier, rows))
    expect(scenes).toEqual(expected);
});

it('reads a line that comes as one run, without positions', () => {
  const script = parseFountain(
    pdfPagesToFountain([
      page([54, 707, '12AA INT. HALL - DAY 12AA'], [108, 681, 'Empty.']),
      page([108, 707, 'INT. ROOM 12'], [108, 681, 'Empty.']),
    ]),
  );
  expect(script.scenes.map((s) => [s.number, s.heading])).toEqual([
    ['12AA', 'INT. HALL - DAY'],
    [undefined, 'INT. ROOM 12'],
  ]);
});
