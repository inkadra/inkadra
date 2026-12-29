// SPDX-License-Identifier: AGPL-3.0-only
import { Button } from '@inkadra/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { UnstoredEdits } from './connection.ts';

const TEXTS = {
  full: 'board.contextual.unstoredFull',
  blocked: 'board.contextual.unstoredBlocked',
  failed: 'board.contextual.unstoredFailed',
} as const;

/**
 * Says why the device does not store edits the server does not have either, until one of them has
 * them or the person closes it: closed, only a new failure brings it back. Null when not shown.
 * `also`: what another notice in the same place would say.
 */
export function useUnstoredNotice(unstored: UnstoredEdits | null | undefined, also?: string) {
  const { t } = useTranslation();
  const [closed, setClosed] = useState<readonly UnstoredEdits['download'][]>([]);
  const [said, setSaid] = useState<{ about: UnstoredEdits['download']; text: string } | null>(null);
  const [announced, setAnnounced] = useState<{ about: unknown; why: string; quiet: boolean }>();
  if (!unstored?.why || closed.includes(unstored.download)) return null;
  const { why, download } = unstored;
  if (announced?.about !== download) setAnnounced({ about: download, why, quiet: false });
  else if (announced.why !== why) setAnnounced({ about: download, why, quiet: true });
  const say = (text: string) => setSaid({ about: download, text });
  return (
    <div className="board-update-notice">
      <div role="alert">
        {/* Another reason for the same edits is shown, not announced again. */}
        <span aria-live={announced?.quiet ? 'off' : undefined}>{t(TEXTS[why])}</span>
        {also && <p>{also}</p>}
      </div>
      {/* Apart: said on its own, without the notice again. */}
      <p role="status">{said?.about === download && said.text}</p>
      <div className="board-update-notice__actions">
        <Button
          icon="download"
          onClick={() =>
            void download().then(
              (restorable) =>
                say(
                  t(
                    restorable
                      ? 'board.contextual.unstoredDownloaded'
                      : 'board.contextual.unstoredDownloadedReadOnly',
                  ),
                ),
              () => say(t('board.contextual.unstoredDownloadFailed')),
            )
          }
        >
          {t('board.contextual.keptDownload')}
        </Button>
        <Button onClick={() => setClosed([...closed, download])}>{t('versions.close')}</Button>
      </div>
    </div>
  );
}
