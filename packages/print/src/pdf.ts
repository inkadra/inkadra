// SPDX-License-Identifier: MPL-2.0
import fontkit from '@pdf-lib/fontkit';
import {
  appendBezierCurve,
  clip,
  closePath,
  degrees,
  endPath,
  LineCapStyle,
  LineJoinStyle,
  lineTo,
  moveTo,
  PDFArray,
  PDFDict,
  PDFDocument,
  type PDFFont,
  type PDFImage,
  PDFName,
  PDFNumber,
  type PDFPage,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setLineJoin,
} from 'pdf-lib';
import { evenGlyphs } from './even-glyphs.ts';
import {
  type FontWeight,
  type ImageInfo,
  imagePlacement,
  type Op,
  type Page,
  roundedRectPath,
} from './ops.ts';

/** A picture for the PDF: its JPEG or PNG bytes, or none when it could not be loaded. */
export interface PdfImage extends ImageInfo {
  bytes?: Uint8Array;
  type?: 'jpeg' | 'png';
}

export interface PdfMeta {
  title: string;
  author: string;
  subject: string;
  language: string;
}

/**
 * Scripts that `@pdf-lib/fontkit` lays out right-to-left (reversing the whole glyph run when one
 * appears as the first strong script in a string). Splitting a line into directional runs keeps
 * Latin words and numbers readable on mixed and RTL lines while preserving RTL word order,
 * punctuation and joiners.
 *
 * shortcut: simplified two-level directional splitting (base direction from first strong character,
 * neutrals/digits resolved against surrounding strong types, ASCII ()[]{} paired/mirrored). Does
 * not implement full UBA explicit embeddings/isolates, weak types, Unicode bracket mirroring
 * beyond ASCII ()[]{}, or Arabic-Indic digit reversal (which fontkit reverses as Script=Arabic).
 * Upgrade to a full UBA implementation if rich multilingual typesetting is ever needed.
 */
const RTL_SCRIPTS =
  '\\p{Script=Arabic}\\p{Script=Hebrew}\\p{Script=Syriac}\\p{Script=Thaana}\\p{Script=Nko}' +
  '\\p{Script=Cypriot}\\p{Script=Kharoshthi}\\p{Script=Phoenician}\\p{Script=Lydian}' +
  '\\p{Script=Avestan}\\p{Script=Imperial_Aramaic}\\p{Script=Inscriptional_Pahlavi}' +
  '\\p{Script=Inscriptional_Parthian}\\p{Script=Old_South_Arabian}\\p{Script=Old_Turkic}' +
  '\\p{Script=Samaritan}\\p{Script=Mandaic}\\p{Script=Meroitic_Cursive}' +
  '\\p{Script=Meroitic_Hieroglyphs}\\p{Script=Manichaean}\\p{Script=Mende_Kikakui}' +
  '\\p{Script=Nabataean}\\p{Script=Old_North_Arabian}\\p{Script=Palmyrene}' +
  '\\p{Script=Psalter_Pahlavi}';
const JOINER = /(?:\u0640|\u200C|\u200D|\p{Mn}|\p{Mc})/u;
const RTL_STRONG = new RegExp(
  `(?![\\p{Nd}\\p{Mn}\\p{Mc}\\u0640\\u200C\\u200D])[${RTL_SCRIPTS}]`,
  'u',
);
const LTR_STRONG = new RegExp(`(?![${RTL_SCRIPTS}\\u0640\\u200C\\u200D\\p{Mn}\\p{Mc}])\\p{L}`, 'u');
const DIGIT = /^[0-9]$/;
const NUM_SEP = /^[:.,/-]$/;
const OPEN_BRACKET: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
const MIRROR_BRACKET: Record<string, string> = {
  '(': ')',
  ')': '(',
  '[': ']',
  ']': '[',
  '{': '}',
  '}': '{',
};

type DirClass = 'R' | 'L' | 'D' | 'J' | 'N';

function directionalRuns(text: string): string[] {
  if (!RTL_STRONG.test(text)) return [text];
  const chars = [...text];
  const n = chars.length;
  const cls: DirClass[] = chars.map((ch) => {
    if (JOINER.test(ch)) return 'J';
    if (DIGIT.test(ch)) return 'D';
    if (RTL_STRONG.test(ch)) return 'R';
    if (LTR_STRONG.test(ch)) return 'L';
    return 'N';
  });

  const base: 'R' | 'L' = cls.find((c) => c === 'R' || c === 'L') === 'L' ? 'L' : 'R';
  const baseLevel = base === 'R' ? 1 : 0;

  // Joiners (tatweel, ZWNJ, ZWJ, combining marks) attach to the adjacent word and never split it.
  for (let i = 0; i < n; i += 1) {
    if (cls[i] !== 'J') continue;
    const prev = i > 0 ? cls[i - 1] : undefined;
    if (prev === 'R' || prev === 'L' || prev === 'D') {
      cls[i] = prev;
    } else {
      let k = i + 1;
      while (k < n && cls[k] === 'J') k += 1;
      const next = k < n ? cls[k] : undefined;
      cls[i] = next === 'R' || next === 'L' || next === 'D' ? next : 'N';
    }
  }

  // Keep single separators inside numbers (e.g. 12:30, 3.14) in the same LTR digit run.
  for (let i = 1; i + 1 < n; i += 1) {
    if (
      cls[i] === 'N' &&
      NUM_SEP.test(chars[i] ?? '') &&
      cls[i - 1] === 'D' &&
      cls[i + 1] === 'D'
    ) {
      cls[i] = 'D';
    }
  }

  // Digits following a strong LTR letter (or in an LTR base with no prior strong RTL) stay LTR.
  let lastStrong: 'R' | 'L' = base;
  for (let i = 0; i < n; i += 1) {
    if (cls[i] === 'R' || cls[i] === 'L') lastStrong = cls[i] as 'R' | 'L';
    else if (cls[i] === 'D' && lastStrong === 'L') cls[i] = 'L';
  }

  // Pair ASCII brackets so enclosing parens/brackets stay on the same side as their contents.
  const openStack: Array<{ idx: number; close: string }> = [];
  for (let i = 0; i < n; i += 1) {
    if (cls[i] !== 'N') continue;
    const ch = chars[i] ?? '';
    const expectedClose = OPEN_BRACKET[ch];
    if (expectedClose) {
      openStack.push({ idx: i, close: expectedClose });
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      let match = -1;
      for (let s = openStack.length - 1; s >= 0; s -= 1) {
        if (openStack[s]?.close === ch) {
          match = s;
          break;
        }
      }
      if (match === -1) continue;
      const open = openStack[match];
      openStack.length = match;
      if (!open) continue;
      let hasR = false;
      let hasL = false;
      for (let k = open.idx + 1; k < i; k += 1) {
        if (cls[k] === 'R') hasR = true;
        else if (cls[k] === 'L') hasL = true;
      }
      if (hasR !== hasL) {
        const dir: 'R' | 'L' = hasR ? 'R' : 'L';
        cls[open.idx] = dir;
        cls[i] = dir;
      }
    }
  }

  // Resolve remaining neutrals: matching strong directions win, otherwise fall back to base.
  // Digits remaining as 'D' sit inside an RTL context, so they act as 'R' for surrounding neutrals.
  const eff = (c: DirClass): 'R' | 'L' => (c === 'L' ? 'L' : 'R');
  const resolved: DirClass[] = [...cls];
  for (let i = 0; i < n; ) {
    if (cls[i] !== 'N') {
      i += 1;
      continue;
    }
    let j = i;
    while (j < n && cls[j] === 'N') j += 1;
    const prev = i > 0 ? eff(cls[i - 1] ?? base) : base;
    const next = j < n ? eff(cls[j] ?? base) : base;
    const dir = prev === next ? prev : base;
    for (let k = i; k < j; k += 1) resolved[k] = dir;
    i = j;
  }

  const levels = resolved.map((c) => {
    if (c === 'R') return 1;
    if (c === 'D') return 2;
    return baseLevel === 1 ? 2 : 0;
  });

  const runs: Array<{ text: string; level: number }> = [];
  for (let i = 0; i < n; ) {
    const level = levels[i] ?? 0;
    let j = i + 1;
    while (j < n && levels[j] === level) j += 1;
    runs.push({ text: chars.slice(i, j).join(''), level });
    i = j;
  }

  // Visual reordering: reverse contiguous spans at level >= 1 (RTL runs and their embedded digits/LTR).
  for (let i = 0; i < runs.length; ) {
    if ((runs[i]?.level ?? 0) < 1) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < runs.length && (runs[j]?.level ?? 0) >= 1) j += 1;
    runs.splice(i, j - i, ...runs.slice(i, j).reverse());
    i = j;
  }

  return runs.map(({ text: run, level }) => {
    if (level !== 1) return run;
    // Mirror ASCII brackets inside RTL runs because fontkit reverses glyphs without mirroring.
    const mirrored = [...run].map((ch) => MIRROR_BRACKET[ch] ?? ch).join('');
    // A level-1 run without a strong RTL letter (neutrals between digits/LTR) would be laid out
    // LTR by fontkit; reverse its code points so it draws in RTL visual order.
    return RTL_STRONG.test(mirrored) ? mirrored : [...mirrored].reverse().join('');
  });
}

function color(hex: string) {
  const n = Number.parseInt(hex.slice(1, 7), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

// The web and the server load each font once and pass the same bytes to every export.
const paddedFonts = new WeakMap<Uint8Array, Uint8Array>();
function padded(font: Uint8Array): Uint8Array {
  let even = paddedFonts.get(font);
  if (!even) {
    even = evenGlyphs(font);
    paddedFonts.set(font, even);
  }
  return even;
}

const notdefWidths = new WeakMap<Uint8Array, number>();
function notdefWidth(font: Uint8Array): number {
  let width = notdefWidths.get(font);
  if (width === undefined) {
    const parsed = fontkit.create(font);
    width = (parsed.getGlyph(0).advanceWidth * 1000) / parsed.unitsPerEm;
    notdefWidths.set(font, width);
  }
  return width;
}

/**
 * pdf-lib's `CustomFontSubsetEmbedder` maps `.notdef` (glyph 0) to index `-1` in its glyph array,
 * so CID 0 is omitted from the CIDFont `/W` array and viewers fall back to 1000 (1 em) while
 * `widthOfTextAtSize` and `measureFrom` advance by the font's actual `.notdef` width (0.656 em in
 * Inter). Writing CID 0's width into `/W` and `/DW` makes viewer advance match measurement.
 */
function writeNotdefWidth(pdf: PDFDocument, font: PDFFont, width: number) {
  if (!Number.isFinite(width) || width <= 0) return;
  const dict = pdf.context.lookupMaybe(font.ref, PDFDict);
  const descendants = dict?.lookupMaybe(PDFName.of('DescendantFonts'), PDFArray);
  const cid = descendants?.lookupMaybe(0, PDFDict);
  if (!cid) return;
  const w = cid.lookupMaybe(PDFName.of('W'), PDFArray);
  const entry = pdf.context.obj([width]);
  const first = w && w.size() > 0 ? w.get(0) : undefined;
  if (!w || !(first instanceof PDFNumber)) {
    cid.set(PDFName.of('W'), pdf.context.obj([0, entry]));
  } else if (first.asNumber() > 0) {
    w.insert(0, PDFNumber.of(0));
    w.insert(1, entry);
  }
  cid.set(PDFName.of('DW'), PDFNumber.of(width));
}

/**
 * Writes the pages as a PDF with Inter and the heading font embedded (subset) and the pictures
 * as JPEG or PNG. The caller supplies the fonts' bytes, the pictures and, for a picture drawn in
 * greys, `grey`, which gives the same picture in greys (`greyPixels` is how; decision 0110);
 * without it such a picture is drawn as given.
 * Each font's bytes are prepared once per array and kept for later exports: do not change a
 * font's array after passing it here (pass a new array for new bytes).
 */
export async function renderPdf(
  pages: readonly Page[],
  fonts: Record<FontWeight, Uint8Array>,
  images: ReadonlyMap<string, PdfImage>,
  meta: PdfMeta,
  {
    signal,
    onPage,
    grey,
  }: {
    signal?: AbortSignal;
    onPage?: (done: number) => void;
    grey?: (img: PdfImage) => Promise<PdfImage | null>;
  } = {},
): Promise<Uint8Array> {
  if (pages.length === 0) throw new RangeError('A PDF needs at least one page.');
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(meta.title, { showInWindowTitleBar: true });
  pdf.setAuthor(meta.author);
  pdf.setSubject(meta.subject);
  pdf.setLanguage(meta.language);
  pdf.setCreator('Inkadra');
  pdf.setProducer('Inkadra');
  const embed = (bytes: Uint8Array) => pdf.embedFont(padded(bytes), { subset: true });
  const semibold = await embed(fonts[600]);
  const embedded = {
    400: await embed(fonts[400]),
    500: await embed(fonts[500]),
    600: semibold,
    700: await embed(fonts[700]),
    heading: fonts.heading === fonts[600] ? semibold : await embed(fonts.heading),
  } satisfies Record<FontWeight, PDFFont>;
  const pictures = new Map<string, PDFImage>();
  const pictureOf = async (key: string, inGreys = false) => {
    const greys = inGreys && grey !== undefined;
    const id = greys ? `${key}#grey` : key;
    let img = pictures.get(id);
    if (img) return img;
    const loaded = images.get(key);
    const source = greys && loaded ? await grey(loaded) : loaded;
    if (!source?.bytes) return null;
    img =
      source.type === 'png' ? await pdf.embedPng(source.bytes) : await pdf.embedJpg(source.bytes);
    pictures.set(id, img);
    return img;
  };
  for (const [n, page] of pages.entries()) {
    signal?.throwIfAborted();
    const out = pdf.addPage([page.width, page.height]);
    // Round joins keep pen strokes smooth; every drawing inherits it.
    out.pushOperators(setLineJoin(LineJoinStyle.Round));
    await drawOps(out, page.height, page.ops, embedded, pictureOf);
    onPage?.(n + 1);
  }
  signal?.throwIfAborted();
  await pdf.flush();
  writeNotdefWidth(pdf, embedded[400], notdefWidth(fonts[400]));
  writeNotdefWidth(pdf, embedded[500], notdefWidth(fonts[500]));
  writeNotdefWidth(pdf, embedded[600], notdefWidth(fonts[600]));
  writeNotdefWidth(pdf, embedded[700], notdefWidth(fonts[700]));
  if (embedded.heading !== embedded[600]) {
    writeNotdefWidth(pdf, embedded.heading, notdefWidth(fonts.heading));
  }
  return pdf.save();
}

async function drawOps(
  page: PDFPage,
  height: number,
  ops: readonly Op[],
  fonts: Record<FontWeight, PDFFont>,
  pictureOf: (key: string, grey?: boolean) => Promise<PDFImage | null>,
) {
  // SVG paths are placed with their origin at the top left of the page, y going down.
  const svg = { x: 0, y: height };
  for (const op of ops) {
    switch (op.kind) {
      case 'rect': {
        page.drawSvgPath(roundedRectPath(op.x, op.y, op.w, op.h, op.radius), {
          ...svg,
          ...(op.fill ? { color: color(op.fill) } : {}),
          ...(op.stroke ? { borderColor: color(op.stroke), borderWidth: op.lineWidth ?? 1 } : {}),
          ...(op.dash ? { borderDashArray: op.dash } : {}),
        });
        break;
      }
      case 'line':
        page.drawLine({
          start: { x: op.x1, y: height - op.y1 },
          end: { x: op.x2, y: height - op.y2 },
          color: color(op.color),
          thickness: op.width,
          ...(op.dash ? { dashArray: op.dash } : {}),
        });
        break;
      case 'text': {
        if (!op.text) break;
        const font = fonts[op.weight];
        const fill = color(op.color);
        const runs = directionalRuns(op.text);
        let x = op.x;
        for (let i = 0; i < runs.length; i += 1) {
          const run = runs[i];
          if (!run) continue;
          page.drawText(run, {
            x,
            y: height - op.y,
            size: op.size,
            font,
            color: fill,
          });
          if (i + 1 < runs.length) x += font.widthOfTextAtSize(run, op.size);
        }
        break;
      }
      case 'image': {
        const img = await pictureOf(op.key, op.grey);
        if (!img) break;
        const p = imagePlacement(img, op);
        if (!p.transformed || p.rotation === 0) {
          page.drawImage(img, {
            x: p.cx - p.drawW / 2,
            y: height - p.cy - p.drawH / 2,
            width: p.drawW,
            height: p.drawH,
            ...(op.opacity !== undefined && op.opacity < 1 ? { opacity: op.opacity } : {}),
          });
        } else {
          const theta = (-p.rotation * Math.PI) / 180;
          const cos = Math.cos(theta);
          const sin = Math.sin(theta);
          const dx = (p.drawW / 2) * cos - (p.drawH / 2) * sin;
          const dy = (p.drawW / 2) * sin + (p.drawH / 2) * cos;
          page.drawImage(img, {
            x: p.cx - dx,
            y: height - p.cy - dy,
            width: p.drawW,
            height: p.drawH,
            rotate: degrees(-p.rotation),
            ...(op.opacity !== undefined && op.opacity < 1 ? { opacity: op.opacity } : {}),
          });
        }
        break;
      }
      case 'polyline': {
        if (op.points.length < 4) break;
        let d = `M${op.points[0]} ${op.points[1]}`;
        for (let i = 2; i + 1 < op.points.length; i += 2)
          d += `L${op.points[i]} ${op.points[i + 1]}`;
        page.drawSvgPath(d, {
          ...svg,
          borderColor: color(op.color),
          borderWidth: op.width,
          borderLineCap: LineCapStyle.Round,
          ...(op.opacity !== undefined && op.opacity < 1 ? { borderOpacity: op.opacity } : {}),
        });
        break;
      }
      case 'polygon': {
        let d = `M${op.points[0]} ${op.points[1]}`;
        for (let i = 2; i + 1 < op.points.length; i += 2)
          d += `L${op.points[i]} ${op.points[i + 1]}`;
        page.drawSvgPath(`${d}Z`, {
          ...svg,
          color: color(op.fill),
          ...(op.opacity !== undefined && op.opacity < 1 ? { opacity: op.opacity } : {}),
        });
        break;
      }
      case 'ellipse':
        page.drawEllipse({
          x: op.cx,
          y: height - op.cy,
          xScale: op.rx,
          yScale: op.ry,
          borderColor: color(op.stroke),
          borderWidth: op.width,
        });
        break;
      case 'clip': {
        page.pushOperators(pushGraphicsState(), ...clipPath(op, height), clip(), endPath());
        await drawOps(page, height, op.ops, fonts, pictureOf);
        page.pushOperators(popGraphicsState());
        break;
      }
    }
  }
}

/** Path operators of a (rounded) box in PDF coordinates, y going up. */
function clipPath(
  box: { x: number; y: number; w: number; h: number; radius?: number },
  height: number,
) {
  const r = Math.max(0, Math.min(box.radius ?? 0, box.w / 2, box.h / 2));
  const k = r * 0.5523;
  const left = box.x;
  const right = box.x + box.w;
  const top = height - box.y;
  const bottom = height - box.y - box.h;
  return [
    moveTo(left + r, top),
    lineTo(right - r, top),
    appendBezierCurve(right - r + k, top, right, top - r + k, right, top - r),
    lineTo(right, bottom + r),
    appendBezierCurve(right, bottom + r - k, right - r + k, bottom, right - r, bottom),
    lineTo(left + r, bottom),
    appendBezierCurve(left + r - k, bottom, left, bottom + r - k, left, bottom + r),
    lineTo(left, top - r),
    appendBezierCurve(left, top - r + k, left + r - k, top, left + r, top),
    closePath(),
  ];
}
