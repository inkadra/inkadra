// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '@inkadra/doc-schema';
import type { Board, BoardCount, BoardPreview } from '@inkadra/shared';
import { Avatar, Icon, kindStyle, ProjectGlyph, Tabs, useTabPanelFade } from '@inkadra/ui';
import type { TFunction } from 'i18next';
import { type CSSProperties, type ReactNode, useContext, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePresetText } from '../lib/classifications.ts';
import { formatClock } from '../lib/datetime.ts';
import { pickVariant, useAsset } from './assets.ts';
import { type PreviewEntry, useBoardPreview, useEmptyPreviewRetry } from './board-previews.ts';
import { loadCardView, saveCardView } from './canvas-prefs.ts';
import { ScaleContext, useBoard } from './context.ts';
import { SourceDot, storyboardDots, UNAVAILABLE_DOT } from './film/schedule-sources.tsx';
import { type BoardView, boardViews, kindIcon, viewIcon, viewLabelKey } from './views.ts';

/**
 * Size of a new board card, which previews the board (decision 0121). Cards made before keep
 * no height and stay compact: they never grow over their neighbours by themselves.
 */
export const BOARD_CARD_SIZE = { w: 320, h: 260 } as const;
/** Shorter cards show the board's name only, as before decision 0121. */
const PREVIEW_MIN_H = 150;

/** Whether a board card is tall enough to preview its board rather than name it. */
export function showsPreview(el: Pick<Element, 'h'>): boolean {
  return (el.h ?? 0) >= PREVIEW_MIN_H;
}

/** The view a card shows: the one this person chose on this device while the board has it. */
export function cardView(views: readonly BoardView[], chosen: string | null): BoardView | null {
  return views.find((v) => v === chosen) ?? views[0] ?? null;
}

/** First frames shown as pictures, and rows of the shot list. */
const THUMBS = 3;
const ROWS = 5;

/**
 * The card of a sub-board that previews it: the board's name in a pill of its kind, a short
 * count, small tabs when it has more than one view, and the chosen view drawn from the server's
 * bounded projection, never the board's document.
 */
export function BoardCardPreview({
  element,
  board,
  counts,
  title,
}: {
  element: Element;
  board: Board;
  counts: BoardCount | undefined;
  /** The name, or the field that renames it. */
  title: ReactNode;
}) {
  const { t } = useTranslation();
  const { userId } = useBoard();
  const views = boardViews(board, counts);
  const [chosen, setChosen] = useState(() => loadCardView(userId, element.id));
  const view = cardView(views, chosen) ?? 'canvas';
  const tabsId = useId();
  const body = useRef<HTMLDivElement>(null);
  useTabPanelFade(body, view);
  // What the canvas already knows of the board: when it changes the preview is asked again.
  const version = `${board.editedAt ?? board.updatedAt}|${counts?.elementCount ?? ''}|${counts?.framesToShoot ?? ''}`;
  const entry = useBoardPreview(board.id, version);
  const icon = board.icon;
  const pill: CSSProperties =
    icon && !icon.emoji && icon.color !== 'neutral'
      ? ({
          '--kind-bg': `var(--ink-tag-${icon.color}-bg)`,
          '--kind-fg': `var(--ink-tag-${icon.color})`,
        } as CSSProperties)
      : kindStyle(board.kind);
  const choose = (v: BoardView) => {
    setChosen(v);
    saveCardView(userId, element.id, v);
  };
  const preview = entry && 'preview' in entry ? entry.preview : undefined;
  const awaited = useEmptyPreviewRetry(
    board.id,
    version,
    (view === 'storyboard' || view === 'shotlist') &&
      !!preview &&
      !preview.frames?.length &&
      frameTotal(counts, preview) > 0,
  );
  return (
    <div className="board-card">
      <div className="board-card__head">
        <span className="board-card__pill" style={pill}>
          {icon ? <ProjectGlyph {...icon} /> : <Icon name={kindIcon(board.kind)} size={14} />}
          {title}
        </span>
        <span className="board-card__meta">{metaOf(t, view, counts, preview)}</span>
      </div>
      {views.length > 1 && (
        <Tabs
          id={tabsId}
          variant="segmented"
          size="sm"
          className="board-card__tabs"
          label={t('board.board.views', { name: board.title })}
          value={view}
          onChange={choose}
          items={views.map((v) => ({
            id: v,
            label: t(viewLabelKey(v, board.kind)),
            icon: <Icon name={viewIcon(v)} contentKind={v} size={12} />,
            // Double clicking a tab looks at it; it does not open the board.
            props: { onDoubleClick: (e) => e.stopPropagation() },
          }))}
        />
      )}
      <div
        ref={body}
        className="board-card__body"
        {...(views.length > 1
          ? { role: 'tabpanel', id: `${tabsId}-panel`, 'aria-labelledby': `${tabsId}-${view}` }
          : {})}
      >
        <ViewPreview view={view} entry={entry} counts={counts} awaited={awaited} />
      </div>
    </div>
  );
}

/** The count on the right of the name, for the chosen view. */
/** The frames the client has not decided on yet. */
export function pendingReview(review: { total: number; approved: number; changes: number }) {
  return Math.max(0, review.total - review.approved - review.changes);
}

function metaOf(
  t: TFunction,
  view: BoardView,
  counts: BoardCount | undefined,
  preview: BoardPreview | undefined,
): string {
  switch (view) {
    case 'storyboard':
    case 'shotlist':
      return t('board.board.frames', { count: frameTotal(counts, preview) });
    case 'schedule':
      return preview?.dayCount === undefined
        ? ''
        : t('board.board.days', { count: preview.dayCount });
    case 'troupe':
      return preview?.crewCount === undefined
        ? ''
        : t('board.board.people', { count: preview.crewCount });
    case 'review':
      // What still waits for the client: the bar below says how many are approved.
      return preview?.review
        ? t('board.board.toReview', { count: pendingReview(preview.review) })
        : '';
    case 'moodboard':
      return counts?.referenceCount === undefined
        ? ''
        : t('board.board.references', { count: counts.referenceCount });
    default:
      return counts
        ? t('board.count.cards', { count: counts.cardCount ?? counts.elementCount })
        : '';
  }
}

function frameTotal(counts: BoardCount | undefined, preview: BoardPreview | undefined): number {
  return counts?.frameCount ?? preview?.review?.total ?? preview?.frames?.length ?? 0;
}

function ViewPreview({
  view,
  entry,
  counts,
  awaited,
}: {
  view: BoardView;
  entry: PreviewEntry | undefined;
  counts: BoardCount | undefined;
  /** The count has frames the preview does not show yet. */
  awaited: boolean;
}) {
  const { t } = useTranslation();
  const preview = entry && 'preview' in entry ? entry.preview : undefined;
  if (!preview || awaited) {
    if (!preview && (entry?.status === 'denied' || entry?.status === 'error'))
      return <p className="board-card__note">{t('board.board.unavailable')}</p>;
    return (
      <p className="board-card__note" aria-busy="true">
        {t('board.board.loading')}
      </p>
    );
  }
  switch (view) {
    case 'storyboard':
      return <StoryboardPreview preview={preview} total={frameTotal(counts, preview)} />;
    case 'shotlist':
      return <ShotListPreview preview={preview} />;
    case 'review':
      return <ReviewPreview preview={preview} />;
    case 'moodboard':
      return <MoodboardPreview preview={preview} />;
    case 'schedule':
      // A Production board's card shows its next day; a storyboard's interim view, a count.
      if (preview.nextDay)
        return <DayPreview day={preview.nextDay} more={(preview.dayCount ?? 1) - 1} />;
      return (
        <Empty>
          {preview.dayCount
            ? t('board.board.days', { count: preview.dayCount })
            : t('board.board.empty.schedule')}
        </Empty>
      );
    case 'troupe':
      if (preview.crew?.length)
        return <TroupePreview crew={preview.crew} total={preview.crewCount ?? 0} />;
      return (
        <Empty>
          {preview.crewCount === undefined
            ? t('board.board.empty.troupeHidden')
            : preview.crewCount
              ? t('board.board.people', { count: preview.crewCount })
              : t('board.board.empty.troupe')}
        </Empty>
      );
    default:
      return <CanvasPreview preview={preview} />;
  }
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="board-card__empty">{children}</p>;
}

/** A picture of the board, sized for the card at the current zoom. */
function Picture({ id, width }: { id: string; width: number }) {
  const scale = useContext(ScaleContext);
  const asset = useAsset(id);
  const src =
    asset && asset !== 'missing'
      ? pickVariant(asset, width * scale * (window.devicePixelRatio || 1))
      : '';
  return src ? (
    <img src={src} alt="" loading="lazy" decoding="async" draggable={false} />
  ) : (
    <span className="board-card__blank" />
  );
}

function CanvasPreview({ preview }: { preview: BoardPreview }) {
  const { t } = useTranslation();
  if (preview.elementCount === 0) return <Empty>{t('board.board.empty.canvas')}</Empty>;
  const pictures = preview.assetIds.slice(0, 2);
  return (
    <div className="board-card__canvas">
      {pictures.length > 0 && (
        <div className="board-card__pictures">
          {pictures.map((id) => (
            <Picture key={id} id={id} width={150} />
          ))}
        </div>
      )}
      {preview.excerpts.map((text) => (
        <p key={text} className="board-card__excerpt">
          {text}
        </p>
      ))}
    </div>
  );
}

function MoodboardPreview({ preview }: { preview: BoardPreview }) {
  const { t } = useTranslation();
  const colors = preview.colors ?? [];
  if (preview.assetIds.length === 0 && colors.length === 0)
    return <Empty>{t('board.board.empty.moodboard')}</Empty>;
  const [first, ...rest] = preview.assetIds;
  return (
    <div className="board-card__mood">
      {first && (
        <div className={rest.length ? 'board-card__mosaic' : 'board-card__mosaic is-single'}>
          <Picture id={first} width={200} />
          {rest.slice(0, 2).map((id) => (
            <Picture key={id} id={id} width={100} />
          ))}
        </div>
      )}
      {colors.length > 0 && (
        <div className="board-card__palette">
          {colors.slice(0, 4).map((hex) => (
            <span key={hex} className="board-card__swatch">
              <i style={{ background: hex }} />
              {hex}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function StoryboardPreview({ preview, total }: { preview: BoardPreview; total: number }) {
  const { t } = useTranslation();
  const presetText = usePresetText();
  const frames = (preview.frames ?? []).slice(0, THUMBS);
  if (frames.length === 0) return <Empty>{t('board.board.empty.storyboard')}</Empty>;
  return (
    <>
      <div className="board-card__frames">
        {frames.map((f) => (
          <div key={f.label} className="board-card__frame">
            <span className="board-card__shot" style={{ aspectRatio: String(f.ratio) }}>
              {f.assetId && <Picture id={f.assetId} width={100} />}
              {f.drawing.length > 0 && (
                <svg viewBox="0 0 4096 4096" preserveAspectRatio="none" aria-hidden="true">
                  {f.drawing.map((p) => (
                    <path
                      key={p.path}
                      d={p.path}
                      fill="none"
                      stroke={p.color}
                      strokeWidth={p.width}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  ))}
                </svg>
              )}
              {!f.assetId && f.drawing.length === 0 && <Icon name="frame" size={14} />}
            </span>
            <span className="board-card__label">
              <b>{f.label}</b> {f.shot ? presetText('shotSizes', f.shot) : ''}
            </span>
            {f.lens && <span className="board-card__lens">{f.lens}</span>}
          </div>
        ))}
      </div>
      {total > frames.length && (
        <p className="board-card__more">
          {t('board.board.more', { count: total - frames.length })}
        </p>
      )}
    </>
  );
}

function ShotListPreview({ preview }: { preview: BoardPreview }) {
  const { t } = useTranslation();
  const presetText = usePresetText();
  const frames = (preview.frames ?? []).slice(0, ROWS);
  if (frames.length === 0) return <Empty>{t('board.board.empty.shotlist')}</Empty>;
  return (
    <table className="board-card__table">
      <thead>
        <tr>
          <th>#</th>
          <th>{t('board.board.shotSize')}</th>
          <th>{t('board.board.lens')}</th>
        </tr>
      </thead>
      <tbody>
        {frames.map((f) => (
          <tr key={f.label}>
            <td className="board-card__id">{f.label}</td>
            <td>{f.shot ? presetText('shotSizes', f.shot) : ''}</td>
            <td className="board-card__lens">{f.lens ?? ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ReviewPreview({ preview }: { preview: BoardPreview }) {
  const { t } = useTranslation();
  const review = preview.review;
  if (!review || review.total === 0) return <Empty>{t('board.board.empty.review')}</Empty>;
  return (
    <div className="board-card__review">
      <span
        className="board-card__progress"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={review.total}
        aria-valuenow={review.approved}
        aria-label={t('board.board.approved', { count: review.approved, total: review.total })}
      >
        <i style={{ width: `${(review.approved / review.total) * 100}%` }} />
      </span>
      <span className="board-card__review-line">
        <span>{t('board.board.approved', { count: review.approved, total: review.total })}</span>
        {review.changes > 0 && (
          <span className="board-card__changes">
            {t('board.board.changes', { count: review.changes })}
          </span>
        )}
      </span>
    </div>
  );
}

/** First people of the troupe shown on a Production board's card (decision 0123). */
const PEOPLE = 4;

/**
 * The next shooting day of a Production board (decision 0123): its first blocks with the
 * storyboard's dot and stored label, never read from the storyboards' documents.
 */
function DayPreview({ day, more }: { day: NonNullable<BoardPreview['nextDay']>; more: number }) {
  const { t, i18n } = useTranslation();
  const { boards } = useBoard();
  const dots = storyboardDots(boards ?? []);
  const time = Date.parse(`${day.date}T00:00:00Z`);
  const date = Number.isNaN(time)
    ? day.date
    : new Intl.DateTimeFormat(i18n.language, {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
      }).format(time);
  return (
    <>
      <div className="board-card__day">
        <b>{[t('schedule.dayNumber', { n: day.number }), date].join(' · ')}</b>
        <span>
          {[day.location, t('schedule.callAt', { time: formatClock(day.callTime) })]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>
      {day.blocks.length > 0 && (
        <ul className="board-card__blocks">
          {day.blocks.map((block, i) => {
            const source = block.boardId ? boards?.find((b) => b.id === block.boardId) : undefined;
            const label =
              block.label &&
              (block.type === 'scene'
                ? t('schedule.sceneShort', { number: block.label })
                : block.label);
            return (
              // Blocks carry no id in the preview: their order is their key.
              // biome-ignore lint/suspicious/noArrayIndexKey: the bounded list is never reordered
              <li key={i} className="board-card__block">
                <span className="board-card__time">{formatClock(block.start)}</span>
                {block.boardId && (
                  <SourceDot
                    color={(source && dots.get(source.id)) || UNAVAILABLE_DOT}
                    name={source?.title ?? t('schedule.unavailable')}
                  />
                )}
                <span className="board-card__what">
                  {label && <b>{label}</b>}
                  {label && block.title ? ' · ' : ''}
                  {block.title || (label ? '' : t(`schedule.types.${block.type}`))}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {more > 0 && <p className="board-card__more">{t('board.board.moreDays', { count: more })}</p>}
    </>
  );
}

/** The first people of the troupe with their role, shown to the project's members only. */
function TroupePreview({
  crew,
  total,
}: {
  crew: NonNullable<BoardPreview['crew']>;
  total: number;
}) {
  const { t } = useTranslation();
  const people = crew.slice(0, PEOPLE);
  return (
    <>
      <ul className="board-card__crew">
        {people.map((p, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two people may share a name
          <li key={i} className="board-card__person">
            <Avatar decorative name={p.name} size={20} />
            <b>{p.name}</b>
            <span className="board-card__role">{p.role}</span>
          </li>
        ))}
      </ul>
      {total > people.length && (
        <p className="board-card__more">
          {t('board.board.morePeople', { count: total - people.length })}
        </p>
      )}
    </>
  );
}
