// @vitest-environment happy-dom
import type { ProjectTransfer } from '@inkadra/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, RequestError } from '../lib/api.ts';
import { useTransfer } from './ProjectTransfer.tsx';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../lib/api.ts', async (load) => ({
  ...(await load<typeof import('../lib/api.ts')>()),
  api: { get: vi.fn() },
}));

const running = { id: 't1', status: 'running', progress: 0.2 } as ProjectTransfer;
const host = document.createElement('div');
let root: ReturnType<typeof createRoot>;
function Follow() {
  return useTransfer(running)?.status;
}
const seconds = async (n: number) => {
  for (let i = 0; i < n; i++) await act(async () => vi.advanceTimersByTimeAsync(1000));
};

beforeEach(async () => {
  vi.useFakeTimers();
  root = createRoot(host);
  await act(async () => root.render(<Follow />));
});
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.mocked(api.get).mockReset();
  vi.useRealTimers();
});

it.each([401, 403, 404])('stops asking for a transfer after %i', async (status) => {
  vi.mocked(api.get).mockRejectedValue(new RequestError(status, 'x', 'x'));
  await seconds(5);
  expect(api.get).toHaveBeenCalledOnce();
  expect(host.textContent).toBe('failed');
});

it('keeps asking when the connection drops, and rests while the page is hidden', async () => {
  vi.mocked(api.get).mockRejectedValue(new RequestError(0, 'network', 'x'));
  await seconds(3);
  expect(api.get).toHaveBeenCalledTimes(3);
  expect(host.textContent).toBe('running');
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  await seconds(3);
  expect(api.get).toHaveBeenCalledTimes(3);
  hidden.mockReturnValue(false);
  await seconds(2);
  expect(api.get).toHaveBeenCalledTimes(5);
});
