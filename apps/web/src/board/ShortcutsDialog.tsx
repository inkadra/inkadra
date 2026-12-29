import { offered } from '@inkadra/shared';
import { Dialog, IconButton, KeyCap, TabPanel, Tabs } from '@inkadra/ui';
import { Fragment, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useModules } from '../lib/modules.ts';
import {
  GENERAL,
  GENERAL_GUEST,
  GENERAL_SET_PLAN,
  SHORTCUT_TABS,
  SHORTCUTS,
  type Shortcut,
  type ShortcutSection,
  type ShortcutTab,
} from './shortcut-list.ts';
import { isMac } from './shortcuts.ts';
import type { BoardView } from './views.ts';
import './shortcuts.css';

/** Symbols a screen reader skips or misreads, with the word it says instead. */
const SPOKEN: Record<string, string> = {
  '⌘': 'command',
  '⇧': 'shift',
  '⌥': 'option',
  '⌫': 'backspace',
  '←': 'left',
  '→': 'right',
  '↑': 'up',
  '↓': 'down',
  '+': 'plus',
  '−': 'minus',
};
const ARROWS = ['ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight'];

/** One way to press a shortcut: its key caps in a row. */
function Combo({ keys }: { keys: string }) {
  const { t } = useTranslation();
  const mac = isMac();
  const caps: Record<string, string> = {
    Mod: mac ? '⌘' : 'Ctrl',
    Shift: '⇧',
    Alt: mac ? '⌥' : 'Alt',
    Delete: mac ? '⌫' : t('shortcuts.keys.delete'),
    Enter: t('settingsUi.find.enter'),
    Space: t('shortcuts.keys.space'),
    Escape: 'Esc',
    ArrowLeft: '←',
    ArrowRight: '→',
    ArrowUp: '↑',
    ArrowDown: '↓',
    '-': '−',
  };
  return keys
    .split(' ')
    .flatMap((key) => (key === 'Arrows' ? ARROWS : [key]))
    .map((key) => {
      if (key === 'Drag') return <span key={key}>{t('shortcuts.keys.drag')}</span>;
      if (key === 'Click') return <span key={key}>{t('shortcuts.keys.click')}</span>;
      const cap = caps[key] ?? key;
      const spoken = SPOKEN[cap];
      if (!spoken) return <KeyCap key={key}>{cap}</KeyCap>;
      return (
        <Fragment key={key}>
          <span aria-hidden="true">
            <KeyCap>{cap}</KeyCap>
          </span>
          <span className="ink-sr-only">{t(`shortcuts.spoken.${spoken}`)}</span>
        </Fragment>
      );
    });
}

function Section({
  title,
  rows,
  columns,
}: Pick<ShortcutSection, 'title' | 'rows'> & { columns?: boolean }) {
  const { t } = useTranslation();
  return (
    <section className="shortcuts__section">
      <h3>{t(title)}</h3>
      <dl className={columns ? 'shortcuts__columns' : undefined}>
        {rows.map((row) => (
          <div key={row.label} className="shortcuts__row">
            <dt>{t(row.label, row.values)}</dt>
            <dd>
              {row.keys.map((keys, i) => (
                <Fragment key={keys}>
                  {i > 0 && <span className="shortcuts__or">{t('shortcuts.or')}</span>}
                  <Combo keys={keys} />
                </Fragment>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/**
 * The keyboard shortcuts, to read: "?" opens it on the view the person is in, and the other tabs
 * only show theirs. Without a view (Home, Projects) it holds the general ones alone. Mount it
 * while open. The set plan mounts its own, since the app behind it is inert.
 */
export function ShortcutsDialog({
  view,
  readOnly,
  guest = false,
  onClose,
}: {
  view: BoardView | 'setplan' | null;
  readOnly: boolean;
  guest?: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { off } = useModules();
  const id = useId();
  // A module that is off takes its tab away, but not from under a person looking at its data.
  const tabs = SHORTCUT_TABS.filter((tab) =>
    guest
      ? tab.id === 'canvas' || tab.id === 'setplan'
      : tab.id === view || !tab.module || offered(off, ...tab.module),
  );
  // Crew and Client review have no keys of their own: Crew opens beside its Schedule.
  const start = view === 'troupe' ? 'schedule' : view;
  const [tab, setTab] = useState<ShortcutTab>(
    () => (tabs.find((item) => item.id === start) ?? tabs[0])?.id ?? 'canvas',
  );
  // After the dialog's own effect, which gives the focus to its first control.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on the tab (or the list) it opens with.
  useEffect(() => {
    document.getElementById(view ? `${id}-${tab}` : `${id}-panel`)?.focus({ preventScroll: true });
  }, []);

  const shown = (rows: Shortcut[]) =>
    rows.filter((row) => !(readOnly && row.edit) && (!row.tool || offered(off, 'tools', row.tool)));
  const general = guest
    ? tab === 'setplan'
      ? GENERAL_SET_PLAN.filter((row) => GENERAL_GUEST.includes(row))
      : GENERAL_GUEST
    : view && tab === 'setplan'
      ? GENERAL_SET_PLAN
      : GENERAL;
  return (
    <Dialog open title={t('shortcuts.title')} onClose={onClose}>
      <div className="shortcuts">
        <IconButton
          className="shortcuts__close"
          icon="close"
          label={t('viewer.close')}
          onClick={onClose}
        />
        {view && (
          <Tabs
            id={id}
            label={t('film.views.label')}
            value={tab}
            onChange={setTab}
            items={tabs.map((item) => ({
              id: item.id,
              label:
                item.id === view ? (
                  <>
                    {t(item.label)} <span className="shortcuts__here">{t('shortcuts.here')}</span>
                  </>
                ) : (
                  t(item.label)
                ),
            }))}
          />
        )}
        {view ? (
          <TabPanel id={id} value={tab} className="shortcuts__body" tabIndex={0}>
            <div className="shortcuts__columns">
              {SHORTCUTS[tab].map((section) => {
                const rows = shown(section.rows);
                return (
                  rows.length > 0 && (
                    <Section key={section.title} title={section.title} rows={rows} />
                  )
                );
              })}
            </div>
            <div className="shortcuts__general">
              <Section title="search.groups.general" rows={general} columns />
            </div>
          </TabPanel>
        ) : (
          <div id={`${id}-panel`} className="shortcuts__body" tabIndex={-1}>
            <Section title="search.groups.general" rows={general} columns />
          </div>
        )}
      </div>
    </Dialog>
  );
}
