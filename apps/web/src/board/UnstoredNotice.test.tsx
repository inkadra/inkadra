// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { UnstoredEdits } from './connection.ts';
import { useUnstoredNotice } from './UnstoredNotice.tsx';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

function Notice({
  unstored,
  also,
  signedOut,
}: {
  unstored: UnstoredEdits | null;
  also?: string;
  signedOut?: boolean;
}) {
  return useUnstoredNotice(unstored, also, signedOut);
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
  const failure = () => ({ why: 'full' as const, download: vi.fn(async () => true) });
  const first = failure();
  await show(null);
  expect(host.innerHTML).toBe('');
  await show({ ...first, why: null });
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
  const unstored = { why: 'full' as const, download: async () => true };
  await act(async () => root.render(<Notice unstored={unstored} also="Update the app" />));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Update the app');
  await act(async () => root.unmount());
});

it('says each reason, and another one for the same edits without announcing it', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const download = async () => true;
  const show = (unstored: UnstoredEdits | null) =>
    act(async () => root.render(<Notice unstored={unstored} />));
  const text = () => host.querySelector('[role="alert"] > span');
  await show({ why: 'blocked', download });
  expect(text()?.textContent).toBe('board.contextual.unstoredBlocked');
  expect(text()?.hasAttribute('aria-live')).toBe(false);
  for (const [why, key] of [
    ['failed', 'unstoredFailed'],
    ['blocked', 'unstoredBlocked'],
    ['full', 'unstoredFull'],
  ] as const) {
    await show({ why, download });
    expect(text()?.textContent).toBe(`board.contextual.${key}`);
    expect(text()?.getAttribute('aria-live')).toBe('off');
  }
  // Closed, another reason does not bring it back; a new failure does, and is announced.
  await act(async () => host.querySelectorAll('button')[1]?.click());
  await show({ why: 'failed', download });
  expect(host.innerHTML).toBe('');
  await show(null);
  await show({ why: 'failed', download: async () => true });
  expect(text()?.hasAttribute('aria-live')).toBe(false);
  await act(async () => root.unmount());
});

it('uses the signed-out copy instead of back-online wording when the session ended', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const download = async () => true;
  const show = (why: UnstoredEdits['why'], signedOut: boolean) =>
    act(async () => root.render(<Notice unstored={{ why, download }} signedOut={signedOut} />));
  const text = () => host.querySelector('[role="alert"] > span');

  await show('full', true);
  expect(text()?.textContent).toBe('board.contextual.unstoredFullSignedOut');
  expect(text()?.hasAttribute('aria-live')).toBe(false);

  for (const [why, key] of [
    ['blocked', 'unstoredBlockedSignedOut'],
    ['failed', 'unstoredFailedSignedOut'],
    ['full', 'unstoredFullSignedOut'],
  ] as const) {
    await show(why, true);
    expect(text()?.textContent).toBe(`board.contextual.${key}`);
    expect(text()?.getAttribute('aria-live')).toBe('off');
  }
  await act(async () => root.unmount());
});
