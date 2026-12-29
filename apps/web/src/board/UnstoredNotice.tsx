// SPDX-License-Identifier: AGPL-3.0-only
import { Button } from '@inkadra/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { UnstoredEdits } from './connection.ts';

/**
 * Says the device has no room for edits the server does not have either, until one of them has
 * them or the person closes it: closed, only a new failure brings it back. Null when not shown.
 * `also`: what another notice in the same place would say.
 */
export function useUnstoredNotice(unstored: UnstoredEdits | null | undefined, also?: string) {
  const { t } = useTranslation();
  const [closed, setClosed] = useState<readonly UnstoredEdits[]>([]);
  const [said, setSaid] = useState<{ about: UnstoredEdits; text: string } | null>(null);
  if (!unstored?.full || closed.includes(unstored)) return null;
  const say = (text: string) => setSaid({ about: unstored, text });
  return (
    <div className="board-update-notice">
      <div role="alert">
        {t('board.contextual.unstoredFull')}
        {also && <p>{also}</p>}
      </div>
      {/* Apart: said on its own, without the notice again. */}
      <p role="status">{said?.about === unstored && said.text}</p>
      <div className="board-update-notice__actions">
        <Button
          icon="download"
          onClick={() =>
            void unstored.download().then(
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
        <Button onClick={() => setClosed([...closed, unstored])}>{t('versions.close')}</Button>
      </div>
    </div>
  );
}
