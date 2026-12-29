import {
  addTodoItem,
  growsWithText,
  isContainer,
  removeTodoItem,
  updateElement,
  updateTodoItem,
} from '@inkadra/canvas-core';
import { CARD_COLORS, type ContentCounts, contentCounts, type Element } from '@inkadra/doc-schema';
import type { Person } from '@inkadra/shared';
import { Checkbox, fadeOutCopy, Icon, ProjectGlyph, tokens } from '@inkadra/ui';
import type { Editor } from '@tiptap/react';
import type { TFunction } from 'i18next';
import {
  type CSSProperties,
  type KeyboardEvent,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useTranslation } from 'react-i18next';
import * as Y from 'yjs';
import { pickVariant, useAsset } from './assets.ts';
import { BoardCardPreview, showsPreview } from './BoardCardPreview.tsx';
import { canRenameBoard, renameBoard } from './boards.ts';
import { CardCaption } from './CardCaption.tsx';
import { CardReview } from './CardReview.tsx';
import { CroppedImage } from './CroppedImage.tsx';
import { copyHex, hexToRgb } from './colors.ts';
import {
  BoardCountsContext,
  CardExtrasContext,
  GuestModeContext,
  PlayingContext,
  ScaleContext,
  useBoard,
} from './context.ts';
import { isContextualFocus } from './editing-focus.ts';
import { FileCard, RawImageFooter } from './FileCard.tsx';
import { useBoardAspect } from './film/aspect.ts';
import { characterSubtitle, useCharacterAppearance } from './film/cast-appearances.ts';
import { FramePicture } from './film/FramePicture.tsx';
import { FrameUploadState } from './film/frame-upload.tsx';
import { NeededKind, sceneLabel } from './film/NeededItems.tsx';
import { StoryPicture } from './film/StoryCardPanel.tsx';
import { useSlugline } from './film/storyboard-data.ts';
import { GuestVisibility } from './guest-visibility.tsx';
import { ImageCropStage } from './ImageCropEditor.tsx';
import { croppedRotatedSize, fittedImageHeight, rotatedBounds } from './image-crop.ts';
import { appendImageStroke } from './image-drawing.ts';
import { playInline, stopInline, useInlinePlaying, useInlineStops } from './inline-player.ts';
import { webUrl } from './links.ts';
import { MapCard } from './MapCard.tsx';
import { useMeasure } from './measure.ts';
import { movingVariantUrl } from './moving.tsx';
import { NoteMentionPicker } from './NotePhoneTools.tsx';
import { NoteBody, NoteEditor } from './note.tsx';
import { noteColor, SECTION_SURFACES } from './note-format.ts';
import { PlanCard } from './plan/PlanCard.tsx';
import { loadProjectMembers } from './project-members.ts';
import { commandFor } from './shortcuts.ts';
import { hasMeasuredHeight, LOCAL } from './store.ts';
import { TableCard } from './TableCard.tsx';
import { TodoAssignment } from './TodoAssignment.tsx';
import { TagList } from './tags.tsx';
import { localPreview, useUploadProgress } from './uploads.ts';
import { kindIcon } from './views.ts';
import { isInstagramUrl, videoEmbedUrl } from './youtube.ts';

type Of<T extends Element['type']> = Extract<Element, { type: T }>;

export const NOTE_COLORS = CARD_COLORS;

/** "3 cards · 1 file": what a column or a board holds, under its title. */
export function contentSummary(
  t: TFunction,
  c: Pick<ContentCounts, 'cardCount' | 'fileCount' | 'boardCount'>,
): string {
  return [
    (c.cardCount > 0 || (c.fileCount === 0 && c.boardCount === 0)) &&
      t('board.count.cards', { count: c.cardCount }),
    c.fileCount > 0 && t('board.count.files', { count: c.fileCount }),
    c.boardCount > 0 && t('board.count.boards', { count: c.boardCount }),
  ]
    .filter(Boolean)
    .join(' · ');
}

interface CardProps {
  element: Element;
  selected: boolean;
  /** Being dragged: the canvas moves its node (Canvas.tsx), without drawing the card again. */
  moving?: boolean;
  /** Drawn inside a column or the "Non ordinati" drawer instead of on the canvas. */
  nested?: boolean;
  /** The source of a drag that shows a ghost elsewhere. */
  dimmed?: boolean;
  /** Geometry override while resizing. */
  resize?: { x: number; y: number; w: number; h: number } | undefined;
  /** Children of a column. */
  childrenOf?: readonly Element[] | undefined;
  selection?: ReadonlySet<string>;
  draggingIds?: ReadonlySet<string>;
  /** The card being edited, or cropped, when it is this one or one inside it. */
  editing?: string | undefined;
  cropping?: string | undefined;
  /**
   * Current zoom, for the outlines and handles that keep a constant screen size. Only cards
   * that draw them get it: a zoom change then restyles a handful of cards, not the board.
   */
  zoom?: number | undefined;
  /** The card Tab reaches on the canvas (roving focus, #825); the others take focus by arrow. */
  tabStop?: boolean;
}

/** What a screen reader calls a card: its kind, then its title or name when it has one. */
export function cardLabel(element: Element, t: (key: string) => string): string {
  const kind = t(`board.types.${element.type}`);
  const fields = element as unknown as Record<string, unknown>;
  const title = ['title', 'name', 'label', 'text']
    .map((key) => fields[key])
    .find((value): value is string => typeof value === 'string' && value.trim() !== '');
  return title ? `${kind}: ${title.trim().slice(0, 80)}` : kind;
}

export const Card = memo(function Card({
  element,
  selected,
  moving,
  nested,
  dimmed,
  resize,
  childrenOf,
  selection,
  draggingIds,
  editing,
  cropping,
  zoom,
  tabStop,
}: CardProps) {
  const { store } = useBoard();
  const extras = useContext(CardExtrasContext);
  const { t } = useTranslation();
  const measure = useMeasure(store, element.id, !nested && hasMeasuredHeight(element));
  // A card just added (here, by undo or by someone else) pops in; a deleted one fades out.
  const [entering] = useState(() => store.takeAdded(element.id));
  const node = useRef<HTMLDivElement | null>(null);
  const ref = useCallback(
    (el: HTMLDivElement | null) => {
      node.current = el;
      measure(el);
    },
    [measure],
  );
  useLayoutEffect(
    () => () => {
      if (!nested && !store.getSnapshot().byId.has(element.id)) fadeOutCopy(node.current);
    },
    [store, element.id, nested],
  );
  const isEditing = editing === element.id;
  const isCropping = cropping === element.id;
  const w = resize?.w ?? element.w;
  const h = resize?.h ?? element.h;
  const style: CSSProperties = nested
    ? {}
    : {
        left: resize?.x ?? element.x,
        top: resize?.y ?? element.y,
        width: w,
        height:
          element.type === 'character' ||
          element.type === 'link' ||
          isContainer(element) ||
          isCropping ||
          growsWithText(element)
            ? undefined
            : h,
        minHeight: growsWithText(element) ? h : undefined,
      };
  if (zoom !== undefined) (style as Record<string, unknown>)['--zoom'] = zoom;
  const className = [
    'card',
    `card--${element.type}`,
    nested ? 'card--nested' : 'card--free',
    selected && 'is-selected',
    isEditing && 'is-editing',
    isCropping && 'is-cropping',
    moving && 'is-moving',
    dimmed && 'is-dimmed',
    element.locked && 'is-locked',
    element.type === 'note' && element.color && `card--tint-${element.color}`,
    element.type === 'column' && element.color && `card--accent-${element.color}`,
    entering && 'ink-motion-card',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={ref}
      className={className}
      style={style}
      data-el={element.id}
      data-type={element.type}
      data-nested={nested ? '' : undefined}
      data-tour="card"
      {...(nested
        ? {}
        : {
            role: 'group',
            'aria-label': cardLabel(element, (key) => t(key)),
            tabIndex: tabStop ? 0 : -1,
          })}
    >
      <CardBody
        element={element}
        editing={editing}
        cropping={cropping}
        selected={selected}
        width={w}
        childrenOf={childrenOf}
        selection={selection}
        draggingIds={draggingIds}
      />
      {!isContainer(element) && element.tags && element.tags.length > 0 && (
        <div className="card__tags">
          <TagList tags={element.tags} />
        </div>
      )}
      {!isContainer(element) && <GuestVisibility store={store} element={element} />}
      {extras?.(element)}
      {element.locked && (
        <span
          className="card__lock"
          role="img"
          aria-label={t('board.locked')}
          data-ink-tooltip={t('board.locked')}
        >
          <Icon name="lock" size={12} />
        </span>
      )}
      <CardReview elementId={element.id} shifted={!!element.locked} />
    </div>
  );
});

function CardBody({
  element,
  editing: editingId,
  cropping,
  selected,
  width,
  childrenOf,
  selection,
  draggingIds,
}: {
  element: Element;
  editing: string | undefined;
  cropping: string | undefined;
  selected: boolean;
  width: number;
  childrenOf?: readonly Element[] | undefined;
  selection?: ReadonlySet<string> | undefined;
  draggingIds?: ReadonlySet<string> | undefined;
}) {
  const editing = editingId === element.id;
  switch (element.type) {
    case 'note':
      return <NoteCard element={element} editing={editing} />;
    case 'image':
      return (
        <ImageCard
          element={element}
          width={width}
          selected={selected}
          editing={editing}
          isCropping={cropping === element.id}
        />
      );
    case 'link':
      return <LinkCard element={element} width={width} />;
    case 'file':
      return <FileCard element={element} width={width} editing={editing} />;
    case 'todo':
      return <TodoCard element={element} editing={editing} selected={selected} />;
    case 'color':
      return <ColorCard element={element} editing={editing} />;
    case 'board':
      return <BoardCard element={element} editing={editing} />;
    case 'column':
    case 'scene':
      return (
        <ColumnCard
          element={element}
          editing={editing}
          items={childrenOf ?? []}
          selection={selection}
          draggingIds={draggingIds}
          editingId={editingId}
          croppingId={cropping}
        />
      );
    case 'frame':
      return <FrameCard element={element} width={width} />;
    case 'arrow':
      // Drawn by the arrow layer, not as a card.
      return null;
    case 'character':
      return <CharacterCard element={element} />;
    case 'location':
      return <LocationCard element={element} />;
    case 'section':
      return <SectionCard element={element} editing={editing} />;
    case 'table':
      return <TableCard element={element} editing={editing} />;
    case 'map':
      return <MapCard element={element} width={width} />;
    case 'plan':
      return <PlanCard element={element} />;
  }
}

/** A section heading: large quiet text over a thin rule, without card chrome (#318). */
function SectionCard({ element, editing }: { element: Of<'section'>; editing: boolean }) {
  const { store, setEditing } = useBoard();
  const { t } = useTranslation();
  const surface = element.background && SECTION_SURFACES[element.background];
  const style = {
    margin: element.size || element.bold !== undefined ? 0 : undefined,
    whiteSpace: element.size || element.bold !== undefined ? 'nowrap' : undefined,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    fontSize: element.size ? { S: 20, M: 26, L: 34 }[element.size] : 20,
    fontWeight: element.bold === undefined ? 600 : element.bold ? 700 : 400,
    fontStyle: element.italic ? 'italic' : 'normal',
    textAlign: element.align ?? 'left',
    color: noteColor(element.color),
  } as const;
  return (
    <div
      className={[
        'section-heading',
        element.background && 'has-background',
        surface && `has-surface ${surface}`,
      ]
        .filter(Boolean)
        .join(' ')}
      style={{
        color: noteColor(element.color),
        backgroundColor: surface ? undefined : noteColor(element.background, true),
      }}
    >
      {editing ? (
        <input
          className="card__inline-input section__title"
          style={style}
          defaultValue={element.title}
          placeholder={t('board.section.placeholder')}
          // biome-ignore lint/a11y/noAutofocus: the field opens because the user asked to rename
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => {
            updateElement(store.doc, element.id, { title: e.target.value.trim() }, LOCAL);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === 'Escape') {
              e.preventDefault();
              setEditing(null);
            }
          }}
          maxLength={200}
          aria-label={t('board.section.title')}
        />
      ) : (
        <h2 style={style} className={`section__title${element.title ? '' : ' is-empty'}`}>
          {element.title || t('board.section.placeholder')}
        </h2>
      )}
    </div>
  );
}

/**
 * Compact face of a character: portrait, name, role and age; above 260 px also the actor and
 * where it appears (container query in film.css). The rest is in its side sheet.
 */
function CharacterCard({ element }: { element: Of<'character'> }) {
  const { t } = useTranslation();
  const { store, projectId, boardId } = useBoard();
  const guest = useContext(GuestModeContext);
  const { frames, scenes } = useCharacterAppearance(store, element.name, projectId, boardId, guest);
  const sceneCount = new Set([...(element.scenes ?? []), ...scenes]).size;
  const subtitle = characterSubtitle(element, t);
  return (
    <div className="card__pad story-card story-card--character">
      <StoryPicture assetId={element.assetId} label={element.name} pixels={176} kind="character" />
      <div className="story-card__text">
        <span className={`card__title${element.name ? '' : ' is-empty'}`}>
          {element.name || t('story.character.namePlaceholder')}
        </span>
        {subtitle && <span className="card__desc">{subtitle}</span>}
        {element.actor && (
          <span className="story-card__meta story-card__more">
            {t('story.character.actorLine', { name: element.actor })}
          </span>
        )}
        {(frames > 0 || sceneCount > 0) && (
          <span className="story-card__chips story-card__more">
            {frames > 0 && (
              <span className="film-chip story-chip">
                {t('story.character.frameCount', { count: frames })}
              </span>
            )}
            {sceneCount > 0 && (
              <span className="film-chip story-chip">
                {t('story.sceneCount', { count: sceneCount })}
              </span>
            )}
          </span>
        )}
      </div>
    </div>
  );
}

/** Compact face of a location: photo, name, INT/EXT and the light to shoot in. */
function LocationCard({ element }: { element: Of<'location'> }) {
  const { t } = useTranslation();
  const scenes = element.scenes?.length ?? 0;
  return (
    <>
      {element.assetId && (
        <StoryPicture assetId={element.assetId} label={element.name} pixels={520} kind="location" />
      )}
      <div className="card__pad story-card story-card--location">
        <div className="story-card__head">
          {!element.assetId && <Icon name="pin" size={14} />}
          <span className={`card__title${element.name ? '' : ' is-empty'}`}>
            {element.name || t('story.location.namePlaceholder')}
          </span>
          {element.setting && (
            <span className="film-chip story-chip">
              {t(`film.scene.settings.${element.setting}`)}
            </span>
          )}
        </div>
        {element.light && <span className="card__desc story-card__light">{element.light}</span>}
        {scenes > 0 && (
          <span className="story-card__meta">{t('story.sceneCount', { count: scenes })}</span>
        )}
      </div>
    </>
  );
}

function FrameCard({ element, width }: { element: Of<'frame'>; width: number }) {
  const { store, frameLabels } = useBoard();
  const scale = useContext(ScaleContext);
  const guest = useContext(GuestModeContext);
  const { t } = useTranslation();
  const boardAspect = useBoardAspect(store.doc);
  const label = frameLabels.get(element.id) ?? element.label ?? '';
  return (
    <>
      <div className="card__frame">
        <FramePicture
          assetId={element.assetId}
          aspect={element.aspect}
          boardAspect={boardAspect}
          strokes={element.strokes}
          shapes={element.shapes}
          referenceOpacity={element.referenceOpacity}
          pixels={width * scale * (window.devicePixelRatio || 1)}
        />
        <FrameUploadState frameId={element.id} />
      </div>
      <div className="card__pad card__frame-meta">
        <span className="card__title">{label}</span>
        {!guest && (
          <span className={`film-chip film-status--${element.status ?? 'draft'}`}>
            {t(`film.status.${element.status ?? 'draft'}`)}
          </span>
        )}
      </div>
      {element.action && <div className="card__caption">{element.action}</div>}
    </>
  );
}

function NoteCard({ element, editing }: { element: Of<'note'>; editing: boolean }) {
  const { store } = useBoard();
  const { t } = useTranslation();
  const body = store.map(element.id)?.get('body');
  if (!(body instanceof Y.XmlFragment)) return null;
  if (editing) return <NoteCardEditor body={body} />;
  return (
    <div className="card__pad">
      <NoteBody
        fragment={body}
        empty={<span className="ink-muted">{t('board.note.empty')}</span>}
      />
    </div>
  );
}

/** The note being written on the board, with the same `@` list as the phone's. */
function NoteCardEditor({ body }: { body: Y.XmlFragment }) {
  const { setEditing, setNoteEditor } = useBoard();
  const [editor, setEditor] = useState<Editor | null>(null);
  const ready = useCallback(
    (next: Editor) => {
      setEditor(next);
      setNoteEditor(next);
    },
    [setNoteEditor],
  );
  return (
    <div className="card__pad" data-no-drag>
      <NoteEditor
        fragment={body}
        onReady={ready}
        onExit={() => {
          setNoteEditor(null);
          setEditing(null);
        }}
      />
      {editor && <NoteMentionPicker editor={editor} />}
    </div>
  );
}

function ImageCard({
  element,
  width,
  selected,
  editing,
  isCropping,
}: {
  element: Of<'image'>;
  width: number;
  selected: boolean;
  editing: boolean;
  isCropping: boolean;
}) {
  const scale = useContext(ScaleContext);
  const playing = useContext(PlayingContext);
  const { t } = useTranslation();
  const asset = useAsset(element.assetId);
  const progress = useUploadProgress(element.assetId);
  const board = useBoard();
  const [drawing, setDrawing] = useState(false);
  useEffect(() => {
    if (!editing) {
      setDrawing(false);
      return;
    }
    const toggle = (event: Event) => {
      if ((event as CustomEvent).detail === element.id) setDrawing((value) => !value);
    };
    window.addEventListener('inkadra:image-draw', toggle);
    return () => window.removeEventListener('inkadra:image-draw', toggle);
  }, [editing, element.id]);
  const ready = asset && asset !== 'missing' ? asset : null;
  // A huge board opens far out, at the smallest scale: drawing thousands of icons and labels a few
  // pixels high, only until the first lookup answers, took a third of the main thread's time.
  // Cards in columns and in Unsorted (which the zoom does not shrink) and uploads keep them.
  const bare = !asset && progress === null && scale <= 0.25 && element.parent === null;
  const [hover, setHover] = useState(false);
  const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  const src =
    (ready ? pickVariant(ready, width * scale * dpr) : '') || localPreview(element.assetId) || '';
  // A large board plays only the GIFs the canvas picked, plus the hovered or selected one.
  const moving =
    ready && (!playing || playing.has(element.id) || selected || hover)
      ? movingVariantUrl(ready, width * scale * dpr)
      : null;
  const baseW = ready?.width && ready.width > 0 ? ready.width : 4;
  const baseH = ready?.height && ready.height > 0 ? ready.height : 3;
  const dims = isCropping
    ? rotatedBounds(baseW, baseH, element.rotation)
    : croppedRotatedSize(baseW, baseH, element.crop, element.rotation);
  const ratio = `${dims.width} / ${dims.height}`;
  const media = useRef<HTMLDivElement>(null);
  const known = !!ready?.width && !!ready.height;
  useEffect(() => {
    const el = media.current;
    if (!el || !known || isCropping || board.readOnly) return;
    if (!element.h || element.parent !== null) return;
    const card = el.parentElement;
    const fixed = card ? Math.max(0, card.offsetHeight - el.offsetHeight) : 0;
    const h = fittedImageHeight(element.w, element.h, fixed, dims);
    // Not an undo step: nobody asked for it, and undoing it would only bring the bands back.
    if (h !== null) updateElement(board.store.doc, element.id, { h });
  }, [known, isCropping, board.readOnly, board.store, element, dims]);
  return (
    <>
      <div
        ref={media}
        className="card__media"
        style={{
          aspectRatio: element.h && !isCropping && element.parent === null ? undefined : ratio,
        }}
        onPointerEnter={() => setHover(true)}
        onPointerLeave={() => setHover(false)}
      >
        {src ? (
          isCropping ? (
            <ImageCropStage
              element={element}
              src={src}
              alt={element.caption ?? ready?.filename ?? ''}
              baseWidth={baseW}
              baseHeight={baseH}
            />
          ) : (
            <CroppedImage
              strokes={element.strokes}
              onStroke={
                drawing && editing && !board.readOnly && !element.locked
                  ? (points) => {
                      if (!appendImageStroke(board.store.doc, element.id, points))
                        board.notify?.(t('board.contextual.drawFailed'));
                    }
                  : undefined
              }
              poster={src}
              moving={moving}
              alt={element.caption ?? ready?.filename ?? ''}
              width={baseW}
              height={baseH}
              crop={element.crop}
              rotation={element.rotation}
            />
          )
        ) : bare ? null : (
          <span className="card__media-state">
            <Icon name="image" />
            {asset === 'missing' || ready?.status === 'failed'
              ? t('board.image.failed')
              : t('board.image.processing')}
          </span>
        )}
        {progress !== null && (
          <span
            className="card__progress"
            role="progressbar"
            aria-valuenow={Math.round(progress * 100)}
          >
            <span style={{ width: `${progress * 100}%` }} />
          </span>
        )}
      </div>
      {ready && <RawImageFooter asset={ready} />}
      <CardCaption element={element} editing={editing} />
    </>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function shortUrl(url: string): string {
  const text = url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

/**
 * The player takes the place of the thumbnail, inside a frame a few pixels wide: the frame and
 * the title below drag the card. Holding Alt lays a shield over the player, so the card can be
 * dragged from anywhere. shortcut: while the player has keyboard focus the page never sees Alt;
 * the frame still drags then.
 */
function InlineVideo({
  element,
  embedUrl,
  title,
  instagram,
}: {
  element: Of<'link'>;
  embedUrl: string;
  title: string;
  instagram: boolean;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const [alt, setAlt] = useState(false);
  useInlineStops(element.id, ref);
  useEffect(() => {
    const onKey = (event: { altKey: boolean }) => setAlt(event.altKey);
    const onBlur = () => setAlt(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
      window.removeEventListener('blur', onBlur);
    };
  }, []);
  return (
    <div
      className={`card__media card__media--link card__embed${instagram ? ' card__embed--portrait' : ''}`}
      ref={ref}
    >
      <iframe
        src={embedUrl}
        title={t('board.menu.videoPlayer', { title })}
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
        allowFullScreen
      />
      {alt && <div className="card__shield" />}
      {!instagram && <OpenOutButton element={element} instagram={false} />}
    </div>
  );
}

/** ↗ on a playing card: the viewer for a video, Instagram for a post. */
function OpenOutButton({ element, instagram }: { element: Of<'link'>; instagram: boolean }) {
  const { t } = useTranslation();
  const { openElement } = useBoard();
  const label = t(instagram ? 'board.menu.openOnInstagram' : 'board.menu.openInViewer');
  return (
    <button
      type="button"
      className="card__expand"
      data-no-drag
      data-play-link={element.id}
      data-ink-tooltip={label}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation();
        stopInline(element.id);
        openElement?.(element);
      }}
    >
      <Icon name="arrow" size={14} />
    </button>
  );
}

function LinkCard({ element, width }: { element: Of<'link'>; width: number }) {
  const { t } = useTranslation();
  const scale = useContext(ScaleContext);
  const image = useAsset(element.imageAssetId);
  const playing = useInlinePlaying(element.id);
  const ready = image && image !== 'missing' ? image : null;
  const src = ready ? pickVariant(ready, width * scale * (window.devicePixelRatio || 1)) : '';
  const href = webUrl(element.url);
  const title = element.title || (href ? new URL(href).hostname : element.url);
  const embedUrl = videoEmbedUrl(element.url);
  const instagram = isInstagramUrl(element.url);
  const host = href ? (
    <a
      className="card__host"
      href={href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      data-no-drag
    >
      <Icon name="link" size={12} />
      {hostOf(element.url)}
    </a>
  ) : (
    <span className="card__host">{element.url}</span>
  );
  return (
    <>
      {(embedUrl ? element.showPreview !== false : element.showInfo !== false) &&
        (embedUrl && playing ? (
          <InlineVideo element={element} embedUrl={embedUrl} title={title} instagram={instagram} />
        ) : src || embedUrl ? (
          <div className={`card__media card__media--link${src ? '' : ' card__video'}`}>
            {src && <img src={src} alt="" draggable={false} decoding="async" />}
            {embedUrl && (
              <button
                type="button"
                className="card__play"
                data-no-drag
                data-play-link={element.id}
                onClick={(event) => {
                  event.stopPropagation();
                  playInline(element.id);
                }}
                aria-label={t('board.menu.playLink', { title })}
              >
                <Icon name="play" size={16} />
              </button>
            )}
            {instagram && <span className="card__badge">{t('board.menu.instagram')}</span>}
          </div>
        ) : null)}
      <div className="card__pad card__link">
        <span className="card__title">
          {element.showInfo === false
            ? shortUrl(element.url)
            : element.title || shortUrl(element.url)}
        </span>
        {element.showInfo !== false && element.description && (
          <span className="card__desc">{element.description}</span>
        )}
        {element.showInfo !== false &&
          (embedUrl && playing && instagram ? (
            // Instagram's embed fills its picture with its own bars: ↗ waits below, by the host.
            <div className="card__host-row">
              {host}
              <OpenOutButton element={element} instagram />
            </div>
          ) : (
            host
          ))}
      </div>
    </>
  );
}

function TodoCard({
  element,
  editing,
  selected,
}: {
  element: Of<'todo'>;
  editing: boolean;
  selected: boolean;
}) {
  const { store, readOnly, projectId } = useBoard();
  const guest = useContext(GuestModeContext);
  const [people, setPeople] = useState<Person[]>([]);
  const [peopleFailed, setPeopleFailed] = useState(false);
  const [peopleAsked, askPeople] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (guest) return;
    let alive = true;
    // Opening the list of people asks again: the one the card has may be old.
    loadProjectMembers(projectId, peopleAsked > 0)
      .then((members) => {
        if (alive) {
          setPeople(members);
          setPeopleFailed(false);
        }
      })
      .catch(() => {
        if (alive) setPeopleFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [projectId, guest, peopleAsked]);
  const { t } = useTranslation();
  const [draft, setDraft] = useState('');
  const [assigning, setAssigning] = useState<string | null>(null);
  const [activeItem, setActiveItem] = useState<string | null>(null);
  const done = element.items.filter((i) => i.done).length;
  const addRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) addRef.current?.focus();
  }, [editing]);

  function add() {
    const text = draft.trim();
    if (!text) return;
    addTodoItem(store.doc, element.id, text, undefined, LOCAL);
    setDraft('');
  }

  return (
    <div className="card__pad card__todo" style={{ fontSize: tokens.type.noteBody[0] }}>
      <div className="card__todo-head">
        {editing ? (
          <input
            className="card__inline-input card__title"
            defaultValue={element.title ?? ''}
            placeholder={t('board.todo.titlePlaceholder')}
            onBlur={(e) =>
              updateElement(
                store.doc,
                element.id,
                { title: e.target.value.trim() || undefined },
                LOCAL,
              )
            }
            onKeyDown={blurOnEnter}
            aria-label={t('board.todo.title')}
          />
        ) : (
          <span className="card__title">{element.title || t('board.types.todo')}</span>
        )}
        {element.list && <NeededKind list={element.list} />}
        {element.items.length > 0 && (
          <span className="card__desc">
            {done}/{element.items.length}
          </span>
        )}
      </div>
      <ul className="card__todo-list">
        {element.items.map((item) => (
          <li
            key={item.id}
            className={item.done ? 'is-done' : undefined}
            onFocus={() => setActiveItem(item.id)}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setActiveItem(null);
            }}
          >
            <Checkbox
              checked={item.done}
              disabled={readOnly}
              onChange={(e) =>
                updateTodoItem(store.doc, element.id, item.id, { done: e.target.checked }, LOCAL)
              }
              aria-label={item.text}
              data-no-drag
            />
            {editing ? (
              <textarea
                className="card__inline-input card__todo-text"
                rows={1}
                defaultValue={item.text}
                ref={(el) => {
                  if (el) fitHeight(el);
                }}
                onInput={(e) => fitHeight(e.currentTarget)}
                onBlur={(e) => {
                  const text = e.target.value.replace(/\s+/g, ' ').trim();
                  if (text) updateTodoItem(store.doc, element.id, item.id, { text }, LOCAL);
                  else removeTodoItem(store.doc, element.id, item.id, LOCAL);
                }}
                onKeyDown={(e) => {
                  if (e.key === '@') {
                    e.preventDefault();
                    setAssigning(item.id);
                  } else blurOnEnter(e);
                }}
                aria-label={t('board.todo.item')}
              />
            ) : (
              <span className="card__todo-text">{item.text}</span>
            )}
            <TodoAssignment
              people={people}
              failed={peopleFailed}
              onOpenPicker={askPeople}
              elementId={element.id}
              item={item}
              editing={editing && activeItem === item.id}
              open={assigning === item.id}
              onClose={() => setAssigning(null)}
            />
          </li>
        ))}
      </ul>
      {element.sceneId && <TodoScene sceneId={element.sceneId} />}
      {(selected || editing) && !guest && !readOnly && (
        <p className="card__todo-hint">{t('tasks.hint')}</p>
      )}
      {editing && (
        <input
          ref={addRef}
          className="card__inline-input card__todo-add"
          value={draft}
          placeholder={t('board.todo.add')}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            } else if (e.key === '@' && draft.trim()) {
              // As in an item: the text becomes an item and @ opens its people list.
              e.preventDefault();
              setAssigning(addTodoItem(store.doc, element.id, draft.trim(), undefined, LOCAL));
              setDraft('');
            }
          }}
          onBlur={add}
          aria-label={t('board.todo.add')}
        />
      )}
    </div>
  );
}

/** The scene a to-do list is needed for, read live so a renamed scene shows its new name. */
function TodoScene({ sceneId }: { sceneId: string }) {
  const { store } = useBoard();
  const { t } = useTranslation();
  const scene = useSyncExternalStore(store.subscribe, () => store.getSnapshot().byId.get(sceneId));
  if (scene?.type !== 'scene') return null;
  return (
    <p className="card__todo-scene">
      <Icon name="link" size={12} />
      {sceneLabel(scene, t)}
    </p>
  );
}

/** A field as tall as its text: an item of a to-do reads in full while it is edited too. */
function fitHeight(el: HTMLTextAreaElement) {
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight}px`;
}

function blurOnEnter(e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
  if (e.key === 'Enter' || e.key === 'Escape') {
    e.preventDefault();
    e.currentTarget.blur();
  }
}

function ColorCard({ element, editing }: { element: Of<'color'>; editing: boolean }) {
  const { store, notify } = useBoard();
  const { t } = useTranslation();
  return (
    <>
      <div className="card__swatch" style={{ background: element.hex }}>
        <span className="card__rgb ink-mono" aria-hidden="true">
          {hexToRgb(element.hex).join(' ')}
        </span>
      </div>
      <div className="card__pad card__color-meta">
        {editing ? (
          <input
            className="card__inline-input"
            defaultValue={element.label ?? ''}
            placeholder={t('board.color.labelPlaceholder')}
            onBlur={(e) =>
              updateElement(
                store.doc,
                element.id,
                { label: e.target.value.trim() || undefined },
                LOCAL,
              )
            }
            onKeyDown={blurOnEnter}
            aria-label={t('board.color.label')}
          />
        ) : (
          element.label && <span className="card__title">{element.label}</span>
        )}
        <span className="card__color-hex">
          <span className="ink-mono">
            <span className="card__hash">#</span>
            {element.hex.slice(1)}
          </span>
          <CopyHexButton hex={element.hex} onCopied={notify} />
        </span>
      </div>
    </>
  );
}

/** Copies a colour's hex, with its RGB in the name; `onCopied` gets the confirmation (#308). */
export function CopyHexButton({
  hex,
  onCopied,
}: {
  hex: string;
  onCopied?: ((text: string) => void) | undefined;
}) {
  const { t } = useTranslation();
  const label = t('board.color.copy', { hex, rgb: hexToRgb(hex).join(' ') });
  return (
    <button
      type="button"
      className="card__copy"
      aria-label={label}
      data-ink-tooltip={label}
      onClick={(e) => {
        e.stopPropagation();
        void copyHex(hex).then((ok) => ok && onCopied?.(t('board.color.copied', { hex })));
      }}
    >
      <Icon name="copy" size={12} />
    </button>
  );
}

function BoardCard({ element, editing }: { element: Of<'board'>; editing: boolean }) {
  const { boards, projectId, setEditing, readOnly, notify } = useBoard();
  const guest = useContext(GuestModeContext);
  const { t } = useTranslation();
  const board = boards?.find((b) => b.id === element.boardId);
  const title = board?.title ?? t('board.board.unknown');
  const counts = useContext(BoardCountsContext)?.get(element.boardId);
  const icon = board?.icon;
  const name =
    editing && board && !readOnly && !element.locked && canRenameBoard(board) ? (
      <input
        className="card__inline-input card__title"
        defaultValue={board.title}
        // biome-ignore lint/a11y/noAutofocus: the field opens because the user asked to rename
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        onBlur={(e) => {
          const input = e.currentTarget;
          const value = input.value.trim();
          const prev = board.title;
          if (!isContextualFocus(e.relatedTarget)) setEditing(null);
          if (value && value !== prev)
            void renameBoard(projectId, board.id, value).catch(() => {
              if (input.isConnected && input.value.trim() === value) input.value = prev;
              notify?.(t('projectsPage.saveError'));
            });
        }}
        // Escape leaves the field keeping what was typed, like every other card field: a new
        // board is named by typing and pressing Escape.
        onKeyDown={blurOnEnter}
        maxLength={200}
        aria-label={t('board.board.title')}
      />
    ) : (
      <span className="card__title">{title}</span>
    );
  // A tall card previews the board (decision 0121); guests keep the name only, as before.
  if (board && !guest && showsPreview(element))
    return <BoardCardPreview element={element} board={board} counts={counts} title={name} />;
  // The board's own symbol on a tile of its colour, as the project appearance shows it (#322).
  const tile =
    icon && !icon.emoji && icon.color !== 'neutral'
      ? ({ '--board-bg': `var(--ink-tag-${icon.color}-bg)` } as CSSProperties)
      : undefined;
  return (
    <div className="card__board">
      <span className="card__board-tile" style={tile} aria-hidden="true">
        {icon ? (
          <ProjectGlyph {...icon} />
        ) : (
          <Icon name={kindIcon(board?.kind)} contentKind={board?.kind ?? 'board'} size={20} />
        )}
      </span>
      <span className="card__board-text">
        {name}
        <span className="card__desc">
          {/* A storyboard or a moodboard keeps its kind before the count: "Storyboard · 12 cards". */}
          {[
            ((board && board.kind !== 'board') || !counts) &&
              t(`board.types.${board?.kind ?? 'board'}`),
            counts &&
              contentSummary(t, {
                cardCount: counts.cardCount ?? counts.elementCount,
                fileCount: counts.fileCount ?? 0,
                boardCount: counts.boardCount ?? 0,
              }),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </span>
    </div>
  );
}

function ColumnCard({
  element,
  editing,
  items,
  selection,
  draggingIds,
  editingId,
  croppingId,
}: {
  element: Of<'column'> | Of<'scene'>;
  editing: boolean;
  items: readonly Element[];
  selection?: ReadonlySet<string> | undefined;
  draggingIds?: ReadonlySet<string> | undefined;
  /** The card inside being edited, or cropped. */
  editingId: string | undefined;
  croppingId: string | undefined;
}) {
  const { store, setEditing, readOnly } = useBoard();
  const { t } = useTranslation();
  const slugline = useSlugline();
  const scene = element.type === 'scene' ? element : null;
  const typed = useRef(false);
  return (
    <>
      <div className="column__head">
        {scene && <span className="column__number">{scene.number}</span>}
        {editing ? (
          <input
            className="card__inline-input column__title"
            defaultValue={element.title}
            placeholder={t('board.column.titlePlaceholder')}
            // biome-ignore lint/a11y/noAutofocus: the field opens because the user asked to rename
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            onBlur={(e) => {
              updateElement(store.doc, element.id, { title: e.target.value.trim() }, LOCAL);
              if (!isContextualFocus(e.relatedTarget)) setEditing(null);
            }}
            onInput={() => {
              typed.current = true;
            }}
            onKeyDown={(e) => {
              // Nothing typed to undo right after grouping: the shortcut takes the column back.
              if (
                commandFor(e)?.kind === 'undo' &&
                !e.currentTarget.value &&
                !typed.current &&
                store.undoesCreation(element.id)
              ) {
                e.preventDefault();
                store.undo.undo();
                setEditing(null);
              } else blurOnEnter(e);
            }}
            aria-label={t('board.column.title')}
          />
        ) : scene && slugline(scene) ? (
          // The slugline keeps one line; the scene's own title sits under it, quieter.
          <span
            className="column__title column__title--scene"
            data-ink-tooltip={[slugline(scene), element.title].filter(Boolean).join(' · ')}
          >
            <span className="column__slug">{slugline(scene)}</span>
            {element.title && <span className="column__name">{element.title}</span>}
          </span>
        ) : scene ? (
          <span className="column__title">{element.title}</span>
        ) : (
          <span className="column__heading">
            <span className="column__title">{element.title || t('board.column.untitled')}</span>
            <span className="column__summary">{contentSummary(t, contentCounts(items))}</span>
          </span>
        )}
        {scene && <span className="column__count">{items.length}</span>}
        <GuestVisibility store={store} element={element} />
        <button
          type="button"
          className="column__toggle"
          aria-expanded={!element.collapsed}
          aria-label={element.collapsed ? t('board.column.expand') : t('board.column.collapse')}
          disabled={readOnly}
          onClick={() =>
            updateElement(
              store.doc,
              element.id,
              { collapsed: element.collapsed ? undefined : true },
              LOCAL,
            )
          }
        >
          <Icon name="chevronDown" size={14} />
        </button>
      </div>
      {!element.collapsed && (
        <div className="column__body" data-column={element.id}>
          {items.map((child) => (
            <Card
              key={child.id}
              element={child}
              nested
              selected={selection?.has(child.id) ?? false}
              dimmed={draggingIds?.has(child.id)}
              editing={editingId === child.id ? editingId : undefined}
              cropping={croppingId === child.id ? croppingId : undefined}
            />
          ))}
          {items.length === 0 && <div className="column__empty">{t('board.column.empty')}</div>}
        </div>
      )}
    </>
  );
}

/**
 * The height a card's content takes at `width` with no height of its own: its player, preview
 * and footer at their least. Set and restored before the browser paints.
 */
export function naturalHeight(card: HTMLElement, width: number): number {
  const { width: w, height: h } = card.style;
  card.style.width = `${width}px`;
  card.style.height = 'auto';
  const natural = card.offsetHeight;
  card.style.width = w;
  card.style.height = h;
  return natural;
}
