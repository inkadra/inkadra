// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { isPressable, restoreEditingFocus } from './editing-focus.ts';

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
it('never steals focus from a surviving control, including one inside the same card', () => {
  const canvas = document.createElement('div');
  canvas.tabIndex = 0;
  const card = document.createElement('div');
  card.dataset.el = 'card';
  const button = document.createElement('button');
  card.append(button);
  document.body.append(canvas, card);
  button.focus();
  let frame: FrameRequestCallback = () => {};
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frame = callback;
    return 1;
  });
  restoreEditingFocus(canvas);
  frame(0);
  expect(document.activeElement).toBe(button);
});
it('restores canvas focus after the editor was removed and focus fell back to the body', () => {
  const canvas = document.createElement('div');
  canvas.tabIndex = 0;
  document.body.append(canvas);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  restoreEditingFocus(canvas);
  expect(document.activeElement).toBe(canvas);
});
it('leaves Enter to the button or link that has the focus, not to a card or the canvas', () => {
  document.body.innerHTML = `
    <nav><a href="/projects" id="link">Projects</a></nav>
    <button id="share"><svg id="icon"></svg></button>
    <input id="sw" type="checkbox" role="switch" />
    <div id="canvas" tabindex="0"><div class="card" tabindex="0" id="card"></div></div>`;
  const el = (id: string) => document.getElementById(id);
  for (const id of ['link', 'share', 'icon', 'sw']) expect(isPressable(el(id))).toBe(true);
  for (const id of ['canvas', 'card']) expect(isPressable(el(id))).toBe(false);
  expect(isPressable(null)).toBe(false);
});
