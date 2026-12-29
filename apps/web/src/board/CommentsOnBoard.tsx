// SPDX-License-Identifier: AGPL-3.0-only

import type { ReactionEmoji } from '@inkadra/shared';
import { Button, Icon, IconButton } from '@inkadra/ui';
import { type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api.ts';
import type {
  Thread as ThreadComponent,
  useCardLabel as useCardLabelHook,
} from './CommentsPanel.tsx';
import { followCards, placeHoverReactions } from './follow-cards.ts';
import { ReactionBar } from './ReactionBar.tsx';
import {
  canComment,
  closePopover,
  getReviews,
  openComments,
  openPopover,
  refreshReviews,
  setThreadRead,
  useReviews,
} from './review-store.ts';
import './review.css';

/**
 * The threads of the board next to their cards (#311): a bubble with the number of open threads
 * on the top-right edge of each card, and, once clicked, a popover beside the card joined to the
 * bubble by a thin line. It lives in a layer above the canvas and reads the rendered cards, so
 * it follows pan and zoom without being part of any card. The panel stays the full list.
 */
interface CommentsOnBoardProps {
  Thread: typeof ThreadComponent;
  useCardLabel: typeof useCardLabelHook;
}

export function CommentsOnBoard({ Thread, useCardLabel }: CommentsOnBoardProps) {
  const boardId = useReviews((s) => s.boardId);
  const onBoard = useReviews((s) => s.onBoard);
  const counts = useReviews((s) => s.counts);
  const popover = useReviews((s) => s.popover);
  const ids = useMemo(
    () => [...counts].flatMap(([id, c]) => (id !== null && c.open > 0 ? [id] : [])),
    [counts],
  );
  const reactions = useReviews((s) => s.elementReactions);
  const writable = canComment(useReviews((s) => s.role));
  const layer = useRef<HTMLDivElement>(null);

  // A card under the pointer shows its reaction picker, and keeps it while the pointer moves
  // onto the chips (they sit below the card, outside it).
  const [hover, setHover] = useState<string | null>(null);
  const hoverCard = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!onBoard || !writable) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const over = (e: PointerEvent) => {
      const card = (e.target as Element).closest?.<HTMLElement>('.card[data-el]');
      if (card) {
        hoverCard.current = card;
        clearTimeout(timer);
        setHover(card.getAttribute('data-el'));
        return;
      }
      const el = (e.target as Element).closest?.<HTMLElement>('[data-reactions]');
      const id = el?.getAttribute('data-reactions') ?? null;
      clearTimeout(timer);
      if (id) setHover(id);
      else
        timer = setTimeout(() => {
          hoverCard.current = null;
          setHover(null);
        }, 250);
    };
    document.addEventListener('pointerover', over);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('pointerover', over);
    };
  }, [onBoard, writable]);
  const reacted = useMemo(
    () => [...new Set([...reactions.keys(), ...(hover && writable ? [hover] : [])])],
    [reactions, hover, writable],
  );
  const hasPersisted = ids.length > 0 || reactions.size > 0;
  const shown = onBoard && (hasPersisted || reacted.length > 0);
  // Only run the canvas observer when persisted bubbles or reactions exist; plain card hover
  // places its single reaction bar directly without observing the whole canvas.
  const followActive = onBoard && hasPersisted;

  // The popover goes with its bubble: a card whose threads were all resolved has neither.
  useEffect(() => {
    if (popover && !ids.includes(popover)) closePopover();
  }, [popover, ids]);

  // Everything follows the cards as drawn: no coordinates are stored.
  const follow = useRef<ReturnType<typeof followCards> | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: boardId re-attaches when switching boards remounts the canvas
  useEffect(() => {
    if (!followActive || !layer.current) return;
    const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]');
    const following = followCards(layer.current, () => getReviews().popover, canvas);
    follow.current = following;
    return () => {
      follow.current = null;
      following.stop();
    };
  }, [followActive, boardId]);
  // A bubble, chips or a popover just drawn wait for their place.
  useEffect(() => follow.current?.schedule());

  // Hover-only mode: place the single reaction picker at the hovered card and clear on pan/zoom.
  useLayoutEffect(() => {
    if (!shown || followActive || !hover || !layer.current) return;
    placeHoverReactions(layer.current, hoverCard.current);
  }, [shown, followActive, hover]);
  useEffect(() => {
    if (!shown || followActive) return;
    const clear = (e: Event) => {
      if (e.target instanceof Element && e.target.closest('[data-reactions]')) return;
      hoverCard.current = null;
      setHover(null);
    };
    window.addEventListener('wheel', clear, { capture: true, passive: true });
    window.addEventListener('pointerdown', clear, { capture: true, passive: true });
    window.addEventListener('scroll', clear, { capture: true, passive: true });
    window.addEventListener('resize', clear, { passive: true });
    return () => {
      window.removeEventListener('wheel', clear, { capture: true });
      window.removeEventListener('pointerdown', clear, { capture: true });
      window.removeEventListener('scroll', clear, { capture: true });
      window.removeEventListener('resize', clear);
    };
  }, [shown, followActive]);

  // The CSS hides the count badge of the cards while the bubbles stand in for it, and every
  // marker (badges and pins) while "Show on board" is off (review.css).
  useEffect(() => {
    document.body.dataset.commentsOnBoard = onBoard ? 'on' : 'off';
    return () => {
      delete document.body.dataset.commentsOnBoard;
    };
  }, [onBoard]);

  // Click away or Escape closes the popover.
  useEffect(() => {
    if (!popover) return;
    const away = (e: PointerEvent) => {
      const target = e.target as Element;
      if (target.closest('[data-popover], [data-bubble], .comments-panel, dialog, [role="menu"]'))
        return;
      closePopover();
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [popover]);

  if (!shown) return null;
  return createPortal(
    <div ref={layer} className="comments-on-board" data-chrome>
      <svg className="comments-on-board__link" aria-hidden="true">
        <line data-link visibility="hidden" />
      </svg>
      {ids.map((id) => (
        <BubbleButton key={id} elementId={id} open={counts.get(id)?.open ?? 0} />
      ))}
      {reacted.map((id) => (
        <CardReactions key={id} elementId={id} active={id === hover} />
      ))}
      {popover && ids.includes(popover) && (
        <Popover key={popover} elementId={popover} Thread={Thread} useCardLabel={useCardLabel} />
      )}
    </div>,
    document.body,
  );
}

function BubbleButton({ elementId, open }: { elementId: string; open: number }) {
  const { t } = useTranslation();
  const isOpen = useReviews((s) => s.popover === elementId);
  return (
    <button
      type="button"
      className="comment-bubble"
      data-bubble={elementId}
      hidden
      aria-label={t('comments.cardCount', { count: open })}
      aria-expanded={isOpen}
      onClick={() => {
        // On a phone there is no room beside the card: the panel opens on it instead.
        if (window.innerWidth < 768) return openComments({ elementId });
        if (isOpen) closePopover();
        else openPopover(elementId);
      }}
    >
      <Icon name="comment" size={11} />
      {open}
    </button>
  );
}

/** The open threads of a card, in a floating card beside it. */
function Popover({
  elementId,
  Thread,
  useCardLabel,
}: CommentsOnBoardProps & { elementId: string }) {
  const { t } = useTranslation();
  const threads = useReviews((s) => s.threads);
  const pins = useReviews((s) => s.pins);
  const role = useReviews((s) => s.role);
  const conn = useReviews((s) => s.conn);
  const cards = useCardLabel(conn?.store);
  const ref = useRef<HTMLElement>(null);
  const writable = canComment(role);
  const label = cards.label(elementId);
  const open = threads.filter((th) => th.elementId === elementId && !th.resolvedAt);

  // Focus goes in, and back to the bubble when the popover closes.
  useEffect(() => {
    const bubble = document.querySelector<HTMLElement>(`[data-bubble="${CSS.escape(elementId)}"]`);
    ref.current?.focus({ preventScroll: true });
    return () => {
      if (bubble?.isConnected && document.activeElement === document.body) bubble.focus();
    };
  }, [elementId]);

  // Opening the threads reads them. A thread already seen stays as the person left it (marked
  // unread by hand, or with a reply that arrived since), so only new ones are read here.
  const unread = open.filter((th) => th.unread).map((th) => th.id);
  const arrived = useRef<Set<string>>(new Set());
  useEffect(() => {
    const fresh = unread.filter((id) => !arrived.current.has(id));
    for (const id of fresh) setThreadRead(id, true);
    arrived.current = new Set([...arrived.current, ...open.map((th) => th.id)]);
  }, [open, unread]);

  const onKeyDown = (e: KeyboardEvent) => {
    // Keys typed here are not board shortcuts.
    e.stopPropagation();
    if (e.key === 'Escape' && !e.defaultPrevented && !(e.target as HTMLElement).closest('dialog'))
      closePopover();
  };

  return (
    <section
      ref={ref}
      tabIndex={-1}
      className="comment-popover"
      data-popover
      aria-label={t('comments.popoverLabel', { card: label })}
      onKeyDown={onKeyDown}
      onKeyUp={(e) => e.stopPropagation()}
    >
      <header className="comment-popover__head">
        <strong>{t('comments.popoverTitle', { count: open.length })}</strong>
        <Button variant="ghost" onClick={() => openComments({ elementId })}>
          {t('comments.openInPanel')}
        </Button>
        <IconButton icon="close" label={t('comments.closePopover')} onClick={closePopover} />
      </header>
      <div className="comment-popover__body">
        {open.map((thread) => (
          <Thread
            key={thread.id}
            thread={thread}
            writable={writable}
            targetLabel={label}
            pinNumber={(pins.get(elementId)?.findIndex((p) => p.id === thread.id) ?? -1) + 1}
            showTarget={false}
            canJump={false}
            onJump={() => {}}
          />
        ))}
      </div>
    </section>
  );
}

/** Reaction chips under a card; the "+" shows while the card is under the pointer. */
function CardReactions({ elementId, active }: { elementId: string; active: boolean }) {
  const boardId = useReviews((s) => s.boardId);
  const reactions = useReviews((s) => s.elementReactions.get(elementId));
  const writable = canComment(useReviews((s) => s.role));
  const toggle = async (emoji: ReactionEmoji, on: boolean) => {
    const path = `/boards/${boardId}/elements/${elementId}/reactions/${encodeURIComponent(emoji)}`;
    await (on ? api.put(path, {}) : api.delete(path));
    refreshReviews('reviews');
  };
  return (
    <div
      className={active ? 'card-reactions is-active' : 'card-reactions'}
      data-reactions={elementId}
      hidden
    >
      <ReactionBar reactions={reactions ?? []} {...(writable ? { onToggle: toggle } : {})} />
    </div>
  );
}
