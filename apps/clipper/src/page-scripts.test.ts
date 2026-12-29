// SPDX-License-Identifier: MPL-2.0
// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  collectImagesInPage,
  readImageInPage,
  readSelectionInPage,
  showToastInPage,
} from './page-scripts.ts';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  document.getElementById('inkadra-clipper-toast')?.remove();
  Reflect.deleteProperty(document, 'images');
});

describe('readImageInPage', () => {
  it('returns a data URL for a valid image response', async () => {
    const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/png', 'content-length': String(blob.size) }),
        blob: async () => blob,
      })),
    );
    const result = await readImageInPage('https://example.com/pic.png', 1024);
    expect('dataUrl' in result && result.dataUrl.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('rejects non-OK responses and non-image content types', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 403, headers: new Headers() })),
    );
    expect(await readImageInPage('https://example.com/a.png', 1024)).toEqual({
      failed: 'HTTP 403',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/html' }),
      })),
    );
    expect(await readImageInPage('https://example.com/login', 1024)).toEqual({
      failed: 'not an image',
    });
  });

  it('enforces maxBytes and the 32 MiB page limit from headers and blob size', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/jpeg', 'content-length': '2048' }),
      })),
    );
    expect(await readImageInPage('https://example.com/big.jpg', 1024)).toEqual({ tooLarge: true });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({
          'content-type': 'image/jpeg',
          'content-length': String(40 * 1024 * 1024),
        }),
      })),
    );
    expect(await readImageInPage('https://example.com/huge.jpg', 0)).toEqual({
      failed: 'too large to read in the page',
    });

    const oversizedBlob = new Blob([new Uint8Array(20)], { type: 'image/png' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/png' }),
        blob: async () => oversizedBlob,
      })),
    );
    expect(await readImageInPage('https://example.com/no-len.png', 10)).toEqual({
      tooLarge: true,
    });
  });

  it('returns failed when fetch throws', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('CORS blocked');
      }),
    );
    expect(await readImageInPage('https://example.com/cors.png', 1024)).toEqual({
      failed: 'CORS blocked',
    });
  });
});

describe('readSelectionInPage', () => {
  it('trims selection, caps length and avoids splitting a surrogate pair', () => {
    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => '  hello 😀 world  ',
    } as Selection);
    expect(readSelectionInPage(100)).toBe('hello 😀 world');
    // "hello " is 6 UTF-16 code units; cutting at 7 would leave a lone high surrogate.
    expect(readSelectionInPage(7)).toBe('hello ');
    expect(readSelectionInPage(8)).toBe('hello 😀');

    vi.spyOn(window, 'getSelection').mockReturnValue(null);
    expect(readSelectionInPage(100)).toBe('');
  });
});

describe('collectImagesInPage', () => {
  it('collects standalone and picture-wrapped images with metadata', () => {
    document.body.innerHTML = `
      <img src="https://example.com/a.jpg" srcset="a-2x.jpg 2x" alt="Frame A" />
      <picture>
        <source srcset="b.webp 1x, b-2x.webp 2x" />
        <img alt="Frame B" />
      </picture>
    `;
    // happy-dom omits document.images; expose the document's <img> list as browsers do.
    Object.defineProperty(document, 'images', {
      configurable: true,
      value: document.querySelectorAll('img'),
    });
    const result = collectImagesInPage();
    expect(result.baseUrl).toBe(document.baseURI);
    expect(result.images).toHaveLength(2);
    expect(result.images[0]).toMatchObject({
      src: 'https://example.com/a.jpg',
      srcset: 'a-2x.jpg 2x',
      sources: [],
      alt: 'Frame A',
    });
    expect(result.images[1]).toMatchObject({
      src: '',
      sources: ['b.webp 1x, b-2x.webp 2x'],
      alt: 'Frame B',
    });
  });
});

describe('showToastInPage', () => {
  it('mounts a toast, replaces an existing one, and removes it after 5 seconds', () => {
    vi.useFakeTimers();
    showToastInPage({
      text: 'Saved',
      tone: 'ok',
      linkText: 'Open',
      linkUrl: 'https://example.com/p/1',
    });
    const first = document.getElementById('inkadra-clipper-toast');
    expect(first).not.toBeNull();

    showToastInPage({ text: 'Failed', tone: 'error' });
    const second = document.getElementById('inkadra-clipper-toast');
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
    expect(document.querySelectorAll('#inkadra-clipper-toast')).toHaveLength(1);

    vi.advanceTimersByTime(4999);
    expect(document.getElementById('inkadra-clipper-toast')).toBe(second);
    vi.advanceTimersByTime(1);
    expect(document.getElementById('inkadra-clipper-toast')).toBeNull();
  });
});
