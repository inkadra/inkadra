// @vitest-environment happy-dom
import type { AuditEvents } from '@inkadra/shared';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, RequestError } from '../lib/api.ts';
import { chooseSelect } from '../test/select.ts';
import { AuditLog } from './AuditLog.tsx';

const stableT = (key: string) => key;
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: stableT }),
}));

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const item = (id: string, name: string) => ({
  id,
  action: 'member.updated' as const,
  at: '2026-12-01T10:00:00Z',
  actor: { id: 'u1', name },
  targetType: null,
  targetId: null,
  projectId: null,
  ip: null,
  details: {},
});

it('ignores a slow answer for an old filter and offers retry when loading more fails', async () => {
  const first = deferred<AuditEvents>();
  const second = deferred<AuditEvents>();
  let call = 0;
  vi.spyOn(api, 'get').mockImplementation(() => {
    call++;
    if (call === 1) return first.promise as never;
    if (call === 2) return second.promise as never;
    if (call === 3) return Promise.reject(new RequestError(500, 'internal', 'fail'));
    return Promise.resolve({
      items: [item('e2', 'SecondPage')],
      nextCursor: null,
      retentionDays: 365,
    }) as never;
  });

  await act(async () => root.render(<AuditLog />));

  const selectBtn = host.querySelector<HTMLButtonElement>('button[role="combobox"]');
  expect(selectBtn).not.toBeNull();
  await act(async () => chooseSelect(selectBtn as HTMLButtonElement, 'members'));

  await act(async () =>
    second.resolve({
      items: [item('e1', 'Filtered')],
      nextCursor: 'c2',
      retentionDays: 365,
    }),
  );
  expect(host.querySelectorAll('li.backup-list__item')).toHaveLength(1);

  // Stale response from the previous filter must not replace the current items.
  await act(async () => first.resolve({ items: [], nextCursor: 'c-stale', retentionDays: 365 }));
  expect(host.querySelectorAll('li.backup-list__item')).toHaveLength(1);

  // Load more fails -> shows alert and Retry button, which succeeds on click.
  const moreBtn = () =>
    [...host.querySelectorAll('button')].find(
      (b) => b.textContent === 'audit.more' || b.textContent === 'appError.retry',
    );
  await act(async () => moreBtn()?.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('audit.loadError');
  expect(moreBtn()?.textContent).toBe('appError.retry');

  await act(async () => moreBtn()?.click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelectorAll('li.backup-list__item')).toHaveLength(2);
});
