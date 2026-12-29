// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { PdfReader } from './PdfReader.tsx';

const mock = vi.hoisted(() => ({ getDocument: vi.fn() }));
vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {}, getDocument: mock.getDocument }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const host = document.createElement('div');
let root = createRoot(host);
afterEach(() => {
  act(() => root.unmount());
  root = createRoot(host);
  vi.useRealTimers();
  vi.clearAllMocks();
});
it('shows an error and destroys a PDF load that stalls', async () => {
  vi.useFakeTimers();
  const destroy = vi.fn(async () => {});
  mock.getDocument.mockReturnValue({ promise: new Promise(() => {}), destroy });
  await act(async () => root.render(<PdfReader url="/pdf" name="Script" />));
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('viewer.pdfError');
  expect(destroy).toHaveBeenCalledOnce();
});
it('surfaces unreadable PDF errors instead of leaving a loader', async () => {
  mock.getDocument.mockImplementation(() => ({
    promise: Promise.reject(new Error('Invalid PDF')),
    destroy: vi.fn(async () => {}),
  }));
  await act(async () => root.render(<PdfReader url="/pdf" name="Script" />));
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(host.querySelector('[role="status"]')).toBeNull();
});
it('says the reader did not load, not that the PDF is broken', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  mock.getDocument.mockImplementation(() => ({
    promise: Promise.reject(
      new Error(
        'Setting up fake worker failed: "Failed to fetch dynamically imported module: /w.mjs".',
      ),
    ),
    destroy: vi.fn(async () => {}),
  }));
  await act(async () => root.render(<PdfReader url="/pdf" name="Script" />));
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('appError.unreachableTitle');
  vi.restoreAllMocks();
});

it('cleans up resolved PDF pages on page change and unmount', async () => {
  const cleanups = [vi.fn(), vi.fn()];
  const getPage = vi.fn(async (n: number) => ({
    getViewport: () => ({ width: 800, height: 1000 }),
    render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
    cleanup: cleanups[n - 1],
  }));
  mock.getDocument.mockReturnValue({
    promise: Promise.resolve({ numPages: 2, getPage }),
    destroy: vi.fn(async () => {}),
  });

  await act(async () => root.render(<PdfReader url="/pdf" name="Script" />));
  expect(cleanups[0]).not.toHaveBeenCalled();

  const next = [...host.querySelectorAll('button')].find(
    (b) => b.textContent === 'viewer.pdfNext',
  )!;
  await act(async () => next.click());
  expect(cleanups[0]).toHaveBeenCalledTimes(1);
  expect(cleanups[1]).not.toHaveBeenCalled();

  await act(async () => root.unmount());
  expect(cleanups[1]).toHaveBeenCalledTimes(1);
});
