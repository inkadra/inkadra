import { useModules } from '../lib/modules.ts';
import { createOptimisticObject } from '../lib/optimistic.ts';
import { updatePreferences, usePreferences } from '../lib/preferences.ts';
// SPDX-License-Identifier: AGPL-3.0-only

import {
  type BoardDetail,
  type CommentThread,
  INBOX_ALWAYS,
  type Notification,
  NotificationChannelType,
  type NotificationPreferences,
  notificationPath,
  type UnreadCount,
} from '@inkadra/shared';
import {
  Button,
  Checkbox,
  Icon,
  IconButton,
  ListRow,
  ProjectGlyph,
  Segmented,
  Switch,
  swallowOutsidePress,
  Tabs,
  useTabPanelFade,
} from '@inkadra/ui';
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { authorName, groupByDay, type Page, reviewKey } from '../board/review-model.ts';
import { canComment } from '../board/review-store.ts';
import { expiryDate } from '../lib/access.ts';
import { api } from '../lib/api.ts';
import { useListMotion } from '../lib/list-motion.ts';
import { signedInId } from '../lib/me.ts';
import { MyTasksTab } from '../routes/MyTasks.tsx';
import { useProjects } from '../routes/projects-context.ts';
import { formatStorage } from '../routes/StorageCharts.tsx';
import { trackSave } from '../routes/settings-save.ts';
import { Card, Row } from '../routes/settings-ui.tsx';
import { InboxDetail, InboxSkeleton } from './InboxDetail.tsx';
import {
  dayLabel,
  filterNotifications,
  foldReports,
  type InboxFilter,
  KNOWN_TYPES,
  unreadBadge,
} from './model.ts';
import { type SwipeAction, SwipeRow } from './SwipeRow.tsx';
import '../board/review-link.css';
import './notifications.css';

const POLL_MS = 60_000;
const INBOX_TABS: { value: InboxFilter; label: string }[] = [
  { value: 'all', label: 'notifications.tabs.all' },
  { value: 'mentions', label: 'notifications.tabs.mentions' },
  { value: 'approvals', label: 'notifications.tabs.approvals' },
  { value: 'tasks', label: 'notifications.tabs.tasks' },
];

/** Pathless notifications render disabled: keep them out of selection and keyboard order. */
const isNavigable = (n: Notification) => Boolean(notificationPath(n));

/**
 * Whether the signed-in person can resolve the notification's thread now, as the Inbox detail
 * decides it: the list carries neither their role on the board nor the thread's state.
 */
async function canResolve({ boardId, elementId, threadId }: Notification): Promise<boolean> {
  if (!boardId || !threadId) return false;
  const board = await api.get<BoardDetail>(`/boards/${boardId}`);
  if (!canComment(board.myRole ?? null)) return false;
  const card = elementId ? `&elementId=${encodeURIComponent(elementId)}` : '';
  let cursor: string | null = null;
  do {
    const after: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
    const page: Page<CommentThread> = await api.get(
      `/boards/${boardId}/comments?status=all&limit=100${card}${after}`,
    );
    const thread = page.items.find((item) => item.id === threadId);
    if (thread) return !thread.resolvedAt && !thread.deletedAt;
    cursor = page.nextCursor;
  } while (cursor);
  return false;
}

/** Hook to fetch and periodically poll the unread notification count. */
export function useUnreadCount(): [number, () => Promise<void>] {
  const [unread, setUnread] = useState(0);

  const count = useCallback(async () => {
    // A hidden tab does not poll; it asks again when it is shown.
    if (document.visibilityState === 'hidden') return;
    try {
      const result = await api.get<UnreadCount>('/me/notifications/unread-count');
      setUnread(result.unread);
    } catch {
      // Offline or signed out: keep the last number; the next poll tries again.
    }
  }, []);

  useEffect(() => {
    void count();
    const timer = setInterval(() => void count(), POLL_MS);
    const onFocus = () => void count();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [count]);

  return [unread, count];
}

export interface NotificationFeed {
  items: Notification[];
  next: string | null;
  state: 'loading' | 'ready' | 'error';
  load: (cursor: string | null) => Promise<void>;
  markRead: (id: string) => Promise<void>;
  /** Marks read what was created up to `before`; later arrivals stay unread. */
  markAll: (before: string) => Promise<void>;
}

/**
 * The loaded notifications and their read state, refreshing the unread count after each change.
 * The app shell keeps one feed for the bell and the Inbox: the bell is a quick peek of the same
 * list, so reading a notification in one shows it read in the other.
 */
export function useNotificationFeed(onCount: () => Promise<void>): NotificationFeed {
  const [{ items, next }, setList] = useState<{ items: Notification[]; next: string | null }>({
    items: [],
    next: null,
  });
  const setItems = useCallback(
    (update: (list: Notification[]) => Notification[]) =>
      setList((l) => ({ ...l, items: update(l.items) })),
    [],
  );
  const [state, setState] = useState<NotificationFeed['state']>('loading');

  // Each first-page load starts a new generation: a response from an older one, or a "Show more"
  // started before it, is dropped instead of overwriting newer state.
  const generation = useRef(0);
  // Reads confirmed here win over a page fetched before the server saw them.
  const readLocally = useRef(new Map<string, string>());
  const readAllBefore = useRef<{ before: string; at: string } | null>(null);
  const withLocalReads = useCallback((n: Notification): Notification => {
    if (n.readAt) return n;
    const at = readLocally.current.get(n.id);
    if (at) return { ...n, readAt: at };
    const all = readAllBefore.current;
    return all && n.createdAt <= all.before ? { ...n, readAt: all.at } : n;
  }, []);

  const load = useCallback(
    async (cursor: string | null) => {
      const current = cursor ? generation.current : ++generation.current;
      setState('loading');
      try {
        const p = await api.get<Page<Notification>>(
          `/me/notifications${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
        );
        if (current !== generation.current) return;
        if (!p?.items) {
          setState('error');
          return;
        }
        const page = p.items.map(withLocalReads);
        setList((l) => {
          if (cursor)
            return {
              items: [...l.items, ...page.filter((n) => !l.items.some((o) => o.id === n.id))],
              next: p.nextCursor ?? null,
            };
          // Refreshing the first page keeps the older pages already loaded with "Show more".
          const oldest = page.at(-1)?.createdAt;
          const older = p.nextCursor
            ? l.items.filter(
                (n) => (!oldest || n.createdAt < oldest) && !page.some((o) => o.id === n.id),
              )
            : [];
          return older.length
            ? { items: [...page, ...older.map(withLocalReads)], next: l.next }
            : { items: page, next: p.nextCursor ?? null };
        });
        setState('ready');
      } catch {
        if (current === generation.current) setState('error');
      }
    },
    [withLocalReads],
  );

  const markRead = useCallback(
    async (id: string) => {
      await api.post(`/me/notifications/${id}/read`, {});
      const now = new Date().toISOString();
      readLocally.current.set(id, now);
      setItems((list) => list.map((n) => (n.id === id ? { ...n, readAt: n.readAt ?? now } : n)));
      void onCount();
    },
    [onCount, setItems],
  );

  const markAll = useCallback(
    async (before: string) => {
      await api.post('/me/notifications/read-all', { before });
      const now = new Date().toISOString();
      if (!readAllBefore.current || readAllBefore.current.before < before)
        readAllBefore.current = { before, at: now };
      setItems((list) =>
        list.map((n) => (n.readAt || n.createdAt > before ? n : { ...n, readAt: now })),
      );
      void onCount();
    },
    [onCount, setItems],
  );

  return useMemo(
    () => ({ items, next, state, load, markRead, markAll }),
    [items, next, state, load, markRead, markAll],
  );
}

/**
 * Who a notification starts with: the actor, or for an opened link the label of the link
 * (nobody is named for a visit), or "A guest" without a label.
 */
export function notificationActor(
  n: Pick<Notification, 'type' | 'actor'> & Partial<Pick<Notification, 'shareLinkLabel'>>,
  t: (key: string) => string,
): string | null {
  if (n.type === 'link_opened') return n.shareLinkLabel?.trim() || t('notifications.type.guest');
  return authorName(n.actor);
}

/** What happened, after the actor's name; unknown types read as a plain line. */
export function describeNotification(
  n: Pick<Notification, 'type' | 'reviewStatus'> &
    Partial<Pick<Notification, 'subject' | 'accessExpiresAt' | 'serverAlert'>>,
  t: (key: string, values?: Record<string, string>) => string,
  /** The signed-in person, to tell their own access from a member's (decision 0041). */
  me?: { id?: string; locale?: string },
): string {
  const type = (KNOWN_TYPES as readonly string[]).includes(n.type) ? n.type : 'unknown';
  if (type === 'access_expiring' || type === 'access_expired') {
    const own = !n.subject || n.subject.id === (me?.id ?? signedInId());
    const date = n.accessExpiresAt
      ? expiryDate(n.accessExpiresAt, me?.locale ?? document.documentElement.lang ?? 'en')
      : '';
    return t(`notifications.type.${type}${own ? 'Own' : ''}`, {
      name: n.subject?.name ?? '',
      date,
    });
  }
  if (type === 'server_alert') {
    const alert = n.serverAlert;
    const gb = (bytes: number | null) =>
      bytes === null ? '' : `${Math.round(bytes / 1e9).toLocaleString(me?.locale)} GB`;
    // Storage limits (decision 0081) can be small, as on a demo: sizes as Settings shows them.
    const size = (bytes: number | null) =>
      bytes === null ? '' : formatStorage(bytes, me?.locale ?? 'en');
    const used = alert?.total != null && alert.free !== null ? alert.total - alert.free : null;
    return t(`notifications.type.server_alert_${alert?.kind ?? 'unknown'}`, {
      free: gb(alert?.free ?? null),
      total: gb(alert?.total ?? null),
      used: size(used),
      limit: size(alert?.total ?? null),
      percent: used !== null && alert?.total ? String(Math.floor((used / alert.total) * 100)) : '',
      service: alert?.service ? t(`server.services.long.${alert.service}`) : '',
      times: String(alert?.count ?? ''),
    });
  }
  if (type === 'review' && n.reviewStatus)
    return t('notifications.type.reviewStatus', {
      status: t(`review.status.${reviewKey(n.reviewStatus)}`),
    });
  return t(`notifications.type.${type}`);
}

/** Bell of the app header: unread count, checked once a minute and when the window is focused. */
export function NotificationBell({
  unread,
  onCount: count,
  feed,
  onOpenInbox,
}: {
  unread: number;
  onCount: () => Promise<void>;
  feed?: NotificationFeed;
  /** Opens the full Inbox; the bell shows the same list. Closing it returns focus to `opener`. */
  onOpenInbox: (opener: HTMLButtonElement | null) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const bell = useRef<HTMLButtonElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    bell.current?.focus();
  }, []);
  const dismiss = useCallback(() => setOpen(false), []);

  return (
    <div className="notification-bell">
      <button
        ref={bell}
        type="button"
        className="ink-iconbtn notification-bell__button"
        aria-label={t('notifications.bell', { count: unread })}
        data-ink-tooltip={t('nav.inbox')}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => (open ? close() : setOpen(true))}
      >
        <Icon name="bell" />
        {unread > 0 && (
          <span className="notification-bell__count" aria-hidden="true">
            {unreadBadge(unread)}
          </span>
        )}
      </button>
      {open && (
        <NotificationList
          unread={unread}
          bell={bell}
          onClose={close}
          onNavigate={dismiss}
          onCount={count}
          feed={feed}
          onOpenInbox={() => {
            setOpen(false);
            onOpenInbox(bell.current);
          }}
        />
      )}
    </div>
  );
}

export function initials(name: string | null | undefined): string {
  // Words without their leading punctuation: "Carla (cliente)" is CC, not C(.
  const parts = (name ?? '')
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+/u, ''))
    .filter(Boolean);
  if (!parts.length) return 'IN';
  if (parts.length >= 2) {
    return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase();
  }
  return (parts[0] ?? '').slice(0, 2).toUpperCase();
}

export function avatarBg(name: string | null | undefined): string {
  const colors = ['blue', 'green', 'orange', 'purple'];
  let hash = 0;
  for (const char of name ?? '') hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return `color-mix(in srgb, var(--ink-tag-${colors[hash % colors.length]}) 18%, var(--ink-bg-panel))`;
}

export function relativeTime(iso: string, language: string): string {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
  const formatter = new Intl.RelativeTimeFormat(language, { numeric: 'auto', style: 'short' });
  if (minutes < 60) return formatter.format(-minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return formatter.format(-hours, 'hour');
  // In calendar days, as the list's day headings: 30 hours ago can be the day before yesterday.
  const midnight = (date: Date) => new Date(date).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(new Date()) - midnight(new Date(iso))) / 86_400_000);
  return formatter.format(-days, 'day');
}

export function NotificationList({
  bell,
  unread,
  fixed,
  initialFilter = 'all',
  onClose,
  onNavigate,
  onCount,
  feed,
  onOpenInbox,
}: {
  unread: number;
  bell?: RefObject<HTMLButtonElement | null>;
  fixed?: boolean;
  /** The tab it opens on. */
  initialFilter?: InboxFilter;
  onClose: () => void;
  onNavigate: () => void;
  onCount: () => Promise<void>;
  /** Shared with the bell by the app shell; without it the list keeps its own. */
  feed?: NotificationFeed;
  /** Bell only: leaves the peek for the full Inbox. */
  onOpenInbox?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const ownFeed = useNotificationFeed(onCount);
  const { items, next, state, load, markRead, markAll: readAll } = feed ?? ownFeed;
  const [filter, setFilter] = useState<InboxFilter>(initialFilter);
  const { projects } = useProjects();
  // The days whose in-app reports are unfolded, by the id of their first report.
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const tabsId = useId();
  const listPanel = useRef<HTMLDivElement>(null);
  useTabPanelFade(listPanel, filter);
  const [actionError, setActionError] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [mobile, setMobile] = useState(() => window.matchMedia('(width < 768px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(width < 768px)');
    const update = () => setMobile(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  // A page beside the navigation: the title and the actions are in the top bar, and pressing
  // outside it (the navigation, the top bar) is not leaving it. A phone has its own layout.
  const inPage = fixed && !mobile;
  const panel = useRef<HTMLDivElement>(null);
  useListMotion(panel, 'li.notification');

  // The first page reloads when the panel opens; pages already loaded with "Show more" stay.
  useEffect(() => {
    void load(null);
    panel.current?.focus();
  }, [load]);

  useEffect(() => {
    if (inPage) return;
    const away = (e: PointerEvent) => {
      const target = e.target as Node;
      if (panel.current?.contains(target) || bell?.current?.contains(target)) return;
      // A tutorial about the Inbox is played over it (#502).
      if ((target as Element).closest?.('[data-tutorial]')) return;
      swallowOutsidePress(e);
      onNavigate();
    };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, [inPage, bell, onNavigate]);

  const [resolved, setResolved] = useState(false);
  useEffect(() => {
    if (!resolved) return;
    const timer = setTimeout(() => setResolved(false), 4000);
    return () => clearTimeout(timer);
  }, [resolved]);
  // Threads a person can resolve, by id, once a swipe has asked; Resolve waits for the answer.
  // shortcut: asked once per opening, so a thread resolved elsewhere still offers Resolve, which
  // then changes nothing; ask at every swipe if that ever confuses anyone.
  const [resolvable, setResolvable] = useState<ReadonlyMap<string, boolean>>(new Map());
  const asked = useRef(new Set<string>());
  const askResolvable = (n: Notification) => {
    const id = n.threadId;
    if (!id || asked.current.has(id)) return;
    asked.current.add(id);
    canResolve(n).then(
      (can) => setResolvable((known) => new Map(known).set(id, can)),
      // Unknown stays hidden; the next swipe asks again.
      () => asked.current.delete(id),
    );
  };
  const resolve = async (n: Notification, thread: string) => {
    setActionError(false);
    setResolved(false);
    try {
      await api.post(`/comments/${thread}/resolve`, {});
      setResolvable((known) => new Map(known).set(thread, false));
      setResolved(true);
      if (!n.readAt) await markRead(n.id);
    } catch {
      setActionError(true);
    }
  };
  /** Read and Resolve, the actions the inbox already has, for a swipe on a phone (#110). */
  const swipeActions = (n: Notification): SwipeAction[] => {
    const thread = n.threadId;
    return [
      ...(n.readAt
        ? []
        : [
            {
              label: t('notifications.swipeRead'),
              icon: 'check' as const,
              tone: 'read' as const,
              onClick: () => void markRead(n.id).catch(() => setActionError(true)),
            },
          ]),
      ...(thread && resolvable.get(thread)
        ? [
            {
              label: t('notifications.swipeResolve'),
              icon: 'todo' as const,
              tone: 'resolve' as const,
              onClick: () => void resolve(n, thread),
            },
          ]
        : []),
    ];
  };

  // Marking all as read covers the newest notification shown (its server time), never what arrives
  // unseen afterwards and regardless of device clock skew.
  const latestShown = items.reduce<string | null>(
    (max, n) => (!max || n.createdAt > max ? n.createdAt : max),
    null,
  );
  const markAll = async () => {
    if (!latestShown) return;
    setActionError(false);
    try {
      await readAll(latestShown);
    } catch {
      setActionError(true);
    }
  };

  const filteredItems = filterNotifications(items, filter);
  const groups = groupByDay(filteredItems, (d) => dayLabel(d, new Date(), i18n.language, t));
  const anyUnread = unread > 0;
  const canMarkAll = anyUnread && latestShown !== null;
  // Pathless notifications render disabled: they stay out of the roving tab stop.
  const tabStopId =
    [focusedId, selectedId].find(
      (id) => id !== undefined && filteredItems.some((n) => n.id === id && isNavigable(n)),
    ) ?? filteredItems.find(isNavigable)?.id;

  // Only a click (or Enter on the focused row) opens a notification and marks it read.
  const selectNotification = useCallback(
    (n: Notification) => {
      setSelectedId(n.id);
      if (!n.readAt) void markRead(n.id).catch(() => setActionError(true));
      if (typeof window !== 'undefined' && window.matchMedia('(width < 768px)').matches) {
        const path = notificationPath(n);
        if (path) {
          onNavigate();
          navigate(path);
        }
      }
    },
    [markRead, onNavigate, navigate],
  );

  const selectedNotification = filteredItems.find((n) => n.id === selectedId) ?? null;

  /** One notification: who and what, the comment's start, where, when. */
  const renderRow = (n: Notification) => {
    const path = notificationPath(n);
    const actor = notificationActor(n, t);
    const isSelected = n.id === selectedId;
    const rowClass = `notification ${n.readAt ? '' : 'is-unread'} ${isSelected ? 'is-selected' : ''}`;
    const swipe = mobile ? swipeActions(n) : [];
    // A row of a thread may still turn out to have Resolve: only a swipe asks.
    const swipable = swipe.length > 0 || (mobile && !!n.threadId && !resolvable.has(n.threadId));
    const project = projects?.find((p) => p.id === n.projectId);
    const where = [...new Set([n.projectName, n.boardTitle])].filter(Boolean).join(' / ');
    const row = (
      <>
        <button
          type="button"
          data-notification-id={n.id}
          tabIndex={n.id === tabStopId ? 0 : -1}
          aria-current={isSelected ? 'true' : undefined}
          onFocus={() => setFocusedId(n.id)}
          className="ink-row notification__open notification__open--drawer"
          disabled={!path}
          onClick={async () => {
            setActionError(false);
            selectNotification(n);
            if (!fixed && path) {
              onNavigate();
              navigate(path);
            }
          }}
        >
          <ListRow
            lead={
              <>
                <span className={`ink-row__dot${n.readAt ? ' is-read' : ''}`}>
                  {!n.readAt && <span className="ink-sr-only">{t('notifications.unread')}</span>}
                </span>
                <span
                  className="notification__av"
                  style={{ background: avatarBg(actor) }}
                  data-feedback-secret
                >
                  {initials(actor)}
                </span>
              </>
            }
            title={
              <span className="notification__line">
                {actor && <b data-feedback-secret>{actor} </b>}
                {describeNotification(n, t, { locale: i18n.language })}
              </span>
            }
            preview={n.excerpt && <span data-feedback-secret>{n.excerpt}</span>}
            where={
              where && (
                <>
                  {project && <ProjectGlyph {...project.icon} />}
                  <span data-feedback-secret>{where}</span>
                </>
              )
            }
            trail={<time dateTime={n.createdAt}>{relativeTime(n.createdAt, i18n.language)}</time>}
          />
        </button>
        {!n.readAt && (
          <IconButton
            icon="check"
            className="notification__read"
            label={t('notifications.read')}
            onClick={(e) => {
              // The button goes away once read: focus stays on the notification.
              const open = e.currentTarget
                .closest('li')
                ?.querySelector<HTMLButtonElement>('.notification__open');
              void markRead(n.id).then(
                () => (open && !open.disabled ? open : panel.current)?.focus(),
                () => setActionError(true),
              );
            }}
          />
        )}
      </>
    );
    return swipable ? (
      <SwipeRow key={n.id} className={rowClass} actions={swipe} onSwipe={() => askResolvable(n)}>
        {row}
      </SwipeRow>
    ) : (
      <li key={n.id} className={rowClass}>
        {row}
      </li>
    );
  };

  return (
    <div
      ref={panel}
      className={`notifications${fixed ? ' notifications--fixed' : ''}${filter === 'tasks' ? ' notifications--tasks' : ''}`}
      tabIndex={-1}
      role="dialog"
      aria-labelledby="notifications-title"
      onKeyDown={(e) => {
        // Keys pressed here are not board shortcuts.
        e.stopPropagation();
        if (e.key === 'Escape') {
          onClose();
          return;
        }
        if (filter === 'tasks') return;
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        // Enter uses the focused button's native click, including detail and action buttons.
        // The rows as shown: folded reports are one row until they are unfolded.
        const rows = [
          ...(panel.current?.querySelectorAll<HTMLButtonElement>(
            'button[data-notification-id]:not(:disabled)',
          ) ?? []),
        ];
        const target = e.target as HTMLElement;
        let currentIndex: number;
        if (target === panel.current) {
          // Focus is on the panel itself: ArrowDown enters the list, ArrowUp enters from the end.
          currentIndex = e.key === 'ArrowDown' ? -1 : rows.length;
        } else {
          currentIndex = rows.indexOf(target as HTMLButtonElement);
          if (currentIndex === -1) return;
        }
        const el = rows[currentIndex + (e.key === 'ArrowDown' ? 1 : -1)];
        if (el) {
          setFocusedId(el.dataset.notificationId ?? null);
          el.focus();
          el.scrollIntoView({ block: 'nearest' });
        }
      }}
      onKeyUp={(e) => e.stopPropagation()}
    >
      <div className="notifications__list-pane" data-tour="inbox">
        {!inPage && (
          <header className="notifications__head">
            <h2 id="notifications-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {t('nav.inbox')}
              {unread > 0 && (
                // The bell's label carries the count: the dialog is named "Inbox" alone.
                <span
                  aria-hidden="true"
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    padding: '1px 7px',
                    borderRadius: 'var(--ink-radius-full)',
                    background: 'var(--ink-accent-primary)',
                    color: 'var(--ink-on-accent)',
                  }}
                >
                  {unreadBadge(unread)}
                </span>
              )}
            </h2>
            {fixed ? (
              <div style={{ display: 'flex', gap: 2, alignItems: 'center' }}>
                <IconButton
                  icon="check"
                  label={t('notifications.readAll')}
                  disabled={!canMarkAll}
                  onClick={() => void markAll()}
                />
                <IconButton icon="close" label={t('notifications.close')} onClick={onClose} />
              </div>
            ) : (
              <>
                <Button variant="ghost" disabled={!canMarkAll} onClick={() => void markAll()}>
                  {t('notifications.readAll')}
                </Button>
                <IconButton icon="close" label={t('notifications.close')} onClick={onClose} />
              </>
            )}
          </header>
        )}
        {fixed && (
          <Tabs
            id={tabsId}
            label={t('notifications.filter')}
            className="notifications-filter-tabs"
            data-tour="inbox-filters"
            value={filter}
            onChange={setFilter}
            items={INBOX_TABS.map((tab) => ({
              id: tab.value,
              label: t(tab.label),
              count:
                tab.value === 'all' && unread > 0 ? (
                  <>
                    <span className="ink-sr-only">, </span>
                    {unreadBadge(unread)}
                  </>
                ) : undefined,
            }))}
          />
        )}
        {fixed && filter !== 'all' && filter !== 'tasks' && next && (
          <p className="notifications__helper">{t('notifications.loadedOnly')}</p>
        )}
        <div
          ref={listPanel}
          className="notifications__list-container"
          {...(fixed
            ? {
                role: 'tabpanel',
                id: `${tabsId}-panel`,
                'aria-labelledby': `${tabsId}-${filter}`,
              }
            : {})}
        >
          {filter === 'tasks' ? (
            <MyTasksTab onNavigate={onNavigate} />
          ) : (
            <>
              {state === 'ready' && filteredItems.length === 0 && (
                <p className="notifications__empty">{t('notifications.empty')}</p>
              )}
              {groups.map(([day, list], index) => (
                <section key={day} aria-label={day}>
                  <div className="notifications__day-head">
                    <h3 className="notifications__day">{day}</h3>
                    {/* Mark all as read heads the list it reads (in the bell, its own head). */}
                    {inPage && index === 0 && (
                      <button
                        type="button"
                        className="review-link notifications__read-all"
                        disabled={!canMarkAll}
                        onClick={() => void markAll()}
                      >
                        {t('notifications.readAll')}
                      </button>
                    )}
                  </div>
                  <ul className="notifications__list">
                    {foldReports(list).map((entry) =>
                      entry.kind === 'item' ? (
                        renderRow(entry.item)
                      ) : (
                        <ReportsRow
                          key={`reports:${entry.items[0]?.id}`}
                          items={entry.items}
                          open={unfolded.has(entry.items[0]?.id ?? '')}
                          tabStop={entry.items.some((n) => n.id === tabStopId)}
                          onFocus={(id) => setFocusedId(id)}
                          onToggle={() =>
                            setUnfolded((current) => {
                              const id = entry.items[0]?.id ?? '';
                              const next = new Set(current);
                              if (!next.delete(id)) next.add(id);
                              return next;
                            })
                          }
                        >
                          {entry.items.map(renderRow)}
                        </ReportsRow>
                      ),
                    )}
                  </ul>
                </section>
              ))}
              {/* In the page a list already shown refreshes silently: only Show more says so. */}
              {state === 'loading' && inPage && items.length === 0 && <InboxSkeleton />}
              {state === 'loading' && (!inPage || (items.length > 0 && next)) && (
                <p role="status" className="ink-muted notifications__status">
                  {t('comments.loading')}
                </p>
              )}
              {state === 'error' && (
                <p role="alert" className="review-error notifications__status">
                  {t('notifications.error')}{' '}
                  <button type="button" className="review-link" onClick={() => void load(null)}>
                    {t('comments.retry')}
                  </button>
                </p>
              )}
              {actionError && (
                <p role="alert" className="review-error notifications__status">
                  {t('notifications.actionError')}
                </p>
              )}
              <p role="status" className="ink-muted notifications__status" hidden={!resolved}>
                {resolved && t('notifications.resolvedDone')}
              </p>
              {next && state === 'ready' && (
                <Button variant="ghost" onClick={() => void load(next)}>
                  {t('notifications.more')}
                </Button>
              )}
            </>
          )}
        </div>
        {onOpenInbox && (
          <footer className="notifications__foot">
            <button type="button" className="review-link" onClick={onOpenInbox}>
              {t('notifications.openInbox')}
            </button>
          </footer>
        )}
      </div>
      {inPage && filter !== 'tasks' && (
        <InboxDetail
          notification={selectedNotification}
          onNavigate={onNavigate}
          onCount={onCount}
        />
      )}
    </div>
  );
}

/**
 * Several in-app reports of one day, folded into one row (decision 0124). Unfolded, the reports
 * follow as rows of their own; the row itself only folds and unfolds.
 */
function ReportsRow({
  items,
  open,
  tabStop,
  onFocus,
  onToggle,
  children,
}: {
  items: Notification[];
  open: boolean;
  tabStop: boolean;
  onFocus: (id: string) => void;
  onToggle: () => void;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const first = items[0];
  const listId = useId();
  if (!first) return null;
  const unread = items.some((n) => !n.readAt);
  return (
    <li className={`notification notification--reports${unread ? ' is-unread' : ''}`}>
      <button
        type="button"
        data-notification-id={`reports:${first.id}`}
        tabIndex={tabStop && !open ? 0 : -1}
        aria-expanded={open}
        aria-controls={listId}
        className="ink-row notification__open"
        onFocus={() => onFocus(first.id)}
        onClick={onToggle}
      >
        <ListRow
          lead={
            <>
              <span className={`ink-row__dot${unread ? '' : ' is-read'}`}>
                {unread && <span className="ink-sr-only">{t('notifications.unread')}</span>}
              </span>
              <span className="notification__stack" aria-hidden="true">
                <span className="notification__av">{initials(null)}</span>
                <span className="notification__av">{items.length}</span>
              </span>
            </>
          }
          title={
            <span className="notification__line">
              <Trans
                i18nKey="notifications.reports"
                count={items.length}
                components={{ b: <b /> }}
              />
            </span>
          }
          preview={
            <span className="notification__toggle">
              {t(open ? 'notifications.showFewer' : 'notifications.showAll')}
            </span>
          }
          trail={
            <time dateTime={first.createdAt}>{relativeTime(first.createdAt, i18n.language)}</time>
          }
        />
      </button>
      {open && (
        <ul id={listId} className="notifications__list notifications__list--nested">
          {children}
        </ul>
      )}
    </li>
  );
}

/** Settings → Account: how often notifications arrive by email. */
/** The notification matrix (#302): Inbox and email per event, then what else to send. */
export type EmailFrequency = 'immediate' | 'daily';

/** The two choices of Settings → Notifications; the older "never" shows as "at once". */
export function emailFrequency(
  email: NotificationPreferences['email'] | undefined,
): EmailFrequency {
  return email === 'daily' ? 'daily' : 'immediate';
}

/**
 * What choosing a frequency saves. Leaving "never" (an older choice) keeps every email of the
 * matrix off, as it showed them, instead of turning them all on.
 */
export function emailFrequencyPatch(
  email: NotificationPreferences['email'] | undefined,
  next: EmailFrequency,
  types: readonly NotificationChannelType[],
): Partial<NotificationPreferences> {
  return { email: next, ...(email === 'off' ? { emailOff: [...types] } : {}) };
}

export function EmailNotifications({
  releaseNewsAvailable = false,
}: {
  releaseNewsAvailable?: boolean;
}) {
  const personal = usePreferences();
  const { offers } = useModules();
  const { t } = useTranslation();
  const [prefs, setPrefs] = useState<Required<NotificationPreferences> | null>(null);
  const tracker = useRef(createOptimisticObject<Required<NotificationPreferences>>());
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let alive = true;
    const since = tracker.current.version();
    api
      .get<NotificationPreferences>('/me/notification-preferences')
      .then((p) => {
        if (alive)
          setPrefs(
            tracker.current.sync(
              { email: p.email, inboxOff: p.inboxOff ?? [], emailOff: p.emailOff ?? [] },
              since,
            ),
          );
      })
      .catch(() => {
        if (alive) setLoadError(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  async function change(patch: NotificationPreferences | Partial<NotificationPreferences>) {
    if (!prefs) return;
    const staged = tracker.current.stage(prefs, patch);
    setPrefs(staged.next);
    try {
      await trackSave(api.patch('/me/notification-preferences', patch));
      setPrefs(staged.commit());
    } catch {
      setPrefs(staged.rollback());
    }
  }

  if (loadError) return <p role="alert">{t('notifications.preferencesError')}</p>;
  // A module that is off (decision 0121) leaves out its rows.
  const types = NotificationChannelType.options.filter((type) => offers('notifications', type));
  const inbox = (type: NotificationChannelType) => !prefs?.inboxOff.includes(type);
  // "Never" (an older choice) shows every email off; changing one keeps the others off.
  const emailOff =
    prefs?.email === 'off' ? [...NotificationChannelType.options] : (prefs?.emailOff ?? []);
  const fromOff = prefs?.email === 'off' ? { email: 'immediate' as const } : {};
  return (
    <>
      <Card anchor="notifications.what" title={t('settingsUi.notifications.what')}>
        <table className="notification-matrix" aria-busy={prefs === null}>
          <thead>
            <tr>
              <th scope="col">{t('settingsUi.notifications.when')}</th>
              <th scope="col">{t('settingsUi.notifications.inbox')}</th>
              <th scope="col">{t('settingsUi.notifications.email')}</th>
            </tr>
          </thead>
          <tbody>
            {types.map((type) => {
              const label = t(`settingsUi.notifications.events.${type}`);
              const always = INBOX_ALWAYS.includes(type);
              return (
                <tr key={type}>
                  <th scope="row">
                    {label}
                    {type === 'review' && <small>{t('settingsUi.notifications.reviewHelp')}</small>}
                  </th>
                  <td>
                    <Checkbox
                      aria-label={`${label}: ${t('settingsUi.notifications.inbox')}`}
                      title={always ? t('settingsUi.notifications.always') : undefined}
                      checked={always || inbox(type)}
                      disabled={always || prefs === null}
                      onChange={(e) =>
                        void change({
                          inboxOff: e.target.checked
                            ? (prefs?.inboxOff ?? []).filter((x) => x !== type)
                            : [...(prefs?.inboxOff ?? []), type],
                        })
                      }
                    />
                  </td>
                  <td>
                    <Checkbox
                      aria-label={`${label}: ${t('settingsUi.notifications.email')}`}
                      checked={inbox(type) && !emailOff.includes(type)}
                      disabled={!inbox(type) || prefs === null}
                      onChange={(e) =>
                        void change({
                          ...fromOff,
                          emailOff: e.target.checked
                            ? emailOff.filter((x) => x !== type)
                            : [...emailOff, type],
                        })
                      }
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="settings-card__pad settings-muted notification-matrix__note">
          {t('settingsUi.notifications.alwaysNote')}
        </p>
      </Card>
      <Card title={t('settingsUi.notifications.email')}>
        <div className="settings-rows">
          <Row
            anchor="notifications.frequency"
            label={t('settingsUi.notifications.frequency')}
            help={t('settingsUi.notifications.frequencyHelp')}
          >
            <Segmented
              label={t('settingsUi.notifications.frequency')}
              value={emailFrequency(prefs?.email)}
              disabled={prefs === null}
              onChange={(next: EmailFrequency) =>
                void change(emailFrequencyPatch(prefs?.email, next, types))
              }
              options={(['immediate', 'daily'] as const).map((value) => ({
                value,
                label: t(`settingsUi.notifications.short.${value}`),
              }))}
            />
          </Row>
          {releaseNewsAvailable && (
            <Row
              anchor="notifications.releaseNews"
              label={t('settingsUi.notifications.releaseNews')}
              help={t('settingsUi.notifications.releaseNewsHelp')}
            >
              <Switch
                aria-label={t('settingsUi.notifications.releaseNews')}
                checked={personal.releaseNews}
                onChange={(e) =>
                  void trackSave(updatePreferences({ releaseNews: e.target.checked })).catch(
                    () => {},
                  )
                }
              />
            </Row>
          )}
        </div>
      </Card>
    </>
  );
}
