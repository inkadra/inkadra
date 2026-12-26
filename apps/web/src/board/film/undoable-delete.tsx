import { deleteElements } from '@inkadra/canvas-core';
import { Toast } from '@inkadra/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { commandFor, insideDialog, isTyping } from '../shortcuts.ts';
import { type BoardStore, LOCAL } from '../store.ts';

/**
 * Deletes, as one undo step, those of `ids` still on the board: how many they were, or null when
 * a set plan whose setup keeps a list this client may not write kept them all (deleteElements).
 * After 0 there is nothing to take back: Undo would revert the step before.
 */
export function deleteStep(store: BoardStore, ids: Iterable<string>): number | null {
  const here = [...ids].filter((id) => store.map(id));
  if (here.length === 0) return 0;
  store.undo.stopCapturing();
  const kept = deleteElements(store.doc, here, LOCAL);
  store.undo.stopCapturing();
  return kept.length ? null : here.length;
}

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
  // Read when the delete happens: the role may change while a version is saved first.
  const viewer = useRef(readOnly);
  viewer.current = readOnly;
  const remove = (ids: readonly string[]) => {
    if (viewer.current) return;
    const count = deleteStep(store, ids);
    if (count === null) say(t('board.planBaseKept'));
    else if (count > 0) say(t('board.deleted', { count }), true);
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
      onUndo={notice.undo && !readOnly ? () => store.undo.undo() : undefined}
      history={store.undo}
      onClose={close}
    />
  );
  return { remove, say, toast };
}
