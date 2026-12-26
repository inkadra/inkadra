// @vitest-environment happy-dom
import type { StorageLimits } from '@inkadra/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../lib/api.ts';
import { StorageLimitsCards } from './StorageLimitsSettings.tsx';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('../lib/api.ts', () => ({ api: { get: vi.fn(), patch: vi.fn() } }));

const limits = (total: number | null) =>
  ({
    usedBytes: 1e9,
    total,
    perUser: null,
    warnPercent: 80,
    growthPerMonth: 0,
    uploadMaxSize: 0,
    disk: null,
    locked: { total: false, perUser: false },
  }) as unknown as StorageLimits;
const host = document.createElement('div');
let root: ReturnType<typeof createRoot>;
async function show(total: number | null) {
  vi.mocked(api.get).mockResolvedValue(limits(total));
  root = createRoot(host);
  await act(async () => root.render(<StorageLimitsCards usage={null} />));
}
afterEach(() => {
  act(() => root.unmount());
  vi.clearAllMocks();
});

it('keeps the limits on the page when a change is not saved', async () => {
  await show(null);
  vi.mocked(api.patch).mockRejectedValueOnce(new Error('offline'));
  await act(async () => host.querySelector<HTMLInputElement>('input[value="limit"]')?.click());
  expect(api.patch).toHaveBeenCalledOnce();
  expect(host.textContent).toContain('storageLimits.title');
});

it('puts a refused size back, unless something else was typed meanwhile', async () => {
  await show(500e9);
  const field = host.querySelector('input[inputmode="decimal"]') as HTMLInputElement;
  const type = (text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, text);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const enter = () =>
    act(async () => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
  vi.mocked(api.patch).mockRejectedValueOnce(new Error('offline'));
  await type('200');
  await enter();
  expect(api.patch).toHaveBeenCalledWith('/instance/storage-limits', { total: 200e9 });
  expect(field.value).toBe('500');
  let refuse = (_: Error) => {};
  vi.mocked(api.patch).mockReturnValueOnce(
    new Promise((_, reject) => {
      refuse = reject;
    }),
  );
  await type('300');
  await enter();
  await type('30');
  await act(async () => refuse(new Error('offline')));
  expect(field.value).toBe('30');
});
