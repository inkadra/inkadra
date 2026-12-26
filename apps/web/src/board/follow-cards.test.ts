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
