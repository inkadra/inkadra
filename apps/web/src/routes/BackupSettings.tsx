import {
  BACKUP_RETENTION_MAX,
  type InstanceBackup,
  type InstanceBackups,
  type BackupSettings as Settings,
} from '@inkadra/shared';
import { Button, Select, Switch, TimeField } from '@inkadra/ui';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, RequestError } from '../lib/api.ts';
import { createOptimisticObject } from '../lib/optimistic.ts';
import { formatStorage } from './StorageCharts.tsx';
import { trackSave } from './settings-save.ts';
import { Badge, Card, Row, Summary } from './settings-ui.tsx';
import './backup-settings.css';
import { formatDateTime } from '../lib/datetime.ts';

const POLL_MS = 2000;
const RETENTION_CHOICES = [3, 7, 14, 30, 60, BACKUP_RETENTION_MAX];

/** Backups of the instance (decision 0037): schedule, retention, back up now, history. */
export function BackupSettings() {
  const { t, i18n } = useTranslation();
  const [data, setData] = useState<InstanceBackups | null>(null);
  const tracker = useRef(createOptimisticObject<Settings>());
  const [error, setError] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const timeId = useId();
  const retentionId = useId();

  const load = useCallback(async () => {
    const since = tracker.current.version();
    try {
      const next = await api.get<InstanceBackups>('/instance/backups');
      const settings = tracker.current.sync(next.settings, since);
      setData({ ...next, settings });
      setError(false);
    } catch {
      setError(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const running = data?.items.some((b) => b.status === 'running') ?? false;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [running, load]);

  const save = async (patch: Partial<Settings>) => {
    if (!data) return;
    const staged = tracker.current.stage(data.settings, patch);
    setData((cur) => (cur ? { ...cur, settings: staged.next } : cur));
    try {
      await trackSave(api.patch<Settings>('/instance/backups/settings', patch));
      const committed = staged.commit();
      setData((cur) => (cur ? { ...cur, settings: committed } : cur));
      await load();
    } catch {
      const reverted = staged.rollback();
      setData((cur) => (cur ? { ...cur, settings: reverted } : cur));
    }
  };
  const backUpNow = async () => {
    setStarting(true);
    setStartError(null);
    try {
      await api.post<InstanceBackup>('/instance/backups', {});
      await load();
    } catch (err) {
      setStartError(
        t(
          err instanceof RequestError && err.status === 409 ? 'backups.busy' : 'backups.startError',
        ),
      );
    } finally {
      setStarting(false);
    }
  };

  if (error && !data)
    return (
      <p role="alert" className="settings-footnote">
        {t('backups.loadError')}
      </p>
    );
  if (!data) return <p role="status">{t('admin.loading')}</p>;

  const { settings } = data;
  const time = (value: string) =>
    formatDateTime(value, { dateStyle: 'medium', timeStyle: 'short' });
  const size = (bytes: number | null) =>
    bytes === null ? null : formatStorage(bytes, i18n.language);
  const last = data.items.find((b) => b.status !== 'running') ?? null;
  // Retention multiplies the space (#899): each kept backup holds its own copy of the files.
  const kept = data.items.filter((b) => b.status === 'ready' && b.fileName);
  const usedBytes = kept.reduce((sum, b) => sum + (b.size ?? 0), 0);
  const tableBytes = Math.max(0, (kept[0]?.size ?? 0) - (kept[0]?.media?.bytes ?? 0));
  const retentionChoices = RETENTION_CHOICES.includes(settings.retention)
    ? RETENTION_CHOICES
    : [...RETENTION_CHOICES, settings.retention].sort((a, b) => a - b);

  return (
    <>
      <Summary
        tour="backups"
        anchor="backups.now"
        live
        tone={!last ? 'accent' : last.status === 'failed' ? 'warn' : 'ok'}
        icon={!last ? 'clock' : last.status === 'failed' ? 'warning' : 'check'}
        title={t(
          running
            ? 'settingsUi.backups.running'
            : !last
              ? 'settingsUi.backups.none'
              : last.status === 'failed'
                ? 'settingsUi.backups.failed'
                : 'settingsUi.backups.ok',
        )}
        text={
          last
            ? [
                time(last.startedAt),
                size(last.size),
                last.files
                  ? t('backups.filesListed', {
                      count: last.files.count,
                      size: size(last.files.bytes),
                    })
                  : null,
                last.status === 'failed' ? failureText(t, last.failure) : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : t('backups.cardLead')
        }
        action={
          <Button
            data-tour="backups-now"
            disabled={starting || running}
            onClick={() => void backUpNow()}
          >
            {t(running ? 'backups.running' : 'backups.now')}
          </Button>
        }
      />
      <Card title={t('settingsUi.backups.schedule')}>
        <div className="settings-rows">
          <Row
            anchor="backups.nightly"
            label={t('backups.nightly')}
            help={
              settings.enabled && data.nextRunAt
                ? t('backups.next', { time: time(data.nextRunAt) })
                : t('backups.nightlyOff')
            }
          >
            <Switch
              aria-label={t('backups.nightly')}
              checked={settings.enabled}
              onChange={(e) => void save({ enabled: e.target.checked })}
            />
          </Row>
          <Row
            anchor="backups.time"
            label={t('backups.time')}
            help={t('backups.timeZone', { zone: data.timeZone })}
            htmlFor={timeId}
          >
            <TimeField
              id={timeId}
              className="backup-settings__time"
              label={t('backups.time')}
              required
              value={settings.time}
              disabled={!settings.enabled}
              onChange={(time) => {
                if (/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) void save({ time });
              }}
            />
          </Row>
          <Row
            anchor="backups.keep"
            label={t('backups.keep')}
            help={t('backups.keepHelp')}
            htmlFor={retentionId}
          >
            <Select
              id={retentionId}
              className="ink-input"
              value={settings.retention}
              onChange={(e) => void save({ retention: Number(e) })}
            >
              {retentionChoices.map((n) => (
                <option key={n} value={n}>
                  {t('backups.keepCount', { count: n })}
                </option>
              ))}
            </Select>
          </Row>
          {/* Older servers know no such setting (#899): the row is not offered there. */}
          {settings.includeMedia !== undefined && (
            <Row
              anchor="backups.media"
              label={t('backups.media')}
              help={
                data.mediaBytes === undefined
                  ? t('backups.mediaHelpPlain')
                  : `${t('backups.mediaHelp', { size: size(data.mediaBytes) })} ${t(
                      'backups.mediaKept',
                      {
                        count: settings.retention,
                        total: size((tableBytes + data.mediaBytes) * settings.retention),
                        used: size(usedBytes),
                      },
                    )}`
              }
            >
              <Switch
                data-tour="backups-media"
                aria-label={t('backups.media')}
                checked={settings.includeMedia}
                onChange={(e) => void save({ includeMedia: e.target.checked })}
              />
            </Row>
          )}
        </div>
        {startError && (
          <p role="alert" className="settings-card__pad backup-settings__error">
            {startError}
          </p>
        )}
      </Card>

      <Card tour="backups-history" anchor="backups.history" title={t('backups.history')}>
        {data.items.length === 0 ? (
          <p className="backup-settings__empty">{t('backups.none')}</p>
        ) : (
          <ul className="backup-list">
            {data.items.map((b) => (
              <li key={b.id} className="backup-list__item">
                <div className="backup-list__text">
                  <span className="backup-list__when">{time(b.startedAt)}</span>
                  <span className="backup-list__meta">
                    {[
                      t(`backups.trigger.${b.beforeUpgrade ? 'preUpgrade' : b.trigger}`),
                      size(b.size),
                      b.media ? t('backups.withMedia', { count: b.media.count }) : null,
                      b.copiedToBucket ? t('backups.inBucket') : null,
                      !b.verification
                        ? null
                        : !b.verification.complete
                          ? t('backups.verifyIncomplete')
                          : b.files && b.verification.checkedFiles < b.files.count
                            ? t('backups.verifiedSample', { count: b.verification.checkedFiles })
                            : t('backups.verified'),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  {b.status === 'failed' && (
                    <span className="backup-list__failure">{failureText(t, b.failure)}</span>
                  )}
                  {b.status === 'ready' &&
                    b.fileName &&
                    (b.verification?.missingFiles ?? 0) > 0 && (
                      <span className="backup-list__failure">
                        {t('backups.missingFiles', { count: b.verification?.missingFiles })}
                      </span>
                    )}
                  {b.status === 'ready' &&
                    b.fileName &&
                    (b.verification?.unverifiedFiles ?? 0) > 0 && (
                      <span className="backup-list__failure">
                        {t('backups.unverifiedFiles', { count: b.verification?.unverifiedFiles })}
                      </span>
                    )}
                  {data.bucket && b.status === 'ready' && b.fileName && !b.copiedToBucket && (
                    <span className="backup-list__failure">{t('backups.notInBucket')}</span>
                  )}
                  {b.status === 'ready' && b.failure === 'copy_not_removed' && (
                    <span className="backup-list__failure">{t('backups.copyNotRemoved')}</span>
                  )}
                  {b.fileName && <code className="backup-list__file">{b.fileName}</code>}
                </div>
                <StatusBadge backup={b} />
              </li>
            ))}
          </ul>
        )}
      </Card>
      <p className="settings-footnote">
        {data.directory
          ? t(data.remote ? 'backups.whereIn' : 'backups.whereLocal', {
              directory: data.directory,
              bucket: data.remote,
            })
          : t(data.bucket ? 'backups.whereBucket' : 'backups.where')}{' '}
        <code className="settings-env">node /app/dist/main.js backup restore &lt;file&gt;</code>
      </p>
    </>
  );
}

const FAILURES = [
  'interrupted',
  'stalled',
  'inconsistent',
  'corrupt',
  'no_space',
  'permission',
  'internal',
];

/** Why a backup failed, in words; reasons this version does not know read as `internal`. */
function failureText(t: (key: string) => string, failure: string | null) {
  return t(`backups.failure.${failure && FAILURES.includes(failure) ? failure : 'internal'}`);
}

function StatusBadge({ backup }: { backup: InstanceBackup }) {
  const { t } = useTranslation();
  if (backup.status === 'running') return <Badge>{t('backups.status.running')}</Badge>;
  if (backup.status === 'failed') return <Badge tone="warn">{t('backups.status.failed')}</Badge>;
  // Retention removed the archive: done, nothing left to act on.
  if (!backup.fileName) return <Badge>{t('backups.status.removed')}</Badge>;
  return <Badge tone="ok">{t('backups.status.ready')}</Badge>;
}
