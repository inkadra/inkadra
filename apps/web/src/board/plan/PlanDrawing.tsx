// SPDX-License-Identifier: AGPL-3.0-only
import {
  beamOpacity,
  beamStrength,
  beamWarmth,
  blockingCurve,
  blockingPositions,
  type CardsById,
  CHARACTER_COLOURS,
  type GlyphPart,
  glyphOf,
  glyphStroke,
  iconCone,
  iconGlow,
  iconGlyph,
  iconLabel,
  iconSubLabel,
  iconTransform,
  labelAnchor,
  linkedPlan,
  measureEnds,
  measureText,
  openingLines,
  PLAN_DRAW_ORDER,
  PLAN_INK,
  PLAN_LABEL_SIZE,
  PLAN_ROOM_SIZE_GAP,
  PLAN_SUB_LABEL_SIZE,
  PLAN_TEXT_SIZES,
  PLAN_VIEW_H,
  PLAN_VIEW_W,
  type PlanDrawLayer,
  type PlanElement,
  type PlanNoteTool,
  type PlanStackEntry,
  type Point,
  pieceOutline,
  planFrame,
  planRoomDims,
  planShapeOutline,
  planStack,
  planToken,
  type RoomDim,
  type RoomSizeWords,
  roomSizeText,
  shownOpenings,
  wallPieces,
  wallPoints,
} from '@inkadra/canvas-core';
import {
  PLAN_ASPECT,
  type PlanIcon,
  type PlanIconKind,
  type PlanShape,
  type PlanStroke as PlanStrokeItem,
} from '@inkadra/doc-schema';
import {
  type CSSProperties,
  createContext,
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useId,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import { useTranslation } from 'react-i18next';
import { BoardContext } from '../context.ts';
import { StrokePath } from '../film/FramePicture.tsx';
import { PlanBackgroundView } from './PlanBackground.tsx';

// The plan's colours and an icon's first colour live in canvas-core (decision 0116); the web's
// callers import them here.
export {
  CHARACTER_COLOURS,
  iconColor,
  NOTE_COLOR,
  PLAN_COLORS,
  PLAN_INK,
  type PlanColor,
  planToken,
} from '@inkadra/canvas-core';

/**
 * The cards a plan's links resolve against wherever it is drawn (decision 0104): the board's,
 * as this person sees them (a guest's are already cut to what a guest may see). Without it a
 * plan draws the text its icons hold.
 */
export const PlanCardsContext = createContext<CardsById | null>(null);

const noStore = () => () => {};

function characterOrderKey(byId: CardsById): string {
  const chars: Array<{ id: string; createdAt: number }> = [];
  for (const c of byId.values()) {
    if (c.type === 'character') chars.push({ id: c.id, createdAt: c.createdAt });
  }
  chars.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
  return chars.map((c) => c.id).join(',');
}

/**
 * A plan with its links resolved against the cards of the context, else of the board it is
 * drawn on, for drawing and lists. Subscribes only when the plan links to board cards and
 * keeps the resolved plan stable across unrelated board edits.
 */
export function useLinkedPlan<P extends Pick<PlanElement, 'icons'>>(plan: P): P {
  const given = useContext(PlanCardsContext);
  const board = useContext(BoardContext)?.store;
  const links = useMemo(() => {
    const characters: string[] = [];
    const frames: string[] = [];
    const seenChars = new Set<string>();
    const seenFrames = new Set<string>();
    for (const icon of plan.icons ?? []) {
      if (icon.characterId && !seenChars.has(icon.characterId)) {
        seenChars.add(icon.characterId);
        characters.push(icon.characterId);
      }
      if (icon.lens === undefined && icon.frameId && !seenFrames.has(icon.frameId)) {
        seenFrames.add(icon.frameId);
        frames.push(icon.frameId);
      }
    }
    return { characters, frames, active: characters.length > 0 || frames.length > 0 };
  }, [plan.icons]);

  const cache = useRef<{
    plan: P;
    byId: CardsById;
    characters: readonly unknown[];
    frames: readonly unknown[];
    charOrder: string;
    resolved: P;
  } | null>(null);

  const subscribe = !given && board && links.active ? board.subscribe : noStore;
  const getSnapshot = useCallback((): P => {
    if (given || !board || !links.active) return plan;
    const byId = board.getSnapshot().byId;
    const prev = cache.current;
    if (prev && prev.plan === plan && prev.byId === byId) return prev.resolved;

    const characters = links.characters.map((id) => byId.get(id));
    const frames = links.frames.map((id) => byId.get(id));
    const hasCharacter = characters.some(
      (el) => el !== undefined && (el as { type?: string }).type === 'character',
    );
    const charOrder = hasCharacter ? characterOrderKey(byId) : '';

    if (
      prev &&
      prev.plan === plan &&
      prev.charOrder === charOrder &&
      prev.characters.length === characters.length &&
      prev.frames.length === frames.length &&
      characters.every((c, i) => c === prev.characters[i]) &&
      frames.every((f, i) => f === prev.frames[i])
    ) {
      prev.byId = byId;
      return prev.resolved;
    }

    const resolved = linkedPlan(plan, byId, { palette: CHARACTER_COLOURS });
    cache.current = { plan, byId, characters, frames, charOrder, resolved };
    return resolved;
  }, [given, board, links, plan]);

  const fromBoard = useSyncExternalStore(subscribe, getSnapshot);
  return useMemo(
    () => (given ? linkedPlan(plan, given, { palette: CHARACTER_COLOURS }) : fromBoard),
    [given, plan, fromBoard],
  );
}

/** CSS colour of a stored colour on the board. */
export function planCss(hex: string): string {
  const token = planToken(hex);
  return token ? `var(--ink-${token})` : hex;
}

/** Line width of the pen and of shapes, in thousandths of the width. */
export const PLAN_PEN = 4;
/** Font sizes of texts, S, M and L, in thousandths of the width (canvas-core, decision 0116). */
export const TEXT_SIZES = PLAN_TEXT_SIZES;
/** Font size of icon labels, in thousandths of the width. */
/** Sizes of an icon's label and of a light's second line (canvas-core, decision 0118). */
export const LABEL_SIZE = PLAN_LABEL_SIZE;
export const SUB_LABEL_SIZE = PLAN_SUB_LABEL_SIZE;
// The words of the plan live in canvas-core (decision 0116); the web's callers import them here.
export { iconLabel, iconSubLabel };
export const PLAN_TEXT = TEXT_SIZES.M;

/** The paper of a plan: what opaque fills mix into and holes show (decision 0104). */
const PAPER = 'var(--plan-paper, var(--ink-surface-1))';

/**
 * The fill of a glyph part (decision 0104): opaque parts mix the icon's colour into the paper, so
 * what lies under them is hidden; see-through parts (an overhead frame, a tent) veil it.
 */
function partFill(part: GlyphPart): CSSProperties {
  const color = part.color ? planCss(part.color) : 'currentColor';
  if (part.hole) return { fill: PAPER };
  if (part.mix !== undefined)
    return { fill: `color-mix(in srgb, ${color} ${Math.round(part.mix * 100)}%, ${PAPER})` };
  if (part.alpha !== undefined) return { fill: color, fillOpacity: part.alpha };
  return {};
}

/** The parts of a glyph as SVG, in its units (a 40 box centred on 0,0). */
export function GlyphParts({ glyph }: { glyph: GlyphPart[] }) {
  return glyph.map((part, i) => {
    const style: CSSProperties = {
      strokeWidth: part.w,
      strokeDasharray: part.dash?.join(' '),
      strokeOpacity: part.o,
      strokeLinecap: part.butt ? 'butt' : undefined,
      stroke: part.color ? planCss(part.color) : undefined,
      ...partFill(part),
    };
    const key = i;
    if (part.c) {
      const [cx, cy, r] = part.c;
      return <circle key={key} cx={cx} cy={cy} r={r} style={style} />;
    }
    if (part.e) {
      const [cx, cy, rx, ry] = part.e;
      return <ellipse key={key} cx={cx} cy={cy} rx={rx} ry={ry} style={style} />;
    }
    if (part.r) {
      const [x, y, w, h, rx] = part.r;
      return <rect key={key} x={x} y={y} width={w} height={h} rx={rx || undefined} style={style} />;
    }
    return <path key={key} d={part.d} style={style} />;
  });
}

/** A library glyph at icon size, in the UI (the icon tiles of the library). */
export function PlanGlyph({
  kind,
  size = 28,
}: {
  kind: PlanIconKind | PlanNoteTool;
  size?: number;
}) {
  return (
    <svg
      className="plan-glyph"
      viewBox="-20 -20 40 40"
      width={size}
      height={size}
      aria-hidden="true"
    >
      <GlyphParts glyph={glyphOf(kind)} />
    </svg>
  );
}

/**
 * The label of an icon, over everything else of the plan, with a halo of the card's colour so
 * it reads over walls and beams; `lifted` moves it past the handles of a selected icon.
 */
export const PlanLabel = memo(function PlanLabel({
  icon,
  lifted,
}: {
  icon: PlanIcon;
  lifted?: boolean | undefined;
}) {
  const { i18n } = useTranslation();
  // The watts in the app's language, not the browser's ("1,2K" in Italian).
  const label = iconLabel(icon, i18n.language);
  if (!label) return null;
  const at = labelAnchor(icon);
  const sub = iconSubLabel(icon);
  const y = at.y + (lifted ? 20 : 0);
  return (
    <>
      <text
        className="plan__label"
        x={at.x}
        y={y}
        textAnchor="middle"
        fontSize={LABEL_SIZE}
        fontWeight={500}
        fontFamily="inherit"
        style={{ color: planCss(icon.color) }}
      >
        {label}
      </text>
      {sub && (
        <text
          className="plan__label plan__label--dim"
          x={at.x}
          y={y + LABEL_SIZE + 2}
          textAnchor="middle"
          fontSize={SUB_LABEL_SIZE}
          fontFamily="inherit"
        >
          {sub}
        </text>
      )}
    </>
  );
});

/** A set icon in view units: its cone or beam and its glyph (its label is drawn last). */
export const PlanIconView = memo(function PlanIconView({
  icon,
  sensor,
  faded,
  noCone,
}: {
  icon: PlanIcon;
  sensor?: PlanElement['sensor'];
  /** An earlier position in blocking: a veiled copy. */
  faded?: boolean;
  noCone?: boolean;
}) {
  const t = iconTransform(icon);
  return (
    <g
      style={{ color: planCss(icon.color), opacity: faded ? 0.4 : undefined }}
      strokeLinecap="round"
      strokeLinejoin="round"
      data-icon={icon.id}
    >
      {!noCone && <PlanBeamView icon={icon} sensor={sensor} />}
      <g
        transform={`translate(${t.centre.x} ${t.centre.y}) rotate(${t.angle}) scale(${t.sx} ${t.sy}) translate(${-t.origin.x} ${-t.origin.y})`}
        style={{
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: glyphStroke(t),
        }}
      >
        <GlyphParts glyph={iconGlyph(icon)} />
      </g>
    </g>
  );
});

/**
 * The colour of a light's beam: tinted from the palette's orange (warm) to its blue (cool) by its
 * colour temperature, or its own colour without one (decision 0104).
 */
export function beamCss(icon: PlanIcon): string {
  const warmth = beamWarmth(icon.kind === 'camera' ? undefined : icon.kelvin);
  if (warmth === null) return planCss(icon.color);
  return `color-mix(in srgb, var(--ink-tag-orange) ${Math.round(warmth * 100)}%, var(--ink-tag-blue))`;
}

/** A camera's view cone, a light's beam or the glow of a light that shines all round. */
export const PlanBeamView = memo(function PlanBeamView({
  icon,
  sensor,
}: {
  icon: PlanIcon;
  sensor?: PlanElement['sensor'];
}) {
  const id = `plan-beam-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const cone = iconCone(icon, sensor);
  const glow = cone ? null : iconGlow(icon);
  if (!cone && !glow) return null;
  const color = beamCss(icon);
  const strength = beamStrength(icon);
  if (glow)
    return (
      <g style={{ color }}>
        <defs>
          <radialGradient id={id}>
            <stop offset="0" stopColor="currentColor" stopOpacity={strength * 2} />
            <stop offset="1" stopColor="currentColor" stopOpacity={0} />
          </radialGradient>
        </defs>
        <circle cx={glow.centre.x} cy={glow.centre.y} r={glow.radius} fill={`url(#${id})`} />
      </g>
    );
  const [from] = cone?.points ?? [];
  const opacity = beamOpacity(icon, cone?.beam ?? false);
  return (
    <g style={{ color: cone?.beam ? color : planCss(icon.color) }}>
      {cone?.beam && from && (
        <defs>
          <radialGradient
            id={id}
            gradientUnits="userSpaceOnUse"
            cx={from.x}
            cy={from.y}
            r={cone.reach}
          >
            <stop offset="0" stopColor="currentColor" stopOpacity={strength * 2} />
            <stop offset="1" stopColor="currentColor" stopOpacity={strength / 3} />
          </radialGradient>
        </defs>
      )}
      <polygon
        points={cone?.points.map((p) => `${p.x},${p.y}`).join(' ')}
        style={{
          fill: cone?.beam ? `url(#${id})` : 'currentColor',
          fillOpacity: cone?.beam ? undefined : opacity.fill,
          stroke: 'currentColor',
          strokeOpacity: opacity.stroke,
          strokeWidth: 1.5,
        }}
      />
    </g>
  );
});

/** Half the length of the ticks at the ends of a dimension line, view units. */
const DIM_TICK = 5;

/** A room's size (decision 0119): a thin line with ticks, its length in metres over it. */
export function RoomDimView({ dim, text }: { dim: RoomDim; text: string }) {
  const { a, b } = dim;
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < 1) return null;
  const n = { x: (b.y - a.y) / len, y: -(b.x - a.x) / len };
  const tick = (p: Point) =>
    `M${p.x - n.x * DIM_TICK} ${p.y - n.y * DIM_TICK}L${p.x + n.x * DIM_TICK} ${p.y + n.y * DIM_TICK}`;
  const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  let angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
  if (angle > 90) angle -= 180;
  if (angle < -90) angle += 180;
  return (
    <g className="plan-walls__dim">
      <path d={`M${a.x} ${a.y}L${b.x} ${b.y}${tick(a)}${tick(b)}`} />
      <text
        className="plan-walls__dimtext"
        transform={`translate(${m.x} ${m.y}) rotate(${angle})`}
        y={-PLAN_ROOM_SIZE_GAP}
        textAnchor="middle"
      >
        {text}
      </text>
    </g>
  );
}

/** A room's size as the plan writes it lives in canvas-core (decision 0116). */
export { roomSizeText };

/** `roomSizeText` in the app's language, for what frames a plan (planFrame, planContentBox). */
export function useRoomSizeWords(): RoomSizeWords {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  return useCallback(
    (length, scale, overall) => roomSizeText(length, scale, overall, t, language),
    [t, language],
  );
}

/** The sizes of a plan's rooms, drawn when it has a scale and its switch is on (0119). */
function RoomSizes({ plan, hidden }: { plan: PlanLike; hidden: readonly string[] }) {
  const { t, i18n } = useTranslation();
  const dims = planRoomDims(plan, hidden);
  if (dims.length === 0 || !plan.scale) return null;
  const scale = plan.scale;
  return (
    <g className="plan-walls__room" data-room-dims="">
      {dims.map((d) => (
        <RoomDimView
          key={`${d.a.x},${d.a.y},${d.b.x},${d.b.y}`}
          dim={d}
          text={roomSizeText(d.length, scale, d.overall, t, i18n.language)}
        />
      ))}
    </g>
  );
}

/** Width of the lines of doors and windows, in view units. */
const OPENING_LINE = 1.6;

/**
 * The walls of a plan with their openings (decision 0104): each piece between the gaps filled in
 * the ink of walls, then the doors, windows and openings drawn in their gaps.
 */
export const PlanWallsView = memo(function PlanWallsView({
  plan,
}: {
  plan: Pick<PlanElement, 'walls' | 'openings'>;
}) {
  const walls = plan.walls ?? [];
  if (walls.length === 0) return null;
  const openings = shownOpenings(plan);
  const byId = new Map(walls.map((w) => [w.id, w]));
  return (
    <g className="plan__walls" style={{ color: planCss(PLAN_INK) }}>
      {/* A closed room's floor, tinted under everything (audit L1). */}
      {walls
        .filter((w) => w.closed)
        .map((wall) => (
          <polygon
            key={`f${wall.id}`}
            className="plan__floor"
            points={wallPoints(wall)
              .map((p) => `${p.x},${p.y}`)
              .join(' ')}
          />
        ))}
      {walls.flatMap((wall) =>
        wallPieces(wall, openings).map((piece, i) => (
          <polygon
            // biome-ignore lint/suspicious/noArrayIndexKey: a piece is its place between gaps.
            key={`${wall.id}-${i}`}
            points={pieceOutline(piece, wall.thickness)
              .map((p) => `${p.x},${p.y}`)
              .join(' ')}
            style={{ fill: 'currentColor' }}
          />
        )),
      )}
      {openings.map((o) => {
        const wall = byId.get(o.wall);
        if (!wall) return null;
        return (
          <g key={o.id} data-opening={o.id}>
            {openingLines(wall, o).map((line, i) => (
              <polyline
                // biome-ignore lint/suspicious/noArrayIndexKey: lines of one opening, in order.
                key={i}
                points={line.points.map((p) => `${p.x},${p.y}`).join(' ')}
                style={{
                  fill: 'none',
                  stroke: 'currentColor',
                  strokeWidth: line.leaf ? OPENING_LINE * 1.8 : OPENING_LINE,
                  strokeDasharray: line.dashed ? '4 4' : undefined,
                  strokeLinecap: 'butt',
                }}
              />
            ))}
          </g>
        );
      })}
    </g>
  );
});

/** Radius of the number of a blocking position, in view units. */
const STEP_DOT = 11;
/** Where the editor draws a position's number: under it and to the left, clear of its label. */
const STEP_BELOW = 20;
const STEP_BESIDE = 26;

/**
 * The blocking of an icon (round 6, d): its earlier positions as veiled copies, the moves
 * between them as arrows (dashed for the camera, say), each position numbered. `ghosts` false
 * leaves the veiled copies out. `route` is how the editor draws it: a plain line through numbered
 * points, the icon itself being the last position.
 */
export const BlockingView = memo(function BlockingView({
  icon,
  ghosts = true,
  route = false,
}: {
  icon: PlanIcon;
  ghosts?: boolean;
  route?: boolean;
}) {
  const steps = icon.steps ?? [];
  if (steps.length === 0) return null;
  const at = blockingPositions(icon);
  const dash = icon.dashed ? '10 8' : undefined;
  return (
    <g style={{ color: planCss(icon.color) }} data-blocking={icon.id}>
      {at.slice(1).map((b, i) => {
        const a = at[i] as { x: number; y: number };
        const { control } = blockingCurve(a, b, steps[i]?.bend);
        const angle = Math.atan2(b.y - control.y, b.x - control.x);
        // Stop short of the icon so the head shows.
        const back = 26;
        const end = { x: b.x - back * Math.cos(angle), y: b.y - back * Math.sin(angle) };
        const wing = (side: number) =>
          `${end.x - 14 * Math.cos(angle + side * 0.5)} ${end.y - 14 * Math.sin(angle + side * 0.5)}`;
        const way = route
          ? `M${a.x} ${a.y}Q${control.x} ${control.y} ${b.x} ${b.y}`
          : `M${a.x} ${a.y}Q${control.x} ${control.y} ${end.x} ${end.y}M${wing(-1)}L${end.x} ${end.y}L${wing(1)}`;
        return (
          <path
            // biome-ignore lint/suspicious/noArrayIndexKey: moves are the gaps between steps.
            key={i}
            d={way}
            style={{
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 2.5,
              strokeDasharray: dash,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
            }}
          />
        );
      })}
      {ghosts &&
        steps.map((step, i) => (
          <PlanIconView
            // biome-ignore lint/suspicious/noArrayIndexKey: a step is its place in the order.
            key={i}
            icon={{
              ...icon,
              x: step.x,
              y: step.y,
              ...(step.rotation ? { rotation: step.rotation } : { rotation: 0 }),
            }}
            faded
            noCone
          />
        ))}
    </g>
  );
});

/** The numbers of a blocking, drawn after the icons so that none hides under one. */
const BlockingNumbers = memo(function BlockingNumbers({
  icon,
  route,
}: {
  icon: PlanIcon;
  route: boolean;
}) {
  if (!icon.steps?.length) return null;
  const at = blockingPositions(icon);
  return (
    <g style={{ color: planCss(icon.color) }}>
      {at.map((p, i) => (
        <g
          // biome-ignore lint/suspicious/noArrayIndexKey: the number is the place in the order.
          key={i}
          className="plan__step"
          // In the editor each position, the last too, is numbered beside it (audit M5).
          transform={
            route
              ? `translate(${p.x - STEP_BESIDE} ${p.y + STEP_BELOW})`
              : `translate(${p.x - 24} ${p.y - 24})`
          }
        >
          <circle r={STEP_DOT} style={{ fill: 'currentColor' }} />
          <text textAnchor="middle" y={4.5} fontSize={13} fontWeight={600}>
            {i + 1}
          </text>
        </g>
      ))}
    </g>
  );
});

// A measure's length as the plan writes it lives in canvas-core (decision 0116).
export { measureText };

/** SVG path data of polylines. */
const pathOf = (lines: readonly (readonly Point[])[]) =>
  lines.map((l) => `M${l.map((p) => `${p.x} ${p.y}`).join('L')}`).join('');

/**
 * A shape of a plan, from its outline in canvas-core (decision 0116): rects, ellipses, texts and
 * zones as SVG shapes turned by their rotation, lines, arrows and measures as their lines.
 */
export const PlanShapeView = memo(function PlanShapeView({
  shape,
  scale,
}: {
  shape: PlanShape;
  scale?: number | undefined;
}) {
  const { i18n } = useTranslation();
  // A measure's length in the app's language, as the rooms' sizes (decision 0119).
  const o = planShapeOutline(shape, scale, i18n.language);
  const turn = o.angle ? `rotate(${o.angle} ${o.centre.x} ${o.centre.y})` : undefined;
  const line = {
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: o.width,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };
  const { box, text } = o;
  let body: ReactNode;
  if (shape.kind === 'zone' && box) {
    body = (
      <>
        <rect
          x={box.x}
          y={box.y}
          width={box.w}
          height={box.h}
          style={{
            fill: 'currentColor',
            fillOpacity: o.fill,
            stroke: 'currentColor',
            strokeWidth: o.width,
            strokeDasharray: o.dash?.join(' '),
          }}
        />
        {text?.lines.map((l) => (
          <text
            key={l.text}
            x={l.at.x}
            y={l.at.y}
            fontSize={text.size}
            fill="currentColor"
            fontFamily="inherit"
          >
            {l.text}
          </text>
        ))}
      </>
    );
  } else if (shape.kind === 'measure') {
    const { chip } = o;
    return (
      <g style={{ color: planCss(shape.color) }}>
        <path
          d={pathOf(o.lines)}
          style={{
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: o.width,
            strokeDasharray: o.dash?.join(' '),
          }}
        />
        {text && chip && (
          <g className="plan__chip" transform={turn}>
            <rect x={chip.x} y={chip.y} width={chip.w} height={chip.h} rx={chip.radius} />
            {text.lines.map((l) => (
              <text
                key={l.text}
                x={l.at.x}
                y={l.at.y}
                textAnchor="middle"
                fontSize={text.size}
                fontWeight={text.weight}
              >
                {l.text}
              </text>
            ))}
          </g>
        )}
      </g>
    );
  } else if (shape.kind === 'rect' && box) {
    body = <rect x={box.x} y={box.y} width={box.w} height={box.h} {...line} />;
  } else if (shape.kind === 'ellipse' && box) {
    body = <ellipse cx={o.centre.x} cy={o.centre.y} rx={box.w / 2} ry={box.h / 2} {...line} />;
  } else if (shape.kind === 'text' && text?.lines[0]) {
    // shortcut: the board writes a text's lines as one SVG text from the first line's baseline,
    // so SVG runs them into one line; exports and a second client step them by `text.step`. Draw
    // each line at its own baseline when the board's texts are next changed.
    body = (
      <text
        x={text.lines[0].at.x}
        y={text.lines[0].at.y}
        fill="currentColor"
        fontSize={text.size}
        fontFamily="inherit"
      >
        {text.lines.map((l) => l.text).join('\n')}
      </text>
    );
  } else {
    // Lines and arrows: their lines are already turned.
    const [a, b] = o.lines[0] ?? [];
    return (
      <g style={{ color: planCss(shape.color) }}>
        {shape.kind === 'line' && a && b ? (
          <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} {...line} />
        ) : (
          <path d={pathOf(o.lines)} {...line} />
        )}
      </g>
    );
  }
  return (
    <g style={{ color: planCss(shape.color) }} transform={turn}>
      {body}
    </g>
  );
});

const PlanStroke = memo(function PlanStroke({ stroke }: { stroke: PlanStrokeItem }) {
  return (
    <g style={{ color: planCss(stroke.color) }}>
      <StrokePath stroke={stroke} height={PLAN_VIEW_H} color="currentColor" />
    </g>
  );
});

/** The dots of the plan's own grid, one every `step` view units. */
function GridDots({ step }: { step: number }) {
  const id = `plan-grid-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  return (
    <>
      <defs>
        <pattern id={id} width={step} height={step} patternUnits="userSpaceOnUse">
          <circle cx={step / 2} cy={step / 2} r={2.2} className="plan__dot" />
        </pattern>
      </defs>
      <rect
        x={-step / 2}
        y={-step / 2}
        width={PLAN_VIEW_W + step}
        height={PLAN_VIEW_H + step}
        fill={`url(#${id})`}
      />
    </>
  );
}

export type PlanLike = Pick<
  PlanElement,
  'strokes' | 'shapes' | 'icons' | 'hiddenLayers' | 'sensor' | 'scale'
> &
  Partial<Pick<PlanElement, 'walls' | 'openings' | 'background' | 'roomSizes'>>;

/** An item of the plan's stack as SVG. */
function StackItem({ entry, plan }: { entry: PlanStackEntry; plan: PlanLike }) {
  const { ref, item } = entry;
  if (ref.kind === 'strokes') return <PlanStroke stroke={item as PlanStrokeItem} />;
  if (ref.kind === 'shapes')
    return <PlanShapeView shape={measureEnds(item as PlanShape, plan.icons)} scale={plan.scale} />;
  return <PlanIconView icon={item as PlanIcon} sensor={plan.sensor} noCone />;
}

/**
 * A plan's drawing, as vectors in the plan's aspect ratio, its hidden layers left out, in the
 * stacking order of decision 0104: walls, then the items of tiers 0 and 1 (the set, furniture),
 * the beams and cones, blocking moves, the items of tiers 2 to 5, blocking numbers, labels. `grid` shows the dots while editing (every `step`
 * view units); `children` draws on top (the live line, the selection). Memoized: it redraws
 * only when the plan changes.
 */
export const PlanDrawing = memo(function PlanDrawing(props: Parameters<typeof PlanDrawingView>[0]) {
  return <PlanDrawingView {...props} plan={useLinkedPlan(props.plan)} />;
});

const PlanDrawingView = memo(function PlanDrawingView({
  plan,
  grid,
  hidden,
  ghosts = true,
  route = false,
  moves = true,
  lifted,
  label,
  background = false,
  extent = false,
  roomSizes = true,
  children,
}: {
  plan: PlanLike;
  /**
   * Draws in the coordinates of the plan's 3:2 extent, what lies beyond it too, for a surface
   * that pans and zooms (the editor, the view). Otherwise the drawing frames what is on the plan
   * (planFrame, decision 0118): the card, the slides, the call sheet.
   */
  extent?: boolean;
  /**
   * The picture under the plan (decision 0110): drawn in the editor and on the board card, left
   * out of the slides and sheets, as of exports, unless they ask for it.
   */
  background?: boolean;
  /** The rooms' sizes (decision 0119); the editor leaves them out while a wall is picked. */
  roomSizes?: boolean;
  /** Names the drawing for the editor, where it holds a control; elsewhere it stays hidden. */
  label?: string;
  /** Blocking as the editor draws it: a line through numbered points. */
  route?: boolean;
  /** Icons whose labels move past the selection handles. */
  lifted?: ReadonlySet<string> | undefined;
  /** Blocking moves and numbers; an export may leave them out. */
  moves?: boolean;
  /** Veiled copies of the earlier blocking positions; the arrows and numbers stay. */
  ghosts?: boolean;
  grid?: number | undefined;
  /** Layers this person hides while editing, on top of the plan's own. */
  hidden?: readonly string[] | undefined;
  children?: ReactNode;
}) {
  const off = [...(plan.hiddenLayers ?? []), ...(hidden ?? [])];
  const stack = planStack(plan, off);
  const icons = stack.filter((e) => e.ref.kind === 'icons').map((e) => e.item as PlanIcon);
  const roomSize = useRoomSizeWords();
  const frame = extent
    ? { x: 0, y: 0, w: PLAN_VIEW_W, h: PLAN_VIEW_H }
    : planFrame(plan, roomSize, background, hidden ?? []);
  // The layers in canvas-core's order (decision 0116).
  const layers: Record<PlanDrawLayer, ReactNode> = {
    background: background && plan.background && !off.includes('set') && (
      <PlanBackgroundView background={plan.background} />
    ),
    grid: grid && <GridDots step={grid} />,
    walls: !off.includes('set') && <PlanWallsView plan={plan} />,
    roomSizes: roomSizes && <RoomSizes plan={plan} hidden={off} />,
    low: stack
      .filter((e) => e.tier < 2)
      .map((e) => <StackItem key={e.item.id} entry={e} plan={plan} />),
    beams: icons.map((icon) => (
      <PlanBeamView key={`c${icon.id}`} icon={icon} sensor={plan.sensor} />
    )),
    moves:
      moves &&
      icons.map((icon) => (
        <BlockingView key={`b${icon.id}`} icon={icon} ghosts={ghosts} route={route} />
      )),
    high: stack
      .filter((e) => e.tier >= 2)
      .map((e) => <StackItem key={e.item.id} entry={e} plan={plan} />),
    numbers:
      moves &&
      icons.map((icon) => <BlockingNumbers key={`n${icon.id}`} icon={icon} route={route} />),
    labels: icons.map((icon) => (
      <PlanLabel key={`l${icon.id}`} icon={icon} lifted={lifted?.has(icon.id)} />
    )),
  };
  return (
    // biome-ignore lint/a11y/noSvgWithoutTitle: named by aria-label in the editor, hidden elsewhere.
    <svg
      className="plan__svg"
      viewBox={`${frame.x} ${frame.y} ${frame.w} ${frame.h}`}
      style={{ aspectRatio: String(PLAN_ASPECT) }}
      {...(label ? { role: 'group', 'aria-label': label } : { 'aria-hidden': true })}
    >
      {PLAN_DRAW_ORDER.map((layer) => (
        <Fragment key={layer}>{layers[layer]}</Fragment>
      ))}
      {children}
    </svg>
  );
});
