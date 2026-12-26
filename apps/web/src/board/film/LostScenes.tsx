// SPDX-License-Identifier: AGPL-3.0-only
import { lostScenes, recoverScenes, recoveryNumbers, storyboardOf } from '@inkadra/canvas-core';
import { Button, Dialog, DialogActions } from '@inkadra/ui';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { loadLostScenesAnswered, saveLostScenesAnswered } from '../canvas-prefs.ts';
import { type BoardStore, LOCAL } from '../store.ts';
import { findSceneNumbers, LostSceneWatch } from './lost-scenes.ts';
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
  const watch = useMemo(() => new LostSceneWatch(store.doc), [store]);
  const count = useSyncExternalStore(watch.subscribe, watch.count);
  const [answered, setAnswered] = useState(() => loadLostScenesAnswered(userId, boardId));
  useEffect(() => {
    onCount(count);
    return () => onCount(0);
  }, [onCount, count]);
  // Somebody else recovered them while the dialog was open.
  useEffect(() => {
    if (open && count === 0) onClose();
  }, [open, count, onClose]);
  // Access lost, a version opened, another board: the dialog does not come back by itself.
  useEffect(() => onClose, [onClose]);
  // The browser returns focus to the button that opened the dialog; to the board's menu when the
  // notice left with it.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open)
      requestAnimationFrame(() => {
        if (document.activeElement === document.body)
          document.getElementById('board-header-menu')?.focus();
      });
    wasOpen.current = open;
  }, [open]);
  if (count === 0) return null;
  const dialog = open && (
    <LostScenesDialog
      store={store}
      watch={watch}
      boardId={boardId}
      onClose={onClose}
      onRecovered={onRecovered}
    />
  );
  // The notice stays under the dialog, so that its button takes focus back.
  const notice = !answered && !quiet && (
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
  return (
    <>
      {notice}
      {dialog}
    </>
  );
}

function LostScenesDialog({
  store,
  watch,
  boardId,
  onClose,
  onRecovered,
}: {
  store: BoardStore;
  boardId: string;
  watch: LostSceneWatch;
  onClose: () => void;
  onRecovered: (count: number) => void;
}) {
  const { t } = useTranslation();
  const slugline = useSlugline();
  const change = useSyncExternalStore(watch.subscribe, watch.version);
  const lost = useMemo(() => {
    void change;
    return lostScenes(store.doc);
  }, [store, change]);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const scenes = useMemo(
    () => storyboardOf([...snapshot.byId.values()]).flatMap((g) => (g.scene ? [g.scene] : [])),
    [snapshot],
  );
  // What to look for: a new object reads the versions again, when a scene it has not appears or
  // to try again. Scenes that leave the list keep what was read.
  const [search, setSearch] = useState(() => ({ ids: lost.map((l) => l.scene.id) }));
  if (lost.some((l) => !search.ids.includes(l.scene.id)))
    setSearch({ ids: lost.map((l) => l.scene.id) });
  const [result, setResult] = useState<{
    search: typeof search;
    /** Null when the versions could not be read. */
    saved: ReadonlyMap<string, string> | null;
  } | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    const done = (saved: ReadonlyMap<string, string> | null) => {
      if (!abort.signal.aborted) setResult({ search, saved });
    };
    findSceneNumbers(boardId, search.ids, abort.signal).then(done, () => done(null));
    return () => abort.abort();
  }, [boardId, search]);
  const read = result?.search === search ? result : null;
  const saved = read?.saved;
  const failed = read?.saved === null;
  const numbers = saved && recoveryNumbers(lost, saved, scenes);
  const taken = new Set(scenes.map((s) => s.number));
  const count = lost.length;
  return (
    <Dialog open title={t('lostScenes.title', { count })} onClose={onClose}>
      <p className="lost-scenes__lead">{t('lostScenes.lead', { count })}</p>
      <ul
        className="lost-scenes__list"
        aria-label={t('lostScenes.list')}
        aria-busy={!read}
        data-scroll
      >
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
          <Button onClick={() => setSearch({ ids: search.ids })}>{t('lostScenes.retry')}</Button>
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
