import { parseFountain } from '@inkadra/canvas-core/screenplay/fountain';
import { parseScreenplay } from '@inkadra/canvas-core/screenplay/parse';
import { type PdfPage, pdfPagesToFountain } from '@inkadra/canvas-core/screenplay/pdf-text';
import { MAX_SCRIPT_BYTES, ScriptError } from '@inkadra/canvas-core/screenplay/script';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { isChunkError } from '../../../lib/chunk-error.ts';

// Every screenplay (Fountain, FDX, PDF) is parsed in this disposable worker, so a crafted or huge
// script can't freeze the page: `readScreenplay` terminates it at its deadline.
// No remote fonts, CMaps, URLs, actions or attachments are read. Only inline PDF bytes.
// pdf.js runs in its fake-worker mode inside this disposable dedicated worker.
// Block resource fetches even if a future pdf.js default enables one. Module imports stay local.
self.fetch = async () => {
  throw new ScriptError('unsafe');
};
/** The browser could not read the file's bytes: the dialog says so, not "invalid". */
const UNREADABLE = Symbol('read');
const unreadable = () => Promise.reject(UNREADABLE);

self.onmessage = async (event: MessageEvent<File>) => {
  try {
    const file = event.data;
    if (file.size > MAX_SCRIPT_BYTES) throw new ScriptError('tooLarge');
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      self.postMessage({
        kind: 'screenplay',
        script: parseScreenplay(file.name, await file.text().catch(unreadable)),
      });
      return;
    }
    // pdf.js loads only for a PDF.
    const { GlobalWorkerOptions, getDocument } = await import('pdfjs-dist');
    GlobalWorkerOptions.workerSrc = workerUrl;
    const task = getDocument({
      data: new Uint8Array(await file.arrayBuffer().catch(unreadable)),
      useSystemFonts: true,
      disableFontFace: true,
      useWorkerFetch: false,
      disableAutoFetch: true,
      stopAtErrors: true,
    });
    const pdf = await task.promise;
    if (pdf.numPages > 300) throw new ScriptError('tooManyPages');
    const pages: PdfPage[] = [];
    // The text is counted while it is read, so a small PDF that inflates to gigabytes of text
    // stops at the size limit rather than after every page is held.
    let size = 0;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      if (content.items.length > 100_000) throw new ScriptError('tooLarge');
      for (const item of content.items) if ('str' in item) size += item.str.length;
      if (size > MAX_SCRIPT_BYTES) throw new ScriptError('tooLarge');
      const [left = 0, , right = 612] = page.view;
      pages.push({
        width: right - left,
        items: content.items.flatMap((item) =>
          'str' in item
            ? [
                {
                  str: item.str,
                  x: item.transform[4] ?? 0,
                  y: item.transform[5] ?? 0,
                  height: item.height,
                  width: item.width,
                },
              ]
            : [],
        ),
      });
      page.cleanup();
    }
    const text = pdfPagesToFountain(pages);
    await task.destroy();
    if (!text.trim()) throw new ScriptError('noText');
    self.postMessage({ kind: 'screenplay', script: parseFountain(text) });
  } catch (error) {
    self.postMessage({
      kind: 'screenplay',
      error:
        error instanceof ScriptError
          ? error.code
          : error === UNREADABLE
            ? 'read'
            : isChunkError(error)
              ? 'missing'
              : 'invalid',
    });
  }
};
