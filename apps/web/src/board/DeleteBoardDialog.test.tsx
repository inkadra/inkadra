// @vitest-environment happy-dom
import type { Board } from '@inkadra/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { deleteBoard } from './boards.ts';
import { DeleteBoardDialog } from './DeleteBoardDialog.tsx';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('./boards.ts', () => ({ deleteBoard: vi.fn() }));

const board = (kind: Board['kind'] = 'board') => ({ id: 'b1', title: 'Scenes', kind });

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.mocked(deleteBoard).mockReset();
});

const button = (label: string) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent === label);

it('deletes the board on confirmation and calls onDeleted', async () => {
  vi.mocked(deleteBoard).mockResolvedValueOnce(undefined);
  const onDeleted = vi.fn();
  await act(async () =>
    root.render(
      <DeleteBoardDialog
        projectId="p1"
        board={board()}
        subBoards={2}
        onClose={vi.fn()}
        onDeleted={onDeleted}
      />,
    ),
  );
  expect(host.textContent).toContain('boardDelete.bodyWithChildren');
  await act(async () => button('boardDelete.confirm')?.click());
  expect(deleteBoard).toHaveBeenCalledWith('p1', 'b1');
  expect(onDeleted).toHaveBeenCalledTimes(1);
});

it('shows an error alert when deleting fails', async () => {
  vi.mocked(deleteBoard).mockRejectedValueOnce(new Error('offline'));
  const onDeleted = vi.fn();
  await act(async () =>
    root.render(
      <DeleteBoardDialog
        projectId="p1"
        board={board('production')}
        onClose={vi.fn()}
        onDeleted={onDeleted}
      />,
    ),
  );
  expect(host.textContent).toContain('boardDelete.productionNote');
  await act(async () => button('boardDelete.confirm')?.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('boardDelete.error');
  expect(onDeleted).not.toHaveBeenCalled();
});

it('offers removing only the card link when opened from a board card', async () => {
  const onRemoveCardOnly = vi.fn();
  await act(async () =>
    root.render(
      <DeleteBoardDialog
        projectId="p1"
        board={board()}
        onClose={vi.fn()}
        onDeleted={vi.fn()}
        onRemoveCardOnly={onRemoveCardOnly}
      />,
    ),
  );
  expect(host.textContent).toContain('boardDelete.cardHint');
  await act(async () => button('boardDelete.cardOnly')?.click());
  expect(onRemoveCardOnly).toHaveBeenCalledTimes(1);
  expect(deleteBoard).not.toHaveBeenCalled();
});
