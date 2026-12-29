// SPDX-License-Identifier: AGPL-3.0-only
import { Button, Dialog, DialogActions } from '@inkadra/ui';
import { type ReactNode, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  keptBoards,
  onlyInTab,
  unkept,
  unsavedLocalBoards,
  unstoredHere,
} from '../board/local-copies.ts';
import { signOut } from './sign-out.ts';

/**
 * Signing out deletes the person's board copies on this device (#791). When some hold edits
 * the server does not have yet (made offline, or set aside because the server would not take
 * them), it asks first: staying signed in keeps them, and opening those boards online sends
 * what was made offline. What was set aside can be downloaded, here or on its board; it stays on
 * the device until the person confirms, as the browser never says whether a file was saved.
 * Edits only this tab has, which the device could not store, are asked about too.
 * When the copies cannot be listed, it signs out and leaves them on the device.
 * `start` signs out, or asks; `dialog` must be rendered.
 */
export function useSignOut(
  userId: string | undefined,
  onFailed: () => void,
): { start: () => void; dialog: ReactNode } {
  const { t } = useTranslation();
  // Boards with edits made offline, which opening online saves, and boards with edits set aside.
  const [unsaved, setUnsaved] = useState(0);
  const [kept, setKept] = useState<string[]>([]);
  // Refused too, with no room on the device to set them aside.
  const [refused, setRefused] = useState<string[]>([]);
  // Boards with edits only this tab has, not refused by the server.
  const [inTab, setInTab] = useState<string[]>([]);
  // Copies that cannot be listed are not deleted unasked: signing out keeps them.
  const listed = useRef(true);
  const [downloading, setDownloading] = useState(false);
  const [result, setResult] = useState<{ files: number; readOnly: number; failed: number }>();
  // Without the id the copies stay: named after the person, the next account does not open them.
  const leave = (clear = true) => void signOut(clear ? userId : undefined).catch(onFailed);
  const count = async (id: string) => {
    const stored = await Promise.all([unsavedLocalBoards(id), keptBoards(id)]).catch(() => null);
    listed.current = !!stored;
    const [boards, aside] = stored ?? [[], []];
    const here = onlyInTab(unstoredHere, id);
    const refusedHere = onlyInTab(unkept, id);
    const others = boards.filter((board) => ![...aside, ...refusedHere, ...here].includes(board));
    setInTab(here);
    setKept(aside);
    setRefused(refusedHere);
    setUnsaved(others.length);
    return here.length + aside.length + refusedHere.length + others.length;
  };
  const start = () => {
    if (!userId) return leave();
    void count(userId).then((boards) => {
      if (!boards) leave(listed.current);
    });
  };
  const download = async () => {
    if (!userId) return;
    setDownloading(true);
    setResult(undefined);
    // Reading them takes Yjs, which only a board has loaded.
    const local = import('../board/local-boards.ts');
    const done = { files: 0, readOnly: 0, failed: 0 };
    const files: [board: string, edits?: Uint8Array][] = [
      ...kept.map((board): [string] => [board]),
      // Without them, they were set aside on the device meanwhile.
      ...refused.map((board): [string, Uint8Array?] => [board, unkept.get(`${userId}:${board}`)]),
    ];
    for (const board of inTab) {
      const edits = unstoredHere.get(`${userId}:${board}`)?.();
      // Else the server or the device has them by now.
      if (edits) files.push([board, edits]);
    }
    for (const [board, edits] of files)
      await local
        .then(({ downloadKept }) => downloadKept(userId, board, edits))
        .then(
          (restorable) => {
            done.files++;
            if (!restorable) done.readOnly++;
          },
          () => {
            done.failed++;
          },
        );
    setResult(done);
    setDownloading(false);
  };
  // Mounted only while it asks: a closed dialog's text would sit in every page.
  const aside = new Set([...kept, ...refused]).size;
  const asking = unsaved > 0 || aside > 0 || inTab.length > 0;
  const stay = () => {
    setUnsaved(0);
    setKept([]);
    setRefused([]);
    setInTab([]);
    setResult(undefined);
  };
  const dialog = asking && (
    <Dialog open={asking} title={t('auth.signOutUnsaved.title')} onClose={stay}>
      {unsaved > 0 && <p>{t('auth.signOutUnsaved.body', { count: unsaved })}</p>}
      {inTab.length > 0 && <p>{t('auth.signOutUnsaved.inTab', { count: inTab.length })}</p>}
      {aside > 0 && <p>{t('auth.signOutUnsaved.kept', { count: aside })}</p>}
      {(aside > 0 || inTab.length > 0) && (
        <>
          <p>
            <Button icon="download" busy={downloading} onClick={() => void download()}>
              {t('auth.signOutUnsaved.download')}
            </Button>
          </p>
          {result && (
            <div role="status">
              {result.files > 0 && (
                <p>{t('auth.signOutUnsaved.downloaded', { count: result.files })}</p>
              )}
              {result.readOnly > 0 && (
                <p>{t('auth.signOutUnsaved.readOnly', { count: result.readOnly })}</p>
              )}
              {result.failed > 0 && (
                <p>{t('auth.signOutUnsaved.failed', { count: result.failed })}</p>
              )}
            </div>
          )}
        </>
      )}
      <DialogActions>
        <Button
          variant="danger"
          disabled={downloading}
          onClick={() => {
            stay();
            leave(listed.current);
          }}
        >
          {t('auth.signOutUnsaved.confirm')}
        </Button>
        <Button variant="primary" autoFocus onClick={stay}>
          {t('auth.signOutUnsaved.stay')}
        </Button>
      </DialogActions>
    </Dialog>
  );
  return { start, dialog };
}
