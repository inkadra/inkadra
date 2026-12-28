// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { UnstoredEdits } from './connection.ts';
import { useUnstoredNotice } from './UnstoredNotice.tsx';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

function Notice({ unstored }: { unstored: UnstoredEdits | null }) {
  return useUnstoredNotice(unstored);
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
  await show(null);
  await show(failure());
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(host.querySelector('[role="status"]')).toBeNull();
  await act(async () => root.unmount());
});
