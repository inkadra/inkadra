import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dark } from '@inkadra/ui/tokens';
import { build, type Plugin, type Rollup } from 'vite';
import { LOCALES } from '../src/i18n/locales.ts';
import { isKept, OFFLINE_PAGE, part } from '../src/pwa/routing.ts';
import { iconPng } from './icons.ts';
import { APPLE_META, ICONS, offlinePage, offlineScript, themeColor, webManifest } from './pages.ts';

const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const json = (path: string) => JSON.parse(readFileSync(file(path), 'utf8'));

/**
 * Parts of the app that are kept on the device only once used (decision 0155), by a module of
 * each. Each is loaded with `import()` where a failure has its own message or fallback:
 * without a network a part never used says so and leaves the page in place.
 */
const ON_DEMAND = [
  /\/src\/i18n\/\w+\.json$/,
  /\/src\/board\/export\/engine\.ts$/,
  /\/src\/board\/export\/originals\.ts$/,
  /\/node_modules\/pdfjs-dist\//,
  /\/node_modules\/hls\.js\//,
  /\/node_modules\/leaflet\/.*\.js$/,
];

/**
 * Splits the files the worker keeps: `precache` when it installs, what the pages, the board and its
 * views load; `onDemand` from their first use: what only the parts above load, the fonts other
 * than the interface's Latin one, and what a web worker loads.
 */
export function splitFiles(bundle: Rollup.OutputBundle) {
  const chunks = Object.values(bundle).filter((file) => file.type === 'chunk');
  const holds = (chunk: Rollup.OutputChunk, wanted: RegExp) =>
    chunk.moduleIds.some((id) => wanted.test(id));
  const optional = (chunk: Rollup.OutputChunk) => ON_DEMAND.some((wanted) => holds(chunk, wanted));
  const needed = new Set(['offline.js']);
  const todo = chunks.filter((chunk) => chunk.isEntry);
  for (let chunk = todo.pop(); chunk; chunk = todo.pop()) {
    if (needed.has(chunk.fileName)) continue;
    needed.add(chunk.fileName);
    for (const css of chunk.viteMetadata?.importedCss ?? []) needed.add(css);
    for (const name of chunk.imports) todo.push(...chunks.filter((c) => c.fileName === name));
    for (const name of chunk.dynamicImports)
      todo.push(...chunks.filter((c) => c.fileName === name && !optional(c)));
  }
  // A static import would bring the part back into the precache without a word.
  for (const wanted of ON_DEMAND)
    if (!chunks.some((c) => holds(c, wanted) && !needed.has(c.fileName)))
      throw new Error(`${wanted} is no longer a part of the app loaded on demand (pwa/plugin.ts).`);
  const kept = Object.keys(bundle).filter(isKept).sort();
  const first = (name: string) => needed.has(name) || /\/inter-latin-\d.*\.woff2$/.test(name);
  const onDemand = kept.filter((name) => !first(name));
  // An update finds the parts in use by name: two with one name would each bring the other.
  const twice = onDemand.find((name, i) => onDemand.findIndex((n) => part(n) === part(name)) < i);
  if (twice) throw new Error(`Two parts loaded on demand share a name: ${twice} (pwa/plugin.ts).`);
  return { precache: kept.filter(first), onDemand };
}

/**
 * Makes the production build installable: manifest, icons, offline page and /sw.js with the
 * list of this build's files. Nothing changes in development, where no worker is registered.
 */
export function pwa(): Plugin {
  return {
    name: 'inkadra-pwa',
    apply: 'build',

    transformIndexHtml() {
      // At the end of <head>, so that <meta charset> stays first.
      const injectTo = 'head' as const;
      return [
        { tag: 'link', attrs: { rel: 'manifest', href: '/manifest.webmanifest' }, injectTo },
        { tag: 'link', attrs: { rel: 'apple-touch-icon', href: `/${ICONS.apple}` }, injectTo },
        // Added to the home screen, iOS opens the app without Safari's bars, under its name.
        // The default status bar keeps the clock readable in both themes; the layout pads for
        // the notch and the home indicator with env(safe-area-inset-*).
        ...Object.entries(APPLE_META).map(([name, content]) => ({
          tag: 'meta',
          attrs: { name, content },
          injectTo,
        })),
        ...(['dark', 'light'] as const).map((scheme) => ({
          tag: 'meta',
          attrs: {
            name: 'theme-color',
            content: themeColor[scheme],
            media: `(prefers-color-scheme: ${scheme})`,
          },
          injectTo,
        })),
      ];
    },

    generateBundle() {
      const en = json('../src/i18n/en.json');
      const messages = {
        ...Object.fromEntries(LOCALES.map((l) => [l, json(`../src/i18n/${l}.json`)])),
        en,
      };
      const colours = { tile: dark['logo-tile'], ink: dark['logo-ink'] };
      const emit = (fileName: string, source: string | Uint8Array) =>
        this.emitFile({ type: 'asset', fileName, source });

      emit('manifest.webmanifest', `${JSON.stringify(webManifest(en), null, 2)}\n`);
      emit('offline.js', offlineScript);
      emit(OFFLINE_PAGE.slice(1), offlinePage(messages));
      emit(ICONS.any192, iconPng({ size: 192, ...colours }));
      emit(ICONS.any512, iconPng({ size: 512, ...colours }));
      // Maskable icons are cropped to a circle as small as 80% of the side.
      emit(ICONS.maskable, iconPng({ size: 512, ...colours, fullBleed: true, scale: 0.8 }));
      emit(ICONS.apple, iconPng({ size: 180, ...colours, fullBleed: true, scale: 0.9 }));
    },

    async writeBundle(output, bundle) {
      const files = splitFiles(bundle);
      const precache = [OFFLINE_PAGE, ...files.precache.map((name) => `/${name}`)];
      const onDemand = files.onDemand.map((name) => `/${name}`);
      // Fingerprinted names change with their content; the offline page has to be hashed.
      const offline = bundle[OFFLINE_PAGE.slice(1)];
      const version = createHash('sha256')
        .update([...precache, ...onDemand].join('\n'))
        .update(offlineScript)
        .update(offline?.type === 'asset' ? offline.source : '')
        .digest('hex')
        .slice(0, 16);

      // The worker is its own small bundle: one classic script, no imports, at the site root.
      await build({
        configFile: false,
        logLevel: 'warn',
        publicDir: false,
        define: {
          __PRECACHE__: JSON.stringify(precache),
          __ON_DEMAND__: JSON.stringify(onDemand),
          __CACHE_VERSION__: JSON.stringify(version),
        },
        build: {
          outDir: output.dir,
          emptyOutDir: false,
          copyPublicDir: false,
          sourcemap: false,
          lib: {
            entry: file('../src/pwa/sw.ts'),
            formats: ['iife'],
            name: 'inkadraServiceWorker',
            fileName: () => 'sw.js',
          },
        },
      });
    },
  };
}
