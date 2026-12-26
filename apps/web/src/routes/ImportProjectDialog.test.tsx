// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import i18n from '../i18n/index.ts';
import { ImportProjectDialog } from './ProjectTransfer.tsx';

vi.mock('./projects.ts', () => ({ refreshProjects: async () => {} }));
afterEach(() => vi.unstubAllGlobals());

it('says how many cards of the archive could not be read, and on which boards', async () => {
  await i18n.changeLanguage('en');
  const summary = {
    boards: 2,
    elements: 9,
    files: 0,
    comments: 0,
    skippedFiles: 0,
    remappedPeople: 0,
    unreadableCards: [
      { boardId: 'b1', title: 'Night Shift', count: 2 },
      { boardId: 'b2', title: 'Locations', count: 1 },
    ],
  };
  vi.stubGlobal(
    'XMLHttpRequest',
    class {
      upload = {};
      status = 202;
      responseText = JSON.stringify({ id: 't1', status: 'ready', projectName: 'Demo', summary });
      onload = () => {};
      open() {}
      setRequestHeader() {}
      send() {
        this.onload();
      }
    },
  );
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <ImportProjectDialog onClose={() => {}} />
        </MemoryRouter>,
      ),
    );
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [new File(['zip'], 'demo.zip')] });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Import');
    await act(async () => button?.click());
    const result = document.querySelector('.transfer-result')!;
    expect(result.textContent).toContain('3 cards could not be read');
    expect([...result.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Night Shift: 2',
      'Locations: 1',
    ]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
