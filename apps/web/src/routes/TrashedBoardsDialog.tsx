// SPDX-License-Identifier: AGPL-3.0-only
import type { Project, TrashedBoard } from '@inkadra/shared';
import { Button, Dialog, DialogActions, EmptyState, Icon } from '@inkadra/ui';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { restoreBoard } from '../board/boards.ts';
import { kindIcon } from '../board/views.ts';
import { api } from '../lib/api.ts';
import { formatDateTime } from '../lib/datetime.ts';
import './transfer.css';
import './trashed-boards.css';

/**
 * Boards in the trash…, for the project's editors: every deleted board, whatever modules are on
 * (decision 0121), with the ones deleted together as one row (decision 0154).
 */
export function TrashedBoardsDialog({
  project,
  onClose,
}: {
  project: Pick<Project, 'id'>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [items, setItems] = useState<TrashedBoard[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ name: string; ok: boolean } | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const load = useCallback(() => {
    setLoadFailed(false);
    api
      .get<{ items: TrashedBoard[] }>(`/projects/${project.id}/trashed-boards`)
      .then((page) => setItems(page.items))
      .catch(() => setLoadFailed(true));
  }, [project.id]);
  useEffect(load, [load]);
  // The button pressed went with its row: the focus goes to the next one, or to Close.
  const focusAt = useRef<number | null>(null);
  useEffect(() => {
    if (busy || focusAt.current === null) return;
    const buttons = body.current?.querySelectorAll<HTMLButtonElement>('button');
    buttons?.[Math.min(focusAt.current, buttons.length - 1)]?.focus();
    focusAt.current = null;
  }, [busy]);

  async function restore(board: TrashedBoard, index: number) {
    if (busy) return;
    setBusy(true);
    setResult(null);
    try {
      await restoreBoard(project.id, board.id);
      setItems((now) => now?.filter((b) => b.id !== board.id) ?? null);
      setResult({ name: board.title, ok: true });
    } catch {
      setResult({ name: board.title, ok: false });
    }
    focusAt.current = index;
    setBusy(false);
  }

  return (
    <Dialog open title={t('boardTrash.title')} onClose={onClose}>
      <div ref={body} className="trashed-boards">
        <p className="ink-muted">{t('boardTrash.lead')}</p>
        <p role="status">{result?.ok && t('boardTrash.restored', { name: result.name })}</p>
        {result && !result.ok && (
          <p role="alert" className="transfer-error">
            {t('boardTrash.restoreError', { name: result.name })}
          </p>
        )}
        {loadFailed ? (
          <div className="trashed-boards__failed">
            <p role="alert" className="transfer-error">
              {t('boardTrash.loadError')}
            </p>
            <Button onClick={load}>{t('transfer.retry')}</Button>
          </div>
        ) : !items ? (
          <p className="ink-muted">{t('admin.loading')}</p>
        ) : items.length === 0 ? (
          <EmptyState icon="trash" title={t('boardTrash.empty')} />
        ) : (
          <ul className="trashed-boards__list">
            {items.map((board, index) => (
              <li key={board.id}>
                <span className="trashed-boards__icon">
                  <Icon name={kindIcon(board.kind)} contentKind={board.kind} size={16} />
                </span>
                <div className="trashed-boards__text">
                  <strong title={board.title}>{board.title}</strong>
                  <span id={`${id}-${board.id}`}>
                    {[
                      t(board.kind === 'board' ? 'board.types.board' : `film.views.${board.kind}`),
                      ...(board.subBoards > 0
                        ? [t('boardTrash.subBoards', { count: board.subBoards })]
                        : []),
                      t('boardTrash.since', {
                        date: formatDateTime(board.deletedAt, {
                          dateStyle: 'short',
                          timeStyle: 'short',
                        }),
                      }),
                    ].join(' · ')}
                  </span>
                </div>
                <Button
                  disabled={busy}
                  aria-label={t('boardTrash.restoreNamed', { name: board.title })}
                  aria-describedby={`${id}-${board.id}`}
                  onClick={() => void restore(board, index)}
                >
                  {t('boardTrash.restore')}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <DialogActions>
          <Button onClick={onClose}>{t('transfer.close')}</Button>
        </DialogActions>
      </div>
    </Dialog>
  );
}
