import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import en from '../src/i18n/en.json';
import itMessages from '../src/i18n/it.json';
import { drawIcon, iconPng } from './icons.ts';
import { offlinePage, webManifest } from './pages.ts';
import { pwa, splitFiles } from './plugin.ts';

describe('files the worker keeps', () => {
  const chunk = (name: string, module: string, more: object = {}) => ({
    type: 'chunk',
    fileName: `assets/${name}-aaaaaaaa.js`,
    moduleIds: [`/repo/apps/web/${module}`],
    imports: [],
    dynamicImports: [],
    ...more,
  });
  const js = (...names: string[]) => names.map((name) => `assets/${name}-aaaaaaaa.js`);
  const bundle = (board: object = {}, assets: string[] = []) => {
    const files = [
      chunk('index', 'src/main.tsx', { isEntry: true, dynamicImports: js('BoardPage', 'it') }),
      chunk('BoardPage', 'src/board/BoardPage.tsx', {
        dynamicImports: js('engine', 'originals', 'pdf', 'hls', 'leaflet'),
        viteMetadata: { importedCss: new Set(['assets/board-aaaaaaaa.css']) },
        ...board,
      }),
      chunk('it', 'src/i18n/it.json'),
      chunk('engine', 'src/board/export/engine.ts', { imports: js('pdf-lib') }),
      chunk('originals', 'src/board/export/originals.ts', { imports: js('engine') }),
      chunk('pdf-lib', 'node_modules/pdf-lib/es/index.js'),
      chunk('pdf', 'node_modules/pdfjs-dist/build/pdf.mjs'),
      chunk('hls', 'node_modules/hls.js/dist/hls.light.mjs'),
      chunk('leaflet', 'node_modules/leaflet/dist/leaflet-src.js'),
      ...[
        'offline.js',
        'assets/board-aaaaaaaa.css',
        'assets/leaflet-aaaaaaaa.css',
        'assets/inter-latin-400-normal-aaaaaaaa.woff2',
        'assets/inter-greek-400-normal-aaaaaaaa.woff2',
        'assets/pdf.worker.min-aaaaaaaa.mjs',
        'assets/Inter_400Regular-aaaaaaaa.ttf',
        'assets/fraunces-latin-600-normal-aaaaaaaa.woff',
        'assets/inter-latin-400-normal-aaaaaaaa.woff',
        'assets/index-aaaaaaaa.js.map',
        ...assets,
      ].map((fileName) => ({ type: 'asset', fileName })),
    ];
    return Object.fromEntries(files.map((f) => [f.fileName, f])) as never;
  };

  it('installs with the pages and the board, and leaves the optional parts to their first use', () => {
    const { precache, onDemand } = splitFiles(bundle());
    expect(precache).toEqual([
      ...js('BoardPage'),
      'assets/board-aaaaaaaa.css',
      ...js('index'),
      'assets/inter-latin-400-normal-aaaaaaaa.woff2',
      'offline.js',
    ]);
    expect(onDemand).toEqual(
      [
        ...js('engine', 'hls', 'it', 'leaflet', 'originals', 'pdf', 'pdf-lib'),
        'assets/inter-greek-400-normal-aaaaaaaa.woff2',
        'assets/leaflet-aaaaaaaa.css',
        'assets/pdf.worker.min-aaaaaaaa.mjs',
        'assets/Inter_400Regular-aaaaaaaa.ttf',
        'assets/fraunces-latin-600-normal-aaaaaaaa.woff',
      ].sort(),
    );
  });

  it('fails the build when an optional part becomes part of a page', () => {
    expect(() => splitFiles(bundle({ imports: js('engine') }))).toThrow('engine');
  });

  it('fails the build when two optional parts share a name, which an update goes by', () => {
    expect(() => splitFiles(bundle({}, ['assets/pdf-bbbbbbbb.js']))).toThrow('pdf-bbbbbbbb.js');
    expect(() => splitFiles(bundle({}, ['assets/worker-pdf-bbbbbbbb.js']))).not.toThrow();
  });
});

describe('web app manifest', () => {
  it('describes an installable app at the site root', () => {
    const manifest = webManifest(en);
    expect(manifest).toMatchObject({
      name: 'Inkadra',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      theme_color: '#0E0E10',
      background_color: '#0E0E10',
    });
    const sizes = manifest.icons.map((i) => `${i.sizes} ${i.purpose}`);
    expect(sizes).toEqual(
      expect.arrayContaining(['192x192 any', '512x512 any', '512x512 maskable']),
    );
  });
});

describe('index.html', () => {
  it('links the manifest and the Apple icon, and opens standalone from the iOS home screen', () => {
    const hook = pwa().transformIndexHtml as unknown as () => Array<{
      tag: string;
      attrs: Record<string, string>;
    }>;
    const tags = hook();
    const attrs = (tag: string, key: string, value: string) =>
      tags.find((t) => t.tag === tag && t.attrs[key] === value)?.attrs;
    expect(attrs('link', 'rel', 'manifest')?.href).toBe('/manifest.webmanifest');
    expect(attrs('link', 'rel', 'apple-touch-icon')?.href).toBe('/icons/apple-touch-icon.png');
    expect(attrs('meta', 'name', 'apple-mobile-web-app-capable')?.content).toBe('yes');
    expect(attrs('meta', 'name', 'apple-mobile-web-app-title')?.content).toBe('Inkadra');
    expect(attrs('meta', 'name', 'apple-mobile-web-app-status-bar-style')?.content).toBe('default');
  });
});

describe('offline page', () => {
  const html = offlinePage({ it: itMessages, en, fr: en });

  it('has every language, English first', () => {
    expect(html).toContain('<h1 id="title">You are offline</h1>');
    expect(html).toContain('Sei offline');
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('&quot;fr&quot;');
  });

  it('uses only the precached external script under enforced CSP', () => {
    expect(html).toContain('<script src="/offline.js"></script>');
    expect(html).not.toContain('<script>');
  });
});

describe('icons', () => {
  it('writes a valid PNG of the requested size', () => {
    const png = iconPng({ size: 48, tile: '#EDEDED', ink: '#0E0E10' });
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(png.toString('ascii', 12, 16)).toBe('IHDR');
    expect(png.readUInt32BE(16)).toBe(48);
    expect(png.readUInt32BE(20)).toBe(48);
    const idat = png.indexOf('IDAT');
    const rows = inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4)));
    expect(rows.length).toBe(48 * (48 * 4 + 1));
  });

  it('leaves the corners of the rounded tile transparent, unless full bleed', () => {
    const at = (pixels: Uint8Array, size: number, x: number, y: number) => [
      ...pixels.subarray((y * size + x) * 4, (y * size + x) * 4 + 4),
    ];
    const tile = drawIcon({ size: 64, tile: '#EDEDED', ink: '#0E0E10' });
    expect(at(tile, 64, 0, 0)[3]).toBe(0);
    expect(at(tile, 64, 32, 4)).toEqual([0xed, 0xed, 0xed, 255]);
    const full = drawIcon({ size: 64, tile: '#EDEDED', ink: '#0E0E10', fullBleed: true });
    expect(at(full, 64, 0, 0)).toEqual([0xed, 0xed, 0xed, 255]);
    // The first frame, solid ink.
    expect(at(full, 64, 20, 32)).toEqual([0x0e, 0x0e, 0x10, 255]);
  });
});
