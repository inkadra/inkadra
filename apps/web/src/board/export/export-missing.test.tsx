// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom
import type { ProjectRole } from '@inkadra/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { BoardStore } from '../store.ts';
import { ExportDialog } from './ExportDialog.tsx';

const i18n = vi.hoisted(() => ({ t: (key: string) => key, i18n: { language: 'en' } }));
vi.mock('react-i18next', () => ({ useTranslation: () => i18n }));
vi.mock('../../lib/api.ts', () => ({
  api: { get: vi.fn(() => Promise.reject(new Error('offline'))), patch: vi.fn() },
}));
const gone = vi.hoisted(() => () => {
  throw new TypeError('Failed to fetch dynamically imported module');
});
vi.mock('./engine.ts', gone);
vi.mock('./originals.ts', gone);

const owner: ProjectRole = 'owner';

it('says the original files could not be loaded, not that there are none', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const byId = new Map([['a', { id: 'a', type: 'image', parent: null }]]);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ExportDialog
        source="canvas"
        store={{ getSnapshot: () => ({ byId }) } as unknown as BoardStore}
        projectId="p"
        boardId="b"
        projectName="P"
        boardTitle="B"
        boards={null}
        initialWhat="selection"
        selection={new Set(['a'])}
        visible={null}
        role={owner}
        onClose={() => {}}
      />,
    ),
  );
  const choose = (label: string) =>
    act(async () => {
      const option = [...host.querySelectorAll<HTMLElement>('label, button')].find(
        (el) => el.textContent?.trim() === label,
      );
      if (!option) throw new Error(`${label} in ${host.textContent}`);
      option.click();
    });
  await choose('export.formatPng');
  await choose('export.sizeFile');
  await vi.waitFor(() => expect(host.textContent).toContain('appError.unreachableTitle'));
  expect(host.textContent).not.toContain('export.sizeNone');
  await act(async () => root.unmount());
  host.remove();
});
