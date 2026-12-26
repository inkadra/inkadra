import { UNSORTED } from '@inkadra/doc-schema';
import type { GuestBoardSnapshot, GuestElement, GuestSession } from '@inkadra/shared';
import { Button, Input, Select } from '@inkadra/ui';
import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { openFeedback, useFeedbackStatus } from '../feedback/state.ts';
import { useGuestActions } from './actions.ts';
import { PickControls, ReviewChip } from './GuestCardExtras.tsx';
import { GuestComments } from './GuestComments.tsx';
import {
  boardTree,
  canWithdraw,
  cardLabel,
  isPicture,
  shotLabels,
  shownStatus,
  storyboardOrder,
} from './model.ts';

const LISTED = new Set(['note', 'image', 'link', 'file', 'todo', 'color', 'board', 'frame']);

/** The side of the guest page: who you are, the boards of the link, and the selected card. */
export function GuestPanel({
  session,
  snapshot,
  drawn,
  selected,
  onOpenBoard,
  onAskName,
}: {
  session: GuestSession;
  snapshot: GuestBoardSnapshot | null;
  /** The cards on the canvas: the snapshot's without those left out of a review. */
  drawn: readonly GuestElement[];
  selected: GuestElement | null;
  onOpenBoard: (id: string) => void;
  onAskName: () => void;
}) {
  const { t } = useTranslation();
  const actions = useGuestActions();
  const reporting = !!useFeedbackStatus()?.enabled;
  const { rights } = actions;
  const writes = rights.comments || rights.review || rights.pick;
  const tree = boardTree(session.boards, session.boardId);
  const cardsId = useId();
  const elements = snapshot?.elements ?? [];
  // A set plan left out of the review keeps its place here while it has comments or a decision,
  // so nothing already written disappears.
  const discussed = useMemo(() => {
    const shown = new Set(drawn.map((e) => e.id));
    const said = (id: string) => {
      const count = actions.counts.get(id);
      return !!count && count.open + count.resolved > 0;
    };
    return new Set(
      elements
        .filter(
          (e) =>
            e.type === 'plan' &&
            !shown.has(e.id) &&
            (said(e.id) || shownStatus(actions.reviews.get(e.id)?.status) !== 'none'),
        )
        .map((e) => e.id),
    );
  }, [elements, drawn, actions.counts, actions.reviews]);
  const cards = useMemo(
    () =>
      storyboardOrder(
        elements.filter(
          (e) => discussed.has(e.id) || (LISTED.has(e.type) && e.parent !== UNSORTED),
        ),
        elements,
      ),
    [elements, discussed],
  );
  const shots = useMemo(() => shotLabels(elements), [elements]);
  // Frames take the shot label of the canvas; cards without text of their own are told apart
  // by number: "Immagine 1", "Immagine 2".
  const labels = new Map<string, string>();
  const numbers = new Map<string, number>();
  for (const el of cards) {
    const own =
      (el.type === 'frame'
        ? typeof el.label === 'string' && el.label.trim()
          ? el.label.trim()
          : shots.get(el.id)
        : undefined) ?? cardLabel(el);
    if (own) labels.set(el.id, own);
    else {
      const n = (numbers.get(el.type) ?? 0) + 1;
      numbers.set(el.type, n);
      labels.set(el.id, `${t(`board.types.${el.type}`)} ${n}`);
    }
  }
  const label = (el: GuestElement) => labels.get(el.id) ?? t(`board.types.${el.type}`);
  /** How a card reads in the list: a plan that is not on the canvas says why it is here. */
  const listed = (el: GuestElement) => {
    if (!discussed.has(el.id)) return label(el);
    const count = actions.counts.get(el.id);
    const said = count ? count.open + count.resolved : 0;
    const status = shownStatus(actions.reviews.get(el.id)?.status);
    return [
      label(el),
      ...(said ? [t('guest.comments.count', { count: said })] : []),
      ...(status === 'none' ? [] : [t(`guest.review.status.${status}`)]),
    ].join(' · ');
  };
  const picked = (snapshot?.picks ?? []).filter((p) => p.pick === 'picked').length;
  const rejected = (snapshot?.picks ?? []).filter((p) => p.pick === 'rejected').length;

  return (
    // Keys pressed in the panel are its own, not the canvas's shortcuts.
    <aside
      className="guest-panel"
      data-tour="guest-panel"
      aria-label={t('guest.panel')}
      data-scroll
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
    >
      <p className="guest-panel__notice" role="status">
        {actions.notice}
      </p>
      <section className="guest-panel__section guest-you">
        <p className="guest-you__line">
          {session.guest.name
            ? t('guest.you.named', { name: session.guest.name })
            : t('guest.you.anonymous')}
        </p>
        {writes && (
          <Button variant="ghost" onClick={onAskName}>
            {session.guest.name ? t('guest.you.rename') : t('guest.you.setName')}
          </Button>
        )}
      </section>

      {tree.length > 1 && (
        <nav className="guest-panel__section" aria-label={t('guest.boards')}>
          <h2 className="guest-panel__heading">{t('guest.boards')}</h2>
          <ul className="guest-boards">
            {tree.map(({ board, depth }) => (
              <li key={board.id} style={{ paddingInlineStart: depth * 14 }}>
                <button
                  type="button"
                  className="guest-boards__item"
                  aria-current={board.id === actions.boardId ? 'page' : undefined}
                  onClick={() => onOpenBoard(board.id)}
                >
                  {board.title}
                </button>
              </li>
            ))}
          </ul>
        </nav>
      )}

      {cards.length > 0 && (
        <div className="guest-panel__section">
          <label className="guest-panel__label" htmlFor={cardsId}>
            {t('guest.card.choose')}
          </label>
          <Select
            id={cardsId}
            className="ink-input guest-panel__select"
            value={selected?.id ?? ''}
            onChange={(e) => actions.select(e || null)}
          >
            <option value="">{t('guest.card.none')}</option>
            {cards.map((el) => (
              <option key={el.id} value={el.id}>
                {listed(el)}
              </option>
            ))}
          </Select>
        </div>
      )}

      {selected ? (
        <CardSection
          key={selected.id}
          element={selected}
          title={label(selected)}
          // The picker above already shows its name: the heading stays for screen readers only.
          picked={cards.length > 0}
        />
      ) : (
        <>
          <section className="guest-panel__section">
            <p className="ink-muted guest-panel__hint">{t('guest.card.hint')}</p>
            {rights.pick && (
              <p className="guest-panel__hint">{t('guest.pick.summary', { picked, rejected })}</p>
            )}
          </section>
          {rights.comments && snapshot && <GuestComments key="board" elementId={null} />}
        </>
      )}
      {reporting && (
        <section className="guest-panel__section">
          <Button
            className="feedback-guest-entry"
            variant="ghost"
            icon="report"
            onClick={() => openFeedback()}
          >
            {t('feedback.title')}
          </Button>
        </section>
      )}
    </aside>
  );
}

function CardSection({
  element,
  title,
  picked,
}: {
  element: GuestElement;
  title: string;
  picked: boolean;
}) {
  const { t } = useTranslation();
  const actions = useGuestActions();
  const { rights } = actions;
  const assetId = typeof element.assetId === 'string' ? element.assetId : undefined;
  const asset = assetId ? actions.assets.get(assetId) : undefined;
  const picture = isPicture(element);

  return (
    <>
      <section className="guest-panel__section" aria-labelledby={`card-${element.id}`}>
        <h2
          id={`card-${element.id}`}
          className={`guest-panel__card-title${picked ? ' ink-sr-only' : ''}`}
        >
          {title}
        </h2>
        <p className="ink-muted guest-panel__type">{t(`board.types.${element.type}`)}</p>
        <div className="guest-panel__row">
          {(picture || element.type === 'file') && asset && (
            <Button variant="secondary" onClick={() => actions.view(element.id)}>
              {t('guest.viewer.open')}
            </Button>
          )}
          {rights.download && asset?.downloadUrl && (
            <Button href={asset.downloadUrl} download={asset.filename ?? ''}>
              {t('guest.download')}
            </Button>
          )}
        </div>
      </section>
      <ReviewSection elementId={element.id} />
      {rights.pick && picture && (
        <section className="guest-panel__section">
          <h2 className="guest-panel__heading">{t('guest.pick.title')}</h2>
          <PickControls elementId={element.id} />
        </section>
      )}
      {rights.comments && <GuestComments elementId={element.id} />}
    </>
  );
}

function ReviewSection({ elementId }: { elementId: string }) {
  const { t } = useTranslation();
  const actions = useGuestActions();
  const review = actions.reviews.get(elementId);
  const status = shownStatus(review?.status);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const noteId = useId();
  if (!actions.rights.review && status === 'none') return null;

  const send = (value: 'approved' | 'changes_requested' | 'none') =>
    actions.withName(async () => {
      setBusy(true);
      try {
        const done = await actions.review(elementId, {
          status: value,
          ...(value !== 'none' && note.trim() ? { note: note.trim() } : {}),
        });
        if (done) {
          setNote('');
          actions.notify(t(`guest.review.done.${value}`));
        }
      } catch (err) {
        actions.notify(actions.fail(err));
      } finally {
        setBusy(false);
      }
    });

  return (
    <section className="guest-panel__section">
      <h2 className="guest-panel__heading">{t('guest.review.title')}</h2>
      {status === 'none' ? (
        <p className="ink-muted guest-panel__hint">{t('guest.review.status.none')}</p>
      ) : (
        <p className="guest-panel__review">
          <ReviewChip review={review} />
          {review && (
            <span className="ink-muted">
              {review.changedBy.isYou
                ? t('guest.review.byYou')
                : review.changedBy.name
                  ? t('guest.review.by', { name: review.changedBy.name })
                  : ''}
            </span>
          )}
        </p>
      )}
      {review?.note && <p className="guest-panel__note">{review.note}</p>}
      {actions.rights.review && (
        <>
          <label className="guest-sr" htmlFor={noteId}>
            {t('guest.review.note')}
          </label>
          <Input
            id={noteId}
            placeholder={t('guest.review.note')}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="guest-panel__row">
            <Button
              aria-pressed={status === 'approved'}
              disabled={busy}
              onClick={() => send('approved')}
            >
              {t('guest.review.approve')}
            </Button>
            <Button
              aria-pressed={status === 'changes_requested'}
              disabled={busy}
              onClick={() => send('changes_requested')}
            >
              {t('guest.review.requestChanges')}
            </Button>
            {canWithdraw(review) && (
              <Button variant="ghost" disabled={busy} onClick={() => send('none')}>
                {t('guest.review.withdraw')}
              </Button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
