import type { Board } from '@inkadra/shared';
import { Button, Dialog, DialogActions } from '@inkadra/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { deleteBoard } from './boards.ts';
import '../routes/settings.css';
import '../routes/transfer.css';

/**
 * Confirmation before trashing a sub-board (and any boards inside it). When opened from a board
 * card on the canvas, also offers removing only the card link while keeping the board.
 */
export function DeleteBoardDialog({
  projectId,
  board,
  subBoards = 0,
  onClose,
  onDeleted,
  onRemoveCardOnly,
}: {
  projectId: string;
  board: Pick<Board, 'id' | 'title' | 'kind'>;
  subBoards?: number;
  onClose: () => void;
  onDeleted: () => void;
  onRemoveCardOnly?: () => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      await deleteBoard(projectId, board.id);
      onDeleted();
    } catch {
      setError(true);
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      title={t('boardDelete.title', { name: board.title })}
      onClose={onClose}
      onCancel={(e) => {
        if (busy) e.preventDefault();
      }}
    >
      <div className="settings-form">
        <p>
          {subBoards > 0
            ? t('boardDelete.bodyWithChildren', { count: subBoards })
            : t('boardDelete.body')}
        </p>
        {board.kind === 'production' && (
          <p className="ink-muted">{t('boardDelete.productionNote')}</p>
        )}
        {onRemoveCardOnly && <p className="ink-muted">{t('boardDelete.cardHint')}</p>}
        {error && (
          <p role="alert" className="transfer-error">
            {t('boardDelete.error')}
          </p>
        )}
        <DialogActions>
          <Button disabled={busy} onClick={onClose}>
            {t('project.cancel')}
          </Button>
          {onRemoveCardOnly && (
            <Button disabled={busy} onClick={onRemoveCardOnly}>
              {t('boardDelete.cardOnly')}
            </Button>
          )}
          <Button variant="danger" disabled={busy} onClick={() => void confirm()}>
            {t('boardDelete.confirm')}
          </Button>
        </DialogActions>
      </div>
    </Dialog>
  );
}
