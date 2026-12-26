import type { Rect } from '@inkadra/canvas-core';
import { MOVING_THUMBNAIL_MAX_WIDTH } from '@inkadra/shared';
import { useEffect, useState, useSyncExternalStore } from 'react';

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

/** Just enough of an asset to pick its moving thumbnail, for members and guests alike. */
export interface MovingAsset {
  /** The worker wrote moving thumbnails beside the posters (`Asset.animated`). */
  animated: boolean;
  variants: ReadonlyArray<{ width: number; url: string }>;
}

/**
 * The moving copy of the thumbnail nearest `pixels`, or null when the source cannot move.
 * The server says whether the worker made one (`Asset.animated`): asking for it on every
 * WebP would only fill the log with 404s. The moving copies stop at
 * `MOVING_THUMBNAIL_MAX_WIDTH`, so the chosen variant is never wider than that; the caller
 * still falls back to the poster when the request fails.
 */
export function movingVariantUrl(asset: MovingAsset, pixels: number): string | null {
  if (!asset.animated) return null;
  const variants = [...asset.variants].sort((a, b) => a.width - b.width);
  const want = Math.min(pixels, MOVING_THUMBNAIL_MAX_WIDTH);
  const fit = variants.find((v) => v.width >= want) ?? variants.at(-1);
  return fit && fit.width <= MOVING_THUMBNAIL_MAX_WIDTH ? `${fit.url}?animated=1` : null;
}

/** Moving pictures that play at once on a large board; the others keep their poster. */
export const PLAYING_MAX = 8;
/** Narrower than this on screen, a moving picture on a large board keeps its poster. */
export const PLAYING_MIN_PX = 120;
/**
 * A picture already playing keeps playing down to this share of `PLAYING_MIN_PX`, and counts
 * its visible area this many times over against newcomers, so a small pan or zoom at the
 * threshold or at the cut does not flip it on and off (and restart it from its first frame).
 */
const KEEP_MIN = 0.8;
const KEEP_BONUS = 1.5;

/** Area of `rect` inside `view`. */
function visibleArea(rect: Rect, view: Rect): number {
  const w = Math.min(rect.x + rect.w, view.x + view.w) - Math.max(rect.x, view.x);
  const h = Math.min(rect.y + rect.h, view.y + view.h) - Math.max(rect.y, view.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * Which moving pictures of a large board play on their own: those in `view` and at least
 * `PLAYING_MIN_PX` wide on screen, the largest visible area first and then the nearest the
 * middle of the view, `PLAYING_MAX` at most. Those in `playing` (the current pick) are
 * favoured while they stay in view, so they do not flicker. Hovered and selected cards play
 * anyway. Ids in the order chosen.
 */
export function playingPictures(
  pictures: ReadonlyArray<{ id: string; rect: Rect }>,
  view: Rect,
  zoom: number,
  playing: ReadonlySet<string> = new Set(),
): string[] {
  const cx = view.x + view.w / 2;
  const cy = view.y + view.h / 2;
  const off = ({ x, y, w, h }: Rect) => Math.hypot(x + w / 2 - cx, y + h / 2 - cy);
  return pictures
    .map((p) => {
      const kept = playing.has(p.id);
      const area = visibleArea(p.rect, view);
      const wide = p.rect.w * zoom >= PLAYING_MIN_PX * (kept ? KEEP_MIN : 1);
      return { ...p, score: wide && area > 0 ? area * (kept ? KEEP_BONUS : 1) : 0 };
    })
    .filter((p) => p.score > 0)
    .sort((a, b) => b.score - a.score || off(a.rect) - off(b.rect))
    .slice(0, PLAYING_MAX)
    .map((p) => p.id);
}

const canMatch = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function';

// One shared matchMedia subscription for the whole tab instead of one per mounted picture.
const reducedMotionListeners = new Set<() => void>();
let reducedMotionQuery: MediaQueryList | null = null;
const notifyReducedMotion = () => {
  for (const listener of reducedMotionListeners) listener();
};

function subscribeReducedMotion(onChange: () => void) {
  if (!canMatch()) return () => {};
  if (reducedMotionListeners.size === 0) {
    reducedMotionQuery = window.matchMedia(REDUCED_MOTION);
    reducedMotionQuery.addEventListener('change', notifyReducedMotion);
  }
  reducedMotionListeners.add(onChange);
  return () => {
    reducedMotionListeners.delete(onChange);
    if (reducedMotionListeners.size === 0 && reducedMotionQuery) {
      reducedMotionQuery.removeEventListener('change', notifyReducedMotion);
      reducedMotionQuery = null;
    }
  };
}

const prefersReducedMotion = () =>
  reducedMotionQuery
    ? reducedMotionQuery.matches
    : canMatch()
      ? window.matchMedia(REDUCED_MOTION).matches
      : false;
const noReducedMotion = () => false;

/** `prefers-reduced-motion: reduce`, reactive; false while rendering on the server. */
export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion, noReducedMotion);
}

/**
 * The moving variant once the browser has loaded it, else null. The poster shows while it
 * loads, so a picture without one (a still WebP, or a GIF past the worker caps) never
 * shows a broken frame and never reloads anything. When the wanted variant changes size
 * (zoom, viewer), the one already loaded keeps playing until the new one is ready, so the
 * picture does not fall back to its poster and flicker.
 */
function useMovingReady(moving: string | null): string | null {
  const [ready, setReady] = useState<{ url: string; asset: string } | null>(null);
  // Already loaded (it played before and comes back): no new probe, no extra render.
  const loaded = ready?.url === moving;
  useEffect(() => {
    if (!moving || loaded) return;
    let alive = true;
    const probe = new Image();
    probe.onload = () => {
      if (alive) setReady({ url: moving, asset: movingAsset(moving) });
    };
    probe.src = moving;
    return () => {
      alive = false;
      probe.onload = null;
    };
  }, [moving, loaded]);
  if (!moving) return null;
  return ready?.asset === movingAsset(moving) ? ready.url : null;
}

/** The variants of one asset share their path, only the size differs. */
const movingAsset = (url: string) => url.slice(0, url.lastIndexOf('/'));

/**
 * A picture that shows its moving variant when it has one and motion is welcome, and the
 * poster otherwise.
 *
 * `moving` is null when motion is off for another reason too: on a large board only the
 * pictures `playingPictures` picks, and hovered or selected cards, pass it.
 */
export function MovingPicture({
  poster,
  moving,
  alt,
  className,
}: {
  poster: string;
  moving: string | null;
  alt: string;
  className?: string;
}) {
  const reduced = usePrefersReducedMotion();
  const ready = useMovingReady(reduced ? null : moving);
  return (
    <img src={ready ?? poster} alt={alt} className={className} draggable={false} decoding="async" />
  );
}
