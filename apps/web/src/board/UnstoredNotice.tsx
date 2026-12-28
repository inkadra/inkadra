// SPDX-License-Identifier: AGPL-3.0-only
import { Button } from '@inkadra/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { UnstoredEdits } from './connection.ts';

/**
 * Says the device has no room for edits the server does not have either, until one of them has
 * them or the person closes it: closed, only a new failure brings it back. Null when not shown.
 */
export function useUnstoredNotice(unstored: UnstoredEdits | null | undefined) {
  const { t } = useTranslation();
  const [closed, setClosed] = useState<UnstoredEdits | null>(null);
  const [said, setSaid] = useState<{ about: UnstoredEdits; text: string } | null>(null);
  if (!unstored?.full || unstored === closed) return null;
  const say = (text: string) => setSaid({ about: unstored, text });
  return (
    <div role="alert" className="board-update-notice">
      {t('board.contextual.unstoredFull')}
      {said?.about === unstored && <p role="status">{said.text}</p>}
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
        <Button onClick={() => setClosed(unstored)}>{t('versions.close')}</Button>
      </div>
    </div>
  );
}
