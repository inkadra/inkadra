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
  PDFDocument,
  type PDFFont,
  type PDFImage,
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
 * appears as the first strong script in a string). Splitting a line into RTL and non-RTL runs
 * keeps Latin words, numbers and punctuation from being reversed on mixed lines.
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
const RTL_CHAR = new RegExp(`[${RTL_SCRIPTS}]`, 'u');
const RTL_RUN = new RegExp(
  `[${RTL_SCRIPTS}][${RTL_SCRIPTS}\\p{Mn}]*(?:[ \\t]+[${RTL_SCRIPTS}][${RTL_SCRIPTS}\\p{Mn}]*)*`,
  'gu',
);

function directionalRuns(text: string): string[] {
  if (!RTL_CHAR.test(text)) return [text];
  const runs: string[] = [];
  let cursor = 0;
  RTL_RUN.lastIndex = 0;
  for (const match of text.matchAll(RTL_RUN)) {
    const start = match.index;
    if (start > cursor) runs.push(text.slice(cursor, start));
    runs.push(match[0]);
    cursor = start + match[0].length;
  }
  if (cursor < text.length) runs.push(text.slice(cursor));
  return runs;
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
