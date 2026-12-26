// SPDX-License-Identifier: AGPL-3.0-only
import {
  type LostScene,
  lostScenes,
  recoverScenes,
  recoveryNumbers,
  storyboardOf,
} from '@inkadra/canvas-core';
import { Button, Dialog, DialogActions } from '@inkadra/ui';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { loadLostScenesAnswered, saveLostScenesAnswered } from '../canvas-prefs.ts';
import { type BoardStore, LOCAL } from '../store.ts';
import { findSceneNumbers } from './lost-scenes.ts';
import { useSlugline } from './storyboard-data.ts';
import './lost-scenes.css';

/**
 * Scenes an update from an unnumbered script took off the board (decision 0153): a notice, asked
 * once per person, and the dialog that lists them and brings them back. The board's ⋯ menu keeps
 * the way in after Not now. Nothing on a board without lost scenes.
 */
export function LostScenes({
  store,
  boardId,
  userId,
  quiet,
  open,
  onOpen,
  onClose,
  onCount,
  onRecovered,
}: {
  store: BoardStore;
  boardId: string;
  userId: string;
  /** Another notice of the board is in the same place. */
  quiet: boolean;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onCount: (count: number) => void;
  onRecovered: (count: number) => void;
}) {
  const { t } = useTranslation();
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const lost = useMemo(() => {
    void snapshot;
    return lostScenes(store.doc);
  }, [store, snapshot]);
  const [answered, setAnswered] = useState(() => loadLostScenesAnswered(userId, boardId));
  const count = lost.length;
  useEffect(() => {
    onCount(count);
    return () => onCount(0);
  }, [onCount, count]);
  // Somebody else recovered them while the dialog was open.
  useEffect(() => {
    if (open && count === 0) onClose();
  }, [open, count, onClose]);
  if (count === 0) return null;
  if (open)
    return (
      <LostScenesDialog
        store={store}
        boardId={boardId}
        lost={lost}
        onClose={onClose}
        onRecovered={onRecovered}
      />
    );
  if (answered || quiet) return null;
  return (
    <div role="status" className="board-update-notice" data-tour="lost-scenes">
      <p>{t('lostScenes.notice', { count })}</p>
      <div className="board-update-notice__actions">
        <Button variant="primary" onClick={onOpen}>
          {t('lostScenes.open')}
        </Button>
        <Button
          onClick={() => {
            saveLostScenesAnswered(userId, boardId);
            setAnswered(true);
          }}
        >
          {t('scenesMove.later')}
        </Button>
      </div>
    </div>
  );
}

function LostScenesDialog({
  store,
  boardId,
  lost,
  onClose,
  onRecovered,
}: {
  store: BoardStore;
  boardId: string;
  lost: readonly LostScene[];
  onClose: () => void;
  onRecovered: (count: number) => void;
}) {
  const { t } = useTranslation();
  const slugline = useSlugline();
  const [saved, setSaved] = useState<ReadonlyMap<string, string> | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const ids = lost.map((l) => l.scene.id).join(' ');
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setSaved(null);
    setFailed(false);
    findSceneNumbers(boardId, ids.split(' '), abort.signal).then(
      (found) => !abort.signal.aborted && setSaved(found),
      () => !abort.signal.aborted && setFailed(true),
    );
    return () => abort.abort();
  }, [boardId, ids, attempt]);
  const scenes = storyboardOf([...store.getSnapshot().byId.values()]).flatMap((g) =>
    g.scene ? [g.scene] : [],
  );
  const numbers = saved && recoveryNumbers(lost, saved, scenes);
  const taken = new Set(scenes.map((s) => s.number));
  const count = lost.length;
  return (
    <Dialog open title={t('lostScenes.title', { count })} onClose={onClose}>
      <p className="lost-scenes__lead">{t('lostScenes.lead')}</p>
      <ul className="lost-scenes__list" aria-label={t('lostScenes.list')} data-scroll>
        {lost.map(({ scene, frames }) => {
          const number = numbers?.get(scene.id);
          const notes = [
            number !== undefined && !saved?.has(scene.id) && t('lostScenes.newNumber'),
            number && taken.has(number) && t('lostScenes.sameNumber'),
            scene.omitted && t('lostScenes.omitted'),
          ].filter(Boolean);
          return (
            <li key={scene.id}>
              <span className="lost-scenes__number">{number || '–'}</span>
              <span className="lost-scenes__heading">
                <b>{slugline(scene) || scene.title || t('screenplay.noHeading')}</b>
                {notes.length > 0 && <small>{notes.join(' · ')}</small>}
              </span>
              <span className="lost-scenes__frames">
                {t('screenplay.framesCount', { count: frames })}
              </span>
            </li>
          );
        })}
      </ul>
      {failed ? (
        <p role="alert" className="lost-scenes__error">
          {t('lostScenes.failed')}{' '}
          <Button onClick={() => setAttempt((n) => n + 1)}>{t('lostScenes.retry')}</Button>
        </p>
      ) : (
        <p role="status" className="lost-scenes__lead">
          {numbers ? t('lostScenes.undo') : t('lostScenes.looking')}
        </p>
      )}
      <DialogActions>
        <Button onClick={onClose}>{t('scenesMove.cancel')}</Button>
        <Button
          variant="primary"
          disabled={!numbers}
          onClick={() => {
            if (!numbers) return;
            store.undo.stopCapturing();
            const recovered = recoverScenes(store.doc, numbers, LOCAL);
            store.undo.stopCapturing();
            onClose();
            if (recovered.length) onRecovered(recovered.length);
          }}
        >
          {t('lostScenes.confirm', { count })}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
