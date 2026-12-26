// SPDX-License-Identifier: AGPL-3.0-only
import type { ModuleId } from '@inkadra/shared';
import { Button } from '@inkadra/ui';
import { useTranslation } from 'react-i18next';
import { setModule } from '../lib/modules.ts';

/** Why a board or a set plan is read-only for this person, with Turn on (decision 0121). */
export function ModuleOff({ module, onTurnOn }: { module: ModuleId; onTurnOn?: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <span role="status">{t('modules.offLine', { name: t(`modules.names.${module}`) })}</span>
      <Button
        variant="secondary"
        onClick={() => {
          void setModule(module, true).catch(() => {});
          onTurnOn?.();
        }}
      >
        {t('modules.turnOn')}
      </Button>
    </>
  );
}
