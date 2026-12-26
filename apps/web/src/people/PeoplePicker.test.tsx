// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../lib/api.ts';
import { PeoplePicker } from './PeoplePicker.tsx';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../lib/api.ts', () => ({ api: { get: vi.fn() } }));

const host = document.createElement('div');
const root = createRoot(host);
afterEach(() => vi.useRealTimers());

it('says the search failed instead of that nobody matches', async () => {
  vi.useFakeTimers();
  const search = async (value: string) => {
    await act(async () =>
      root.render(
        <PeoplePicker
          aria-label="person"
          empty="nobody"
          value={value}
          onChange={() => {}}
          onPick={() => {}}
        />,
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(300));
  };
  await act(async () =>
    root.render(
      <PeoplePicker aria-label="person" value="" onChange={() => {}} onPick={() => {}} />,
    ),
  );
  const input = host.querySelector('input') as HTMLInputElement;
  // Typing opens the list.
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'g');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  vi.mocked(api.get).mockRejectedValueOnce(new Error('offline'));
  await search('giu');
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('search.error');
  expect(host.textContent).not.toContain('nobody');
  vi.mocked(api.get).mockResolvedValueOnce({ items: [] });
  await search('giul');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain('nobody');
  act(() => root.unmount());
});
