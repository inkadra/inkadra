// @vitest-environment happy-dom
import type { StorageLimits } from '@inkadra/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { api } from '../lib/api.ts';
import { StorageLimitsCards } from './StorageLimitsSettings.tsx';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('../lib/api.ts', () => ({ api: { get: vi.fn(), patch: vi.fn() } }));

it('keeps the limits on the page when a change is not saved', async () => {
  vi.mocked(api.get).mockResolvedValue({
    usedBytes: 1e9,
    total: null,
    perUser: null,
    warnPercent: 80,
    growthPerMonth: 0,
    uploadMaxSize: 0,
    disk: null,
    locked: { total: false, perUser: false },
  } as unknown as StorageLimits);
  vi.mocked(api.patch).mockRejectedValue(new Error('offline'));
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () => root.render(<StorageLimitsCards usage={null} />));
  await act(async () => host.querySelector<HTMLInputElement>('input[value="limit"]')?.click());
  expect(api.patch).toHaveBeenCalledOnce();
  expect(host.textContent).toContain('storageLimits.title');
  act(() => root.unmount());
});
