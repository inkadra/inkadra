import {
  type ArrangeItem,
  type ArrowElement,
  addScene,
  addVariant,
  alignRects,
  arrowBox,
  arrowEnds,
  arrowGeometry,
  basesThatStay,
  boundsOf,
  boundViewport,
  bringToFront,
  type ClipboardData,
  centerOn,
  claimSpot,
  clampZoom,
  containsPoint,
  copyElements,
  createArrow,
  createElement,
  DEFAULT_WIDTH,
  deleteElements,
  distributeRects,
  dropIndex,
  FAR_ZOOM,
  fillTable,
  fitRect,
  frameLabels,
  freeSpot,
  GRID,
  type GroupResizeItem,
  type Guide,
  gestureArea,
  gridAround,
  growsWithText,
  inflate,
  intersects,
  isContainer,
  minCardSize,
  minZoomFor,
  moveArrows,
  moveIntoParent,
  moveToCanvas,
  moveToUnsorted,
  newTable,
  nextZoomStep,
  PasteRefusedError,
  type Point,
  panArea,
  pasteElements,
  pinchViewport,
  placeProductionCard,
  planListsReason,
  planSceneMove,
  type Rect,
  type ResizeCorner,
  type ResizeOptions,
  rectFromPoints,
  refreshArrows,
  resizeFromCorner,
  resizeGroup,
  scenesOf,
  screenToWorld,
  sectionMembers,
  sendToBack,
  snapMove,
  snapPoint,
  snapResize,
  snap as snapToGrid,
  stackColumns,
  storyboardOf,
  TIDY_GAPS,
  type TidyGap,
  tidyMosaic,
  tidyRows,
  updateElement,
  updateElements,
  type Viewport,
  variantFamily,
  visibleWorld,
  worldToScreen,
  zoomAt,
} from '@inkadra/canvas-core';
import { type Element, UNSORTED } from '@inkadra/doc-schema';
import {
  API_PREFIX,
  type Board,
  type BoardKind,
  defaultProjectIcon,
  isMapLink,
  type ModuleId,
} from '@inkadra/shared';
import { Button, Icon, type IconName, Input, kindStyle, Toast } from '@inkadra/ui';
import type { Editor } from '@tiptap/react';
import {
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import * as Y from 'yjs';
import {
  addActions,
  OpenPaletteContext,
  OpenShortcutsContext,
  type PaletteAction,
  useRegisterActions,
} from '../commands/actions.ts';
import { canvasActions, duplicateInStore } from '../commands/board-actions.ts';
import { api, RequestError } from '../lib/api.ts';
import { useTodoLists } from '../lib/classifications.ts';
import { setModule, takeModuleNotice, useModules } from '../lib/modules.ts';
import { useIsPhone } from '../lib/phone.ts';
import { getPreferences, updatePreferences, usePreferences } from '../lib/preferences.ts';
import { useSession } from '../lib/session.tsx';
import { ProjectAppearanceDialog } from '../routes/ProjectAppearance.tsx';
import { accessNotices } from './access-notices.ts';
import { addedSummary } from './added-summary.ts';
import { ArrowLayer, ArrowStyleButtons } from './arrows.tsx';
import { getCachedAsset, useAnimatedAssets } from './assets.ts';
import { BOARD_CARD_SIZE, showsPreview } from './BoardCardPreview.tsx';
import {
  canDeleteBoard,
  canRenameBoard,
  createBoard,
  descendantIds,
  productionOf,
  refreshBoards,
  setBoardCover,
  setBoardIcon,
} from './boards.ts';
import { CardSheet } from './CardSheet.tsx';
import { ColorPicker } from './ColorPicker.tsx';
import {
  loadBoardGrid,
  loadCardView,
  loadLastStoryboard,
  loadScenesNoticeAnswered,
  loadTidyGap,
  saveBoardGrid,
  saveScenesNoticeAnswered,
  saveTidyGap,
} from './canvas-prefs.ts';
import { ARROW_DIRECTIONS, firstCard, nextCard } from './card-focus.ts';
import { Card, cardLabel, NOTE_COLORS, naturalHeight } from './cards.tsx';
import {
  ALIGN_ITEMS,
  type ArrangeCommand,
  BarButton,
  type CanvasTool,
  ContextBar,
  ContextMenu,
  HistoryControls,
  joinMenuSections,
  type MenuItem,
  type MenuSection,
  Minimap,
  TOOL_MIME,
  TOOLS,
  Toolbar,
  type ToolType,
  UnsortedDrawer,
  UploadPanel,
  ZoomControls,
} from './chrome.tsx';
import { decodeClipboard, encodeClipboard, skippedNotice } from './clipboard.ts';
import { addPalette, swatchColors } from './colors.ts';
import type { BoardConnection } from './connection.ts';
import {
  BoardContext,
  type BoardContextValue,
  BoardCountsContext,
  GuestModeContext,
  LARGE_BOARD,
  PlayingContext,
  ScaleContext,
} from './context.ts';
import { DeleteBoardDialog } from './DeleteBoardDialog.tsx';
import { isDoubleTap, stayedStill, type Tap } from './double-tap.ts';
import { EmptyBoardStart } from './EmptyBoardStart.tsx';
import { easeCards } from './ease-cards.ts';
import { isContextualFocus, isPressable, restoreEditingFocus } from './editing-focus.ts';
import { isDesignFile } from './file-kinds.ts';
import { frameRatio, useBoardAspect } from './film/aspect.ts';
import { DrawingEditor } from './film/DrawingEditor.tsx';
import { sceneMoveGate, useSceneMoveBusy } from './film/data-moves.ts';
import { FramePanel } from './film/FramePanel.tsx';
import { isFrameImageFile, isFrameImageType, moveImageToFrame } from './film/frame-image.ts';
import { uploadToFrame } from './film/frame-upload.tsx';
import { LooseScenesNotice, type MoveScenesChoice, MoveScenesDialog } from './film/MoveScenes.tsx';
import { NeededKind, sceneLabel } from './film/NeededItems.tsx';
import { StoryCardPanel } from './film/StoryCardPanel.tsx';
import {
  addSceneTo,
  defaultStoryboard,
  elementDataMoves,
  moveHolds,
  moveScenes,
  SceneMoveError,
  type SceneSplit,
  type SceneTarget,
  storyboardName,
} from './film/scene-move.ts';
import { createScreenplayStoryboard, storyboardTitle } from './film/screenplay/new-storyboard.ts';
import { detectScreenplay } from './film/screenplay/parse.ts';
import { applyImport, type ImportPlan } from './film/screenplay/plan.ts';
import { ScreenplayImportDialog } from './film/screenplay/ScreenplayImportDialog.tsx';
import type { Script } from './film/screenplay/script.ts';
import { deleteStep } from './film/undoable-delete.tsx';
import { viewableInOrder } from './gallery.ts';
import { toggleGuestHidden } from './guest-visibility.tsx';
import { ImageCropToolbar, restoreOriginalImage } from './ImageCropEditor.tsx';
import { hasImageTransform } from './image-crop.ts';
import { useInlineActive } from './inline-player.ts';
import { fillLinkPreview, typedUrl, webUrl } from './links.ts';
import { useBoardCounts } from './live-counts.ts';
import { MapDraft, type MapSource } from './MapDraft.tsx';
import { MapDialog } from './MapExplore.tsx';
import { ModuleOff } from './ModuleOff.tsx';
import { fillMapPreview } from './maps.ts';
import { playingPictures, usePrefersReducedMotion } from './moving.tsx';
import { NoteSideSheet } from './NoteSideSheet.tsx';
import { fillFragment, isEmpty } from './note.tsx';
import { selectedBlocks } from './note-format.ts';
import { PeerCursors, PeerOutlines } from './PresenceLayer.tsx';
import { PlanEditor } from './plan/PlanEditor.tsx';
import { PlanViewer } from './plan/PlanViewer.tsx';
import { useOtherKits } from './plan/project-kit.ts';
import {
  lensMillimetres,
  ScenePicker,
  scenesOfPlan,
  usePlanNav,
  useTakeParam,
} from './plan/scenes.tsx';
import { type PeerSource, sameList, useLocalPresence } from './presence.ts';
import { canvasElementId, ResizeHandles } from './ResizeHandles.tsx';
import { openComments } from './review-store.ts';
import {
  canSpacePan,
  commandFor,
  FOCUSABLE,
  focusBack,
  insideDialog,
  isMac,
  isTyping,
  OPEN_LAYER,
} from './shortcuts.ts';
import { LOCAL } from './store.ts';
import { clipboardGrid, tableMenu } from './table.ts';
import { TagPopover } from './tags.tsx';
import { cardHeights, groupSpots, NEW_HEIGHT } from './upload-spots.ts';
import { startUpload } from './uploads.ts';
import { canRecord, VoiceNoteRecorder } from './VoiceNote.tsx';
import { MediaViewer } from './viewer.tsx';
import { arrowInArea, loadViewport, saveViewport, shiftViewport } from './viewport.ts';
import { easeZoom, wheelZoomFactor } from './wheel-zoom.ts';
import { isVideoLink } from './youtube.ts';

/** The size of a note's text at 100% (`.card` in board.css). */
const NOTE_TEXT_PX = 13;
/** Smaller than this on a phone's screen (a zoom under 69%), a new note opens full screen. */
const READABLE_PX = 9;

const DRAG_THRESHOLD = 3;
/** The copy without its set plans; the same object when it has none. */
function withoutPlans(data: ClipboardData): ClipboardData {
  const elements = data.elements.filter((el) => el?.type !== 'plan');
  return elements.length === data.elements.length ? data : { ...data, elements };
}
/** Controls inside cards, which take the pointer instead of the canvas. */
const INTERACTIVE = 'input, textarea, select, button, a, [contenteditable="true"], [data-no-drag]';
const SNAP_PX = 6;
/** New cards that stay shorter, so they still fit between others. */
const NEW_SHORT: Partial<Record<string, number>> = {
  board: 66,
  section: 44,
  color: 120,
  table: 96,
};
/** Extra world around the screen that stays rendered, so short pans show no gaps. */
const OVERSCAN_PX = 400;

/**
 * How much of the canvas the shell's floating panels cover (#333): the navigation at the left
 * and the header panels at the top, when they float over the board. Zero on phones and outside
 * the app shell, where nothing floats over the canvas.
 */
function chromeInsets(canvas: HTMLElement): { left: number; top: number } {
  const shell = canvas.closest('.ink-shell');
  if (!shell) return { left: 0, top: 0 };
  const box = canvas.getBoundingClientRect();
  const over = (selector: string, side: 'right' | 'bottom') => {
    const el = shell.querySelector<HTMLElement>(selector);
    if (!el || getComputedStyle(el).visibility === 'hidden') return 0;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return 0;
    return Math.max(0, side === 'right' ? r.right - box.left : r.bottom - box.top);
  };
  return {
    left: over(':scope > .ink-sidebar', 'right'),
    top: over(':scope > .ink-header', 'bottom'),
  };
}

/** On-screen spacing of the background dots: the grid doubles as you zoom out, never denser than 16px. */
function dotSpacing(zoom: number): number {
  let step = GRID * zoom;
  while (step < 16) step *= 2;
  return step;
}
/**
 * The dotted background, moved with a transform: panning repaints nothing, the dots are
 * redrawn only when the zoom changes their spacing.
 */
function Dots({ viewport }: { viewport: Viewport }) {
  const step = dotSpacing(viewport.zoom);
  const mod = (n: number) => ((n % step) + step) % step;
  const x = mod(-viewport.x * viewport.zoom) - step;
  const y = mod(-viewport.y * viewport.zoom) - step;
  return (
    <div
      className="canvas__dots"
      aria-hidden="true"
      style={{
        backgroundSize: `${step}px ${step}px`,
        backgroundPosition: `${-step / 2}px ${-step / 2}px`,
        transform: `translate(${x}px, ${y}px)`,
      }}
    />
  );
}
/** Pull past the edge, in screen pixels, at which its glow is fully shown (#324). */
const PULL_FULL = 48;
/** Time a view pulled past the edge takes to come back, as --ink-dur-slow. */
const SPRING_BACK_MS = 260;
/** A wheel or trackpad scroll this long without events has ended. */
const SPRING_IDLE_MS = 140;
/** Dots fade over this much of the area's edge. */
const EDGE_FADE = 64;

/** The part of the canvas beside the floating panels (#333). */
const freeSize = (size: { w: number; h: number }, inset: { left: number; top: number }) => ({
  w: size.w - inset.left,
  h: size.h - inset.top,
});

const reducedMotion = () =>
  typeof window !== 'undefined' &&
  (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);

/**
 * The edge of a bounded board (#324): past it the canvas background covers the dots, which
 * fade out over the last stretch. Four panels moved with transforms, like the dots.
 */
function AreaEdges({
  area,
  viewport,
  width,
  height,
}: {
  area: Rect;
  viewport: Viewport;
  width: number;
  height: number;
}) {
  const a = worldToScreen(viewport, { x: area.x, y: area.y });
  const b = worldToScreen(viewport, { x: area.x + area.w, y: area.y + area.h });
  // Kept near the screen, so panels far away do not carry huge transforms.
  const near = (value: number, size: number) =>
    Math.round(Math.min(size + EDGE_FADE, Math.max(-EDGE_FADE, value)));
  return (
    <div className="canvas__edges" aria-hidden="true">
      <div
        className="canvas__edge canvas__edge--left"
        style={{ transform: `translateX(calc(${near(a.x, width) + EDGE_FADE}px - 100%))` }}
      />
      <div
        className="canvas__edge canvas__edge--right"
        style={{ transform: `translateX(${near(b.x, width) - EDGE_FADE}px)` }}
      />
      <div
        className="canvas__edge canvas__edge--top"
        style={{ transform: `translateY(calc(${near(a.y, height) + EDGE_FADE}px - 100%))` }}
      />
      <div
        className="canvas__edge canvas__edge--bottom"
        style={{ transform: `translateY(${near(b.y, height) - EDGE_FADE}px)` }}
      />
    </div>
  );
}

/** How long after the first fit measured heights may still fit the board again. */
const REFIT_MS = 2000;

/** How long the world stays on its own compositor layer after the viewport last moved. */
const SETTLE_MS = 160;

/**
 * Cards drawn at once from which they share the world's layer while the view moves
 * (`.canvas__ground`). With fewer, a layer each costs little and zooms a bit faster:
 * docs/testing/canvas-performance.md.
 */
const GROUND_FROM = 500;

type Gesture =
  | { kind: 'pan'; last: Point; raw: Viewport }
  | {
      kind: 'move';
      start: Point;
      started: boolean;
      ids: string[];
      anchor: string;
      /** Pointer offset inside the anchor card, in world units (for cards leaving a column). */
      grab: Point;
      clickOnly: string | null;
    }
  | { kind: 'marquee'; start: Point; base: Set<string> }
  | {
      kind: 'resize';
      id: string;
      corner: ResizeCorner;
      start: Point;
      rect: Rect;
      options: ResizeOptions;
    }
  | {
      kind: 'resizeGroup';
      corner: ResizeCorner;
      start: Point;
      bounds: Rect;
      items: GroupResizeItem[];
    }
  | { kind: 'arrow'; start: Point; fromId: string | null };

/** Two fingers on the canvas: where they and the view were when this pair began. */
interface Pinch {
  ids: readonly [number, number];
  from: readonly [Point, Point];
  viewport: Viewport;
}

interface Overlay {
  offset?: { dx: number; dy: number };
  /** Where a move lands when it differs from `offset`: on the grid, eased into on drop. */
  land?: { dx: number; dy: number };
  moving?: Set<string>;
  ghost?: { element: Element; x: number; y: number; w: number };
  guides?: Guide[];
  marquee?: Rect;
  drop?:
    | { kind: 'frame'; id: string }
    /** On a frame that takes nothing: only a note says why, the cards land as usual. */
    | { kind: 'frameNote'; id: string; note: 'locked' | number }
    | { kind: 'column'; id: string; index: number; line: Rect }
    | { kind: 'unsorted' };
  resize?: ReadonlyMap<string, Rect>;
  arrow?: { a: Point; b: Point };
}

const NO_OVERLAY: Overlay = {};

/** A plan to ease cards from these world positions once their move is rendered. */
const easeFrom = (entries: Iterable<readonly [string, Point]>) => ({
  from: new Map(entries),
  at: performance.now(),
});
const EMPTY_SET: ReadonlySet<string> = new Set();
/** Counts toasts, so each new one starts afresh. */
let toastCount = 0;

export interface CanvasProps {
  conn: BoardConnection;
  /** Board titles from the project root to this board, shown in the note side sheet. */
  breadcrumb?: string[];
  projectId: string;
  boardId: string;
  userId: string;
  boards: Board[] | null;
  canEdit: boolean;
  /** The module of this board when it is off, for someone who may edit it (decision 0121). */
  moduleOff?: ModuleId | null;
  preview?: boolean;
  initialSelection?: ReadonlySet<string>;
  /** Other people on the board; read only by the parts that draw them. */
  peers: PeerSource;
  /**
   * Opens a sub-board, on the view its card shows when there is one (decision 0121), and at a
   * card of it (`el`) when given.
   */
  onOpenBoard: (boardId: string, view?: string, el?: string) => void;
  /** Told how many scenes of this board could move to a storyboard (decision 0140). */
  onLooseScenes?: (count: number) => void;
  /** Told whenever the selection changes. */
  onSelectionChange?: (ids: ReadonlySet<string>) => void;
  /** Opens an image, file or frame in a view of the page's own; return false for the default. */
  onOpen?: (el: Element) => boolean;
  /** Opens the export dialog on the selection. */
  onExportSelection?: () => void;
  /** Filled with a reader of the part of the board on screen, for the export dialog. */
  visibleRef?: { current: (() => Rect | null) | null };
  /** Maps of the guest page, which has no instance: the credit and the guest tile URL. */
  guestMaps?:
    | { attribution: string; tiles: string; satelliteAttribution?: string | undefined }
    | undefined;
}

/** Cards whose height follows their content: resizing one sets only its width. */
function resizesWidthOnly(el: Element): boolean {
  return el.type === 'character' || el.type === 'link' || el.type === 'section' || isContainer(el);
}

export function Canvas({
  conn,
  breadcrumb,
  projectId,
  boardId,
  userId,
  boards,
  canEdit,
  moduleOff = null,
  preview = false,
  initialSelection = EMPTY_SET,
  peers,
  onOpenBoard,
  onLooseScenes,
  onSelectionChange,
  onOpen,
  onExportSelection,
  visibleRef,
  guestMaps,
}: CanvasProps) {
  const { t, i18n } = useTranslation();
  const todoKinds = useTodoLists();
  const guest = useContext(GuestModeContext);
  const { instance, user } = useSession();
  const mapAttribution = guestMaps ? guestMaps.attribution : instance?.maps?.attribution;
  const mapSatelliteAttribution = guestMaps
    ? guestMaps.satelliteAttribution
    : instance?.maps?.satelliteAttribution;
  const mapTiles = guestMaps
    ? guestMaps.tiles
    : instance?.maps?.enabled
      ? `${API_PREFIX}/map-tiles/{z}/{x}/{y}`
      : undefined;
  const { store } = conn;
  const doc = store.doc;
  const readOnly = conn.readOnly || !canEdit;
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const sizeVersion = useSyncExternalStore(store.subscribeSizes, store.getSizeVersion);

  /** Rect of a card on the canvas, where arrows attach; null for cards inside a column. */
  const cardRect = useCallback(
    (id: string): Rect | null => {
      const el = store.getSnapshot().byId.get(id);
      return el && el.parent === null && el.type !== 'arrow' ? store.rectOf(el) : null;
    },
    [store],
  );
  /** Rect of any element on the canvas; an arrow's comes from where its ends are now. */
  const liveRect = useCallback(
    (el: Element): Rect => {
      if (el.type !== 'arrow') return store.rectOf(el);
      return arrowBox(arrowGeometry(el, cardRect));
    },
    [store, cardRect],
  );
  const arrowsOf = useCallback(
    (ids?: readonly string[]) =>
      store
        .getSnapshot()
        .canvas.filter(
          (e): e is ArrowElement => e.type === 'arrow' && (!ids || ids.includes(e.id)),
        ),
    [store],
  );

  const rootRef = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const pendingImageAt = useRef<Point | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [viewport, setViewportState] = useState<Viewport>(
    () => (preview ? null : loadViewport(boardId)) ?? { x: -40, y: -40, zoom: 1 },
  );
  const vp = useRef(viewport);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fitted = useRef(!preview && loadViewport(boardId) !== null);
  // A remembered view is of the free part of the canvas: place it there once laid out.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on mount.
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el || !fitted.current || preview) return;
    const inset = chromeInsets(el);
    if (inset.left === 0 && inset.top === 0) return;
    const value = shiftViewport(vp.current, inset, -1);
    vp.current = value;
    setViewportState(value);
  }, []);
  const [selection, setSelection] = useState<ReadonlySet<string>>(initialSelection);
  /** The card with the keyboard focus (#825), and what the live region last said. */
  const [cardFocus, setCardFocus] = useState<string | null>(null);
  const playingInline = useInlineActive();
  const [spoken, setSpoken] = useState('');
  const [editing, setEditingState] = useState<string | null>(null);
  const [cropping, setCropping] = useState<string | null>(null);
  const [appearance, setAppearance] = useState<string | null>(null);
  const [tool, setTool] = useState<CanvasTool>('select');
  const prefs = usePreferences();
  const { offers, isOn } = useModules();
  /** Set plan off (decision 0121): the plans here open to read, as for a viewer. */
  const plansOff = !isOn('plan');
  /** Snap to grid (#296): this person's preference (#302), so the magnet follows them. */
  const magnet = prefs.snapToGrid;
  const magnetRef = useRef(magnet);
  magnetRef.current = magnet;
  const toggleMagnet = useCallback(() => {
    magnetRef.current = !magnetRef.current;
    void updatePreferences({ snapToGrid: magnetRef.current }).catch(() => {});
  }, []);
  /** The dot grid: this board's choice from the canvas menu, else the preference (#302). */
  const [boardGrid, setBoardGrid] = useState(() => loadBoardGrid(userId, boardId));
  const dots = boardGrid ?? prefs.dotGrid;
  const toggleDots = useCallback(() => {
    saveBoardGrid(userId, boardId, !dots);
    setBoardGrid(!dots);
  }, [userId, boardId, dots]);
  /** Where a new card lands: on the grid while the magnet is on. */
  const place = useCallback((p: Point): Point => (magnetRef.current ? snapPoint(p, GRID) : p), []);
  /** Frame whose details panel is open, frame being drawn, image or video in the viewer. */
  const [framePanel, setFramePanel] = useState<string | null>(null);
  /** Character or location card whose side sheet is open. */
  const [storyPanel, setStoryPanel] = useState<string | null>(null);
  const [mapSheet, setMapSheet] = useState<string | null>(null);
  const [noteSheet, setNoteSheet] = useState<string | null>(null);
  const isPhone = useIsPhone();
  /** The new note whose full screen opened by itself: left empty, it disappears on closing. */
  const newNote = useRef<string | null>(null);
  const [drawing, setDrawing] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  /** The set plan open for who cannot edit it (a guest, a viewer). */
  const [viewedPlanId, setViewedPlanId] = useState<string | null>(null);
  const [tagging, setTagging] = useState<{ x: number; y: number; ids: string[] } | null>(null);
  /** The board whose icon and colour are being picked from a board card (#322). */
  const [iconBoard, setIconBoard] = useState<Board | null>(null);
  /** A single board card being deleted: ask whether to delete the board too or only the card. */
  const [deletingBoardCard, setDeletingBoardCard] = useState<{
    cardId: string;
    board: Board;
  } | null>(null);
  /** The plan whose scenes are being picked from its card menu, and where. */
  const [scenePicker, setScenePicker] = useState<{ id: string; x: number; y: number } | null>(null);
  const boardAspect = useBoardAspect(doc);
  const [params, setParams] = useSearchParams();
  const [overlay, setOverlayState] = useState<Overlay>(NO_OVERLAY);
  // The pointer-up handler reads the overlay of the last move, which may not be rendered yet.
  const overlayRef = useRef<Overlay>(NO_OVERLAY);
  const setOverlay = useCallback((o: Overlay) => {
    overlayRef.current = o;
    setOverlayState(o);
  }, []);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    at: Point;
    /**
     * What it was opened on (a card, the bar's More button), for the focus to go back to; every
     * way of opening the menu sets it, so none inherits another's.
     */
    origin: HTMLElement | null;
    fromToolbar?: boolean;
    /** Keep editing actions available when focusing the menu blurs an inline title. */
    fromEditing?: boolean;
    /** Row and column of the table cell the menu was opened on. */
    cell?: { r: number; c: number };
    /** The scene picker of a to-do list, opened from its "Scene" item. */
    scenes?: boolean;
    frames?: boolean;
    /** Which storyboard a new scene goes to, when the project has several (decision 0140). */
    storyboards?: boolean;
  } | null>(null);
  const openPalette = useContext(OpenPaletteContext);
  const openShortcuts = useContext(OpenShortcutsContext);
  /** The address field of a new link card, or of a map card (an address or a map link). */
  const [linkDraft, setLinkDraft] = useState<{ at: Point; map?: boolean } | null>(null);
  const [unsortedOpen, setUnsortedOpen] = useState(false);
  const [toast, setToast] = useState<{
    text: string;
    /** True to undo the last step; a function for edits that took several steps. */
    undo: boolean | (() => void);
    /** Cards that Show brings into view (#310). */
    show?: readonly string[];
    ok?: boolean;
    error?: boolean;
    /** One more action, such as Turn on in the one short notice of a module (decision 0121). */
    action?: { label: string; run: () => void };
  } | null>(null);
  const closeToast = useCallback(() => setToast(null), []);
  /** Turn on, from a dimmed entry of the Canvas menu or a module's notice. */
  const turnOnModule = useCallback(
    (id: ModuleId) =>
      void setModule(id, true)
        .then(() =>
          setToast({
            text: t('modules.turnedOn', { name: t(`modules.names.${id}`) }),
            undo: false,
            ok: true,
          }),
        )
        .catch(() => setToast({ text: t('modules.failed'), undo: false, error: true })),
    [t],
  );
  /** A short confirmation from a card, such as a copied colour (#308). */
  const notify = useCallback((text: string) => setToast({ text, undo: false, ok: true }), []);
  // A new toast starts its count and its Undo afresh.
  const toastKey = useMemo(() => (toast ? ++toastCount : 0), [toast]);
  const [dropHint, setDropHint] = useState(false);
  const noteEditor = useRef<Editor | null>(null);
  const [, setEditorVersion] = useState(0);
  const gesture = useRef<Gesture | null>(null);
  const spaceDown = useRef(false);
  const lastPointer = useRef<Point | null>(null);
  /** Fingers on the canvas, by pointer id, in screen coordinates. */
  const touches = useRef(new Map<number, Point>());
  const pinch = useRef<Pinch | null>(null);
  /** Frame that draws the pinch at the fingers' latest positions. */
  const pinchFrame = useRef<number | undefined>(undefined);
  /** Fingers on the toolbar, a menu or a control: they work there and never join a pinch. */
  const touchesOutside = useRef(new Set<number>());
  /** Set once two fingers touched: the one left after a pinch starts nothing until all lift. */
  const touchHeld = useRef(false);
  /** The last tap of one finger on the empty board, to tell a double tap (phones only). */
  const lastTap = useRef<Tap | null>(null);
  /** The finger on the empty board that may become a tap, if it lifts where it went down. */
  const fingerDown = useRef<(Tap & { id: number }) | null>(null);
  /** Selection when the first finger landed, restored if a second one turns it into a pinch. */
  const touchSelection = useRef<ReadonlySet<string>>(EMPTY_SET);
  const unsortedRef = useRef<HTMLDivElement>(null);

  const setViewport = useCallback(
    (next: Viewport | ((v: Viewport) => Viewport)) => {
      const value = typeof next === 'function' ? next(vp.current) : next;
      vp.current = value;
      setViewportState(value);
      // Kept as the view of the free part of the canvas: the same place stays in sight when
      // the navigation floats over the board, collapses, or the page is a phone.
      if (!preview)
        saveViewport(boardId, value, (v) =>
          // Written after the canvas closed: the panels' last known size, so it reopens in place.
          shiftViewport(v, rootRef.current ? chromeInsets(rootRef.current) : freeInset.current, 1),
        );
      // While the view moves the world and the dots are composited, so a pan only shifts pixels; once it
      // settles the layer goes away and the cards are drawn sharp at the new zoom.
      rootRef.current?.classList.add('canvas--moving');
      clearTimeout(settleTimer.current);
      settleTimer.current = setTimeout(
        () => rootRef.current?.classList.remove('canvas--moving'),
        SETTLE_MS,
      );
    },
    [boardId, preview],
  );

  // Bounded canvas (#324) -------------------------------------------------------
  /** The board stays around its content: this person's preference, in every view of a board. */
  const bounded = prefs.keepAroundContent && !preview;
  const boundedRef = useRef(bounded);
  boundedRef.current = bounded;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  /** Bounding box of the cards, which arrows run between; the area grows and shrinks with it. */
  // biome-ignore lint/correctness/useExhaustiveDependencies: sizeVersion invalidates measured heights
  const content = useMemo(
    () => boundsOf(snap.canvas.filter((e) => e.type !== 'arrow').map((e) => store.rectOf(e))),
    [snap, store, sizeVersion],
  );
  const contentRef = useRef(content);
  contentRef.current = content;
  /** Area of the pan or zoom in progress: the board's, widened to where the view was. */
  const viewArea = useRef<Rect | null>(null);
  /**
   * What the floating panels cover (#333), measured when a gesture starts: the bounds keep the
   * cards in the free part of the canvas, never parked under the panels.
   */
  const freeInset = useRef({ left: 0, top: 0 });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the panels are measured as the canvas resizes
  useLayoutEffect(() => {
    if (rootRef.current) freeInset.current = chromeInsets(rootRef.current);
  }, [size]);
  /** A pointer or two fingers are panning: the view springs back once they lift. */
  const holding = useRef(false);
  const settleFrame = useRef<number | undefined>(undefined);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** The glow at the edges pulled past, set without rendering (opacity only). */
  const glowRef = useRef<HTMLDivElement>(null);
  const shownPull = useRef({ x: 0, y: 0 });
  const showPull = useCallback((pull: Point) => {
    const style = glowRef.current?.style;
    const last = shownPull.current;
    if (!style || (last.x === pull.x && last.y === pull.y)) return;
    shownPull.current = pull;
    const shown = (value: number) => String(Math.min(1, Math.max(0, value) / PULL_FULL));
    style.setProperty('--pull-left', shown(-pull.x));
    style.setProperty('--pull-right', shown(pull.x));
    style.setProperty('--pull-top', shown(-pull.y));
    style.setProperty('--pull-bottom', shown(pull.y));
  }, []);
  /** Eases a view pulled past the edge back inside, then forgets the gesture's area. */
  const settle = useCallback(() => {
    clearTimeout(idleTimer.current);
    const area = viewArea.current;
    viewArea.current = null;
    const inset = freeInset.current;
    const { w, h } = freeSize(sizeRef.current, inset);
    if (!area || w <= 0 || h <= 0) return;
    const from = vp.current;
    const inside = boundViewport(shiftViewport(from, inset, 1), area, w, h, false).viewport;
    const to = shiftViewport(inside, inset, -1);
    const pull = { x: (from.x - to.x) * to.zoom, y: (from.y - to.y) * to.zoom };
    if (pull.x === 0 && pull.y === 0) return showPull(pull);
    const start = performance.now();
    const step = (now: number) => {
      const t = reducedMotion() ? 1 : Math.min(1, (now - start) / SPRING_BACK_MS);
      // Ease-out, as --ink-ease-out.
      const k = 1 - (1 - t) ** 3;
      setViewport({
        zoom: to.zoom,
        x: from.x + (to.x - from.x) * k,
        y: from.y + (to.y - from.y) * k,
      });
      showPull({ x: pull.x * (1 - k), y: pull.y * (1 - k) });
      settleFrame.current = t < 1 ? requestAnimationFrame(step) : undefined;
    };
    settleFrame.current = requestAnimationFrame(step);
  }, [setViewport, showPull]);
  /**
   * The view to draw for one a pan or zoom asks for: inside the area, with a rubber band past
   * its edge when `elastic` (never with reduced motion). Unchanged on a board that is not
   * bounded.
   */
  const bound = useCallback(
    (raw: Viewport, elastic: boolean): Viewport => {
      if (!boundedRef.current || !sizeRef.current.w || !sizeRef.current.h) return raw;
      if (settleFrame.current !== undefined) cancelAnimationFrame(settleFrame.current);
      settleFrame.current = undefined;
      if (!viewArea.current && rootRef.current) freeInset.current = chromeInsets(rootRef.current);
      const inset = freeInset.current;
      const { w, h } = freeSize(sizeRef.current, inset);
      if (w <= 0 || h <= 0) return raw;
      viewArea.current ??= gestureArea(
        panArea(contentRef.current, w, h),
        visibleWorld(shiftViewport(vp.current, inset, 1), w, h),
      );
      const bounded = boundViewport(
        shiftViewport(raw, inset, 1),
        viewArea.current,
        w,
        h,
        elastic && !reducedMotion(),
      );
      const viewport = shiftViewport(bounded.viewport, inset, -1);
      showPull(bounded.overshoot);
      // A wheel or a button has no release: the view springs back once it stops.
      clearTimeout(idleTimer.current);
      if (!holding.current) idleTimer.current = setTimeout(settle, SPRING_IDLE_MS);
      return viewport;
    },
    [settle, showPull],
  );

  const editingRef = useRef<string | null>(null);
  /** Keys typed between creating a note and its editor taking focus. */
  const pendingText = useRef<string | null>(null);

  /** True while the field being left is blurred, so its own `setEditing(null)` is ignored. */
  const finishingEdit = useRef(false);

  const setEditing = useCallback(
    (id: string | null, keepEmpty = false) => {
      if (finishingEdit.current) return;
      const previous = editingRef.current;
      // A canvas click or "Done" unmounts inline fields before they blur: blur the focused field
      // of the card being left first, so titles, names and captions commit what was typed.
      if (previous && previous !== id) {
        const active = document.activeElement;
        if (
          active instanceof HTMLElement &&
          active.closest(`[data-el="${CSS.escape(previous)}"]`)
        ) {
          finishingEdit.current = true;
          try {
            active.blur();
          } finally {
            finishingEdit.current = false;
          }
        }
      }
      editingRef.current = id;
      setEditingState(id);
      // One editor per note: its side sheet and the inline editor share the same document.
      if (id) setNoteSheet(null);
      if (previous === id) return;
      noteEditor.current = null;
      if (!id) {
        pendingText.current = null;
        if (previous) restoreEditingFocus(rootRef.current);
      }
      // A note left empty disappears, as on paper. Not an undo step of its own.
      const body = previous ? store.map(previous)?.get('body') : null;
      if (previous && !keepEmpty && body instanceof Y.XmlFragment && isEmpty(body))
        deleteElements(doc, [previous]);
    },
    [store, doc],
  );

  const setNoteEditor = useCallback((editor: Editor | null) => {
    noteEditor.current = editor;
    setEditorVersion((n) => n + 1);
    if (!editor) return;
    if (pendingText.current) editor.commands.insertContent(pendingText.current);
    pendingText.current = null;
  }, []);

  // Only the first closing of a new note deletes it when empty.
  useEffect(() => {
    if (!noteSheet) newNote.current = null;
  }, [noteSheet]);

  // Container size ------------------------------------------------------------
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  /**
   * Viewport fitting a rect in the part of the canvas the floating chrome leaves free: above the
   * toolbar, and beside the navigation and below the header panels when they float over it.
   */
  const fitView = useCallback(
    (r: Rect, padding?: number, maxZoom?: number) => {
      const el = rootRef.current;
      const root = el?.getBoundingClientRect();
      const bar = el?.querySelector('.toolbar')?.getBoundingClientRect();
      const below = root && bar?.height ? Math.max(0, root.bottom - bar.top) : 0;
      const { left, top } = el ? chromeInsets(el) : { left: 0, top: 0 };
      const view = fitRect(r, size.w - left, size.h - below - top, padding, maxZoom);
      return { ...view, x: view.x - left / view.zoom, y: view.y - top / view.zoom };
    },
    [size],
  );

  /** Fits the view to cards just added, the cards in them included. */
  const showCards = useCallback(
    (ids: readonly string[]) => {
      const { byId } = store.getSnapshot();
      const els = ids.map((id) => byId.get(id)).filter((e) => e?.parent === null);
      const bounds = boundsOf(els.filter((e) => e !== undefined).map(liveRect));
      if (bounds) setViewport(fitView(bounds, 64, 1));
    },
    [store, liveRect, setViewport, fitView],
  );

  /** The undoable summary toast after adding many cards at once (#310). */
  const summarize = useCallback(
    (ids: readonly string[], verb?: 'added' | 'pasted', undo: boolean | (() => void) = true) => {
      const { byId, columns } = store.getSnapshot();
      const types = ids.flatMap((id) => {
        const el = byId.get(id);
        return el ? [el.type, ...(columns.get(id) ?? []).map((c) => c.type)] : [];
      });
      setToast({ text: addedSummary(t, i18n.language, types, verb), undo, show: ids, ok: true });
    },
    [store, t, i18n.language],
  );

  // First visit: fit the content once the document has arrived.
  const autoFit = useRef<{ view: Viewport; until: number } | null>(null);
  useEffect(() => {
    if (fitted.current || conn.status !== 'synced' || size.w === 0) return;
    fitted.current = true;
    const bounds = boundsOf(snap.canvas.map(liveRect));
    if (!bounds) return;
    const view = fitView(bounds);
    setViewport(view);
    autoFit.current = { view, until: performance.now() + REFIT_MS };
  }, [conn.status, size, snap, liveRect, setViewport, fitView]);

  // Any touch, click or key on the board ends the first-visit fit: a card growing under the
  // pointer while someone writes must not zoom the view away.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const stop = () => {
      autoFit.current = null;
    };
    root.addEventListener('pointerdown', stop, true);
    root.addEventListener('keydown', stop, true);
    root.addEventListener('wheel', stop, { capture: true, passive: true });
    return () => {
      root.removeEventListener('pointerdown', stop, true);
      root.removeEventListener('keydown', stop, true);
      root.removeEventListener('wheel', stop, true);
    };
  }, []);

  // Columns and scenes are only as tall as estimated until they are drawn and measured: fit again as
  // their heights arrive, unless the view has been moved since.
  // biome-ignore lint/correctness/useExhaustiveDependencies: sizeVersion invalidates measured heights
  useEffect(() => {
    const fit = autoFit.current;
    if (!fit) return;
    if (vp.current !== fit.view || performance.now() > fit.until) {
      autoFit.current = null;
      return;
    }
    const bounds = boundsOf(store.getSnapshot().canvas.map(liveRect));
    if (!bounds) return;
    const view = fitView(bounds);
    if (view.x === fit.view.x && view.y === fit.view.y && view.zoom === fit.view.zoom) return;
    setViewport(view);
    autoFit.current = { view, until: fit.until };
  }, [sizeVersion, store, liveRect, setViewport, fitView]);

  // Others see where we point, what we selected and which card we write in.
  const presence = useLocalPresence(preview ? null : conn.provider);

  useEffect(() => {
    if (conn.schemaTooNew) setEditing(null);
  }, [conn.schemaTooNew, setEditing]);

  // A role change while the board is open: leave the note being written and say why, and
  // publish presence again so the server stamps the new role for the others right away.
  const [nextAccessNotice] = useState(accessNotices);
  useEffect(() => {
    const notice = nextAccessNotice(conn);
    if (!notice) return;
    if (notice.readOnly) setEditing(null);
    presence.flush();
    setToast({
      text: t(notice.readOnly ? 'board.access.readOnly' : 'board.access.editable'),
      undo: false,
    });
  }, [conn, nextAccessNotice, presence, setEditing, t]);
  useEffect(() => {
    presence.selection([...selection], editing);
  }, [presence, selection, editing]);

  useEffect(() => {
    onSelectionChange?.(selection);
  }, [selection, onSelectionChange]);

  useEffect(() => {
    if (!visibleRef) return;
    visibleRef.current = () =>
      size.w > 0 && size.h > 0 ? visibleWorld(vp.current, size.w, size.h) : null;
    return () => {
      visibleRef.current = null;
    };
  }, [visibleRef, size]);

  // Drop selection entries that were deleted (here or by someone else).
  useEffect(() => {
    setSelection((sel) => {
      if ([...sel].every((id) => snap.byId.has(id))) return sel;
      return new Set([...sel].filter((id) => snap.byId.has(id)));
    });
    if (editing && (!snap.byId.has(editing) || snap.byId.get(editing)?.locked || readOnly))
      setEditing(null);
    if (
      cropping &&
      (readOnly ||
        !selection.has(cropping) ||
        snap.byId.get(cropping)?.type !== 'image' ||
        snap.byId.get(cropping)?.locked)
    ) {
      setCropping(null);
    }
    if (
      appearance &&
      (readOnly ||
        !selection.has(appearance) ||
        !snap.byId.has(appearance) ||
        snap.byId.get(appearance)?.locked)
    )
      setAppearance(null);
    if (noteSheet && !snap.byId.has(noteSheet)) setNoteSheet(null);
  }, [snap, editing, setEditing, cropping, readOnly, selection, noteSheet, appearance]);
  // What was open to edit closes when the board becomes read-only.
  useEffect(() => {
    if (!readOnly) return;
    setTagging(null);
    setIconBoard(null);
    setDeletingBoardCard(null);
    setLinkDraft(null);
    setMoveChoice(null);
    setImportingScript(false);
    setRecording(null);
    setMenu(null);
  }, [readOnly]);

  const toWorld = useCallback((clientX: number, clientY: number): Point => {
    const r = rootRef.current?.getBoundingClientRect();
    return screenToWorld(vp.current, { x: clientX - (r?.left ?? 0), y: clientY - (r?.top ?? 0) });
  }, []);

  /** A free spot near the middle of the view, so new cards do not land on each other. */
  /** The part of the board on screen, clear of the floating panels and the toolbar below. */
  const onScreen = useCallback((): Rect => {
    const inset = freeInset.current;
    const from = screenToWorld(vp.current, { x: inset.left + 16, y: Math.max(inset.top, 56) + 16 });
    const to = screenToWorld(vp.current, { x: size.w - 16, y: size.h - 112 });
    return { x: from.x, y: from.y, w: Math.max(0, to.x - from.x), h: Math.max(0, to.y - from.y) };
  }, [size]);
  const center = useCallback(
    (w = 240, h = NEW_HEIGHT): Point => {
      const c = screenToWorld(vp.current, { x: size.w / 2, y: size.h / 2 });
      const rects = store.getSnapshot().canvas.map(liveRect);
      const start = { x: c.x - w / 2, y: c.y - 60 };
      return freeSpot(start, { w, h }, rects, onScreen());
    },
    [size, store, liveRect, onScreen],
  );

  // Edits ---------------------------------------------------------------------

  const select = useCallback((ids: Iterable<string>) => setSelection(new Set(ids)), []);
  useEffect(() => {
    const id = selection.size === 1 ? [...selection][0] : undefined;
    const el = id ? snap.byId.get(id) : undefined;
    setFramePanel((open) => (open ? (el?.type === 'frame' ? el.id : null) : null));
    setStoryPanel((open) =>
      open ? (el?.type === 'character' || el?.type === 'location' ? el.id : null) : null,
    );
  }, [selection, snap.byId]);

  /** An empty board card from the Canvas menu. */
  const insertCanvas = useCallback(
    async (kind: BoardKind = 'board', at?: Point) => {
      if (readOnly) return;
      const pos = place(at ?? center(BOARD_CARD_SIZE.w, BOARD_CARD_SIZE.h));
      try {
        const board = await createBoard(
          projectId,
          boardId,
          t(kind === 'board' ? 'board.board.untitled' : `film.views.${kind}`),
          kind,
        );
        store.undo.stopCapturing();
        if (kind === 'production') {
          // The one Production board, new or back from the trash (decision 0123): its card has
          // the id every client gives it, so the root's own placing never adds a second.
          placeProductionCard(doc, board.id, BOARD_CARD_SIZE, { userId, origin: LOCAL }, pos);
          store.undo.stopCapturing();
          const card = store
            .getSnapshot()
            .canvas.find((el) => el.type === 'board' && el.boardId === board.id);
          if (card) select([card.id]);
          return;
        }
        const card = createElement(
          doc,
          'board',
          pos,
          { boardId: board.id, ...BOARD_CARD_SIZE },
          { userId, origin: LOCAL },
        );
        store.undo.stopCapturing();
        select([card.id]);
        setEditing(card.id);
      } catch (err) {
        // Another person made it a moment ago: open theirs.
        const other =
          err instanceof RequestError &&
          err.status === 409 &&
          typeof err.details === 'object' &&
          err.details !== null &&
          'boardId' in err.details &&
          typeof err.details.boardId === 'string'
            ? err.details.boardId
            : null;
        if (other) {
          void refreshBoards(projectId);
          onOpenBoard(other);
          return;
        }
        setToast({ text: t('board.errors.boardCreate'), undo: false, error: true });
      }
    },
    [
      readOnly,
      center,
      place,
      t,
      projectId,
      boardId,
      userId,
      store,
      doc,
      select,
      setEditing,
      onOpenBoard,
    ],
  );
  // The project's live Production board: the Canvas menu opens it instead (decision 0123).
  const production = productionOf(boards);

  const [importingScript, setImportingScript] = useState(false);
  const [detectedScripts, setDetectedScripts] = useState<
    Record<string, { name: string; script: Script }>
  >({});
  const [scriptHint, setScriptHint] = useState<string | null>(null);
  const [initialScript, setInitialScript] = useState<
    { name: string; script: Script } | undefined
  >();
  const openDetectedScript = useCallback(
    (id: string) => {
      setInitialScript(detectedScripts[id]);
      setScriptHint(null);
      setImportingScript(true);
    },
    [detectedScripts],
  );
  // Drop cached upload heights and parsed screenplays once their cards are removed from the board.
  useEffect(() => {
    for (const id of uploadHeights.current.keys()) {
      if (!snap.byId.has(id)) uploadHeights.current.delete(id);
    }
    setDetectedScripts((prev) => {
      const keys = Object.keys(prev);
      if (keys.length === 0 || keys.every((id) => snap.byId.has(id))) return prev;
      const next: Record<string, { name: string; script: Script }> = {};
      for (const id of keys) {
        const entry = prev[id];
        if (entry && snap.byId.has(id)) next[id] = entry;
      }
      return next;
    });
  }, [snap.byId]);
  /** Where the voice note being recorded will go (#327), while the recorder is open. */
  const [recording, setRecording] = useState<Point | null>(null);
  // Scenes live in storyboards (decision 0140) -----------------------------------------------
  const boardKind = boards?.find((b) => b.id === boardId)?.kind;
  const storyboards = useMemo(
    () => (boards ?? []).filter((b) => b.kind === 'storyboard'),
    [boards],
  );
  /** The loose scenes of an ordinary board; a storyboard's old canvas holds its own. */
  const looseScenes = useMemo(
    () => (boardKind === 'board' ? scenesOf([...snap.byId.values()]) : []),
    [boardKind, snap],
  );
  const movesScenes =
    !readOnly && !guest && !preview && conn.status === 'synced' && offers('tools', 'scene');
  const [scenesAnswered, setScenesAnswered] = useState(() =>
    loadScenesNoticeAnswered(userId, boardId),
  );
  useEffect(() => setScenesAnswered(loadScenesNoticeAnswered(userId, boardId)), [userId, boardId]);
  const answerScenesNotice = useCallback(() => {
    saveScenesNoticeAnswered(userId, boardId);
    setScenesAnswered(true);
  }, [userId, boardId]);
  const [moveChoice, setMoveChoice] = useState<MoveScenesChoice | null>(null);
  // Kept per board for the page, not by this canvas: see sceneMoveGate.
  const moveBusy = useSceneMoveBusy(boardId);
  const [moveError, setMoveError] = useState<string | null>(null);
  useEffect(() => {
    onLooseScenes?.(movesScenes ? looseScenes.length : 0);
  }, [onLooseScenes, movesScenes, looseScenes.length]);
  /**
   * One move, its planning or its Undo at a time (decision 0141): the notice, the ⋯ menu, the
   * dialog and Undo all check it synchronously, before any await; `moveBusy` mirrors it.
   */
  const moveGate = useMemo(() => sceneMoveGate(boardId), [boardId]);
  const claimMove = useCallback(() => moveGate.claim(), [moveGate]);
  const releaseMove = useCallback(() => moveGate.release(), [moveGate]);

  /** Moves the scenes, then says where they went and what stayed, with Undo. */
  const runSceneMove = useCallback(
    async (target: SceneTarget, only?: ReadonlySet<string>, fromDialog = false) => {
      if (!claimMove()) return;
      setMoveError(null);
      const splitText = (split: SceneSplit | null, title: string) =>
        split
          ? t(
              split.comments === 'here'
                ? 'scenesMove.splitHere'
                : split.comments === 'there'
                  ? 'scenesMove.splitThere'
                  : 'scenesMove.splitUnknown',
              { count: split.scenes, title },
            )
          : '';
      try {
        const result = await moveScenes({
          doc,
          projectId,
          boardId,
          userId,
          boards,
          target,
          only,
          // Where the scenes were, clear of the cards that stay (a card is taller than a scene).
          spot: (at, leaving) =>
            place(
              freeSpot(
                at,
                BOARD_CARD_SIZE,
                store
                  .getSnapshot()
                  .canvas.filter((e) => e.type !== 'arrow' && !leaving.has(e.id))
                  .map((e) => store.rectOf(e)),
              ),
            ),
          measure: (card) => store.rectOf(card),
          // A colleague's change that arrived late followed the scenes (decision 0140).
          onLate: ({ scenes, lost }) =>
            setToast({
              text: [
                t('scenesMove.late', { count: scenes }),
                lost ? t('scenesMove.lateLost', { count: lost }) : '',
              ]
                .filter(Boolean)
                .join(' '),
              undo: false,
              ...(lost ? { error: true } : { ok: true }),
            }),
        });
        setMoveChoice(null);
        const {
          plan,
          storyboard,
          moved,
          changed,
          copiesKept,
          emptyStoryboard,
          dataMoved,
          guestsUnreached,
          split,
        } = result;
        // Without the server moving its data, scenes with comments stay (decision 0140).
        const tied = elementDataMoves();
        // What went, what changed on the board meanwhile, and what stays for the server's data.
        const parts = [
          storyboard
            ? t('scenesMove.moved', {
                scenes: t('screenplay.scenes', { count: moved }),
                title: storyboard.title,
              })
            : '',
          storyboard && dataMoved ? t('scenesMove.dataMoved') : '',
          guestsUnreached ? t('scenesMove.guests', { count: guestsUnreached }) : '',
          changed ? t('scenesMove.changed', { count: changed }) : '',
          copiesKept ? t('scenesMove.copiesKept', { count: copiesKept }) : '',
          splitText(split, storyboard?.title ?? target.title),
          plan.stay.length
            ? t(
                storyboard || changed
                  ? tied
                    ? 'scenesMove.stayTied'
                    : 'scenesMove.stay'
                  : tied
                    ? 'scenesMove.noneTied'
                    : 'scenesMove.none',
                { count: plan.stay.length },
              )
            : '',
          emptyStoryboard ? t('scenesMove.empty', { title: emptyStoryboard }) : '',
        ].filter(Boolean);
        if (parts.length === 0) return;
        setToast({
          text: parts.join(' '),
          ok: !!storyboard && !changed,
          undo: storyboard
            ? () => {
                if (!claimMove()) return;
                void result
                  .undo()
                  .then(({ stayed, emptyStoryboard: empty, split: apart }) => {
                    const text = [
                      splitText(apart, storyboard.title),
                      stayed
                        ? t(tied ? 'scenesMove.undoChanged' : 'scenesMove.undoPartial', {
                            count: stayed,
                            title: storyboard.title,
                          })
                        : '',
                      empty ? t('scenesMove.empty', { title: empty }) : '',
                    ]
                      .filter(Boolean)
                      .join(' ');
                    if (text) setToast({ text, undo: false, ...(apart ? { error: true } : {}) });
                  })
                  .catch((error) =>
                    setToast({
                      // Scenes left in both places say where their comments are (0141).
                      text:
                        error instanceof SceneMoveError && error.split
                          ? splitText(error.split, storyboard.title)
                          : t('scenesMove.undoFailed', { title: storyboard.title }),
                      undo: false,
                      error: true,
                    }),
                  )
                  .finally(releaseMove);
              }
            : false,
          ...(result.cardId ? { show: [result.cardId] } : {}),
        });
      } catch (error) {
        // A storyboard made for it stays, empty: say so, never delete it (decision 0140).
        const empty = error instanceof SceneMoveError ? error.emptyStoryboard : null;
        const split = error instanceof SceneMoveError ? error.split : null;
        // Scenes left apart from their comments, or in both places, say where (0141).
        const text = split
          ? splitText(split, target.title)
          : empty
            ? `${t('scenesMove.failed')} ${t('scenesMove.empty', { title: empty })}`
            : t('scenesMove.failed');
        if (fromDialog) setMoveError(text);
        else setToast({ text, undo: false, error: true });
      } finally {
        releaseMove();
      }
    },
    [doc, projectId, boardId, userId, boards, t, place, store, claimMove, releaseMove],
  );
  /** "Move to a storyboard": asks where only when the project has several (decision 0140). */
  const startSceneMove = useCallback(async () => {
    const gate = moveGate;
    if (gate.busy) return;
    answerScenesNotice();
    const elements = [...store.getSnapshot().byId.values()];
    const scenes = scenesOf(elements);
    const at = scenes.length
      ? { x: Math.min(...scenes.map((e) => e.x)), y: Math.min(...scenes.map((e) => e.y)) }
      : { x: 0, y: 0 };
    const title = storyboardName(elements, at, t('film.views.storyboard'));
    const [only] = storyboards;
    if (storyboards.length < 2)
      return runSceneMove(only ? { id: only.id, title: only.title } : { title, new: true });
    if (!claimMove()) return;
    try {
      const plan = planSceneMove(doc, await moveHolds(boardId, boards));
      if (plan.ids.length === 0) {
        setToast({
          text: t(elementDataMoves() ? 'scenesMove.noneTied' : 'scenesMove.none', {
            count: plan.stay.length,
          }),
          undo: false,
        });
        return;
      }
      setMoveError(null);
      setMoveChoice({
        storyboards: storyboards.map((b) => ({ id: b.id, title: b.title })),
        initial: defaultStoryboard(storyboards, loadLastStoryboard(userId, projectId)),
        newTitle: title,
        scenes: plan.scenes.length,
        frames: plan.frames,
        stay: plan.stay.length,
      });
    } catch {
      setToast({ text: t('scenesMove.failed'), undo: false, error: true });
    } finally {
      releaseMove();
    }
  }, [
    moveGate,
    claimMove,
    releaseMove,
    answerScenesNotice,
    store,
    storyboards,
    runSceneMove,
    doc,
    boardId,
    boards,
    userId,
    projectId,
    t,
  ]);
  // The board's ⋯ menu asks with ?moveScenes=1.
  const [moveParam, takeMoveParam] = useTakeParam('moveScenes');
  useEffect(() => {
    if (!moveParam || !movesScenes) return;
    takeMoveParam();
    void startSceneMove();
  }, [moveParam, movesScenes, takeMoveParam, startSceneMove]);

  /**
   * A new scene in a storyboard, which then opens on it (decision 0140); without one, a new
   * storyboard with its card at `at`.
   */
  const newSceneIn = useCallback(
    async (storyboardId: string | null, at: Point) => {
      if (readOnly) return;
      try {
        let id = storyboardId;
        if (!id) {
          id = (await createBoard(projectId, boardId, t('film.views.storyboard'), 'storyboard')).id;
          store.undo.stopCapturing();
          createElement(
            doc,
            'board',
            at,
            { boardId: id, ...BOARD_CARD_SIZE },
            { userId, origin: LOCAL },
          );
          store.undo.stopCapturing();
          void refreshBoards(projectId);
        }
        const sceneId = await addSceneTo(id, userId);
        onOpenBoard(id, 'storyboard', sceneId);
      } catch {
        setToast({ text: t('scenesMove.newSceneFailed'), undo: false, error: true });
      }
    },
    [readOnly, projectId, boardId, t, store, doc, userId, onOpenBoard],
  );

  /**
   * Storyboard off (decision 0121): the scenes arrive on this board as cards, and once per
   * person one line says what Storyboard would do, with Turn on, which moves them into a new
   * storyboard named after the script (decision 0140).
   */
  const insertScenes = useCallback(
    (plan: ImportPlan) => {
      if (readOnly) return;
      store.undo.stopCapturing();
      const created = applyImport(doc, plan, { userId, origin: LOCAL });
      store.undo.stopCapturing();
      const scenes = t('screenplay.scenes', { count: plan.scenes.length });
      if (takeModuleNotice('storyboard')) {
        setToast({
          text: t('modules.notice.storyboard', { scenes }),
          // Many cards just landed on the board: the notice can take them back, like the plain one.
          undo: true,
          action: {
            label: t('modules.turnOn'),
            run: () => {
              setToast(null);
              void setModule('storyboard', true)
                .then(() =>
                  runSceneMove(
                    { title: storyboardTitle(plan, t('screenplay.untitled')), new: true },
                    new Set(created.map((scene) => scene.id)),
                  ),
                )
                .catch(() => setToast({ text: t('modules.failed'), undo: false, error: true }));
            },
          },
        });
        return;
      }
      setToast({
        text: t('screenplay.importedScenes', { scenes }),
        undo: true,
        show: created.map((scene) => scene.id),
        ok: true,
      });
    },
    [readOnly, store, doc, userId, t, runSceneMove],
  );
  /** A storyboard card from a screenplay: the board is filled in the background. */
  const insertScreenplay = useCallback(
    async (plan: ImportPlan) => {
      if (readOnly) return;
      const board = await createScreenplayStoryboard(
        projectId,
        boardId,
        plan,
        t('screenplay.untitled'),
        userId,
      );
      store.undo.stopCapturing();
      const card = createElement(
        doc,
        'board',
        place(center(BOARD_CARD_SIZE.w, BOARD_CARD_SIZE.h)),
        { boardId: board.id, ...BOARD_CARD_SIZE },
        { userId, origin: LOCAL },
      );
      store.undo.stopCapturing();
      select([card.id]);
      setToast({
        text: t('screenplay.imported', {
          scenes: t('screenplay.scenes', { count: plan.scenes.length }),
          frames: t('screenplay.framesCount', { count: plan.frameCount }),
        }),
        undo: () => {
          // The API trashes the generated board and its contents; the uploaded file stays.
          void api
            .delete(`/boards/${board.id}`)
            .then(async () => {
              store.undo.stopCapturing();
              deleteElements(doc, [card.id], LOCAL);
              store.undo.stopCapturing();
              await refreshBoards(projectId);
            })
            .catch(() => setToast({ text: t('screenplay.failed'), undo: false, error: true }));
        },
        show: [card.id],
        ok: true,
      });
    },
    [readOnly, projectId, boardId, t, userId, store, doc, center, place, select],
  );

  const add = useCallback(
    async (type: ToolType, at?: Point) => {
      if (readOnly) return;
      const pos = place(
        at ?? center(DEFAULT_WIDTH[type as Element['type']] ?? 240, NEW_SHORT[type] ?? NEW_HEIGHT),
      );
      const opts = { userId, origin: LOCAL };
      store.undo.stopCapturing();
      let created: Element | null = null;
      switch (type) {
        case 'note':
          created = createElement(doc, 'note', pos, {}, opts);
          pendingText.current = '';
          break;
        case 'todo':
          created = createElement(doc, 'todo', pos, { items: [] }, opts);
          break;
        case 'column':
          created = createElement(doc, 'column', pos, { title: '' }, opts);
          break;
        case 'section':
          created = createElement(doc, 'section', pos, { title: '', size: 'M', bold: true }, opts);
          break;
        case 'table':
          created = createElement(doc, 'table', pos, { ...newTable(3, 3), header: true }, opts);
          break;
        case 'plan':
          // Opens in its editor, like a new note.
          created = createElement(doc, 'plan', pos, {}, opts);
          break;
        case 'color':
          created = createElement(doc, 'color', pos, { hex: '#808086' }, opts);
          break;
        case 'link':
          setLinkDraft({ at: pos });
          return;
        case 'map':
          setLinkDraft({ at: pos, map: true });
          return;
        case 'image':
          pendingImageAt.current = pos;
          fileInput.current?.click();
          return;
        case 'board':
        case 'storyboard':
          // The same as choosing Board or Storyboard in the Canvas menu.
          return insertCanvas(type, pos);
        case 'frame':
          created = createElement(doc, 'frame', pos, {}, opts);
          select([created.id]);
          setFramePanel(created.id);
          return;
        case 'scene':
          // On an ordinary board a scene goes to a storyboard (decision 0140); a storyboard's old
          // canvas is the storyboard.
          if (boardKind !== 'storyboard') {
            if (storyboards.length > 1)
              setMenu({ x: size.w / 2, y: size.h / 2, at: pos, origin: null, storyboards: true });
            else void newSceneIn(storyboards[0]?.id ?? null, pos);
            return;
          }
          created = addScene(doc, {}, opts, pos);
          break;
        case 'character':
        case 'location':
          // Named in the side sheet, which opens on the new card.
          created = createElement(doc, type, pos, { name: '' }, opts);
          select([created.id]);
          setStoryPanel(created.id);
          return;
      }
      if (created) {
        select([created.id]);
        if (type === 'note' && isPhone && NOTE_TEXT_PX * vp.current.zoom < READABLE_PX) {
          setEditing(null);
          pendingText.current = null;
          newNote.current = created.id;
          setNoteSheet(created.id);
        } else setEditing(created.id);
      }
    },
    [
      readOnly,
      center,
      place,
      userId,
      store,
      doc,
      select,
      setEditing,
      insertCanvas,
      boardKind,
      storyboards,
      size,
      newSceneIn,
      isPhone,
    ],
  );

  /** Read after a wait: the role may have changed meanwhile. */
  const viewer = useRef(readOnly);
  viewer.current = readOnly;
  /** Heights of the cards made by uploads, by id: until its file is read a card shows as 4:3. */
  const uploadHeights = useRef(new Map<string, number>());
  /** A card and its rect, with the height it will have if its file is still being read. */
  const futureRect = useCallback(
    (el: Element) => {
      const asset = 'assetId' in el && el.assetId ? getCachedAsset(el.assetId) : 'missing';
      const reading =
        !asset || (asset !== 'missing' && ['pending', 'processing'].includes(asset.status));
      if (!reading && uploadHeights.current.has(el.id)) uploadHeights.current.delete(el.id);
      const rect = liveRect(el);
      return { ...rect, h: (reading && uploadHeights.current.get(el.id)) || rect.h, id: el.id };
    },
    [liveRect],
  );

  const uploadFiles = useCallback(
    async (files: File[], at: Point, verb?: 'added' | 'pasted', dropped = false) => {
      if (readOnly) return;
      const max = instance?.limits.uploadMaxBytes ?? 0;
      const tooBig = max > 0 ? files.filter((f) => f.size > max) : [];
      if (tooBig.length > 0) {
        setToast({
          text: t('board.errors.tooBig', { name: tooBig[0]?.name }),
          undo: false,
          error: true,
        });
      }
      const accepted = files.filter((f) => !tooBig.includes(f));
      // Several files: once each has its card or failed, one toast sums them up (#310). Each
      // card is its own undo step, as it arrives when its upload ends, so Undo removes them all.
      const created: string[] = [];
      let pending = accepted.length > 1 ? accepted.length : 0;
      const settled = () => {
        if (--pending !== 0 || created.length === 0 || viewer.current) return;
        summarize(created, verb, () => {
          store.undo.stopCapturing();
          deleteElements(doc, created, LOCAL);
          store.undo.stopCapturing();
        });
      };
      const heights = await cardHeights(accepted);
      // The board closed or the role changed meanwhile. Another view of the same board keeps the
      // document open: the files still go in.
      const closed = () => doc.isDestroyed || viewer.current;
      if (closed()) return;
      // Dropped at a point, they start there; added otherwise, they come into view.
      const area = dropped ? undefined : onScreen();
      const spots =
        accepted.length > 1
          ? groupSpots(at, heights, store.getSnapshot().canvas.map(futureRect), area, place)
          : [place(at)];
      // The cards on the board now: a card made later in a planned spot is checked against them.
      const before = new Set(store.getSnapshot().canvas.map((el) => el.id));
      accepted.forEach((file, i) => {
        const pos = spots[i] ?? at;
        const type = file.type.startsWith('image/') && !isDesignFile(file.name) ? 'image' : 'file';
        const detection = type === 'file' ? detectScreenplay(file) : Promise.resolve(null);
        const rememberScript = (id: string) => {
          void detection.then((script) => {
            if (!script || !store.map(id)) return;
            setDetectedScripts((previous) => ({ ...previous, [id]: { name: file.name, script } }));
            setScriptHint(id);
          });
        };
        startUpload({
          file,
          projectId,
          boardId,
          onAsset: (assetId) => {
            if (closed()) return settled();
            // Resuming an upload from an earlier attempt: its card is already on the board.
            let card: Element | undefined;
            for (const e of store.getSnapshot().byId.values()) {
              if ((e.type === 'image' || e.type === 'file') && e.assetId === assetId) {
                card = e;
                break;
              }
            }
            if (card) {
              rememberScript(card.id);
              if (i === 0) select([card.id]);
              settled();
              return;
            }
            // Another upload or a collaborator may have taken the spot since it was planned.
            const cards = store.getSnapshot().canvas.map(futureRect);
            const size = { w: DEFAULT_WIDTH[type], h: heights[i] ?? NEW_HEIGHT };
            const spot = claimSpot(pos, size, cards, before, onScreen());
            const el = createElement(
              doc,
              type,
              spot === pos ? pos : place(spot),
              { assetId },
              { userId, origin: LOCAL },
            );
            store.undo.stopCapturing();
            if (i === 0) select([el.id]);
            created.push(el.id);
            uploadHeights.current.set(el.id, size.h);
            rememberScript(el.id);
            settled();
          },
          onFailed: (assetId, refused) => {
            if (!assetId && !refused)
              setToast({
                text: t('board.errors.upload', { name: file.name }),
                undo: false,
                error: true,
              });
            settled();
          },
          onCancelled: (assetId) => {
            if (!assetId) return settled();
            // No undo step: Undo must not bring back a card whose file no longer exists.
            const gone: string[] = [];
            for (const e of store.getSnapshot().byId.values()) {
              if ((e.type === 'image' || e.type === 'file') && e.assetId === assetId)
                gone.push(e.id);
            }
            for (const id of gone) uploadHeights.current.delete(id);
            deleteElements(doc, gone);
            created.splice(0, created.length, ...created.filter((id) => !gone.includes(id)));
          },
        });
      });
    },
    [
      readOnly,
      projectId,
      boardId,
      doc,
      userId,
      store,
      select,
      t,
      instance,
      place,
      summarize,
      futureRect,
      onScreen,
    ],
  );

  /** A map card from a map link or a typed address; the server finds the place and its map. */
  const addMap = useCallback(
    (at: Point, from: MapSource) => {
      const fields =
        'url' in from
          ? { name: '', url: from.url }
          : {
              name: from.place.name,
              address: from.query,
              lat: from.place.lat,
              lon: from.place.lon,
              zoom: from.place.zoom,
            };
      const el = createElement(doc, 'map', at, fields, { userId, origin: LOCAL });
      select([el.id]);
      void fillMapPreview(
        doc,
        el.id,
        projectId,
        boardId,
        'url' in from
          ? from
          : {
              url: `https://www.openstreetmap.org/?mlat=${from.place.lat}&mlon=${from.place.lon}#map=${from.place.zoom}/${from.place.lat}/${from.place.lon}`,
            },
      ).then((found) => {
        if (!found) setToast({ text: t('board.map.notFound'), undo: false });
      });
    },
    [doc, userId, select, projectId, boardId, t],
  );

  const addText = useCallback(
    (text: string, where: Point) => {
      const trimmed = text.trim();
      if (!trimmed || readOnly) return;
      const opts = { userId, origin: LOCAL };
      const at = place(where);
      if (/^https?:\/\/\S+$/i.test(trimmed) && isMapLink(trimmed)) {
        addMap(at, { url: trimmed });
        return;
      }
      if (/^https?:\/\/\S+$/i.test(trimmed)) {
        const el = createElement(doc, 'link', at, { url: trimmed }, opts);
        select([el.id]);
        void fillLinkPreview(doc, el.id, projectId, boardId, trimmed);
        return;
      }
      const el = createElement(doc, 'note', at, {}, opts);
      doc.transact(() => {
        const body = store.map(el.id)?.get('body');
        if (body instanceof Y.XmlFragment) fillFragment(body, trimmed);
      }, LOCAL);
      select([el.id]);
    },
    [readOnly, userId, doc, store, select, projectId, boardId, place, addMap],
  );

  const deleteCards = useCallback(
    (ids: ReadonlySet<string>) => {
      if (readOnly || ids.size === 0) return;
      const count = deleteStep(store, ids);
      // A set plan kept them all: the selection stays, and the toast says why.
      if (count === null) {
        notify(t('board.planBaseKept'));
        return;
      }
      setSelection(EMPTY_SET);
      if (count > 0) setToast({ text: t('board.deleted', { count }), undo: true });
    },
    [readOnly, store, t, notify],
  );

  const removeSelection = useCallback(() => {
    if (readOnly || selection.size === 0) return;
    if (selection.size === 1) {
      const [id] = selection;
      const el = id ? snap.byId.get(id) : undefined;
      if (el?.type === 'board' && !el.locked) {
        const target = boards?.find((b) => b.id === el.boardId);
        if (target && canDeleteBoard(target)) {
          setDeletingBoardCard({ cardId: el.id, board: target });
          return;
        }
      }
    }
    deleteCards(selection);
  }, [readOnly, selection, snap.byId, boards, deleteCards]);

  /** Set plan off (decision 0121): plans are not copied, said with Turn on once per person. */
  const plansNotCopied = useCallback(
    (undo = false) => {
      if (!takeModuleNotice('plan')) {
        setToast({ text: t('modules.offLine', { name: t('modules.names.plan') }), undo });
        return;
      }
      setToast({
        text: t('modules.notice.plan'),
        undo,
        action: { label: t('modules.turnOn'), run: () => turnOnModule('plan') },
      });
    },
    [t, turnOnModule],
  );
  const duplicate = useCallback(() => {
    if (readOnly || selection.size === 0) return;
    const ids = [...selection].filter((id) => !plansOff || snap.byId.get(id)?.type !== 'plan');
    const data = plansOff ? copyElements(doc, ids) : null;
    // A column holding a plan is copied without it.
    const rest = data && withoutPlans(data);
    if (data && rest !== data) {
      const free = rest?.elements.filter((el) => el.parent === null) ?? [];
      const at = {
        x: Math.min(...free.map((el) => el.x)) + 24,
        y: Math.min(...free.map((el) => el.y)) + 24,
      };
      store.undo.stopCapturing();
      if (rest) select(pasteElements(doc, rest, at, { userId, origin: LOCAL }).ids);
      store.undo.stopCapturing();
    } else if (ids.length > 0) select(duplicateInStore(store, ids, userId));
    if (ids.length < selection.size || rest !== data) plansNotCopied(ids.length > 0);
  }, [readOnly, selection, snap, store, userId, select, plansOff, doc, plansNotCopied]);

  const onlySelected = selection.size === 1 ? [...selection][0] : undefined;
  /** Cards the Arrange commands can move: on the canvas, unlocked, not arrows. */
  const arrangeable = useMemo(() => {
    let count = 0;
    for (const id of selection) {
      const el = snap.byId.get(id);
      if (el && el.parent === null && !el.locked && el.type !== 'arrow') count += 1;
    }
    return count;
  }, [selection, snap.byId]);

  const toggleLock = useCallback(() => {
    if (readOnly || selection.size === 0) return;
    const els = [...selection].map((id) => snap.byId.get(id)).filter((e) => e !== undefined);
    const lock = els.some((e) => !e.locked);
    updateElements(
      doc,
      els.map((e) => ({ id: e.id, patch: { locked: lock ? true : undefined } })),
      LOCAL,
    );
  }, [readOnly, selection, snap, doc]);

  const [tidyGap, setTidyGapState] = useState<TidyGap>(() => loadTidyGap(userId));
  const setTidyGap = useCallback(
    (gap: TidyGap) => {
      setTidyGapState(gap);
      saveTidyGap(userId, gap);
    },
    [userId],
  );
  /**
   * A mosaic just made: notes reflow at their new width, so their columns are stacked again as
   * their real heights arrive, for a moment, in the same undo step.
   */
  const pendingTidy = useRef<{
    groups: string[][];
    top: number;
    gap: number;
    until: number;
  } | null>(null);

  /**
   * Cards to ease from where they were drawn to their new place once the document change is
   * rendered (arrange commands, a drop onto the grid): previous world positions by id.
   */
  const pendingEase = useRef<{ from: Map<string, Point>; at: number } | null>(null);

  /** How a card's height follows a new width when the selection is tidied up. */
  const arrangeItem = useCallback(
    (el: Element): ArrangeItem => {
      const rect = store.rectOf(el);
      const media = rootRef.current
        ?.querySelector<HTMLElement>(`.card[data-el="${CSS.escape(el.id)}"]`)
        ?.querySelector<HTMLElement>('.card__media')?.offsetHeight;
      // Images keep the ratio of their picture, a caption under it does not scale.
      if (el.type === 'image' || el.type === 'frame' || el.type === 'plan')
        return { ...rect, fit: 'ratio', fixed: media ? Math.max(0, rect.h - media) : 0 };
      return { ...rect, fit: el.h !== undefined || el.type === 'color' ? 'ratio' : 'content' };
    },
    [store],
  );

  /** Align, distribute or tidy up the selected cards on the canvas; one undo step each. */
  const arrange = useCallback(
    (how: ArrangeCommand) => {
      if (readOnly) return;
      const els = [...selection]
        .map((id) => snap.byId.get(id))
        .filter((e): e is Element => !!e && e.parent === null && !e.locked && e.type !== 'arrow');
      if (els.length < 2) return;
      const rects = els.map((e) => store.rectOf(e));
      let next: Rect[];
      pendingTidy.current = null;
      if (how === 'mosaic' || how === 'rows') {
        const bounds = boundsOf(rects);
        if (!bounds) return;
        // With the magnet on, the tidied block starts on the grid.
        const origin = magnetRef.current ? snapPoint(bounds, GRID) : { x: bounds.x, y: bounds.y };
        const gap = TIDY_GAPS[tidyGap];
        const items = els.map(arrangeItem);
        const tidy =
          how === 'mosaic' ? tidyMosaic(items, gap, { origin }) : tidyRows(items, gap, { origin });
        next = tidy.rects;
        if (how === 'mosaic')
          pendingTidy.current = {
            groups: tidy.groups.map((g) => g.flatMap((i) => (els[i] ? [els[i].id] : []))),
            top: origin.y,
            gap,
            until: performance.now() + 1000,
          };
      } else {
        const moved =
          how === 'distributeX' || how === 'distributeY'
            ? distributeRects(rects, how === 'distributeX' ? 'x' : 'y')
            : alignRects(rects, how);
        next = rects.map((r, i) => ({ ...r, x: moved[i]?.x ?? r.x, y: moved[i]?.y ?? r.y }));
      }
      const placed = new Map(els.map((e, i) => [e.id, next[i] ?? rects[i]] as const));
      pendingEase.current = easeFrom(els.map((e) => [e.id, { x: e.x, y: e.y }] as const));
      store.undo.stopCapturing();
      doc.transact(() => {
        updateElements(
          doc,
          els.map((e, i) => {
            const r = next[i] ?? rects[i];
            const patch: Record<string, number> = {
              x: Math.round(r?.x ?? e.x),
              y: Math.round(r?.y ?? e.y),
            };
            // Tidying resizes: the width always, the height only where it is set, else it
            // follows the content (an image's picture, a note's text).
            if (r && r.w !== e.w) patch.w = Math.round(r.w);
            if (r && e.h !== undefined && e.type !== 'link') patch.h = Math.round(r.h);
            return { id: e.id, patch };
          }),
          LOCAL,
        );
        // The store updates after this transaction; attached arrows need the new rects now.
        refreshArrows(
          doc,
          arrowsOf(),
          els.map((e) => e.id),
          (id) => placed.get(id) ?? cardRect(id),
          LOCAL,
        );
      }, LOCAL);
      if (!pendingTidy.current) store.undo.stopCapturing();
    },
    [readOnly, selection, snap, store, doc, arrowsOf, cardRect, tidyGap, arrangeItem],
  );

  const selectedFrameId =
    onlySelected && snap.byId.get(onlySelected)?.type === 'frame' ? onlySelected : null;
  // A mosaic's notes measured at their new width: stack their columns again with the same gap.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only new measured heights restack the mosaic
  useEffect(() => {
    const plan = pendingTidy.current;
    if (!plan) return;
    if (performance.now() > plan.until) {
      pendingTidy.current = null;
      store.undo.stopCapturing();
      return;
    }
    const { byId } = store.getSnapshot();
    const ids = plan.groups.flat();
    const els = ids.map((id) => byId.get(id));
    if (els.some((e) => !e || e.parent !== null)) {
      pendingTidy.current = null;
      return;
    }
    const index = new Map(ids.map((id, i) => [id, i]));
    const tops = stackColumns(
      plan.groups.map((g) => g.map((id) => index.get(id) ?? 0)),
      els.map((e) => (e ? store.heightOf(e) : 0)),
      plan.top,
      plan.gap,
    );
    const placed = new Map<string, Rect>();
    const changes = els.flatMap((e, i) => {
      const y = tops[i];
      if (!e || y === undefined || !Number.isFinite(y) || y === e.y) return [];
      placed.set(e.id, { ...store.rectOf(e), y });
      return [{ id: e.id, patch: { y } }];
    });
    if (changes.length === 0) return;
    pendingEase.current = easeFrom(
      changes.flatMap(({ id }) => {
        const el = byId.get(id);
        return el ? [[id, { x: el.x, y: el.y }] as const] : [];
      }),
    );
    doc.transact(() => {
      updateElements(doc, changes, LOCAL);
      refreshArrows(doc, arrowsOf(), ids, (id) => placed.get(id) ?? cardRect(id), LOCAL);
    }, LOCAL);
  }, [sizeVersion]);
  // Moved cards ease from where they were drawn to their new place, once it is in the DOM and
  // before it is painted; the document already holds the final positions.
  useLayoutEffect(() => {
    const pending = pendingEase.current;
    if (!pending) return;
    pendingEase.current = null;
    // Only the render of the change itself: a stale plan (nothing moved) is dropped.
    if (performance.now() - pending.at > 500) return;
    const { byId } = snap;
    easeCards(rootRef.current, pending.from, (id) => {
      const el = byId.get(id);
      return el && el.parent === null ? { x: el.x, y: el.y } : undefined;
    });
  }, [snap]);

  // Undoing the mosaic must not be stacked into it again.
  useEffect(() => {
    const stop = () => {
      pendingTidy.current = null;
    };
    store.undo.on('stack-item-popped', stop);
    return () => store.undo.off('stack-item-popped', stop);
  }, [store]);

  const groupIntoColumn = useCallback(() => {
    const els = [...selection]
      .map((id) => snap.byId.get(id))
      .filter(
        (e): e is Element => !!e && e.parent === null && !isContainer(e) && e.type !== 'arrow',
      );
    const bounds = boundsOf(els.map((e) => store.rectOf(e)));
    if (!bounds) return;
    store.undo.stopCapturing();
    doc.transact(() => {
      const col = createElement(
        doc,
        'column',
        { x: bounds.x, y: bounds.y },
        { title: '' },
        { userId, origin: LOCAL },
      );
      const ordered = [...els].sort((a, b) => a.y - b.y || a.x - b.x).map((e) => e.id);
      moveIntoParent(doc, ordered, col.id, 0, LOCAL);
      select([col.id]);
      setEditing(col.id);
    }, LOCAL);
  }, [selection, snap, store, doc, userId, select, setEditing]);

  const zoomTo = useCallback(
    (to: 'in' | 'out' | 'reset' | 'fit' | 'selection') => {
      const mid = { x: size.w / 2, y: size.h / 2 };
      if (to === 'in' || to === 'out') {
        setViewport((v) =>
          bound(zoomAt(v, mid, nextZoomStep(v.zoom, to === 'in' ? 1 : -1)), false),
        );
      } else if (to === 'reset') {
        setViewport((v) => bound(zoomAt(v, mid, 1), false));
      } else {
        const els =
          to === 'selection'
            ? [...selection].map((id) => snap.byId.get(id)).filter((e) => e?.parent === null)
            : snap.canvas;
        const bounds = boundsOf(els.filter((e) => e !== undefined).map(liveRect));
        if (bounds) setViewport(fitView(bounds, 64, to === 'selection' ? 2 : 1));
      }
    },
    [size, selection, snap, liveRect, setViewport, fitView, bound],
  );

  const paletteExtra = useMemo<PaletteAction[]>(() => {
    const extra: PaletteAction[] = [];
    if (arrangeable >= 2) {
      const action = (
        how: ArrangeCommand,
        icon: IconName,
        label: string,
        hint?: string,
      ): PaletteAction => ({
        id: `arrange-${how}`,
        label,
        hint,
        group: 'selection',
        icon,
        run: () => arrange(how),
      });
      extra.push(
        action('mosaic', 'mosaic', t('board.arrange.mosaic'), '⇧T'),
        action('rows', 'rows', t('board.arrange.rows')),
        ...ALIGN_ITEMS.map(({ how, icon }) => action(how, icon, t(`board.align.${how}`))),
        ...(arrangeable > 2
          ? [
              action('distributeX', 'distribute', t('board.arrange.distributeX')),
              action('distributeY', 'distributeVertical', t('board.arrange.distributeY')),
            ]
          : []),
      );
    }
    const mod = isMac() ? '⌘' : 'Ctrl+';
    extra.push(
      {
        id: 'undo',
        label: t('board.palette.undo'),
        hint: `${mod}Z`,
        group: 'edit',
        icon: 'undo',
        run: () => store.undo.undo(),
      },
      {
        id: 'redo',
        label: t('board.palette.redo'),
        hint: `${mod}⇧Z`,
        group: 'edit',
        icon: 'repeat',
        run: () => store.undo.redo(),
      },
    );
    return extra;
  }, [arrangeable, arrange, t, store]);
  const paletteView = useMemo<PaletteAction[]>(() => {
    const view = { group: 'view' } as const;
    return [
      {
        ...view,
        id: 'fit',
        label: t('board.zoom.fit'),
        hint: '⇧1',
        icon: 'fit',
        run: () => zoomTo('fit'),
      },
      {
        ...view,
        id: 'selection',
        label: t('board.zoom.selection'),
        hint: '⇧2',
        icon: 'search',
        run: () => zoomTo('selection'),
      },
      {
        ...view,
        id: 'reset',
        label: t('board.zoom.reset'),
        hint: '⇧0',
        icon: 'search',
        run: () => zoomTo('reset'),
      },
      ...(readOnly || guest
        ? []
        : [
            {
              ...view,
              id: 'snap-to-grid',
              label: t('board.snap.palette'),
              hint: 'G',
              icon: 'magnet' as const,
              run: toggleMagnet,
            },
          ]),
      // Guests have no Unsorted tray to show.
      ...(guest
        ? []
        : [
            {
              ...view,
              id: 'unsorted',
              label: t('board.palette.unsorted'),
              icon: 'unsorted' as const,
              run: () => setUnsortedOpen((o) => !o),
            },
          ]),
    ];
  }, [zoomTo, readOnly, guest, t, toggleMagnet]);
  const paletteActions = useMemo(
    () =>
      canvasActions({
        readOnly,
        guest,
        framePanelOpen: !!framePanel,
        selection,
        selectedFrame: selectedFrameId,
        add: addActions(
          TOOLS.filter((tl) => offers('tools', tl.type)),
          (type) => t('board.palette.add', { type: t(`board.types.${type}`) }),
          (type) => {
            void add(type);
          },
        ),
        duplicate,
        store,
        t,
        duplicateHint: `${isMac() ? '⌘' : 'Ctrl+'}D`,
        extra: paletteExtra,
        view: paletteView,
      }),
    [
      readOnly,
      guest,
      framePanel,
      selection,
      selectedFrameId,
      offers,
      t,
      add,
      duplicate,
      store,
      paletteExtra,
      paletteView,
    ],
  );
  useRegisterActions(paletteActions);

  const openElement = useCallback(
    (el: Element) => {
      if (el.type === 'board')
        onOpenBoard(el.boardId, (showsPreview(el) && loadCardView(userId, el.id)) || undefined);
      else if (onOpen?.(el)) return;
      else if (el.type === 'link') {
        if (isVideoLink(el.url)) {
          setViewing(el.id);
          return;
        }
        const href = webUrl(el.url);
        if (href) window.open(href, '_blank', 'noopener,noreferrer');
      } else if (el.type === 'image' || el.type === 'file') {
        setViewing(el.id);
      } else if (el.type === 'frame') {
        select([el.id]);
        setStoryPanel(null);
        setFramePanel(el.id);
      } else if (el.type === 'character' || el.type === 'location') {
        select([el.id]);
        setFramePanel(null);
        setStoryPanel(el.id);
      } else if (el.type === 'map' && el.lat !== undefined && el.lon !== undefined && mapTiles) {
        setMapSheet(el.id);
      } else if (el.type === 'note') {
        select([el.id]);
        // The sheet takes over the note's document: leave inline editing first.
        setEditing(null, editingRef.current === el.id);
        setNoteSheet(el.id);
      } else if (el.type === 'plan' && readOnly) {
        setViewedPlanId(el.id);
      } else if (!readOnly) {
        select([el.id]);
        setEditing(el.id);
      }
    },
    [onOpenBoard, onOpen, readOnly, select, setEditing, mapTiles, userId],
  );

  // Pointer gestures ----------------------------------------------------------

  /** The frame under the pointer, unless a card, a column or a panel is on top of it. */
  function frameAt(clientX: number, clientY: number, moving?: ReadonlySet<string>) {
    for (const hit of document.elementsFromPoint(clientX, clientY)) {
      if (!rootRef.current?.contains(hit)) return undefined;
      const id = hit.closest<HTMLElement>('.card[data-el]')?.dataset.el;
      if (id) {
        if (moving?.has(id)) continue;
        const card = snap.byId.get(id);
        return card?.type === 'frame' ? card : undefined;
      }
      if (hit.closest('[data-chrome], .canvas__panel, .unsorted')) return undefined;
    }
    return undefined;
  }

  /** What a drag of `count` pictures over this point would do to a frame. */
  function frameDrop(
    clientX: number,
    clientY: number,
    count: number,
    moving?: ReadonlySet<string>,
  ): Overlay['drop'] {
    const frame = frameAt(clientX, clientY, moving);
    if (!frame) return undefined;
    if (frame.locked) return { kind: 'frameNote', id: frame.id, note: 'locked' };
    return count > 1
      ? { kind: 'frameNote', id: frame.id, note: count }
      : { kind: 'frame', id: frame.id };
  }

  const frameInserted = useCallback(
    (frameId: string, result: 'moved' | 'kept') => {
      setToast({
        text: t(result === 'kept' ? 'film.frame.insertedKept' : 'film.frame.inserted', {
          label: labelsRef.current.get(frameId) ?? '',
        }),
        undo: true,
        ok: true,
      });
    },
    [t],
  );

  function screenPoint(e: { clientX: number; clientY: number }): Point {
    const r = rootRef.current?.getBoundingClientRect();
    return { x: e.clientX - (r?.left ?? 0), y: e.clientY - (r?.top ?? 0) };
  }

  /** Whether a finger here may join a pinch: on the board or a card, not on chrome or a control. */
  function pinchable(target: HTMLElement): boolean {
    if (target.closest(`${INTERACTIVE}, [data-play-link]`)) return false;
    return !!canvasElementId(target) || !target.closest('[data-chrome]');
  }

  /**
   * The two most recent fingers, which a pinch follows from the current view: a third finger
   * takes over from the oldest, and lifting one of the pair with two others down continues with
   * those two.
   */
  function pinchPair(): Pinch | null {
    const [a, b] = [...touches.current].slice(-2);
    return a && b ? { ids: [a[0], b[0]], from: [a[1], b[1]], viewport: vp.current } : null;
  }

  /** Moves the view to where the pair's fingers are now; once per frame however many moves. */
  function drawPinch() {
    if (pinchFrame.current !== undefined) cancelAnimationFrame(pinchFrame.current);
    pinchFrame.current = undefined;
    const p = pinch.current;
    const a = p && touches.current.get(p.ids[0]);
    const b = p && touches.current.get(p.ids[1]);
    if (p && a && b) setViewport(bound(pinchViewport(p.viewport, p.from, [a, b]), true));
  }

  /**
   * Tracks fingers; returns true when the touch belongs to a two-finger gesture, which pans and
   * zooms the view instead of what one finger does, or to a control while fingers are on the
   * board.
   */
  function touchDown(e: ReactPointerEvent<HTMLDivElement>): boolean {
    if (e.pointerType !== 'touch') return false;
    // The first finger of a new touch: anything left from a lost pointerup is stale.
    if (e.isPrimary) {
      touches.current.clear();
      touchesOutside.current.clear();
      pinch.current = null;
      drawPinch();
      touchHeld.current = false;
    }
    if (!pinchable(e.target as HTMLElement)) {
      // A lone finger on a control does what a mouse does there.
      if (touches.current.size === 0) return false;
      // With fingers on the board the control handles it as usual; the canvas leaves them alone.
      touchesOutside.current.add(e.pointerId);
      return true;
    }
    if (touches.current.size === 0) touchSelection.current = selection;
    touches.current.set(e.pointerId, screenPoint(e));
    if (touches.current.size < 2) return touchHeld.current;
    if (pinch.current) {
      drawPinch();
      pinch.current = pinchPair();
    } else {
      startPinch();
    }
    rootRef.current?.setPointerCapture(e.pointerId);
    e.preventDefault();
    return true;
  }

  function startPinch() {
    // Whatever the first finger began is dropped as if it never happened: a move or a resize only
    // lives in the overlay until it ends, a marquee changed the selection.
    const g = gesture.current;
    gesture.current = null;
    setOverlay(NO_OVERLAY);
    if (g && g.kind !== 'pan') setSelection(touchSelection.current);
    setMenu(null);
    // Two fingers are not a tap: neither the one just lifted nor the one going down counts.
    lastTap.current = null;
    fingerDown.current = null;
    touchHeld.current = true;
    holding.current = true;
    pinch.current = pinchPair();
  }

  /** Moves a finger; returns true when the move belongs to a two-finger gesture. */
  function touchMove(e: ReactPointerEvent<HTMLDivElement>): boolean {
    if (e.pointerType !== 'touch') return false;
    if (touchesOutside.current.has(e.pointerId)) return true;
    if (!touches.current.has(e.pointerId)) return touchHeld.current;
    touches.current.set(e.pointerId, screenPoint(e));
    const p = pinch.current;
    if (!p) return touchHeld.current;
    // Fingers outside the pair only move where a later pair would start.
    if (p.ids.includes(e.pointerId) && pinchFrame.current === undefined) {
      pinchFrame.current = requestAnimationFrame(drawPinch);
    }
    return true;
  }

  /** Lifts a finger; returns true when it belonged to a two-finger gesture or a control. */
  function touchUp(e: ReactPointerEvent<HTMLDivElement>): boolean {
    if (e.pointerType !== 'touch') return false;
    if (touchesOutside.current.delete(e.pointerId)) return true;
    if (!touches.current.has(e.pointerId)) return touchHeld.current;
    if (pinch.current?.ids.includes(e.pointerId)) {
      drawPinch();
      touches.current.delete(e.pointerId);
      pinch.current = pinchPair();
    } else {
      touches.current.delete(e.pointerId);
    }
    const held = touchHeld.current;
    if (touches.current.size === 0) touchHeld.current = false;
    if (!pinch.current && holding.current) {
      holding.current = false;
      settle();
    }
    if (held && rootRef.current?.hasPointerCapture(e.pointerId)) {
      rootRef.current.releasePointerCapture(e.pointerId);
    }
    return held;
  }

  /** A finger whose capture the canvas lost without a pointerup leaves its gesture as on cancel. */
  function onLostPointerCapture(e: ReactPointerEvent<HTMLDivElement>) {
    // Captures lost by the cards' own elements are the browser's implicit ones, handed over here.
    if (e.target !== e.currentTarget) return;
    if (touches.current.has(e.pointerId) || touchesOutside.current.has(e.pointerId)) touchUp(e);
  }

  function cardResizeOptions(el: Element, rect: Rect): ResizeOptions {
    const card = rootRef.current?.querySelector<HTMLElement>(
      `.card[data-el="${CSS.escape(el.id)}"]`,
    );
    const mediaHeight = card?.querySelector<HTMLElement>(
      '.card__media, .card__frame, .fcard__preview',
    )?.offsetHeight;
    const media = el.type === 'file' ? getCachedAsset(el.assetId) : null;
    const video = media && media !== 'missing' && media.kind === 'video';
    // The smallest each type stays with its name and controls (#27): a file, map, board or
    // location card never shorter than its player, preview and footer.
    const min = minCardSize(el.type);
    const fixedContent = card && el.type !== 'table' && !growsWithText(el);
    // Images keep the ratio of their picture and plans of their drawing; the header stays.
    const ratio = el.type === 'image' || el.type === 'frame' || el.type === 'plan' || video;
    return {
      minWidth: min.w,
      minHeight:
        fixedContent && !ratio && !resizesWidthOnly(el)
          ? Math.max(min.h, naturalHeight(card, min.w))
          : min.h,
      ...(ratio
        ? {
            aspectRatio:
              el.type === 'frame'
                ? frameRatio(el.aspect, boardAspect)
                : video && media.width && media.height
                  ? media.width / media.height
                  : rect.w / (mediaHeight || rect.h),
            fixedHeight: mediaHeight ? Math.max(0, rect.h - mediaHeight) : 0,
          }
        : { widthOnly: resizesWidthOnly(el) }),
    };
  }

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    // Side-panel fields save on blur, and this press can close or switch the panel: unmounted
    // before the browser moves the focus, they would lose what was typed.
    const field = document.activeElement;
    if (
      field instanceof HTMLElement &&
      field.closest('.canvas__panel') &&
      !(e.target as HTMLElement).closest('.canvas__panel')
    )
      field.blur();
    // A hand on the board ends the restacking of a mosaic just made.
    pendingTidy.current = null;
    if (touchDown(e)) return;
    if (e.button === 2) return;
    const target = e.target as HTMLElement;
    if (target.closest('[data-play-link]')) return;
    const targetId = canvasElementId(target);
    if (!targetId && target.closest('[data-chrome]')) return;
    setMenu(null);
    const p = screenPoint(e);
    const pan = e.button === 1 || tool === 'hand' || spaceDown.current;
    if (pan) {
      e.preventDefault();
      gesture.current = { kind: 'pan', last: p, raw: vp.current };
      holding.current = true;
      rootRef.current?.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0) return;

    if (tool === 'arrow' && !readOnly) {
      if (editing) setEditing(null);
      if (cropping) setCropping(null);
      const from = targetId ? snap.byId.get(targetId) : undefined;
      const fromId = from && from.parent === null && from.type !== 'arrow' ? from.id : null;
      const start = screenToWorld(vp.current, p);
      // A free end lands on the grid with the magnet on (Alt inverts it).
      gesture.current = {
        kind: 'arrow',
        start: !fromId && magnetRef.current !== e.altKey ? snapPoint(start, GRID) : start,
        fromId,
      };
      rootRef.current?.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }

    const groupHandle = target.closest<HTMLElement>('[data-resize-group] [data-handle]')?.dataset
      .handle;
    if (
      !readOnly &&
      (groupHandle === 'nw' || groupHandle === 'ne' || groupHandle === 'sw' || groupHandle === 'se')
    ) {
      if (editing) setEditing(null);
      if (appearance) setAppearance(null);
      if (cropping) setCropping(null);
      const items: GroupResizeItem[] = resizableSelection.map((item) => {
        const rect = liveRect(item);
        return { id: item.id, rect, options: cardResizeOptions(item, rect) };
      });
      const bounds = boundsOf(items.map((item) => item.rect));
      if (!bounds) return;
      store.undo.stopCapturing();
      gesture.current = { kind: 'resizeGroup', corner: groupHandle, start: p, bounds, items };
      rootRef.current?.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }

    if (!targetId) {
      // A phone has no room for a new note under the finger: a double tap fits the board instead.
      if (isPhone && e.pointerType === 'touch' && !e.shiftKey) {
        const tap = { at: e.timeStamp, x: p.x, y: p.y };
        if (isDoubleTap(lastTap.current, tap)) {
          lastTap.current = null;
          zoomTo('fit');
          return;
        }
        fingerDown.current = { ...tap, id: e.pointerId };
      }
      setStoryPanel(null);
      setFramePanel(null);
      if (editing || appearance) {
        setEditing(null);
        setAppearance(null);
        return;
      }
      if (cropping) setCropping(null);
      const base = e.shiftKey ? new Set(selection) : new Set<string>();
      if (!e.shiftKey) setSelection(EMPTY_SET);
      gesture.current = { kind: 'marquee', start: screenToWorld(vp.current, p), base };
      rootRef.current?.setPointerCapture(e.pointerId);
      return;
    }

    const id = targetId;
    const el = snap.byId.get(id);
    if (!el) return;
    const interactive = target.closest(INTERACTIVE);
    if ((editing === id || cropping === id) && interactive) return;
    if (editing && editing !== id) setEditing(null);
    if (appearance && appearance !== id) setAppearance(null);
    if (cropping && cropping !== id) setCropping(null);

    let next: Set<string>;
    let clickOnly: string | null = null;
    if (e.shiftKey) {
      next = new Set(selection);
      if (next.has(id)) next.delete(id);
      else next.add(id);
    } else if (selection.has(id)) {
      next = new Set(selection);
      clickOnly = selection.size > 1 ? id : null;
    } else {
      next = new Set([id]);
    }
    setSelection(next);
    if (interactive || readOnly) return;

    const handle = target.closest<HTMLElement>('[data-handle]')?.dataset.handle;
    if (handle === 'nw' || handle === 'ne' || handle === 'sw' || handle === 'se') {
      if (el.locked || el.parent !== null) return;
      const rect = liveRect(el);
      const options = cardResizeOptions(el, rect);
      store.undo.stopCapturing();
      gesture.current = { kind: 'resize', id, corner: handle, start: p, rect, options };
      rootRef.current?.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    const ids = [...next].filter((i) => !snap.byId.get(i)?.locked);
    if (!ids.includes(id)) return;
    // A heading set to move its section takes the cards under it along; Alt moves it alone.
    if (!e.altKey)
      for (const head of ids.map((i) => snap.byId.get(i))) {
        if (head?.type !== 'section' || !head.moveCards || head.parent !== null) continue;
        for (const m of sectionMembers(head, snap.canvas, liveRect))
          if (!ids.includes(m)) ids.push(m);
      }
    const r = target.closest<HTMLElement>('[data-el], [data-resize-el]')?.getBoundingClientRect();
    if (!r) return;
    gesture.current = {
      kind: 'move',
      start: p,
      started: false,
      ids,
      anchor: id,
      grab: { x: (e.clientX - r.left) / vp.current.zoom, y: (e.clientY - r.top) / vp.current.zoom },
      clickOnly,
    };
    rootRef.current?.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (touchMove(e)) return;
    const p = screenPoint(e);
    lastPointer.current = p;
    presence.cursor(screenToWorld(vp.current, p));
    const g = gesture.current;
    if (!g) return;
    const v = vp.current;
    if (g.kind === 'pan') {
      const dx = p.x - g.last.x;
      const dy = p.y - g.last.y;
      g.last = p;
      // The pointer moves the view it asked for; past the edge the drawn view gives way less.
      g.raw = { ...g.raw, x: g.raw.x - dx / g.raw.zoom, y: g.raw.y - dy / g.raw.zoom };
      setViewport(bound(g.raw, true));
      return;
    }
    if (g.kind === 'marquee') {
      const rect = rectFromPoints(g.start, screenToWorld(v, p));
      const hit = new Set(g.base);
      for (const el of snap.canvas) if (intersects(rect, liveRect(el))) hit.add(el.id);
      // Unchanged while the rectangle crosses no card: nothing that shows the selection redraws.
      setSelection((prev) =>
        prev.size === hit.size && [...hit].every((id) => prev.has(id)) ? prev : hit,
      );
      const a = worldToScreen(v, { x: rect.x, y: rect.y });
      setOverlay({ marquee: { x: a.x, y: a.y, w: rect.w * v.zoom, h: rect.h * v.zoom } });
      return;
    }
    if (g.kind === 'arrow') {
      const world = screenToWorld(v, p);
      const b = magnetRef.current !== e.altKey ? snapPoint(world, GRID) : world;
      const from = { x: g.start.x, y: g.start.y, ...(g.fromId ? { elementId: g.fromId } : {}) };
      setOverlay({ arrow: arrowEnds({ from, to: b }, cardRect) });
      return;
    }
    if (g.kind === 'resize') {
      const free = resizeFromCorner(
        g.rect,
        g.corner,
        {
          x: (p.x - g.start.x) / v.zoom,
          y: (p.y - g.start.y) / v.zoom,
        },
        g.options,
      );
      // The dragged edges land on the grid with the magnet on; Alt inverts it for this drag.
      const rect =
        magnetRef.current !== e.altKey ? snapResize(free, g.corner, GRID, g.options) : free;
      // Laid out now, before the card's size observer runs: left pending, this render would run
      // inside the observer's callback, with the height it reports, and resize the card there
      // ("ResizeObserver loop completed with undelivered notifications", inkadra-feedback#23).
      flushSync(() => setOverlay({ resize: new Map([[g.id, rect]]) }));
      return;
    }
    if (g.kind === 'resizeGroup') {
      const rects = resizeGroup(
        g.bounds,
        g.items,
        g.corner,
        {
          x: (p.x - g.start.x) / v.zoom,
          y: (p.y - g.start.y) / v.zoom,
        },
        { grid: magnetRef.current !== e.altKey ? GRID : null },
      );
      flushSync(() => setOverlay({ resize: rects }));
      return;
    }
    // Move
    if (!g.started) {
      if (Math.hypot(p.x - g.start.x, p.y - g.start.y) < DRAG_THRESHOLD) return;
      g.started = true;
      store.undo.stopCapturing();
    }
    const world = screenToWorld(v, p);
    let dx = (p.x - g.start.x) / v.zoom;
    let dy = (p.y - g.start.y) / v.zoom;
    const moving = new Set(g.ids);
    const els = g.ids.map((id) => snap.byId.get(id)).filter((x): x is Element => !!x);
    const free = els.filter((x) => x.parent === null && x.type !== 'arrow');
    const anchor = snap.byId.get(g.anchor);
    const ghost =
      anchor && anchor.parent !== null
        ? { element: anchor, x: world.x - g.grab.x, y: world.y - g.grab.y, w: anchor.w }
        : undefined;

    let drop: Overlay['drop'];
    const unsortedBox = unsortedRef.current?.getBoundingClientRect();
    const rootBox = rootRef.current?.getBoundingClientRect();
    if (
      unsortedBox &&
      e.clientX >= unsortedBox.left &&
      e.clientX <= unsortedBox.right &&
      e.clientY >= unsortedBox.top &&
      e.clientY <= unsortedBox.bottom
    ) {
      drop = { kind: 'unsorted' };
    } else if (els.some((x) => !isContainer(x) && x.type !== 'arrow')) {
      let column: Element | undefined;
      for (let i = snap.canvas.length - 1; i >= 0; i--) {
        const c = snap.canvas[i]!;
        if (
          (c.type === 'column' || c.type === 'scene') &&
          !moving.has(c.id) &&
          !c.collapsed &&
          containsPoint(store.rectOf(c), world)
        ) {
          column = c;
          break;
        }
      }
      const body = column
        ? rootRef.current?.querySelector<HTMLElement>(`[data-column="${column.id}"]`)
        : null;
      if (column && body && rootBox) {
        const kids = [...body.querySelectorAll<HTMLElement>(':scope > [data-el]')].map((n) =>
          n.getBoundingClientRect(),
        );
        const index = dropIndex(
          kids.map((k) => ({ top: k.top, height: k.height })),
          e.clientY,
        );
        const bodyBox = body.getBoundingClientRect();
        const y =
          index < kids.length
            ? (kids[index]?.top ?? bodyBox.top) - 4
            : kids.length
              ? (kids.at(-1)?.bottom ?? bodyBox.top) + 4
              : bodyBox.top + 4;
        drop = {
          kind: 'column',
          id: column.id,
          index,
          line: { x: bodyBox.left - rootBox.left, y: y - rootBox.top - 1, w: bodyBox.width, h: 2 },
        };
      }
    }

    if (els.some((x) => x.type === 'image' && x.assetId)) {
      const onFrame = frameDrop(e.clientX, e.clientY, els.length, moving);
      if (onFrame?.kind === 'frame' ? anchor?.type === 'image' : onFrame) drop = onFrame;
    }

    let guides: Guide[] | undefined;
    let land: Overlay['land'];
    // Alt leaves the guides out and inverts the magnet: the grid snaps when exactly one is on.
    const grid = magnetRef.current !== e.altKey ? GRID : null;
    if (!drop && (grid || !e.altKey) && free.length > 0) {
      const bounds = boundsOf(free.map((x) => store.rectOf(x)));
      if (bounds) {
        const area = inflate(visibleWorld(v, size.w, size.h), 200 / v.zoom);
        const others = e.altKey
          ? []
          : snap.canvas
              .filter((o) => !moving.has(o.id) && o.type !== 'arrow')
              .map((o) => store.rectOf(o))
              .filter((r) => intersects(r, area));
        // A selection moves as one: its top-left corner snaps, the gaps inside stay.
        const s = snapMove(
          { ...bounds, x: bounds.x + dx, y: bounds.y + dy },
          others,
          SNAP_PX / v.zoom,
          { grid, guides: !e.altKey },
        );
        // The cards follow the pointer and the guides; the grid is where they land on drop,
        // eased into, so they do not jump from dot to dot under the hand.
        const byX = s.guides.some((guide) => guide.axis === 'x');
        const byY = s.guides.some((guide) => guide.axis === 'y');
        if (grid) land = { dx: dx + s.dx, dy: dy + s.dy };
        dx += byX ? s.dx : 0;
        dy += byY ? s.dy : 0;
        guides = s.guides;
      }
    }
    setOverlay({ offset: { dx, dy }, land, moving, ghost, guides, drop });
  }

  function onPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    const down = fingerDown.current;
    if (down?.id === e.pointerId) {
      fingerDown.current = null;
      lastTap.current = e.type === 'pointerup' && stayedStill(down, screenPoint(e)) ? down : null;
    }
    if (touchUp(e)) return;
    const g = gesture.current;
    gesture.current = null;
    if (rootRef.current?.hasPointerCapture(e.pointerId)) {
      rootRef.current.releasePointerCapture(e.pointerId);
    }
    const o = overlayRef.current;
    setOverlay(NO_OVERLAY);
    if (g?.kind === 'pan') {
      holding.current = false;
      settle();
    }
    if (!g || (e.type === 'pointercancel' && (g.kind === 'resize' || g.kind === 'resizeGroup')))
      return;
    if (g.kind === 'arrow') {
      const pointer = toWorld(e.clientX, e.clientY);
      const end = magnetRef.current !== e.altKey ? snapPoint(pointer, GRID) : pointer;
      const under = (
        document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null
      )?.closest<HTMLElement>('[data-el]');
      const target = under ? snap.byId.get(under.dataset.el ?? '') : undefined;
      const toId =
        target && target.parent === null && target.type !== 'arrow' && target.id !== g.fromId
          ? target.id
          : null;
      const short = Math.hypot(pointer.x - g.start.x, pointer.y - g.start.y) < 12 / vp.current.zoom;
      if (short && !toId) return;
      store.undo.stopCapturing();
      const arrow = createArrow(
        doc,
        {
          x: Math.round(g.start.x),
          y: Math.round(g.start.y),
          ...(g.fromId ? { elementId: g.fromId } : {}),
        },
        { x: Math.round(end.x), y: Math.round(end.y), ...(toId ? { elementId: toId } : {}) },
        cardRect,
        {},
        { userId, origin: LOCAL },
      );
      store.undo.stopCapturing();
      select([arrow.id]);
      setTool('select');
      return;
    }
    if (g.kind === 'resize' && o.resize) {
      const rect = o.resize.get(g.id);
      const current = store.getSnapshot().byId.get(g.id);
      if (!rect || !current || current.locked || readOnly || current.parent !== null) return;
      const { x, y, w, h } = rect;
      doc.transact(() => {
        const widthOnly = resizesWidthOnly(current);
        updateElement(
          doc,
          g.id,
          widthOnly ? { x, w, ...(isContainer(current) ? { h: undefined } : {}) } : { x, y, w, h },
          LOCAL,
        );
        // The store updates after this transaction; attached arrows need the new rect now.
        refreshArrows(
          doc,
          arrowsOf(),
          [g.id],
          (id) => {
            if (id !== g.id) return cardRect(id);
            if (widthOnly) return { x, y, w, h: store.heightOf(current) };
            const text = growsWithText(current) ? store.contentHeightOf(current) : 0;
            return { x, y, w, h: Math.max(h, text) };
          },
          LOCAL,
        );
      }, LOCAL);
      store.undo.stopCapturing();
      return;
    }
    if (g.kind === 'resizeGroup' && o.resize) {
      if (readOnly) return;
      const byId = store.getSnapshot().byId;
      const changes: Array<{
        id: string;
        patch: { x: number; y: number; w: number; h?: number | undefined };
      }> = [];
      const applied = new Map<string, { el: Element; rect: Rect; widthOnly: boolean }>();
      for (const [id, rect] of o.resize) {
        const current = byId.get(id);
        if (!current || current.locked || current.parent !== null) continue;
        const widthOnly = resizesWidthOnly(current);
        changes.push({
          id,
          patch: widthOnly
            ? {
                x: rect.x,
                y: rect.y,
                w: rect.w,
                ...(isContainer(current) ? { h: undefined } : {}),
              }
            : { x: rect.x, y: rect.y, w: rect.w, h: rect.h },
        });
        applied.set(id, { el: current, rect, widthOnly });
      }
      if (changes.length === 0) return;
      doc.transact(() => {
        updateElements(doc, changes, LOCAL);
        refreshArrows(
          doc,
          arrowsOf(),
          [...applied.keys()],
          (id) => {
            const entry = applied.get(id);
            if (!entry) return cardRect(id);
            const { el, rect, widthOnly } = entry;
            if (widthOnly) return { x: rect.x, y: rect.y, w: rect.w, h: store.heightOf(el) };
            const text = growsWithText(el) ? store.contentHeightOf(el) : 0;
            return { x: rect.x, y: rect.y, w: rect.w, h: Math.max(rect.h, text) };
          },
          LOCAL,
        );
      }, LOCAL);
      store.undo.stopCapturing();
      return;
    }
    if (g.kind !== 'move') return;
    if (!g.started) {
      if (g.clickOnly) select([g.clickOnly]);
      return;
    }
    const { dx = 0, dy = 0 } = o.land ?? o.offset ?? {};
    const arrows = arrowsOf(g.ids);
    const cards = g.ids.filter((id) => !arrows.some((a) => a.id === id));
    if (o.land && o.offset && !o.drop) {
      // Dropped off the grid: ease from where the cards were drawn onto it.
      const seen = o.offset;
      pendingEase.current = easeFrom(
        cards.flatMap((id) => {
          const el = snap.byId.get(id);
          return el && el.parent === null
            ? [[id, { x: el.x + seen.dx, y: el.y + seen.dy }] as const]
            : [];
        }),
      );
    }
    doc.transact(() => {
      if (o.drop?.kind === 'frame') {
        const moved = moveImageToFrame(store, g.anchor, o.drop.id);
        if (moved) {
          select([o.drop.id]);
          frameInserted(o.drop.id, moved);
        }
      } else if (o.drop?.kind === 'unsorted') {
        moveToUnsorted(doc, cards, LOCAL);
      } else if (o.drop?.kind === 'column') {
        moveIntoParent(doc, cards, o.drop.id, o.drop.index, LOCAL);
      } else {
        moveCards(cards, dx, dy, toWorld(e.clientX, e.clientY), g.grab);
        if (arrows.length > 0) moveArrows(doc, arrows, dx, dy, cardRect, LOCAL);
      }
      refreshArrows(doc, arrowsOf(), cards, cardRect, LOCAL);
    }, LOCAL);
    store.undo.stopCapturing();
  }

  /** Drops moved cards on the canvas; cards leaving a column or the drawer stack under the pointer. */
  function moveCards(ids: string[], dx: number, dy: number, world: Point, grab: Point) {
    let stack = 0;
    const moves = ids.flatMap((id) => {
      const el = snap.byId.get(id);
      if (!el) return [];
      if (el.parent === null) return [{ id, x: el.x + dx, y: el.y + dy }];
      const at = { id, x: world.x - grab.x, y: world.y - grab.y + stack };
      stack += store.heightOf(el) + 12;
      return [at];
    });
    moveToCanvas(doc, moves, LOCAL);
  }

  /** "Metti tutti sulla lavagna": the whole tray in a grid in the middle of the view, one undo. */
  function placeAllUnsorted() {
    const els = snap.unsorted;
    const middle = screenToWorld(vp.current, { x: size.w / 2, y: size.h / 2 });
    const sizes = els.map((el) => ({ w: el.w, h: store.heightOf(el) }));
    const at = gridAround(sizes, middle, TIDY_GAPS.m);
    store.undo.stopCapturing();
    moveToCanvas(
      doc,
      els.map((el, i) => ({ id: el.id, ...(at[i] ?? middle) })),
      LOCAL,
    );
    store.undo.stopCapturing();
    setUnsortedOpen(false);
    select(els.map((el) => el.id));
  }

  function onDoubleClick(e: ReactMouseEvent<HTMLDivElement>) {
    // Pointer capture retargets the click to the canvas itself: look at what is under it.
    const target =
      (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null) ??
      (e.target as HTMLElement);
    if (target.closest('[data-play-link]')) return;
    const targetId = canvasElementId(target);
    if (target.closest('[data-resize-group]')) return;
    if (!targetId) {
      if (target.closest('[data-chrome]')) return;
      // The pointer handler fits on a double tap; a mouse on a phone-sized window does the same.
      if (isPhone) {
        zoomTo('fit');
        return;
      }
      if (readOnly || !getPreferences().doubleClickNote) return;
      const at = toWorld(e.clientX, e.clientY);
      void add('note', { x: at.x - 20, y: at.y - 20 });
      return;
    }
    const el = snap.byId.get(targetId);
    if (el && editing !== el.id) {
      if (target.closest('.card__caption') && (el.type === 'image' || el.type === 'file')) {
        if (!readOnly && !el.locked) setEditing(el.id);
        return;
      }
      if (!readOnly && !el.locked && (el.type === 'note' || el.type === 'image')) setEditing(el.id);
      else openElement(el);
    }
  }

  function onContextMenu(e: ReactMouseEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement;
    if (target.closest('[data-chrome]') && !canvasElementId(target)) return;
    // A table cell keeps the table's menu while it is being edited.
    const cell = target.closest<HTMLElement>('[data-table-cell]')?.dataset.tableCell;
    if (isTyping(target) && !cell) return;
    e.preventDefault();
    // A long press of the fingers of a pinch.
    if (touchHeld.current) return;
    const id = canvasElementId(target);
    if (id && !selection.has(id)) select([id]);
    if (!id) setSelection(EMPTY_SET);
    const p = screenPoint(e);
    const [r, c] = (cell ?? '').split(':').map(Number);
    setMenu({
      x: p.x,
      y: p.y,
      at: screenToWorld(vp.current, p),
      origin: target.closest<HTMLElement>(FOCUSABLE),
      ...(cell && r !== undefined && c !== undefined ? { cell: { r, c } } : {}),
    });
  }

  // Wheel: scroll pans, pinch or Ctrl/⌘ + wheel zooms. A mouse wheel notch is one small step that
  // eases toward its target, so quick scrolling accumulates smoothly; a trackpad pinch stays direct.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    let frame: number | undefined;
    let target = 1;
    let applied = 1;
    let anchor = { x: 0, y: 0 };
    let last = 0;
    /** The view scrolling asked for, while it goes on. */
    let raw: Viewport | null = null;
    let rawTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
    };
    const tick = (now: number) => {
      frame = undefined;
      // Something else moved the view (a pan, the zoom buttons, fit): let it win.
      if (vp.current.zoom !== applied) return;
      const next = easeZoom(vp.current.zoom, target, Math.min(now - last, 50));
      last = now;
      setViewport(bound(zoomAt(vp.current, anchor, next), false));
      applied = vp.current.zoom;
      // A bounded board stops at its farthest zoom out (#324).
      if (next !== target && applied === next) frame = requestAnimationFrame(tick);
    };
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('[data-scroll]')) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const point = { x: e.clientX - r.left, y: e.clientY - r.top };
      const v = vp.current;
      if (e.ctrlKey || e.metaKey) {
        const { factor, discrete } = wheelZoomFactor(e.deltaY, e.deltaMode);
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        raw = null;
        if (!discrete || reduced) {
          stop();
          setViewport(bound(zoomAt(v, point, v.zoom * factor), false));
          return;
        }
        // Notches pile up on the target the view is still easing toward.
        const animating = frame !== undefined && v.zoom === applied;
        target = clampZoom((animating ? target : v.zoom) * factor);
        anchor = point;
        applied = v.zoom;
        if (frame === undefined) {
          last = performance.now();
          frame = requestAnimationFrame(tick);
        }
      } else {
        stop();
        const dx = e.shiftKey ? e.deltaY : e.deltaX;
        const dy = e.shiftKey ? 0 : e.deltaY;
        // Scrolling builds on the view it asked for, so a trackpad pull past the edge resists.
        const base = raw ?? v;
        raw = { ...base, x: base.x + dx / base.zoom, y: base.y + dy / base.zoom };
        setViewport(bound(raw, true));
        clearTimeout(rawTimer);
        rawTimer = setTimeout(() => {
          raw = null;
        }, SPRING_IDLE_MS);
      }
    };
    // Older Safari zooms the page on a pinch even where touch-action is none; the canvas zooms itself.
    const noPageZoom = (e: Event) => e.preventDefault();
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('gesturestart', noPageZoom);
    return () => {
      stop();
      clearTimeout(rawTimer);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('gesturestart', noPageZoom);
    };
  }, [setViewport, bound]);

  useEffect(
    () => () => {
      clearTimeout(settleTimer.current);
      clearTimeout(idleTimer.current);
      if (settleFrame.current !== undefined) cancelAnimationFrame(settleFrame.current);
      if (pinchFrame.current !== undefined) cancelAnimationFrame(pinchFrame.current);
    },
    [],
  );

  // Keyboard --------------------------------------------------------------------
  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandler.current = (e: KeyboardEvent) => {
    if (insideDialog(e.target)) return;
    // A focused video keeps Space (play) and the arrows (seek, volume) for itself.
    if (e.target instanceof HTMLVideoElement && /^( |Arrow)/.test(e.key)) return;
    // Contextual controls keep native Enter/Space activation instead of board edit/pan shortcuts.
    if (isContextualFocus(e.target) && (e.key === 'Enter' || e.key === ' ')) return;
    // A tab, such as the header's views, chooses itself with Enter or Space, and the keys that
    // walk the tabs (moveTabFocus in @inkadra/ui, which prevents their default) never nudge the
    // selection.
    if (
      e.target instanceof HTMLElement &&
      e.target.closest('[role="tab"]') &&
      (e.key === 'Enter' || e.key === ' ' || e.defaultPrevented)
    )
      return;
    // A menu or the version banner already handled this Escape; a preview has nothing to clear.
    if (e.key === 'Escape' && (e.defaultPrevented || preview)) return;
    if (
      e.type === 'keydown' &&
      pendingText.current !== null &&
      !isTyping(e.target) &&
      e.key.length === 1 &&
      !e.metaKey &&
      !e.ctrlKey
    ) {
      pendingText.current += e.key;
      e.preventDefault();
      return;
    }
    const editor = noteEditor.current;
    if (
      e.type === 'keydown' &&
      editor &&
      editingRef.current &&
      !isTyping(e.target) &&
      e.key.length === 1 &&
      !e.metaKey &&
      !e.ctrlKey
    ) {
      // A key typed while the note being edited is not focused (yet): it belongs to the note.
      editor.chain().focus('end').insertContent(e.key).run();
      e.preventDefault();
      return;
    }
    // A card with the keyboard focus (#825): the arrows walk the cards until one is selected,
    // Enter or Space selects it, Escape with nothing selected hands the keyboard to the canvas.
    const focused =
      e.target instanceof HTMLElement &&
      e.target.matches('.card--free[data-el]') &&
      snap.byId.get(e.target.dataset.el ?? '');
    if (e.type === 'keydown' && focused && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const direction = ARROW_DIRECTIONS[e.key];
      if ((e.key === ' ' || e.key === 'Enter') && !selection.has(focused.id)) {
        select([focused.id]);
        setSpoken(t('board.a11y.selected', { card: cardLabel(focused, (key) => t(key)) }));
        e.preventDefault();
        return;
      }
      if (direction && !selection.has(focused.id)) {
        const next = nextCard(focusBoxes(), focused.id, direction);
        if (next) focusCardEl(next);
        e.preventDefault();
        return;
      }
      if (e.key === 'Escape' && selection.size === 0 && !editing) {
        rootRef.current?.focus({ preventScroll: true });
        e.preventDefault();
        return;
      }
    }
    // After the note branches: a space typed before the new note has focus is text, not a pan.
    if (e.key === ' ' && canSpacePan(e.target)) {
      spaceDown.current = e.type === 'keydown';
      if (e.type === 'keydown') e.preventDefault();
      return;
    }
    if (e.type === 'keydown' && e.key === 'Escape' && editing && isTyping(e.target)) {
      // Fields inside a card: leave editing (the note editor handles its own Escape).
      (e.target as HTMLElement).blur();
      setEditing(null);
      return;
    }
    if (e.type !== 'keydown' || isTyping(e.target)) return;
    const cmd = commandFor(e);
    if (!cmd) return;
    // Enter belongs to the button or link that has the focus, wherever it is on the page.
    if (cmd.kind === 'edit' && isPressable(e.target)) return;
    const single = selection.size === 1 ? snap.byId.get([...selection][0] ?? '') : undefined;
    switch (cmd.kind) {
      case 'tool':
        setTool(cmd.tool);
        break;
      case 'add':
        if (readOnly || !offers('tools', cmd.type)) return;
        void add(cmd.type);
        break;
      case 'palette':
        openPalette('>');
        break;
      case 'delete':
        removeSelection();
        break;
      case 'undo':
        if (readOnly) return;
        store.undo.undo();
        break;
      case 'redo':
        if (readOnly) return;
        store.undo.redo();
        break;
      case 'duplicate':
        duplicate();
        break;
      case 'selectAll':
        select(snap.canvas.map((x) => x.id));
        break;
      case 'escape':
        setMenu(null);
        if (tool === 'arrow') setTool('select');
        else if (appearance) setAppearance(null);
        else if (cropping) setCropping(null);
        else if (editing) setEditing(null);
        else setSelection(EMPTY_SET);
        break;
      case 'edit':
        if (cropping) setCropping(null);
        else if (
          single &&
          !readOnly &&
          !single.locked &&
          (single.type === 'image' || single.type === 'note')
        )
          setEditing(single.id);
        else if (single) openElement(single);
        break;
      case 'rename':
        if (
          !readOnly &&
          single &&
          single.type === 'board' &&
          !single.locked &&
          canRenameBoard(boards?.find((b) => b.id === single.boardId))
        ) {
          setEditing(single.id);
        }
        break;
      case 'crop':
        if (!readOnly && single?.type === 'image' && !single.locked) {
          setCropping((prev) => (prev === single.id ? null : single.id));
        }
        break;
      case 'lock':
        toggleLock();
        break;
      case 'front':
        if (!readOnly) bringToFront(doc, [...selection], LOCAL);
        break;
      case 'back':
        if (!readOnly) sendToBack(doc, [...selection], LOCAL);
        break;
      case 'nudge': {
        if (readOnly) return;
        const els = [...selection]
          .map((id) => snap.byId.get(id))
          .filter((x): x is Element => !!x && x.parent === null && !x.locked);
        const cards = els.filter((x) => x.type !== 'arrow');
        let { dx, dy } = cmd;
        const bounds = boundsOf(cards.map((x) => store.rectOf(x)));
        if (magnetRef.current && bounds) {
          // One grid step, four with Shift, onto the grid: the selection moves as one.
          const step = GRID * (e.shiftKey ? 4 : 1);
          dx = snapToGrid(bounds.x + Math.sign(dx) * step, GRID) - bounds.x;
          dy = snapToGrid(bounds.y + Math.sign(dy) * step, GRID) - bounds.y;
          if (cmd.dx === 0) dx = 0;
          if (cmd.dy === 0) dy = 0;
        }
        doc.transact(() => {
          updateElements(
            doc,
            cards.map((x) => ({ id: x.id, patch: { x: x.x + dx, y: x.y + dy } })),
            LOCAL,
          );
          const arrows = els.filter((x): x is ArrowElement => x.type === 'arrow');
          if (arrows.length > 0) moveArrows(doc, arrows, dx, dy, cardRect, LOCAL);
          refreshArrows(
            doc,
            arrowsOf(),
            cards.map((x) => x.id),
            cardRect,
            LOCAL,
          );
        }, LOCAL);
        break;
      }
      case 'zoom':
        zoomTo(cmd.to);
        break;
      case 'tidy':
        if (readOnly) return;
        arrange('mosaic');
        break;
      case 'snap':
        if (readOnly) return;
        toggleMagnet();
        // The key gives no visible feedback where the eyes are: say what changed.
        setToast({ text: t(magnetRef.current ? 'board.snap.on' : 'board.snap.off'), undo: false });
        break;
      case 'help':
        if (document.querySelector(OPEN_LAYER)) return;
        openShortcuts();
        break;
    }
    e.preventDefault();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keyHandler.current(e);
    window.addEventListener('keydown', on);
    window.addEventListener('keyup', on);
    return () => {
      window.removeEventListener('keydown', on);
      window.removeEventListener('keyup', on);
    };
  }, []);

  // Clipboard ---------------------------------------------------------------------
  const clipHandler = useRef<(e: ClipboardEvent) => void>(() => {});
  clipHandler.current = (e: ClipboardEvent) => {
    // A plan being edited has the keyboard; copy and paste never act on its card.
    if (
      insideDialog(e.target) ||
      store.getSnapshot().byId.get(editingRef.current ?? '')?.type === 'plan'
    )
      return;
    if (isTyping(e.target) || !e.clipboardData) return;
    if (e.type === 'copy' || e.type === 'cut') {
      if (selection.size === 0) return;
      // A cut that could not delete (a set plan whose setup keeps a list this client may not
      // write) copies nothing either: no second copy of that plan on a paste.
      if (e.type === 'cut' && !readOnly && basesThatStay(doc, selection).length) {
        e.preventDefault();
        notify(t('board.planBaseKept'));
        return;
      }
      const data = copyElements(doc, [...selection], { instance: window.location.origin });
      // A plan cut now could not be pasted: it stays.
      if (e.type === 'cut' && !readOnly && plansOff && withoutPlans(data) !== data) {
        e.preventDefault();
        plansNotCopied();
        return;
      }
      encodeClipboard(e.clipboardData, data);
      e.preventDefault();
      if (e.type === 'cut' && !readOnly) deleteElements(doc, selection, LOCAL);
      return;
    }
    if (readOnly) return;
    const p = lastPointer.current ?? { x: size.w / 2, y: size.h / 2 };
    const at = place(screenToWorld(vp.current, p));
    const copied = decodeClipboard(e.clipboardData);
    const data = copied && plansOff ? withoutPlans(copied) : copied;
    e.preventDefault();
    if (data) {
      const plansLeft = data !== copied;
      if (plansLeft && data.elements.length === 0) {
        plansNotCopied();
        return;
      }
      store.undo.stopCapturing();
      let result: ReturnType<typeof pasteElements>;
      try {
        result = pasteElements(doc, data, at, {
          userId,
          origin: LOCAL,
          instance: window.location.origin,
        });
      } catch (err) {
        if (!(err instanceof PasteRefusedError)) throw err;
        const text = t(
          err.reason === 'newer' ? 'board.errors.pasteNewer' : 'board.errors.pasteInvalid',
        );
        setToast({ text, undo: false, error: true });
        return;
      }
      store.undo.stopCapturing();
      const { ids } = result;
      select(ids);
      // Cards that do not validate are left out, as always, and said (decision 0101).
      const skipped = skippedNotice(result);
      if (skipped)
        setToast({
          text: t('board.errors.pasteSkipped', { count: skipped.count }),
          undo: skipped.undo,
          error: true,
        });
      else if (plansLeft) plansNotCopied(true);
      else if (ids.length > 1) summarize(ids, 'pasted');
      return;
    }
    const files = [...e.clipboardData.files];
    if (files.length > 0) {
      void uploadFiles(files, at, 'pasted');
      return;
    }
    const grid = clipboardGrid(
      e.clipboardData.getData('text/plain'),
      e.clipboardData.getData('text/html'),
    );
    if (grid) {
      store.undo.stopCapturing();
      const el = createElement(doc, 'table', at, newTable(1, 1), { userId, origin: LOCAL });
      fillTable(doc, el.id, 0, 0, grid, LOCAL);
      select([el.id]);
      return;
    }
    addText(e.clipboardData.getData('text/plain'), at);
  };
  useEffect(() => {
    const on = (e: ClipboardEvent) => clipHandler.current(e);
    document.addEventListener('copy', on);
    document.addEventListener('cut', on);
    document.addEventListener('paste', on);
    return () => {
      document.removeEventListener('copy', on);
      document.removeEventListener('cut', on);
      document.removeEventListener('paste', on);
    };
  }, []);

  // Drag and drop from the desktop, the browser and the tool bar.
  function onDragOver(e: DragEvent<HTMLDivElement>) {
    if (readOnly) return;
    const types = [...e.dataTransfer.types];
    if (types.includes('Files') || types.includes(TOOL_MIME) || types.includes('text/uri-list')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      if (types.includes('Files')) {
        setDropHint(true);
        const items = [...e.dataTransfer.items];
        const drop = items.some((item) => isFrameImageType(item.type))
          ? frameDrop(e.clientX, e.clientY, items.length)
          : undefined;
        setOverlay(drop ? { drop } : NO_OVERLAY);
      }
    }
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    setDropHint(false);
    setOverlay(NO_OVERLAY);
    if (readOnly) return;
    e.preventDefault();
    const at = toWorld(e.clientX, e.clientY);
    const tool = e.dataTransfer.getData(TOOL_MIME) as ToolType | '';
    if (tool) {
      void add(tool, { x: at.x - 20, y: at.y - 20 });
      return;
    }
    const files = [...e.dataTransfer.files];
    if (files.length > 0) {
      const frame = frameAt(e.clientX, e.clientY);
      const file = files[0];
      if (frame && !frame.locked && files.length === 1 && file && isFrameImageFile(file)) {
        const max = instance?.limits.uploadMaxBytes ?? 0;
        if (max > 0 && file.size > max) {
          setToast({ text: t('board.errors.tooBig', { name: file.name }), undo: false });
          return;
        }
        uploadToFrame({
          store,
          frameId: frame.id,
          file,
          projectId,
          boardId,
          onInserted: () => frameInserted(frame.id, 'moved'),
        });
      } else void uploadFiles(files, at, undefined, true);
      return;
    }
    const uri = e.dataTransfer
      .getData('text/uri-list')
      .split('\n')
      .find((l) => l && !l.startsWith('#'));
    addText(uri ?? e.dataTransfer.getData('text/plain'), at);
  }

  // Rendering -------------------------------------------------------------------

  const scale = 2 ** Math.ceil(Math.log2(Math.min(4, Math.max(0.25, viewport.zoom))));
  // Kept as the same object while no label changed: every card reads the context.
  const labelsRef = useRef<ReadonlyMap<string, string>>(new Map());
  const labels = useMemo(() => {
    const all = [...snap.byId.values()];
    const next = all.some((e) => e.type === 'frame') ? frameLabels(storyboardOf(all)) : new Map();
    const prev = labelsRef.current;
    const same = prev.size === next.size && [...next].every(([k, v]) => prev.get(k) === v);
    if (!same) labelsRef.current = next;
    return labelsRef.current;
  }, [snap]);
  const largeBoard = snap.byId.size > LARGE_BOARD;
  // Editing a swatch opens its colour picker, with the board's other colours (#308).
  const editedEl = editing ? snap.byId.get(editing) : undefined;
  const pickingColor = editedEl?.type === 'color' && !readOnly ? editedEl : null;
  // A set plan whose lists the server has not prepared opens read-only, saying why (canvas-core
  // planListsReady): a client never converts or makes them.
  const planNotReady =
    editedEl?.type === 'plan' && !readOnly ? planListsReason(doc, editedEl.id) : null;
  const planToEdit = editedEl?.type === 'plan' && !readOnly ? editedEl : null;
  const editedPlan = planNotReady || plansOff ? null : planToEdit;
  useEffect(() => {
    if (!planToEdit || (!planNotReady && !plansOff)) return;
    setEditing(null);
    setViewedPlanId(planToEdit.id);
    if (planNotReady)
      notify(t(planNotReady === 'stuck' ? 'board.planListsStuck' : 'board.planListsNotReady'));
  }, [planNotReady, plansOff, planToEdit, setEditing, notify, t]);
  const { openScene } = usePlanNav();
  const boardScenes = useMemo(
    () => storyboardOf([...snap.byId.values()]).flatMap((g) => (g.scene ? [g.scene] : [])),
    [snap],
  );
  // A scene's "Pianta del set" links to ?plan=<id>: open that plan in its editor, once.
  const [planParam, takePlanParam] = useTakeParam('plan');
  useEffect(() => {
    if (!planParam || conn.status !== 'synced') return;
    takePlanParam();
    const el = snap.byId.get(planParam);
    if (el?.type !== 'plan') return;
    select([el.id]);
    if (readOnly) setViewedPlanId(el.id);
    else setEditing(el.id);
  }, [planParam, takePlanParam, conn.status, snap, select, setEditing, readOnly]);
  const viewedPlan = viewedPlanId ? snap.byId.get(viewedPlanId) : undefined;
  const planModuleOff = moduleOff ?? (plansOff && !readOnly ? 'plan' : null);
  const viewedBase =
    viewedPlan?.type === 'plan' && viewedPlan.variantOf
      ? snap.byId.get(viewedPlan.variantOf)
      : undefined;
  const pickingScenes = scenePicker ? snap.byId.get(scenePicker.id) : undefined;
  const editedBaseEl = editedPlan?.variantOf ? snap.byId.get(editedPlan.variantOf) : undefined;
  const editedBase = editedBaseEl?.type === 'plan' ? editedBaseEl : undefined;
  /** "Duplica come variante": a card next to the plan sharing its Set layer (round 6, h). */
  const newVariant = useCallback(
    (source: Extract<Element, { type: 'plan' }>, open = false) => {
      const count = variantFamily(store.getSnapshot().byId.values(), source).length;
      store.undo.stopCapturing();
      const id = addVariant(doc, source, t('board.plan.variantName', { n: count + 1 }), {
        userId,
        origin: LOCAL,
      });
      store.undo.stopCapturing();
      select([id]);
      if (open) setEditing(id);
    },
    [doc, store, t, userId, select, setEditing],
  );
  // The lenses of the frames of a plan's scenes, proposed for its cameras (round 6, c).
  const planLenses = useMemo(() => {
    const sceneIds = new Set(editedPlan?.sceneIds ?? []);
    if (sceneIds.size === 0) return [];
    return [...snap.byId.values()].flatMap((e) => {
      if (e.type !== 'frame' || !e.parent || !sceneIds.has(e.parent)) return [];
      const mm = lensMillimetres(e.lens);
      return mm ? [{ label: labels.get(e.id) ?? '', mm }] : [];
    });
  }, [editedPlan, snap, labels]);
  const usedColors = useMemo(() => swatchColors(snap.byId.values()), [snap]);
  // The plans of this board the project kit of the set plan editor is derived from live; the
  // other boards' kit comes from the server, asked when a plan is opened (decision 0114).
  const otherKits = useOtherKits(projectId, boardId, guest || !editedPlan);
  const allPlans = useMemo(
    () =>
      [...snap.byId.values()].filter(
        (e): e is Extract<Element, { type: 'plan' }> => e.type === 'plan',
      ),
    [snap],
  );
  const stopEditing = useCallback(() => setEditing(null), [setEditing]);
  const ctx = useMemo<BoardContextValue>(
    () => ({
      store,
      readOnly,
      projectId,
      boardId,
      userId,
      boards,
      setEditing,
      setCropping,
      openBoard: onOpenBoard,
      openElement,
      setNoteEditor,
      frameLabels: labels,
      mapAttribution,
      mapSatelliteAttribution,
      mapTiles,
      notify,
    }),
    [
      notify,
      labels,
      mapAttribution,
      mapSatelliteAttribution,
      mapTiles,
      store,
      readOnly,
      projectId,
      boardId,
      userId,
      boards,
      setEditing,
      onOpenBoard,
      setNoteEditor,
      openElement,
    ],
  );

  /** The part of the board that is drawn: what is on screen and some more around it. */
  const drawnArea = useMemo(
    () =>
      size.w === 0
        ? null
        : inflate(visibleWorld(viewport, size.w, size.h), OVERSCAN_PX / viewport.zoom),
    [viewport, size],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: sizeVersion invalidates measured heights
  const visible = useMemo(() => {
    if (!drawnArea) return [];
    return snap.canvas.filter(
      (el) =>
        el.type !== 'arrow' &&
        (selection.has(el.id) || editing === el.id || intersects(store.rectOf(el), drawnArea)),
    );
  }, [snap, drawnArea, selection, editing, store, sizeVersion]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: sizeVersion invalidates measured heights
  const ground = useMemo(
    () => (visible.length < GROUND_FROM ? null : boundsOf(visible.map((el) => store.rectOf(el)))),
    [visible, store, sizeVersion],
  );

  // shortcut: only pictures placed on the canvas autoplay on a large board, not those inside a
  // column or group (no canvas rect without measuring the DOM); they still play on hover.
  const stillPictures = usePrefersReducedMotion();
  const pictures = useMemo(
    () =>
      largeBoard && !stillPictures
        ? visible.filter((el): el is Extract<typeof el, { type: 'image' }> => el.type === 'image')
        : [],
    [largeBoard, stillPictures, visible],
  );
  const pictureAssetIds = useMemo(() => pictures.map((el) => el.assetId), [pictures]);
  const animated = useAnimatedAssets(pictureAssetIds);
  // The current pick, favoured by the next one so pictures at the edges don't flicker.
  const playedRef = useRef<ReadonlySet<string>>(EMPTY_SET);
  // biome-ignore lint/correctness/useExhaustiveDependencies: sizeVersion invalidates measured heights
  const playingKey = useMemo(() => {
    if (!largeBoard) return null;
    if (stillPictures) return '';
    const moving = pictures.filter((el) => animated.has(el.assetId));
    const view = visibleWorld(viewport, size.w, size.h);
    const rects = moving.map((el) => ({ id: el.id, rect: store.rectOf(el) }));
    // Sorted: the same pictures give the same key however the ranking orders them.
    return playingPictures(rects, view, viewport.zoom, playedRef.current).sort().join(' ');
  }, [largeBoard, stillPictures, pictures, animated, viewport, size, store, sizeVersion]);
  // The same set while the same pictures play, so image cards re-render only when it changes.
  const playing = useMemo(
    () => (playingKey === null ? null : playingKey ? new Set(playingKey.split(' ')) : EMPTY_SET),
    [playingKey],
  );
  useEffect(() => {
    playedRef.current = playing ?? EMPTY_SET;
  }, [playing]);

  /**
   * Where a card is drawn now: the rect being dragged, whose height, for a card that sets only its
   * width, is the one its content takes at that width (a character's portrait grows at 260 px).
   */
  const shownRect = useCallback(
    (el: Element): Rect => {
      const r = overlay.resize?.get(el.id);
      if (!r) return liveRect(el);
      if (growsWithText(el)) return { ...r, h: Math.max(r.h, store.contentHeightOf(el)) };
      return resizesWidthOnly(el) ? { ...r, h: liveRect(el).h } : r;
    },
    [overlay.resize, liveRect, store],
  );

  const arrows = useMemo(
    () => snap.canvas.filter((e): e is ArrowElement => e.type === 'arrow'),
    [snap],
  );
  // Where each arrow is with nothing being dragged or resized.
  // biome-ignore lint/correctness/useExhaustiveDependencies: sizeVersion invalidates measured heights
  const restingEnds = useMemo(
    () => new Map(arrows.map((arrow) => [arrow.id, arrowGeometry(arrow, cardRect)])),
    [arrows, cardRect, sizeVersion],
  );
  // Where each arrow is drawn now, following the cards being dragged or resized; the same map
  // while no arrow does, so the arrows are not drawn again.
  const { moving, offset, resize } = overlay;
  const arrowEndsById = useMemo(() => {
    const changes = (id: string | undefined) =>
      !!id && ((offset && moving?.has(id)) || resize?.has(id));
    const following = arrows.filter(
      (a) => changes(a.id) || changes(a.from.elementId) || changes(a.to.elementId),
    );
    if (following.length === 0) return restingEnds;
    const out = new Map(restingEnds);
    const shifted = (id: string) => {
      if (resize?.has(id)) {
        const el = snap.byId.get(id);
        if (el) return shownRect(el);
      }
      const r = cardRect(id);
      return r && offset && moving?.has(id) ? { ...r, x: r.x + offset.dx, y: r.y + offset.dy } : r;
    };
    for (const arrow of following) {
      const moved = offset && moving?.has(arrow.id);
      const shift = (end: ArrowElement['from']) =>
        moved && !(end.elementId && cardRect(end.elementId))
          ? { ...end, x: end.x + offset.dx, y: end.y + offset.dy }
          : end;
      out.set(
        arrow.id,
        arrowGeometry({ from: shift(arrow.from), to: shift(arrow.to), path: arrow.path }, shifted),
      );
    }
    return out;
  }, [arrows, restingEnds, moving, offset, resize, cardRect, snap.byId, shownRect]);
  // Dragged cards follow the pointer by their nodes alone, so a move draws none of them again.
  // Again when `visible` changes: a card may have come into the document during the drag.
  // biome-ignore lint/correctness/useExhaustiveDependencies: visible and moving say which nodes
  useLayoutEffect(() => {
    if (!offset) return;
    const nodes = rootRef.current?.querySelectorAll<HTMLElement>(
      '.canvas__world > .card.is-moving',
    );
    for (const node of nodes ?? [])
      node.style.transform = `translate(${offset.dx}px, ${offset.dy}px)`;
    return () => {
      for (const node of nodes ?? []) node.style.transform = '';
    };
  }, [offset, moving, visible]);
  // Only the arrows near the view are drawn, as the cards; the same list while they are the same.
  const shownArrowsRef = useRef<readonly ArrowElement[]>([]);
  const shownArrows = useMemo(() => {
    const next = arrows.filter((arrow) => {
      if (selection.has(arrow.id) || editing === arrow.id || moving?.has(arrow.id)) return true;
      const end = arrowEndsById.get(arrow.id);
      return !!end && !!drawnArea && arrowInArea(arrow, end, drawnArea);
    });
    if (!sameList(shownArrowsRef.current, next, Object.is)) shownArrowsRef.current = next;
    return shownArrowsRef.current;
  }, [arrows, arrowEndsById, drawnArea, selection, editing, moving]);

  const selectedEls = useMemo(
    () => [...selection].map((id) => snap.byId.get(id)).filter((e): e is Element => !!e),
    [selection, snap],
  );
  const resizableSelection = useMemo(
    () =>
      selectedEls.filter(
        (el) =>
          el.id !== cropping &&
          el.id !== editedPlan?.id &&
          !el.locked &&
          el.parent === null &&
          el.type !== 'arrow',
      ),
    [selectedEls, cropping, editedPlan?.id],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: sizeVersion invalidates measured heights
  const selectionBox = useMemo(() => {
    const free = selectedEls.filter((e) => e.parent === null);
    // A card being resized carries the bar along, not only once it is let go.
    const b = boundsOf(free.map(shownRect));
    if (!b) return null;
    const a = worldToScreen(viewport, { x: b.x, y: b.y });
    return { x: a.x, y: a.y, w: b.w * viewport.zoom, h: b.h * viewport.zoom };
  }, [selectedEls, viewport, shownRect, sizeVersion]);

  const visibleCards = useMemo(() => snap.canvas.filter((e) => e.type !== 'arrow'), [snap]);
  const frameOf = (id: string | null) => {
    const el = id ? snap.byId.get(id) : undefined;
    return el?.type === 'frame' ? el : null;
  };
  const panelFrame = frameOf(framePanel);
  const storyCard = (() => {
    const el = storyPanel ? snap.byId.get(storyPanel) : undefined;
    return el?.type === 'character' || el?.type === 'location' ? el : undefined;
  })();
  const drawnFrame = frameOf(drawing);
  // Shooting order for arrow navigation while drawing.
  const storyFrames = useMemo(
    () => (drawing ? storyboardOf([...snap.byId.values()]).flatMap((g) => g.frames) : []),
    [drawing, snap],
  );
  // Only while the viewer is open; in reading order (top to bottom, then left to right).
  const viewableElements = useMemo(
    () => (viewing ? viewableInOrder([...snap.byId.values()], guest) : []),
    [viewing, snap, guest],
  );
  const viewedEl = viewing ? snap.byId.get(viewing) : undefined;
  const viewed =
    viewedEl?.type === 'image' ||
    viewedEl?.type === 'file' ||
    (viewedEl?.type === 'link' && isVideoLink(viewedEl.url))
      ? viewedEl
      : null;
  const viewedIndex = viewed ? viewableElements.findIndex((el) => el.id === viewed.id) : -1;
  const closeViewer = useCallback(() => {
    setViewing(null);
  }, []);

  // A search result links to ?el=<id>: select that card and bring it into view, once.
  const focusId = params.get('el');
  useEffect(() => {
    if (preview || !focusId || conn.status !== 'synced' || size.w === 0) return;
    const el = snap.byId.get(focusId);
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        next.delete('el');
        return next;
      },
      { replace: true },
    );
    if (!el) return;
    const top = el.parent && snap.byId.get(el.parent);
    const target = el.parent === null ? el : top && top.parent === null ? top : null;
    select([el.id]);
    if (target) {
      const r = liveRect(target);
      setViewport(centerOn(vp.current, { x: r.x + r.w / 2, y: r.y + r.h / 2 }, size.w, size.h));
    }
    if (el.parent === UNSORTED) setUnsortedOpen(true);
  }, [preview, focusId, conn.status, size, snap, liveRect, select, setParams, setViewport]);

  // The Home's "Non ordinati" links here with ?unsorted=open: open the tray, once.
  const openTray = params.get('unsorted') === 'open';
  useEffect(() => {
    if (!openTray) return;
    setUnsortedOpen(true);
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        next.delete('unsorted');
        return next;
      },
      { replace: true },
    );
  }, [openTray, setParams]);

  const menuItems = useMemo<MenuItem[]>(() => {
    if (!menu) return [];
    if (selection.size === 0) {
      const grid: MenuItem = {
        label: t(dots ? 'board.menu.hideGrid' : 'board.menu.showGrid'),
        action: toggleDots,
      };
      if (readOnly) return [grid];
      // Which storyboard a new scene goes to, the one opened last first (decision 0140).
      const last = defaultStoryboard(storyboards, loadLastStoryboard(userId, projectId));
      if (menu.storyboards)
        return [
          { heading: t('moodboard.whichStoryboard') },
          ...[...storyboards]
            .sort((a, b) => Number(b.id === last) - Number(a.id === last))
            .map((b) => ({
              label: b.title,
              icon: 'storyboard' as const,
              kind: 'storyboard' as const,
              action: () => void newSceneIn(b.id, menu.at),
            })),
        ];
      const [only] = storyboards;
      const scene: MenuItem =
        boardKind === 'storyboard'
          ? {
              label: t('board.palette.add', { type: t('board.types.scene') }),
              action: () => void add('scene', menu.at),
            }
          : (() => {
              // The storyboard it goes to, under the name as in the mockup (decision 0140).
              const where =
                storyboards.length > 1 ? null : (only?.title ?? t('scenesMove.newSceneHint'));
              const label = t('scenesMove.newScene');
              return {
                label: where ? `${label} ${where}` : label,
                content: (
                  <span className="ink-select__label">
                    {label}
                    {where && <small>{where}</small>}
                  </span>
                ),
                action: () =>
                  storyboards.length > 1
                    ? setMenu({ ...menu, storyboards: true })
                    : void newSceneIn(only?.id ?? null, menu.at),
              };
            })();
      return [
        grid,
        { divider: true },
        { label: t('board.menu.newNote'), action: () => void add('note', menu.at) },
        { label: t('board.menu.newColumn'), action: () => void add('column', menu.at) },
        ...(offers('tools', 'scene') ? [scene] : []),
        ...(offers('tools', 'frame')
          ? [
              {
                label: t('board.palette.add', { type: t('board.types.frame') }),
                ...(boardKind === 'storyboard'
                  ? {}
                  : {
                      label: `${t('board.palette.add', { type: t('board.types.frame') })} ${t('scenesMove.frameHint')}`,
                      content: (
                        <span className="ink-select__label">
                          {t('board.palette.add', { type: t('board.types.frame') })}
                          <small>{t('scenesMove.frameHint')}</small>
                        </span>
                      ),
                    }),
                action: () => void add('frame', menu.at),
              },
            ]
          : []),
      ];
    }
    const locked = selectedEls.some((e) => e.locked);
    const single = selectedEls.length === 1 ? selectedEls[0] : undefined;
    // A character's selection bar leaves these to the "more" menu.
    const inMoreMenu = single?.type === 'character';
    // The frames that can take the picture: without one, the menu doesn't offer the move.
    const frames = [...snap.byId.values()].filter((e) => e.type === 'frame' && !e.locked);
    if (single?.type === 'image' && menu.frames && !readOnly && !single.locked) {
      return frames.map((frame) => ({
        label: labels.get(frame.id) || t('board.types.frame'),
        action: () => {
          const moved = moveImageToFrame(store, single.id, frame.id);
          if (!moved) return;
          select([frame.id]);
          frameInserted(frame.id, moved);
        },
      }));
    }
    // A to-do list gathers costumes, props or equipment for a scene (#323, decision 0058).
    const listable = single?.type === 'todo' && !readOnly && !single.locked ? single : undefined;
    const scenes = storyboardOf([...snap.byId.values()]).flatMap((g) => (g.scene ? [g.scene] : []));
    if (listable && menu.scenes) {
      const link = (sceneId: string | undefined) => () =>
        updateElement(doc, listable.id, { sceneId }, LOCAL);
      return [
        { heading: t('board.todo.scene') },
        { label: t('board.todo.noScene'), checked: !listable.sceneId, action: link(undefined) },
        ...scenes.map((scene) => ({
          label: sceneLabel(scene, t),
          checked: listable.sceneId === scene.id,
          action: link(scene.id),
        })),
      ];
    }
    const linked = scenes.find((scene) => scene.id === listable?.sceneId);
    const listItems: MenuItem[] = listable
      ? [
          { heading: t('board.todo.listType') },
          ...[
            undefined,
            ...todoKinds.active,
            // An archived kind stays on the list that has it, ticked, never offered to others.
            ...(listable.list && !todoKinds.active.includes(listable.list) ? [listable.list] : []),
          ].map((list) => ({
            label: list ? todoKinds.label(list) : t('board.todo.lists.none'),
            content: list && <NeededKind list={list} />,
            checked: listable.list === list,
            action: () => updateElement(doc, listable.id, { list }, LOCAL),
          })),
          { divider: true as const },
          {
            label: t('board.todo.sceneOf', {
              scene: linked ? t('needed.sceneNumber', { number: linked.number || '—' }) : '—',
            }),
            icon: 'link' as const,
            disabled: scenes.length === 0,
            hint: scenes.length === 0 ? t('board.todo.noScenes') : undefined,
            action: () => setMenu({ ...menu, scenes: true }),
          },
          { divider: true as const },
        ]
      : [];
    const coverItem = (assetId: string): MenuItem => {
      const isCover = boards?.find((b) => b.id === boardId)?.coverAssetId === assetId;
      return {
        label: t(isCover ? 'board.menu.removeCover' : 'board.menu.setCover'),
        action: () =>
          void setBoardCover(projectId, boardId, isCover ? null : assetId).then(
            () =>
              setToast({
                text: t(isCover ? 'board.menu.coverRemoved' : 'board.menu.coverSet'),
                undo: false,
              }),
            () => setToast({ text: t('board.menu.coverFailed'), undo: false, error: true }),
          ),
      };
    };
    // The colours the media worker found in the picture, as cards beside it (#308).
    const paletteItem = (image: Element): MenuItem[] => {
      const asset = image.type === 'image' && image.assetId && getCachedAsset(image.assetId);
      const colours = asset && asset !== 'missing' ? (asset.palette ?? []) : [];
      if (colours.length === 0) return [];
      return [
        {
          label: t('board.image.palette'),
          action: () => {
            const ids = addPalette(store, image, colours, userId);
            select(ids);
            summarize(ids);
          },
        },
      ];
    };
    const cards = selectedEls.filter((e) => e.type !== 'arrow');
    // The menu in titled sections (open, the card's own tools, organize, share, delete) rather
    // than one long list; joinMenuSections drops the empty ones.
    const sections: MenuSection[] = [
      {
        items: [
          ...listItems,
          ...(menu.fromEditing &&
          single &&
          !readOnly &&
          !single.locked &&
          ['note', 'table', 'column'].includes(single.type)
            ? [
                { heading: t('board.contextual.cardColor') },
                ...[undefined, ...NOTE_COLORS].map((color) => ({
                  label: t(color ? `board.colors.${color}` : 'board.colors.none'),
                  action: () => updateElement(doc, single.id, { color }, LOCAL),
                })),
              ]
            : []),
        ],
      },
      {
        items: [
          ...(single && (single.type === 'image' || single.type === 'file')
            ? [
                {
                  label: t(
                    single.type === 'image' ? 'board.menu.viewImage' : 'board.menu.viewFile',
                  ),
                  action: () => openElement(single),
                },
              ]
            : []),
          ...(single && (single.type === 'board' || single.type === 'link')
            ? [{ label: t('board.menu.open'), action: () => openElement(single) }]
            : []),
          ...(single?.type === 'note'
            ? [{ label: t('board.menu.openDoc'), action: () => openElement(single) }]
            : []),
          ...(single?.type === 'frame'
            ? [{ label: t('board.menu.details'), action: () => openElement(single) }]
            : []),
          ...(single?.type === 'plan' && !readOnly && !plansOff
            ? [{ label: t('board.plan.edit'), shortcut: '↵', action: () => openElement(single) }]
            : []),
          ...(single?.type === 'plan'
            ? scenesOfPlan(single, snap.byId)
                .slice(0, 1)
                .map((scene) => ({
                  label: t('board.plan.openScene', { number: scene.number }),
                  action: () => openScene(scene.id),
                }))
            : []),
          ...(single && single.type !== 'arrow' && !preview
            ? [
                {
                  toolbar: true,
                  sheet: 'comment' as const,
                  label: t('comments.open'),
                  action: () => openComments({ elementId: single.id }),
                },
              ]
            : []),
        ],
      },
      {
        heading: single && t(`board.types.${single.type}`),
        items: [
          ...(single?.type === 'file' && !readOnly && detectedScripts[single.id]
            ? [
                {
                  label: t(
                    offers('kinds', 'storyboard')
                      ? 'screenplay.buildFromFile'
                      : 'screenplay.scenesFromFile',
                  ),
                  icon: 'storyboard' as const,
                  action: () => openDetectedScript(single.id),
                },
              ]
            : []),
          ...(single?.type === 'image' && !readOnly && !single.locked
            ? [
                {
                  toolbar: true,
                  label: t('board.image.cropRotate'),
                  shortcut: 'X',
                  action: () => setCropping(single.id),
                },
                ...(hasImageTransform(single)
                  ? [
                      {
                        toolbar: true,
                        label: t('board.image.restoreOriginal'),
                        action: () => restoreOriginalImage(store, single),
                      },
                    ]
                  : []),
              ]
            : []),
          ...(single &&
          (single.type === 'image' || single.type === 'file') &&
          !readOnly &&
          !single.locked
            ? [{ label: t('board.caption.edit'), action: () => setEditing(single.id) }]
            : []),
          ...(single?.type === 'image' && !readOnly && !single.locked
            ? [
                ...paletteItem(single),
                ...(single.assetId && frames.length > 0
                  ? [
                      {
                        sheet: 'storyboard' as const,
                        label: t('film.frame.moveImage'),
                        action: () => setMenu({ ...menu, frames: true }),
                      },
                    ]
                  : []),
              ]
            : []),
          ...(single?.type === 'image' &&
          single.assetId &&
          !readOnly &&
          !preview &&
          canRenameBoard(boards?.find((b) => b.id === boardId))
            ? [coverItem(single.assetId)]
            : []),
          ...(single &&
          !readOnly &&
          !single.locked &&
          (single.type === 'link' ||
            (single.type === 'file' &&
              (() => {
                const asset = getCachedAsset(single.assetId);
                return asset && asset !== 'missing' && asset.kind === 'video';
              })()))
            ? [{ label: t('board.contextual.appearance'), action: () => setAppearance(single.id) }]
            : []),
          ...(editing && single?.type === 'note' && noteEditor.current
            ? [
                {
                  label: t('board.contextual.clear'),
                  disabled: noteEditor.current.state.selection.empty,
                  action: () =>
                    noteEditor.current &&
                    selectedBlocks(noteEditor.current).unsetAllMarks().clearNodes().run(),
                },
              ]
            : []),
          ...(single?.type === 'link' && !readOnly && !single.locked
            ? [
                {
                  label: t('board.menu.refreshPreview'),
                  action: () =>
                    void fillLinkPreview(doc, single.id, projectId, boardId, single.url).then(
                      (ok) => {
                        if (!ok)
                          setToast({
                            text: t('board.menu.refreshPreviewFailed'),
                            undo: false,
                            error: true,
                          });
                      },
                    ),
                },
              ]
            : []),
          ...(single &&
          single.type === 'board' &&
          !readOnly &&
          !single.locked &&
          canRenameBoard(boards?.find((b) => b.id === single.boardId))
            ? [
                {
                  label: t('board.menu.rename'),
                  shortcut: 'F2',
                  action: () => setEditing(single.id),
                },
                {
                  label: t('board.menu.boardIcon'),
                  action: () => setIconBoard(boards?.find((b) => b.id === single.boardId) ?? null),
                },
              ]
            : []),
          // A board card shows its preview or only its name (decision 0121); old cards stay small.
          ...(single?.type === 'board' && !readOnly && !single.locked
            ? [
                {
                  label: t(showsPreview(single) ? 'board.board.compact' : 'board.board.preview'),
                  action: () =>
                    updateElement(
                      doc,
                      single.id,
                      showsPreview(single)
                        ? { w: DEFAULT_WIDTH.board, h: undefined }
                        : { w: Math.max(single.w, BOARD_CARD_SIZE.w), h: BOARD_CARD_SIZE.h },
                      LOCAL,
                    ),
                },
              ]
            : []),
          ...(single?.type === 'color' && !readOnly && !single.locked
            ? [{ label: t('board.color.edit'), action: () => setEditing(single.id) }]
            : []),
          ...(single?.type === 'section' && !readOnly && !single.locked
            ? [
                {
                  label: t(single.moveCards ? 'board.menu.moveCardsOff' : 'board.menu.moveCardsOn'),
                  action: () =>
                    updateElement(
                      doc,
                      single.id,
                      { moveCards: single.moveCards ? undefined : true },
                      LOCAL,
                    ),
                },
              ]
            : []),
          ...(single?.type === 'table' && !readOnly && !single.locked
            ? tableMenu(doc, single, menu.cell, t)
            : []),
          ...(single?.type === 'plan' && !readOnly && !plansOff
            ? [
                {
                  label: t('board.plan.linkSceneMenu'),
                  action: () => setScenePicker({ id: single.id, x: menu.x, y: menu.y }),
                },
                { label: t('board.plan.variantMenu'), action: () => newVariant(single) },
              ]
            : []),
          ...(single?.type === 'frame' && !readOnly
            ? [{ label: t('board.menu.draw'), action: () => setDrawing(single.id) }]
            : []),
        ],
      },
      {
        heading: t('board.menu.organize'),
        items: readOnly
          ? []
          : [
              {
                toolbar: true,
                label: t('board.menu.tags'),
                action: () => setTagging({ x: menu.x, y: menu.y, ids: [...selection] }),
              },
              {
                toolbar: !inMoreMenu,
                sheet: 'duplicate' as const,
                label: t('board.menu.duplicate'),
                shortcut: '⌘D',
                action: duplicate,
              },
              {
                toolbar: true,
                sheet: 'lock' as const,
                label: locked ? t('board.menu.unlock') : t('board.menu.lock'),
                shortcut: '⌘L',
                action: toggleLock,
              },
              {
                label: t('board.menu.front'),
                shortcut: '⌘]',
                action: () => bringToFront(doc, [...selection], LOCAL),
              },
              {
                label: t('board.menu.back'),
                shortcut: '⌘[',
                action: () => sendToBack(doc, [...selection], LOCAL),
              },
              {
                sheet: 'unsorted' as const,
                label: t('board.menu.toUnsorted'),
                action: () => moveToUnsorted(doc, [...selection], LOCAL),
              },
              // Arrange (#320): the tidy-ups; the selection bar's Arrange menu has them all.
              ...(arrangeable > 1
                ? [
                    {
                      toolbar: true,
                      label: t('board.arrange.mosaic'),
                      shortcut: '⇧T',
                      action: () => arrange('mosaic'),
                    },
                    {
                      toolbar: true,
                      label: t('board.arrange.rows'),
                      action: () => arrange('rows'),
                    },
                  ]
                : []),
            ],
      },
      {
        heading: t('board.menu.share'),
        items: [
          ...(onExportSelection && !preview
            ? [
                {
                  label: t(cards.length === 1 ? 'export.openImage' : 'export.openSelection'),
                  action: onExportSelection,
                },
              ]
            : []),
          ...(!readOnly && cards.length > 0
            ? [
                {
                  toolbar: !inMoreMenu,
                  sheet: 'guest' as const,
                  label: t(
                    cards.every((e) => e.guestHidden)
                      ? 'guestVisibility.show'
                      : 'guestVisibility.hide',
                  ),
                  action: () => toggleGuestHidden(store, [...selection]),
                },
              ]
            : []),
        ],
      },
      {
        items: readOnly
          ? []
          : [
              {
                toolbar: !inMoreMenu,
                sheet: 'delete' as const,
                label: t('board.menu.delete'),
                shortcut: '⌫',
                danger: true,
                action: removeSelection,
              },
            ],
      },
    ];
    // These flags mark actions actually rendered by ContextBar for the same selection.
    // Standalone right-click menus keep the complete permission-filtered action list.
    // The phone's card sheet lists them all: its quick actions take the bar's place.
    const onBar = menu.fromToolbar && !menu.fromEditing && !isPhone;
    return joinMenuSections(
      sections.map((section) => ({
        ...section,
        items: onBar
          ? section.items.filter((item) => !('toolbar' in item && item.toolbar))
          : section.items,
      })),
    );
  }, [
    isPhone,
    menu,
    labels,
    frameInserted,
    editing,
    selection,
    selectedEls,
    boards,
    boardId,
    projectId,
    readOnly,
    preview,
    t,
    add,
    duplicate,
    toggleLock,
    store,
    removeSelection,
    openElement,
    doc,
    setEditing,
    onExportSelection,
    arrangeable,
    arrange,
    userId,
    select,
    summarize,
    dots,
    toggleDots,
    snap,
    openScene,
    newVariant,
    plansOff,
    detectedScripts,
    openDetectedScript,
    offers,
    todoKinds,
    storyboards,
    boardKind,
    newSceneIn,
  ]);

  /** The phone card sheet's own actions (#110), beside the menu's: only with the menu open. */
  const sheetActions = (() => {
    // A list opened from the sheet (frames, scenes) is only that list.
    if (!isPhone || !menu || readOnly || menu.frames || menu.scenes)
      return { moveTargets: [], guestShown: false };
    const single = selectedEls.length === 1 ? selectedEls[0] : undefined;
    const cards = selectedEls.filter((e) => e.type !== 'arrow');
    const free = cards.every((e) => !e.locked);
    const movable = cards.filter((e) => !isContainer(e)).map((e) => e.id);
    return {
      guestShown: !cards.every((e) => e.guestHidden),
      onEdit:
        single && free && (single.type === 'note' || single.type === 'image')
          ? () => setEditing(single.id)
          : undefined,
      onColor:
        free &&
        cards.length > 0 &&
        cards.length === selectedEls.length &&
        cards.every((e) => e.type === 'note' || e.type === 'column' || e.type === 'table')
          ? (color: (typeof NOTE_COLORS)[number] | undefined) => {
              for (const el of cards) updateElement(doc, el.id, { color }, LOCAL);
            }
          : undefined,
      onConnect:
        single && single.parent === null && single.type !== 'arrow'
          ? () => {
              setTool('arrow');
              notify(t('board.sheet.connectHint'));
            }
          : undefined,
      moveTargets:
        free && movable.length === cards.length && movable.length > 0
          ? [...snap.byId.values()]
              .filter((e) => e.type === 'column' && !e.locked && !movable.includes(e.id))
              .map((column) => ({
                id: column.id,
                label: (column.type === 'column' && column.title.trim()) || t('board.types.column'),
                action: () =>
                  moveIntoParent(
                    doc,
                    movable,
                    column.id,
                    snap.columns.get(column.id)?.length ?? 0,
                    LOCAL,
                  ),
              }))
          : [],
      reply:
        single && single.type !== 'arrow' && !preview
          ? { boardId, elementId: single.id }
          : undefined,
    };
  })();

  // biome-ignore lint/correctness/useExhaustiveDependencies: sizeVersion invalidates measured heights
  const rectOf = useCallback((el: Element) => store.rectOf(el), [store, sizeVersion]);
  // The free part of the canvas, as the bounds of a board kept around its content use it (#324).
  const freeArea = freeSize(size, freeInset.current);
  const ghostId = overlay.ghost?.element.id;
  const draggingNested = useMemo(() => (ghostId ? new Set([ghostId]) : undefined), [ghostId]);
  /** Cards with a selection outline or handles, their own or a nested card's. */
  /** Where a card someone else selected sits on the board; nested cards show their column. */
  // biome-ignore lint/correctness/useExhaustiveDependencies: sizeVersion invalidates measured heights
  const peerRect = useCallback(
    (id: string) => {
      let el = snap.byId.get(id);
      if (el?.parent) el = snap.byId.get(el.parent);
      return el ? store.rectOf(el) : null;
    },
    [snap, store, sizeVersion],
  );

  const worldTransform = `translate(${-viewport.x * viewport.zoom}px, ${-viewport.y * viewport.zoom}px) scale(${viewport.zoom})`;

  // Kept the same while the view moves, so the bars around the board are not drawn again.
  const jumpTo = useCallback(
    (p: Point) => setViewport(centerOn(vp.current, p, size.w, size.h)),
    [setViewport, size],
  );
  const snapControl = useMemo(
    () => (readOnly ? undefined : { on: magnet, onToggle: toggleMagnet }),
    [readOnly, magnet, toggleMagnet],
  );
  const productionId = production?.id;
  const dockActions = useMemo(
    () => ({
      onAdd: (type: ToolType) => void add(type),
      onCanvas: (kind?: BoardKind) => void insertCanvas(kind),
      onProduction: productionId ? () => onOpenBoard(productionId) : undefined,
      onScreenplay: () => setImportingScript(true),
      onVoiceNote: canRecord() ? () => setRecording(center()) : undefined,
    }),
    [add, insertCanvas, productionId, onOpenBoard, center],
  );

  // Roving focus (#825): Tab reaches one card, the focused, the selected or the first one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: sizeVersion invalidates measured heights
  const focusBoxes = useCallback(
    () =>
      visible.filter((el) => el.parent === null).map((el) => ({ id: el.id, ...store.rectOf(el) })),
    [visible, store, sizeVersion],
  );
  const focusCardEl = (id: string) =>
    rootRef.current
      ?.querySelector<HTMLElement>(`.card--free[data-el="${CSS.escape(id)}"]`)
      ?.focus({ preventScroll: true });
  const tabStop = useMemo(
    () =>
      (cardFocus && visible.some((el) => el.id === cardFocus) && cardFocus) ||
      (selection.size === 1 && visible.find((el) => selection.has(el.id))?.id) ||
      firstCard(focusBoxes()),
    [cardFocus, visible, selection, focusBoxes],
  );

  /** Whether a card, or one inside it, is the one being edited or cropped. */
  const holds = (el: Element, id: string | null): id is string =>
    id !== null && (el.id === id || snap.byId.get(id)?.parent === el.id);

  // The card playing a video gets the zoom too: its controls keep their screen size.
  const drawsOutline = (el: Element) =>
    el.id === cardFocus ||
    el.id === playingInline ||
    (isContainer(el) && !!snap.columns.get(el.id)?.some((c) => c.id === playingInline)) ||
    selection.has(el.id) ||
    !!overlay.moving?.has(el.id) ||
    (isContainer(el) && !!snap.columns.get(el.id)?.some((c) => selection.has(c.id)));

  const croppingElement =
    !readOnly &&
    cropping &&
    selectedEls.length === 1 &&
    selectedEls[0]?.id === cropping &&
    selectedEls[0].type === 'image' &&
    !selectedEls[0].locked
      ? selectedEls[0]
      : null;

  return (
    <CardContexts value={ctx} scale={scale}>
      <div
        ref={rootRef}
        tabIndex={-1}
        className={[
          'canvas',
          tool === 'hand' || spaceDown.current ? 'canvas--hand' : '',
          tool === 'arrow' ? 'canvas--arrow' : '',
          gesture.current?.kind === 'pan' ? 'canvas--panning' : '',
        ].join(' ')}
        onPointerDown={outsideDialogs(onPointerDown)}
        onPointerMove={outsideDialogs(onPointerMove)}
        onPointerLeave={() => presence.cursor(null)}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onLostPointerCapture={onLostPointerCapture}
        onDoubleClick={outsideDialogs(onDoubleClick)}
        onContextMenu={outsideDialogs(onContextMenu)}
        onDragOver={filesStayOutOfDialogs(onDragOver)}
        onDragLeave={() => {
          setDropHint(false);
          setOverlay(NO_OVERLAY);
        }}
        onDrop={filesStayOutOfDialogs(onDrop)}
        data-testid="canvas"
        aria-label={t('board.canvas')}
        role="application"
        onFocus={(e) => {
          const id = (e.target as HTMLElement).matches('.card--free[data-el]')
            ? (e.target as HTMLElement).dataset.el
            : undefined;
          if (id) setCardFocus(id);
        }}
      >
        <span className="ink-sr-only" aria-live="polite">
          {spoken}
        </span>
        {dots && <Dots viewport={viewport} />}
        {bounded && size.w > 0 && (
          <AreaEdges
            area={panArea(content, freeArea.w, freeArea.h)}
            viewport={viewport}
            width={size.w}
            height={size.h}
          />
        )}
        {bounded && (
          <div ref={glowRef} className="canvas__glow" aria-hidden="true">
            <span className="canvas__glow-left" />
            <span className="canvas__glow-right" />
            <span className="canvas__glow-top" />
            <span className="canvas__glow-bottom" />
          </div>
        )}
        <div
          className={
            viewport.zoom < FAR_ZOOM ? 'canvas__world canvas__world--far' : 'canvas__world'
          }
          style={{ transform: worldTransform }}
        >
          {ground && (
            <div
              className="canvas__ground"
              aria-hidden="true"
              style={{ left: ground.x, top: ground.y, width: ground.w, height: ground.h }}
            />
          )}
          <PlayingContext.Provider value={playing}>
            {visible.map((el) => (
              <Card
                key={el.id}
                element={el}
                selected={selection.has(el.id)}
                moving={!!offset && !!moving?.has(el.id)}
                resize={overlay.resize?.get(el.id)}
                childrenOf={isContainer(el) ? snap.columns.get(el.id) : undefined}
                selection={isContainer(el) ? selection : undefined}
                draggingIds={isContainer(el) ? draggingNested : undefined}
                editing={holds(el, editing) ? editing : undefined}
                cropping={holds(el, cropping) ? cropping : undefined}
                zoom={drawsOutline(el) ? viewport.zoom : undefined}
                tabStop={el.id === tabStop}
              />
            ))}
          </PlayingContext.Provider>
          {!readOnly &&
            !overlay.offset &&
            (resizableSelection.length > 1
              ? (() => {
                  const groupBounds = boundsOf(resizableSelection.map(shownRect));
                  return groupBounds ? (
                    <ResizeHandles
                      group
                      rect={groupBounds}
                      zoom={viewport.zoom}
                      resizing={(overlay.resize?.size ?? 0) > 0}
                    />
                  ) : null;
                })()
              : resizableSelection.length === 1 &&
                  visible.some((v) => v.id === resizableSelection[0]!.id)
                ? (() => {
                    const el = resizableSelection[0]!;
                    return (
                      <ResizeHandles
                        key={el.id}
                        id={el.id}
                        rect={shownRect(el)}
                        zoom={viewport.zoom}
                        resizing={overlay.resize?.has(el.id) ?? false}
                      />
                    );
                  })()
                : null)}
          <PeerOutlines peers={peers} zoom={viewport.zoom} rectOf={peerRect} />
          {overlay.ghost && (
            <div
              className="canvas__ghost"
              style={{
                left: overlay.ghost.x,
                top: overlay.ghost.y,
                width: overlay.ghost.w,
                ['--zoom' as string]: viewport.zoom,
              }}
            >
              <Card element={overlay.ghost.element} nested selected />
            </div>
          )}
          {(arrows.length > 0 || overlay.arrow) && (
            <ArrowLayer
              doc={doc}
              arrows={shownArrows}
              ends={arrowEndsById}
              selection={selection}
              editing={editing}
              draft={overlay.arrow}
              onDone={stopEditing}
            />
          )}
          {overlay.guides?.map((g) => (
            <span
              key={`${g.axis}-${g.at}`}
              className={`canvas__guide canvas__guide--${g.axis}`}
              style={
                g.axis === 'x'
                  ? {
                      left: g.at,
                      top: g.from,
                      height: g.to - g.from,
                      ['--zoom' as string]: viewport.zoom,
                    }
                  : {
                      top: g.at,
                      left: g.from,
                      width: g.to - g.from,
                      ['--zoom' as string]: viewport.zoom,
                    }
              }
            />
          ))}
        </div>
        <div className="canvas__peers" style={{ transform: worldTransform }}>
          <PeerCursors peers={peers} zoom={viewport.zoom} />
        </div>

        {overlay.marquee && (
          <div
            className="canvas__marquee"
            style={{
              left: overlay.marquee.x,
              top: overlay.marquee.y,
              width: overlay.marquee.w,
              height: overlay.marquee.h,
            }}
          />
        )}
        {(overlay.drop?.kind === 'frame' || overlay.drop?.kind === 'frameNote') &&
          (() => {
            const drop = overlay.drop;
            const frame = snap.byId.get(drop.id);
            const card = rootRef.current?.querySelector<HTMLElement>(
              `.card[data-el="${CSS.escape(drop.id)}"]`,
            );
            const box = card?.getBoundingClientRect();
            const rootBox = rootRef.current?.getBoundingClientRect();
            if (frame?.type !== 'frame' || !box || !rootBox) return null;
            if (drop.kind === 'frameNote')
              return (
                <span
                  className={`canvas__frame-note${drop.note === 'locked' ? ' is-locked' : ''}`}
                  style={{ left: box.left - rootBox.left, top: box.bottom - rootBox.top + 6 }}
                >
                  {drop.note === 'locked' && <Icon name="lock" size={12} />}
                  {drop.note === 'locked'
                    ? t('film.frame.dropLocked')
                    : t('film.frame.dropMany', { count: drop.note })}
                </span>
              );
            const label = labels.get(frame.id) ?? '';
            const picture = card?.querySelector('.card__frame')?.getBoundingClientRect() ?? box;
            return (
              <div
                className="canvas__frame-drop"
                style={{
                  left: picture.left - rootBox.left + 6,
                  top: picture.top - rootBox.top + 6,
                  width: picture.width - 12,
                  height: picture.height - 6,
                }}
              >
                <span className="canvas__frame-drop-label">
                  {frame.assetId ? (
                    <>
                      {t('film.frame.dropReplace')}
                      <br />
                      {t('film.frame.dropDrawingStays')}
                    </>
                  ) : (
                    t(isPhone ? 'film.frame.dropBecomesShort' : 'film.frame.dropBecomes', { label })
                  )}
                </span>
              </div>
            );
          })()}
        {overlay.drop?.kind === 'column' && (
          <div
            className="canvas__insert"
            style={{
              left: overlay.drop.line.x,
              top: overlay.drop.line.y,
              width: overlay.drop.line.w,
            }}
          />
        )}
        {!readOnly &&
          scriptHint &&
          snap.byId.has(scriptHint) &&
          !importingScript &&
          (() => {
            const element = snap.byId.get(scriptHint);
            if (!element) return null;
            const rect = liveRect(element);
            const at = worldToScreen(viewport, { x: rect.x, y: rect.y + rect.h });
            return (
              <div
                className="screenplay-hint"
                style={{
                  ['--hint-left' as string]: `${Math.max(10, Math.min(at.x, size.w - 460))}px`,
                  ['--hint-top' as string]: `${at.y + 10}px`,
                }}
                role="status"
                onPointerDown={(e) => e.stopPropagation()}
              >
                <span className="screenplay-hint__icon" style={kindStyle('storyboard')} aria-hidden>
                  <Icon name="storyboard" size={14} />
                </span>
                <span>{t('screenplay.detected')}</span>
                <Button
                  className="screenplay-hint__action"
                  variant="ghost"
                  onClick={() => openDetectedScript(scriptHint)}
                >
                  {t(offers('kinds', 'storyboard') ? 'screenplay.build' : 'screenplay.buildScenes')}
                </Button>
                <Button
                  variant="ghost"
                  icon="close"
                  aria-label={t('screenplay.cancel')}
                  onClick={() => setScriptHint(null)}
                />
              </div>
            );
          })()}
        {dropHint && <div className="canvas__drophint">{t('board.dropFiles')}</div>}
        {/* Scenes outside a storyboard (decision 0140): asked once, then the board's ⋯ menu. */}
        {movesScenes && looseScenes.length > 0 && !scenesAnswered && !toast && !moveChoice && (
          <LooseScenesNotice
            count={looseScenes.length}
            busy={moveBusy}
            onMove={() => void startSceneMove()}
            onLater={answerScenesNotice}
          />
        )}
        {moveChoice && (
          <MoveScenesDialog
            choice={moveChoice}
            busy={moveBusy}
            error={moveError}
            onMove={(id) => {
              const chosen = storyboards.find((b) => b.id === id);
              void runSceneMove(
                chosen
                  ? { id: chosen.id, title: chosen.title }
                  : { title: moveChoice.newTitle, new: true },
                undefined,
                true,
              );
            }}
            onClose={() => {
              if (!moveBusy) setMoveChoice(null);
            }}
          />
        )}

        {/* Starting points (#312): only for people who can edit, gone with the first card. */}
        {snap.canvas.length === 0 &&
          conn.status === 'synced' &&
          !readOnly &&
          !guest &&
          !preview && (
            <EmptyBoardStart
              onScreenplay={() => setImportingScript(true)}
              onCanvas={(kind) => void insertCanvas(kind)}
              onProduction={production ? () => onOpenBoard(production.id) : undefined}
              onModuleOn={turnOnModule}
            />
          )}

        {!overlay.offset &&
          !overlay.marquee &&
          selectionBox &&
          // A plan being edited has its own tools and bar.
          !editedPlan &&
          (croppingElement ? (
            <ImageCropToolbar
              box={selectionBox}
              element={croppingElement}
              onDone={() => setCropping(null)}
            />
          ) : (
            <ContextBar
              box={selectionBox}
              elements={selectedEls}
              editing={editing ?? appearance}
              onDone={() => {
                setEditing(null);
                setAppearance(null);
              }}
              editor={editing ? noteEditor.current : null}
              readOnly={readOnly}
              onComments={
                !preview &&
                selectedEls.length === 1 &&
                selectedEls[0] &&
                selectedEls[0].type !== 'arrow'
                  ? openComments.bind(null, { elementId: selectedEls[0].id })
                  : undefined
              }
              onArrange={arrange}
              gap={tidyGap}
              onGap={setTidyGap}
              onGroup={groupIntoColumn}
              onLock={toggleLock}
              onGuestHidden={() => toggleGuestHidden(store, [...selection])}
              onDelete={removeSelection}
              onDuplicate={duplicate}
              onMore={(x, y, opener) =>
                setMenu({
                  x,
                  y,
                  at: screenToWorld(vp.current, { x, y }),
                  origin: opener,
                  fromToolbar: true,
                  fromEditing: Boolean(editing || appearance),
                })
              }
              onColor={(color) => {
                for (const el of selectedEls) {
                  if (el.type === 'note' || el.type === 'column' || el.type === 'table')
                    updateElement(doc, el.id, { color }, LOCAL);
                }
              }}
              onTags={(x, y) => setTagging({ x, y, ids: [...selection] })}
              extra={
                <>
                  {selectedEls.length === 1 && selectedEls[0]?.type === 'character' && (
                    <button
                      type="button"
                      className="ctxbar__btn ctxbar__done"
                      onClick={() => selectedEls[0] && openElement(selectedEls[0])}
                    >
                      {t('story.character.sheet')}
                    </button>
                  )}
                  {!readOnly &&
                    selectedEls.length === 1 &&
                    selectedEls[0]?.type === 'image' &&
                    !selectedEls[0].locked && (
                      <>
                        <BarButton
                          icon="crop"
                          label={t('board.image.cropRotate')}
                          active={cropping === selectedEls[0].id}
                          onClick={() =>
                            setCropping((prev) =>
                              prev === selectedEls[0]?.id ? null : (selectedEls[0]?.id ?? null),
                            )
                          }
                        />
                        {hasImageTransform(selectedEls[0]) && (
                          <BarButton
                            icon="undo"
                            label={t('board.image.restoreOriginal')}
                            onClick={() => {
                              const img = selectedEls[0];
                              if (img?.type === 'image') restoreOriginalImage(store, img);
                            }}
                          />
                        )}
                      </>
                    )}
                  {selectedEls.every((e) => e.type === 'arrow') && (
                    <ArrowStyleButtons
                      doc={doc}
                      arrows={selectedEls as ArrowElement[]}
                      rectOf={cardRect}
                      onLabel={
                        selectedEls.length === 1 && selectedEls[0] && !selectedEls[0].locked
                          ? setEditing.bind(null, selectedEls[0].id)
                          : undefined
                      }
                    />
                  )}
                </>
              }
            />
          ))}
        {iconBoard && (
          <ProjectAppearanceDialog
            project={{
              id: iconBoard.id,
              name: iconBoard.title,
              icon: iconBoard.icon ?? defaultProjectIcon(iconBoard.id),
              myRole: iconBoard.myRole,
            }}
            board={{ save: (icon) => setBoardIcon(projectId, iconBoard.id, icon) }}
            onClose={() => setIconBoard(null)}
          />
        )}
        {deletingBoardCard && (
          <DeleteBoardDialog
            projectId={projectId}
            board={deletingBoardCard.board}
            subBoards={descendantIds(boards, deletingBoardCard.board.id).size}
            onClose={() => setDeletingBoardCard(null)}
            onRemoveCardOnly={() => {
              const { cardId } = deletingBoardCard;
              setDeletingBoardCard(null);
              deleteCards(new Set([cardId]));
            }}
            onDeleted={() => {
              const { cardId, board } = deletingBoardCard;
              setDeletingBoardCard(null);
              store.undo.stopCapturing();
              deleteElements(doc, [cardId], LOCAL);
              store.undo.stopCapturing();
              setSelection(EMPTY_SET);
              setToast({ text: t('boardDelete.deleted', { name: board.title }), undo: false });
            }}
          />
        )}
        {tagging && (
          <TagPopover
            x={tagging.x}
            y={tagging.y}
            anchor={() => {
              const id = tagging.ids[0];
              return id
                ? (rootRef.current?.querySelector<HTMLElement>(
                    `.card[data-el="${CSS.escape(id)}"]`,
                  ) ?? null)
                : null;
            }}
            projectId={projectId}
            elements={tagging.ids.map((id) => snap.byId.get(id)).filter((e) => e !== undefined)}
            onChange={(changes) =>
              updateElements(
                doc,
                changes.map((c) => ({ id: c.id, patch: { tags: c.tags } })),
                LOCAL,
              )
            }
            onClose={() => setTagging(null)}
          />
        )}
        {noteSheet && (
          <NoteSideSheet
            key={noteSheet}
            breadcrumb={breadcrumb ?? [boards?.find((board) => board.id === boardId)?.title ?? '']}
            onComments={
              !guest && !preview
                ? () => {
                    setNoteSheet(null);
                    openComments({ elementId: noteSheet });
                  }
                : undefined
            }
            noteId={noteSheet}
            store={store}
            readOnly={readOnly}
            live={
              guest || preview
                ? undefined
                : {
                    peers,
                    presence,
                    saves: conn.saves,
                    status: conn.status,
                    unstored: !!conn.unstored,
                    projectId,
                    boardId,
                  }
            }
            onClose={() => {
              const body = store.map(noteSheet)?.get('body');
              if (
                newNote.current === noteSheet &&
                !readOnly &&
                body instanceof Y.XmlFragment &&
                isEmpty(body)
              )
                deleteElements(doc, [noteSheet]);
              setNoteSheet(null);
            }}
            onEditOnCanvas={() => {
              setEditing(noteSheet);
              setNoteSheet(null);
            }}
          />
        )}
        {panelFrame && (
          <div className="canvas__panel">
            <FramePanel
              key={panelFrame.id}
              store={store}
              userId={userId}
              frame={panelFrame}
              label={labels.get(panelFrame.id) ?? ''}
              boardAspect={boardAspect}
              projectId={projectId}
              boardId={boardId}
              readOnly={readOnly}
              onClose={() => setFramePanel(null)}
              onDraw={() => setDrawing(panelFrame.id)}
              onDelete={() => deleteCards(new Set([panelFrame.id]))}
              onInserted={(result) => frameInserted(panelFrame.id, result)}
            />
          </div>
        )}
        {storyCard && !panelFrame && (
          <div className="canvas__panel">
            <StoryCardPanel
              key={storyCard.id}
              store={store}
              card={storyCard}
              projectId={projectId}
              boardId={boardId}
              readOnly={readOnly}
              onClose={() => setStoryPanel(null)}
            />
          </div>
        )}
        {editedPlan && (
          <PlanEditor
            key={editedPlan.id}
            store={store}
            plan={editedPlan}
            phone={isPhone}
            scenes={boardScenes}
            lenses={planLenses}
            cards={snap.byId}
            labels={labels}
            kitPlans={allPlans}
            otherKits={otherKits}
            base={editedBase}
            family={editedPlan ? variantFamily(snap.byId.values(), editedPlan) : []}
            onSwitch={(id) => {
              select([id]);
              setEditing(id);
            }}
            onNewVariant={() => editedPlan && newVariant(editedPlan, true)}
            onOpenScene={openScene}
            projectId={guest || preview ? undefined : projectId}
            boardId={guest || preview ? undefined : boardId}
            boardAspect={boardAspect}
            onOpenCard={(id) => {
              const card = snap.byId.get(id);
              setEditing(null);
              if (card) requestAnimationFrame(() => openElement(card));
            }}
            onClose={() => setEditing(null)}
          />
        )}
        {viewedPlan?.type === 'plan' && (
          <PlanViewer
            plan={viewedPlan}
            base={viewedBase?.type === 'plan' ? viewedBase : undefined}
            family={variantFamily(snap.byId.values(), viewedPlan)}
            phone={isPhone}
            guest={!!guest}
            store={store}
            scope={guest || preview ? undefined : { projectId, boardId }}
            onSwitch={setViewedPlanId}
            onClose={() => setViewedPlanId(null)}
            notice={
              planModuleOff ? (
                <ModuleOff
                  module={planModuleOff}
                  onTurnOn={() => {
                    setViewedPlanId(null);
                    setEditing(viewedPlan.id);
                  }}
                />
              ) : undefined
            }
          />
        )}
        {pickingScenes?.type === 'plan' && scenePicker && !readOnly && !plansOff && (
          <ScenePicker
            store={store}
            plan={pickingScenes}
            scenes={boardScenes}
            style={{ position: 'fixed', left: scenePicker.x, top: scenePicker.y }}
            onClose={() => setScenePicker(null)}
          />
        )}
        {drawnFrame && (
          <DrawingEditor
            store={store}
            frame={drawnFrame}
            label={labels.get(drawnFrame.id) ?? ''}
            boardAspect={boardAspect}
            readOnly={readOnly}
            userId={userId}
            projectId={projectId}
            boardId={boardId}
            frames={storyFrames}
            labels={labels}
            onPick={setDrawing}
            onClose={() => setDrawing(null)}
          />
        )}
        {/* On the body: the canvas's touch-action and gesture handlers would block pinch-zoom. */}
        {viewed &&
          createPortal(
            <MediaViewer
              instanceAdmin={user?.role === 'admin'}
              onFrameSaved={(frameId, imageId) => {
                if (imageId) select([imageId]);
                if (frameId) frameInserted(frameId, 'moved');
                else setToast({ text: t('frameGrab.added'), undo: true, ok: true });
              }}
              onOfficeTable={(id, name, rows) =>
                setToast({
                  text: t('office.created', { name, rows }),
                  undo: true,
                  show: [id],
                  ok: true,
                })
              }
              store={store}
              element={viewed}
              projectId={projectId}
              userId={userId}
              readOnly={readOnly}
              onClose={closeViewer}
              gallery={
                viewableElements.length > 1 && viewedIndex >= 0
                  ? {
                      index: viewedIndex,
                      total: viewableElements.length,
                      onPrevious: () => {
                        const prev = viewableElements[viewedIndex - 1];
                        if (prev) setViewing(prev.id);
                      },
                      onNext: () => {
                        const next = viewableElements[viewedIndex + 1];
                        if (next) setViewing(next.id);
                      },
                      onSelect: (idx: number) => {
                        const target = viewableElements[idx];
                        if (target) setViewing(target.id);
                      },
                      items: viewableElements.map((el) => ({
                        id: el.id,
                        assetId: el.type === 'link' ? el.imageAssetId : el.assetId,
                        filename:
                          el.type === 'link'
                            ? el.title || el.url
                            : el.type === 'image'
                              ? el.caption
                              : 'name' in el && typeof el.name === 'string'
                                ? el.name
                                : undefined,
                        type: el.type,
                      })),
                      usedIn: [],
                    }
                  : undefined
              }
            />,
            document.body,
          )}

        {pickingColor && (
          <ColorPicker
            id={pickingColor.id}
            hex={pickingColor.hex}
            used={usedColors}
            onChange={(hex) => updateElement(doc, pickingColor.id, { hex }, LOCAL)}
            onCopied={notify}
            onClose={stopEditing}
          />
        )}
        {menu &&
          menuItems.length > 0 &&
          (isPhone && selectedEls.length > 0 ? (
            <CardSheet
              key={menu.scenes ? 'scenes' : menu.frames ? 'frames' : 'main'}
              store={store}
              elements={selectedEls}
              items={menuItems}
              {...sheetActions}
              onClose={() => setMenu(null)}
            />
          ) : (
            <ContextMenu
              key={menu.scenes ? 'scenes' : menu.storyboards ? 'storyboards' : 'main'}
              x={menu.x}
              y={menu.y}
              label={t('board.contextMenu')}
              items={menuItems}
              onClose={(reason) => {
                setMenu(null);
                // From the keyboard: back to the card or control it was opened on, or the board.
                if (reason === 'escape') focusBack(menu.origin, rootRef.current);
              }}
            />
          ))}

        <div className="canvas__corner" data-chrome>
          {!readOnly && prefs.undoButtons && (
            <HistoryControls onUndo={() => store.undo.undo()} onRedo={() => store.undo.redo()} />
          )}
          <Minimap
            elements={visibleCards}
            rectOf={rectOf}
            viewport={viewport}
            size={size}
            onJump={jumpTo}
          />
          <ZoomControls
            zoom={viewport.zoom}
            onZoom={zoomTo}
            zoomOutDisabled={
              bounded &&
              size.w > 0 &&
              viewport.zoom <=
                minZoomFor(panArea(content, freeArea.w, freeArea.h), freeArea.w, freeArea.h) + 1e-3
            }
            snap={snapControl}
          />
        </div>
        {!readOnly && (
          // Centres the bar on the part of the board beside the navigation, clear of the corner.
          <div className="canvas__dock">
            <Toolbar
              tool={tool}
              onTool={setTool}
              {...dockActions}
              onModuleOn={turnOnModule}
              phone={isPhone}
            />
          </div>
        )}
        {recording && !readOnly && (
          <VoiceNoteRecorder
            onSave={(file) => void uploadFiles([file], recording)}
            onClose={() => setRecording(null)}
          />
        )}
        {/* Bottom right: uploads stack above the unsorted tray. */}
        <div className="canvas__tray">
          <UploadPanel />
          {/* Guests don't see the unsorted tray; members and previews still do. */}
          {/* On a large board the tray's GIFs play only on hover or selection. */}
          {!guest && (
            <PlayingContext.Provider value={largeBoard ? EMPTY_SET : null}>
              <UnsortedDrawer
                ref={unsortedRef}
                items={snap.unsorted}
                open={unsortedOpen}
                onToggle={() => setUnsortedOpen((o) => !o)}
                onPlaceAll={placeAllUnsorted}
                selection={selection}
                dropping={overlay.drop?.kind === 'unsorted'}
                dragging={overlay.moving !== undefined}
                draggingIds={draggingNested}
                editing={editing}
                cropping={cropping}
              />
            </PlayingContext.Provider>
          )}
        </div>
        {/* On the body: the dialog is the viewport's, not a card of the board. */}
        {importingScript &&
          createPortal(
            <ScreenplayImportDialog
              targets={offers('kinds', 'storyboard') ? ['new'] : ['append']}
              scenesOnly={!offers('kinds', 'storyboard')}
              initialFile={initialScript}
              onImport={offers('kinds', 'storyboard') ? insertScreenplay : insertScenes}
              onClose={() => {
                setImportingScript(false);
                setInitialScript(undefined);
              }}
            />,
            document.body,
          )}
        {mapSheet &&
          (() => {
            const map = snap.byId.get(mapSheet);
            return map?.type === 'map' && map.lat !== undefined && map.lon !== undefined ? (
              <MapDialog
                id={map.id}
                name={map.name || map.address || t('board.map.untitled')}
                place={{ lat: map.lat, lon: map.lon, zoom: map.zoom ?? 16 }}
                onClose={() => setMapSheet(null)}
              />
            ) : null;
          })()}
        {linkDraft?.map && (
          <MapDraft
            projectId={projectId}
            boardId={boardId}
            geocoding={instance?.maps?.geocoding ?? false}
            at={worldToScreen(viewport, linkDraft.at)}
            onCancel={() => setLinkDraft(null)}
            onSubmit={(value) => {
              setLinkDraft(null);
              addMap(linkDraft.at, value);
            }}
          />
        )}
        {linkDraft && !linkDraft.map && (
          <LinkDraft
            at={worldToScreen(viewport, linkDraft.at)}
            onCancel={() => setLinkDraft(null)}
            onSubmit={(url) => {
              const el = createElement(
                doc,
                'link',
                linkDraft.at,
                { url },
                { userId, origin: LOCAL },
              );
              setLinkDraft(null);
              select([el.id]);
              void fillLinkPreview(doc, el.id, projectId, boardId, url);
            }}
          />
        )}
        {toast && (
          <Toast
            key={toastKey}
            text={toast.text}
            ok={toast.ok}
            error={toast.error}
            onShow={
              toast.action?.run ?? (toast.show ? () => showCards(toast.show ?? []) : undefined)
            }
            showLabel={toast.action?.label}
            onUndo={
              !toast.undo || readOnly
                ? undefined
                : toast.undo === true
                  ? () => store.undo.undo()
                  : toast.undo
            }
            history={store.undo}
            onClose={closeToast}
          />
        )}
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            void uploadFiles(files, pendingImageAt.current ?? center());
          }}
        />
      </div>
    </CardContexts>
  );
}

/**
 * What the cards read, beside their props. The boards' counts are asked for here, not in the
 * canvas: they change with every card added, and only the board cards show them.
 */
function CardContexts({
  value,
  scale,
  children,
}: {
  value: BoardContextValue;
  scale: number;
  children: ReactNode;
}) {
  // Guests have no project to count in; versions show the counts of today.
  const guest = useContext(GuestModeContext);
  const counts = useBoardCounts(guest ? undefined : value.projectId, value.boards);
  return (
    <BoardContext.Provider value={value}>
      <ScaleContext.Provider value={scale}>
        <BoardCountsContext.Provider value={counts}>{children}</BoardCountsContext.Provider>
      </ScaleContext.Provider>
    </BoardContext.Provider>
  );
}

/**
 * A dialog is a child of the board in React's tree even though it sits in the top layer (or on
 * the body), so its pointer and drop events bubble up to the board: pressing Cancel would start
 * a marquee and a double click would add a note. The board leaves those events alone.
 */
function outsideDialogs<E extends { target: EventTarget }>(handler: (e: E) => void) {
  return (e: E) => {
    if ((e.target as HTMLElement).closest?.('dialog, [role="dialog"]')) return;
    handler(e);
  };
}

/** As outsideDialogs, and a file let go on a dialog does nothing: the browser would open it. */
function filesStayOutOfDialogs(handler: (e: DragEvent<HTMLDivElement>) => void) {
  return (e: DragEvent<HTMLDivElement>) => {
    if (!(e.target as HTMLElement).closest?.('dialog, [role="dialog"]')) return handler(e);
    if (e.defaultPrevented || !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'none';
  };
}

function LinkDraft({
  at,
  onSubmit,
  onCancel,
}: {
  at: Point;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [value, setValue] = useState('');
  const [error, setError] = useState(false);
  return (
    <form
      className="canvas__linkdraft"
      style={{ left: at.x, top: at.y }}
      data-chrome
      onSubmit={(e) => {
        e.preventDefault();
        const href = typedUrl(value);
        if (href) onSubmit(href);
        else setError(true);
      }}
    >
      <Input
        autoFocus
        value={value}
        placeholder={t('board.link.placeholder')}
        aria-label={t('board.link.label')}
        aria-invalid={error || undefined}
        aria-describedby={id}
        onChange={(e) => {
          setValue(e.target.value);
          setError(false);
        }}
        onKeyDown={(e) => e.key === 'Escape' && onCancel()}
        onBlur={() => !value && onCancel()}
      />
      <p id={id} role="alert">
        {error && t('board.contextual.invalidLink')}
      </p>
    </form>
  );
}
