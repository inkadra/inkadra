// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { UnstoredEdits } from './connection.ts';
import { useUnstoredNotice } from './UnstoredNotice.tsx';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

function Notice({ unstored, also }: { unstored: UnstoredEdits | null; also?: string }) {
  return useUnstoredNotice(unstored, also);
}

it('stays until closed, and comes back only for another failure', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const show = (unstored: UnstoredEdits | null) =>
    act(async () => root.render(<Notice unstored={unstored} />));
  const press = (label: string) =>
    act(async () =>
      [...host.querySelectorAll('button')].find((b) => b.textContent === label)?.click(),
    );
  const failure = () => ({ full: true, download: vi.fn(async () => true) });
  const first = failure();
  await show(null);
  expect(host.innerHTML).toBe('');
  await show({ ...first, full: false });
  expect(host.innerHTML).toBe('');
  await show(first);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    'board.contextual.unstoredFull',
  );
  for (const [answer, said] of [
    [async () => true, 'unstoredDownloaded'],
    [async () => false, 'unstoredDownloadedReadOnly'],
    [async () => Promise.reject(new Error('No memory')), 'unstoredDownloadFailed'],
  ] as const) {
    first.download.mockImplementationOnce(answer);
    await press('board.contextual.keptDownload');
    expect(host.querySelector('[role="status"]')?.textContent).toBe(`board.contextual.${said}`);
  }
  await press('versions.close');
  expect(host.innerHTML).toBe('');
  await show(first);
  expect(host.innerHTML).toBe('');
  // Closed while another is shown: neither comes back.
  const second = failure();
  await show(second);
  expect(host.querySelector('[role="alert"] [role="status"]')).toBeNull();
  await press('versions.close');
  await show(first);
  expect(host.innerHTML).toBe('');
  await show(null);
  await show(failure());
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(host.querySelector('[role="status"]')?.textContent).toBe('');
  await act(async () => root.unmount());
});

it('says what the notice it stands before would say', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const unstored = { full: true, download: async () => true };
  await act(async () => root.render(<Notice unstored={unstored} also="Update the app" />));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Update the app');
  await act(async () => root.unmount());
});
