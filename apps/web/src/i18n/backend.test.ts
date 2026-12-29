// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom
import i18next from 'i18next';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const chunks = vi.hoisted(() => ({
  reloadForUpdate: vi.fn(async () => false),
}));

vi.mock('../lib/chunks.ts', async (original) => ({
  ...(await original<typeof import('../lib/chunks.ts')>()),
  reloadForUpdate: chunks.reloadForUpdate,
}));

import { localeBackend, retryOnline } from './backend.ts';

async function createApp(loaders: Parameters<typeof localeBackend>[0], timeoutMs = 10_000) {
  const instance = i18next.createInstance();
  await instance.use(localeBackend(loaders, timeoutMs)).init({
    resources: { en: { translation: { hello: 'Hello' } } },
    partialBundledLanguages: true,
    lng: 'en',
    fallbackLng: 'en',
  });
  retryOnline(instance);
  return instance;
}

beforeEach(() => {
  chunks.reloadForUpdate.mockReset().mockResolvedValue(false);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('calls reloadForUpdate and retries once on focus after an online chunk error', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  const chunkErr = new TypeError(
    'Failed to fetch dynamically imported module: https://app.example/assets/it-old.js',
  );
  const itLoader = vi
    .fn(async () => ({ default: { hello: 'Ciao' } }))
    .mockRejectedValueOnce(chunkErr);
  const instance = await createApp({ it: itLoader });

  await instance.changeLanguage('it');
  expect(instance.t('hello')).toBe('Hello');
  expect(chunks.reloadForUpdate).toHaveBeenCalledWith(chunkErr);

  const shown = new Promise((resolve) => instance.on('languageChanged', resolve));
  window.dispatchEvent(new Event('focus'));
  await shown;
  expect(instance.t('hello')).toBe('Ciao');
  expect(itLoader).toHaveBeenCalledTimes(2);

  // Subsequent focus events do not reload again once the catalogue is loaded.
  window.dispatchEvent(new Event('focus'));
  expect(itLoader).toHaveBeenCalledTimes(2);
});

it('retries once on visibilitychange when already online, without looping on persistent failure', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  let visibility: DocumentVisibilityState = 'hidden';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);

  const transient = vi
    .fn(async () => ({ default: { hello: 'Hallo' } }))
    .mockRejectedValueOnce(new Error('Timed out loading de'));
  const instance = await createApp({ de: transient });

  await instance.changeLanguage('de');
  expect(instance.t('hello')).toBe('Hello');
  expect(chunks.reloadForUpdate).not.toHaveBeenCalled();

  // Hidden visibilitychange is ignored; visible triggers the single retry.
  document.dispatchEvent(new Event('visibilitychange'));
  expect(transient).toHaveBeenCalledOnce();

  visibility = 'visible';
  const shown = new Promise((resolve) => instance.on('languageChanged', resolve));
  document.dispatchEvent(new Event('visibilitychange'));
  await shown;
  expect(instance.t('hello')).toBe('Hallo');
  expect(transient).toHaveBeenCalledTimes(2);

  // A persistently failing language retries at most once while online.
  const persistent = vi.fn(() =>
    Promise.reject(new TypeError('Importing a module script failed.')),
  );
  const stuck = await createApp({ fr: persistent });
  await stuck.changeLanguage('fr');
  expect(persistent).toHaveBeenCalledTimes(1);

  document.dispatchEvent(new Event('visibilitychange'));
  await vi.waitFor(() => expect(persistent).toHaveBeenCalledTimes(2));

  window.dispatchEvent(new Event('focus'));
  document.dispatchEvent(new Event('visibilitychange'));
  await Promise.resolve();
  expect(persistent).toHaveBeenCalledTimes(2);
});

it('triggers reloadForUpdate when an offline language returns online to a stale deploy chunk', async () => {
  let online = false;
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
  const stale = new TypeError('Importing a module script failed.');
  const es = vi.fn(() => Promise.reject(stale));
  const instance = await createApp({ es });

  await instance.changeLanguage('es');
  expect(chunks.reloadForUpdate).not.toHaveBeenCalled();

  online = true;
  window.dispatchEvent(new Event('online'));
  await vi.waitFor(() => expect(es).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(chunks.reloadForUpdate).toHaveBeenCalledWith(stale));
});
