// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { followCards } from './follow-cards.ts';

let frames: FrameRequestCallback[] = [];
/** Runs the frames asked for, up to `max`; how many there were. */
async function run(max = 50) {
  let n = 0;
  await Promise.resolve();
  for (; frames.length > 0 && n < max; n++) for (const f of frames.splice(0)) f(0);
  return n;
}
const box = (el: Element, at: () => [x: number, y: number, w: number, h: number]) => {
  el.getBoundingClientRect = () => new DOMRect(...at());
  Object.defineProperty(el, 'offsetWidth', { value: at()[2] });
};
let stop = () => {};

beforeEach(() => {
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  document.body.innerHTML = `
    <div data-testid="canvas">
      <div class="card card--free" data-el="a"></div>
      <span class="peer-cursor"></span>
    </div>
    <div class="comments-on-board"><button data-bubble="a" hidden></button></div>`;
});
afterEach(() => {
  stop();
  vi.unstubAllGlobals();
});

it('follows a card while it moves and asks for no frame while the board is still', async () => {
  let x = 100;
  const card = document.querySelector<HTMLElement>('.card')!;
  const bubble = document.querySelector<HTMLElement>('[data-bubble]')!;
  box(document.querySelector('[data-testid="canvas"]')!, () => [0, 0, 800, 600]);
  box(card, () => [x, 50, 200, 100]);
  ({ stop } = followCards(document.querySelector<HTMLElement>('.comments-on-board')!, () => null));
  expect(bubble.hidden).toBe(false);
  expect(bubble.style.transform).toContain('translate(300px, 50px)');
  expect(await run()).toBeLessThan(5);
  expect(frames).toHaveLength(0);

  // Another person's pointer moves no card.
  document.querySelector<HTMLElement>('.peer-cursor')!.style.transform = 'translate(5px, 5px)';
  expect(await run()).toBe(0);

  // One change in the page, then an animation that changes nothing in it.
  card.style.left = '1px';
  await Promise.resolve();
  for (; x < 200; x += 10) await run(1);
  await run();
  expect(bubble.style.transform).toContain('translate(400px, 50px)');
  expect(frames).toHaveLength(0);

  card.remove();
  await run();
  expect(bubble.hidden).toBe(true);
});

it('observes only the canvas container without characterData and avoids full-DOM card scans', async () => {
  const observed: Array<{ target: Node; options?: MutationObserverInit }> = [];
  const NativeMutationObserver = globalThis.MutationObserver;
  class SpyMutationObserver extends NativeMutationObserver {
    override observe(target: Node, options?: MutationObserverInit) {
      observed.push({ target, options });
      return super.observe(target, options);
    }
  }
  vi.stubGlobal('MutationObserver', SpyMutationObserver);
  const queryAllSpy = vi.spyOn(document, 'querySelectorAll');

  const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')!;
  const card = document.querySelector<HTMLElement>('.card')!;
  box(canvas, () => [0, 0, 800, 600]);
  box(card, () => [100, 50, 200, 100]);

  ({ stop } = followCards(
    document.querySelector<HTMLElement>('.comments-on-board')!,
    () => null,
    canvas,
  ));
  await run();

  expect(observed).toHaveLength(1);
  expect(observed[0]?.target).toBe(canvas);
  expect(observed[0]?.options?.characterData).toBeFalsy();
  expect(observed.some((entry) => entry.target === document.body)).toBe(false);

  // Mutations outside the canvas (e.g. chrome/toasts) do not schedule frames.
  const outside = document.createElement('div');
  document.body.append(outside);
  outside.textContent = 'toast';
  expect(await run()).toBe(0);

  // Adding/removing an unrelated card inside the canvas does not scan all .card[data-el] nodes.
  const other = document.createElement('div');
  other.className = 'card card--free';
  other.dataset.el = 'b';
  canvas.append(other);
  await run();
  expect(queryAllSpy).not.toHaveBeenCalledWith('.card[data-el]');
  queryAllSpy.mockRestore();
});

it('attaches and positions bubbles when the canvas mounts after followCards starts', async () => {
  const observed: Array<{ target: Node; options?: MutationObserverInit }> = [];
  const NativeMutationObserver = globalThis.MutationObserver;
  class SpyMutationObserver extends NativeMutationObserver {
    override observe(target: Node, options?: MutationObserverInit) {
      observed.push({ target, options });
      return super.observe(target, options);
    }
  }
  vi.stubGlobal('MutationObserver', SpyMutationObserver);

  document.body.innerHTML =
    '<div class="comments-on-board"><button data-bubble="a" hidden></button></div>';
  const root = document.querySelector<HTMLElement>('.comments-on-board')!;
  const bubble = document.querySelector<HTMLElement>('[data-bubble="a"]')!;

  ({ stop } = followCards(root, () => null));
  await run();
  expect(bubble.hidden).toBe(true);
  expect(frames).toHaveLength(0);
  // Temporary body observer watches only childList (no attributes, no characterData).
  expect(observed).toHaveLength(1);
  expect(observed[0]?.target).toBe(document.body);
  expect(observed[0]?.options).toEqual({ subtree: true, childList: true });

  // Canvas mounts later: waiter hands off to the canvas observer and positions the bubble.
  const canvas = document.createElement('div');
  canvas.dataset.testid = 'canvas';
  const card = document.createElement('div');
  card.className = 'card card--free';
  card.dataset.el = 'a';
  canvas.append(card);
  box(canvas, () => [0, 0, 800, 600]);
  box(card, () => [100, 50, 200, 100]);
  document.body.append(canvas);

  await run();
  expect(bubble.hidden).toBe(false);
  expect(bubble.style.transform).toContain('translate(300px, 50px)');
  expect(observed.at(-1)?.target).toBe(canvas);

  // Temporary body observer was disconnected: outside DOM mutations schedule no frames.
  const outside = document.createElement('div');
  document.body.append(outside);
  expect(await run()).toBe(0);
});
