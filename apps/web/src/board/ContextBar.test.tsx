// @vitest-environment happy-dom
// SPDX-License-Identifier: AGPL-3.0-only
import type { Element as BoardElement } from '@inkadra/doc-schema';
import type { Editor } from '@tiptap/react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ContextBar } from './chrome.tsx';

vi.mock('react-i18next', async (actual) => ({
  ...(await actual<object>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('./ContextualTools.tsx', () => ({
  ContextualTools: () => <span data-testid="ctx-tools" />,
}));

const note: BoardElement = {
  id: 'note_00000001',
  type: 'note',
  x: 0,
  y: 0,
  w: 240,
  z: 'a0',
  parent: null,
  createdBy: null,
  createdAt: 0,
};

let parent: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let resizeCallback: ResizeObserverCallback | null = null;
let observed: Element[] = [];
let observerCount = 0;
let rafQueue: FrameRequestCallback[] = [];

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  resizeCallback = null;
  observed = [];
  observerCount = 0;
  rafQueue = [];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    rafQueue.push(cb);
    return rafQueue.length;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: ResizeObserverCallback) {
        observerCount += 1;
        resizeCallback = cb;
      }
      observe(target: Element) {
        observed.push(target);
      }
      disconnect() {}
    },
  );
  parent = document.createElement('div');
  document.body.append(parent);
  root = createRoot(parent);
});

afterEach(() => {
  act(() => root.unmount());
  parent.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mockGeometry(
  bar: HTMLElement,
  dims: { roomW: number; roomH: number; w: number; h: number },
) {
  Object.defineProperty(bar, 'offsetParent', { configurable: true, get: () => parent });
  Object.defineProperty(parent, 'clientWidth', { configurable: true, get: () => dims.roomW });
  Object.defineProperty(parent, 'clientHeight', { configurable: true, get: () => dims.roomH });
  Object.defineProperty(bar, 'offsetWidth', { configurable: true, get: () => dims.w });
  Object.defineProperty(bar, 'offsetHeight', { configurable: true, get: () => dims.h });
}

const baseProps = {
  elements: [note],
  editing: note.id as string | null,
  onDone: vi.fn(),
  editor: null as Editor | null,
  readOnly: false,
  onArrange: vi.fn(),
  gap: 's' as const,
  onGap: vi.fn(),
  onGroup: vi.fn(),
  onLock: vi.fn(),
  onGuestHidden: vi.fn(),
  onDelete: vi.fn(),
  onDuplicate: vi.fn(),
  onMore: vi.fn(),
  onColor: vi.fn(),
  onTags: vi.fn(),
};

it('keeps clamped position across editing box growth, editor mount, and parent resize', () => {
  const dims = { roomW: 400, roomH: 300, w: 120, h: 40 };
  act(() => root.render(<ContextBar {...baseProps} box={{ x: 320, y: 100, w: 200, h: 80 }} />));
  const bar = parent.querySelector<HTMLElement>('.ctxbar')!;
  mockGeometry(bar, dims);

  // Re-render so layout effect runs with geometry wired; bar clamps inside 400px room.
  act(() =>
    root.render(
      <ContextBar {...baseProps} box={{ x: 320, y: 100, w: 200, h: 80 }} onComments={vi.fn()} />,
    ),
  );
  // left = min(320, 400 - 120 - 8) = 272; top = 100 - 40 - 10 = 50
  expect(bar.style.left).toBe('272px');
  expect(bar.style.top).toBe('50px');

  // While editing, card box grows vertically: anchor stays pinned and top is not overwritten with unclamped box.y.
  act(() =>
    root.render(
      <ContextBar {...baseProps} box={{ x: 320, y: 200, w: 200, h: 240 }} onComments={vi.fn()} />,
    ),
  );
  expect(bar.style.top).toBe('50px');

  // TipTap editor mounts and widens the bar to 220px -> re-clamps left to 400 - 220 - 8 = 172px.
  dims.w = 220;
  act(() =>
    root.render(
      <ContextBar
        {...baseProps}
        box={{ x: 320, y: 200, w: 200, h: 240 }}
        editor={{} as Editor}
        onComments={vi.fn()}
      />,
    ),
  );
  expect(bar.style.left).toBe('172px');

  // Parent container narrows to 300px via deferred ResizeObserver -> re-clamps left to 72px,
  // and ResizeObserver is created only once across re-renders (on the next animation frame).
  expect(observerCount).toBe(0);
  act(() => {
    for (const cb of rafQueue.splice(0)) cb(0);
  });
  expect(observerCount).toBe(1);
  expect(observed).toEqual([bar, parent]);
  dims.roomW = 300;
  act(() => {
    resizeCallback?.([], {} as ResizeObserver);
  });
  expect(bar.style.left).toBe('72px');
});
