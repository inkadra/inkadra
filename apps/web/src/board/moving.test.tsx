// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MovingPicture,
  movingVariantUrl,
  PLAYING_MAX,
  PLAYING_MIN_PX,
  playingPictures,
} from './moving.tsx';

const variants = [
  { width: 256, url: '/variants/256' },
  { width: 512, url: '/variants/512' },
  { width: 1024, url: '/variants/1024' },
  { width: 2048, url: '/variants/2048' },
];

describe('movingVariantUrl', () => {
  it('asks for the moving copy nearest the width, never above the worker cap', () => {
    const gif = { animated: true, variants };
    expect(movingVariantUrl(gif, 100)).toBe('/variants/256?animated=1');
    expect(movingVariantUrl(gif, 300)).toBe('/variants/512?animated=1');
    expect(movingVariantUrl(gif, 4000)).toBe('/variants/1024?animated=1');
  });

  it('never asks for a moving copy the server did not make', () => {
    // A still picture, an animated WebP past the worker caps, or one whose only variants
    // are wider than the moving copies: no request, no 404.
    expect(movingVariantUrl({ animated: false, variants }, 300)).toBeNull();
    expect(movingVariantUrl({ animated: false, variants: [] }, 300)).toBeNull();
    expect(
      movingVariantUrl({ animated: true, variants: [{ width: 2048, url: '/variants/2048' }] }, 300),
    ).toBeNull();
  });
});

describe('playingPictures', () => {
  const view = { x: 0, y: 0, w: 1000, h: 800 };
  const at = (id: string, x: number, w = 200) => ({ id, rect: { x, y: 0, w, h: w } });

  it('plays the pictures in view that are wide enough on screen', () => {
    const pictures = [at('in', 0), at('out', 2000), at('tiny', 300, 40)];
    expect(playingPictures(pictures, view, 1)).toEqual(['in']);
    // Zoomed out, a 200-wide card is too small to see move.
    expect(playingPictures(pictures, view, (PLAYING_MIN_PX - 1) / 200)).toEqual([]);
  });

  it('plays the largest first, at most PLAYING_MAX at once', () => {
    const pictures = Array.from({ length: PLAYING_MAX + 4 }, (_, i) =>
      at(`p${i}`, i * 10, 150 + i),
    );
    const playing = playingPictures(pictures, view, 1);
    expect(playing).toHaveLength(PLAYING_MAX);
    expect(playing[0]).toBe(`p${PLAYING_MAX + 3}`);
    expect(playing).not.toContain('p0');
  });

  it('among pictures of one size, plays those nearest the middle of the view', () => {
    const row = Array.from({ length: PLAYING_MAX + 2 }, (_, i) => at(`r${i}`, i * 100, 120));
    const view = { x: 0, y: 0, w: (PLAYING_MAX + 2) * 100, h: 800 };
    const playing = playingPictures(row, view, 1);
    expect(playing).not.toContain('r0');
    expect(playing).not.toContain(`r${PLAYING_MAX + 1}`);
  });

  it('works in a translated view and leaves out pictures beyond it on either axis', () => {
    const moved = { x: 5000, y: -3000, w: 1000, h: 800 };
    const put = (id: string, x: number, y: number) => ({ id, rect: { x, y, w: 200, h: 200 } });
    const pictures = [
      put('in', 5400, -2700),
      put('above', 5400, -3300),
      put('below', 5400, -2150),
      put('left', 4700, -2700),
      put('origin', 0, 0),
    ];
    expect(playingPictures(pictures, moved, 1)).toEqual(['in']);
  });

  it('plays a picture exactly PLAYING_MIN_PX wide on screen, not one a pixel narrower', () => {
    expect(playingPictures([at('edge', 0, PLAYING_MIN_PX)], view, 1)).toEqual(['edge']);
    expect(playingPictures([at('edge', 0, PLAYING_MIN_PX - 1)], view, 1)).toEqual([]);
  });

  it('ranks by the area in view, not the whole card', () => {
    // The big one hangs mostly outside the view: its visible part is smaller.
    const pictures = [at('small', 100, 300), { id: 'big', rect: { x: 900, y: 0, w: 600, h: 600 } }];
    expect(playingPictures(pictures, view, 1)).toEqual(['small', 'big']);
  });

  it('keeps a playing picture just below the threshold and at the cut', () => {
    const narrow = at('narrow', 0, PLAYING_MIN_PX - 10);
    expect(playingPictures([narrow], view, 1)).toEqual([]);
    expect(playingPictures([narrow], view, 1, new Set(['narrow']))).toEqual(['narrow']);

    // One more of the same size than fit: the one playing keeps its place against a newcomer.
    const row = Array.from({ length: PLAYING_MAX + 1 }, (_, i) => at(`c${i}`, i * 100, 120));
    const wide = { x: 0, y: 0, w: (PLAYING_MAX + 1) * 100, h: 800 };
    const first = playingPictures(row, wide, 1);
    const left = row.find((p) => !first.includes(p.id));
    // Nudge the view so the one left out is now nearer the middle than one that plays.
    const nudged = { ...wide, x: left?.id === 'c0' ? -20 : 20 };
    const next = playingPictures(row, nudged, 1, new Set(first));
    expect(new Set(next)).toEqual(new Set(first));
  });

  it('gives the same pick for the same pictures in any order', () => {
    const pictures = Array.from({ length: PLAYING_MAX + 3 }, (_, i) => at(`s${i}`, i * 80, 150));
    const a = playingPictures(pictures, view, 1).sort().join(' ');
    const b = playingPictures([...pictures].reverse(), view, 1)
      .sort()
      .join(' ');
    expect(a).toBe(b);
  });
});

describe('MovingPicture', () => {
  let container: HTMLDivElement;
  let root: Root;
  let reduced = false;
  let probes: FakeImage[] = [];

  /** The off-screen picture the component loads the moving variant with. */
  class FakeImage {
    onload: (() => void) | null = null;
    src = '';
    constructor() {
      probes.push(this);
    }
  }

  const matchMedia = (query: string) =>
    ({
      matches: reduced && query.includes('reduced-motion'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList;

  const render = async (node: ReactNode) => act(async () => root.render(node));
  const src = () => container.querySelector('img')?.getAttribute('src');
  const picture = (moving: string | null = '/variants/256?animated=1') => (
    <MovingPicture poster="/variants/256" moving={moving} alt="gatto" />
  );
  const loaded = async () => act(async () => probes.at(-1)?.onload?.());

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('Image', FakeImage);
    reduced = false;
    probes = [];
    window.matchMedia = vi.fn(matchMedia) as unknown as typeof window.matchMedia;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shows the poster until the moving variant has loaded, then plays it', async () => {
    await render(picture());
    expect(src()).toBe('/variants/256');
    expect(probes.map((p) => p.src)).toEqual(['/variants/256?animated=1']);

    await loaded();
    expect(src()).toBe('/variants/256?animated=1');
  });

  it('keeps playing the loaded variant until the new size has loaded', async () => {
    await render(picture('/variants/256?animated=1'));
    await loaded();
    expect(src()).toBe('/variants/256?animated=1');

    // The card is zoomed: the poster changes size, the moving variant follows.
    await render(
      <MovingPicture poster="/variants/512" moving="/variants/512?animated=1" alt="gatto" />,
    );
    expect(probes.map((p) => p.src)).toEqual([
      '/variants/256?animated=1',
      '/variants/512?animated=1',
    ]);
    // Still the old animation: no flash of the new poster.
    expect(src()).toBe('/variants/256?animated=1');

    await loaded();
    expect(src()).toBe('/variants/512?animated=1');
  });

  it('drops the loaded variant when the picture itself changes', async () => {
    await render(picture('/variants/256?animated=1'));
    await loaded();

    await render(<MovingPicture poster="/other/256" moving="/other/256?animated=1" alt="cane" />);
    expect(src()).toBe('/other/256');
  });

  it('never asks for the moving variant when motion is reduced', async () => {
    reduced = true;
    await render(picture());
    expect(src()).toBe('/variants/256');
    expect(probes).toHaveLength(0);
  });

  it('keeps the poster when there is no moving variant', async () => {
    await render(picture(null));
    expect(src()).toBe('/variants/256');
    expect(probes).toHaveLength(0);
  });
});
