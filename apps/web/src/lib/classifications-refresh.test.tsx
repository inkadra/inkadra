// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom
import { DEFAULT_CLASSIFICATIONS } from '@inkadra/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { api } from './api.ts';
import { useClassifications, useShotCatalogs } from './classifications.ts';

vi.mock('./api.ts', () => ({ api: { get: vi.fn() } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
function Reader() {
  useClassifications();
  return null;
}
function Frame() {
  useShotCatalogs();
  return null;
}

it('asks once a minute at most on mount and focus, and again at once after a failure', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
  const get = vi.mocked(api.get).mockRejectedValueOnce(new Error('offline'));
  get.mockResolvedValue(DEFAULT_CLASSIFICATIONS);
  const root = createRoot(document.createElement('div'));
  const focus = () => act(async () => void window.dispatchEvent(new Event('focus')));
  await act(async () => root.render(<Reader />));
  expect(get).toHaveBeenCalledTimes(1);
  await focus();
  expect(get).toHaveBeenCalledTimes(2);
  await focus();
  await act(async () => root.render([<Reader key="a" />, <Reader key="b" />]));
  expect(get).toHaveBeenCalledTimes(2);
  now.mockReturnValue(1_061_000);
  await focus();
  expect(get).toHaveBeenCalledTimes(3);
  await act(async () => root.unmount());
});

it('reads the lists of a frame again when the network is back', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(2_000_000);
  const get = vi.mocked(api.get);
  get.mockClear().mockRejectedValueOnce(new Error('offline'));
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render([<Frame key="a" />, <Frame key="b" />]));
  expect(get).toHaveBeenCalledTimes(1);
  await act(async () => void window.dispatchEvent(new Event('online')));
  expect(get).toHaveBeenCalledTimes(2);
  await act(async () => void window.dispatchEvent(new Event('online')));
  expect(get).toHaveBeenCalledTimes(2);
  await act(async () => root.unmount());
});
