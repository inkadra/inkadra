import { deleteElements } from '@inkadra/canvas-core';
import { Toast } from '@inkadra/ui';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { commandFor, insideDialog, isTyping } from '../shortcuts.ts';
import { type BoardStore, LOCAL } from '../store.ts';

/**
 * Deleting in the storyboard and the shot list, as on the canvas: a notice with Undo, and the
 * keyboard's undo and redo. `say` shows any other notice in the same place.
 */
export function useUndoableDelete(store: BoardStore, readOnly: boolean) {
  const { t } = useTranslation();
  const [notice, setNotice] = useState<{ id: number; text: string; undo: boolean } | null>(null);
  const close = useCallback(() => setNotice(null), []);
  // Each notice starts its time and its Undo afresh.
  const say = useCallback(
    (text: string, undo = false) => setNotice((last) => ({ id: (last?.id ?? 0) + 1, text, undo })),
    [],
  );
  const remove = (ids: readonly string[]) => {
    store.undo.stopCapturing();
    const kept = deleteElements(store.doc, new Set(ids), LOCAL);
    store.undo.stopCapturing();
    // A set plan whose setup keeps a list this client may not write: nothing goes.
    if (kept.length) say(t('board.planBaseKept'));
    else say(t('board.deleted', { count: ids.length }), true);
  };
  useEffect(() => {
    if (readOnly) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const kind = commandFor(e)?.kind;
      if (kind !== 'undo' && kind !== 'redo') return;
      // A text field has its own undo; a row's checkbox has none.
      const checkbox = e.target instanceof HTMLInputElement && e.target.type === 'checkbox';
      if (e.defaultPrevented || (isTyping(e.target) && !checkbox) || insideDialog(e.target)) return;
      e.preventDefault();
      store.undo[kind]();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [store, readOnly]);
  const toast = notice && (
    <Toast
      key={notice.id}
      text={notice.text}
      onUndo={notice.undo ? () => store.undo.undo() : undefined}
      history={store.undo}
      onClose={close}
    />
  );
  return { remove, say, toast };
}
