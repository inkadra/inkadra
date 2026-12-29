// @vitest-environment happy-dom
import { DEFAULT_CLASSIFICATIONS } from '@inkadra/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { setClassifications } from '../lib/classifications.ts';
import { TagEditor, TagList, TagPopover } from './tags.tsx';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../lib/api.ts', () => ({
  api: {
    get: vi.fn(async (path: string) => (path.includes('/tags') ? { items: [] } : catalog)),
    put: vi.fn(async (_: string, body: unknown) => body),
  },
}));
const session = vi.hoisted(() => ({ admin: false }));
vi.mock('../lib/session-context.ts', () => ({ useIsAdmin: () => session.admin }));
const catalog = {
  ...DEFAULT_CLASSIFICATIONS,
  tags: [
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      label: 'Evening',
      legacy: 'night',
      archived: false,
    },
    { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', label: 'Retired', legacy: 'old', archived: true },
  ],
};
const host = document.createElement('div');
const root = createRoot(host);
afterEach(async () => {
  session.admin = false;
  await act(async () => root.render(null));
  setClassifications(DEFAULT_CLASSIFICATIONS);
});
it('renders renamed and retired legacy tags without mutating documents', async () => {
  setClassifications(catalog);
  await act(async () => root.render(<TagList tags={['Night', 'old', 'unmanaged']} />));
  expect(host.textContent).toBe('EveningRetiredunmanaged');
});
it('offers active options, stores IDs and prevents duplicate legacy selections', async () => {
  const change = vi.fn();
  setClassifications(catalog);
  await act(async () =>
    root.render(<TagEditor tags={[]} onChange={change} readOnly={false} projectId="p" />),
  );
  const suggestions = host.querySelector('.tag-suggest');
  expect(suggestions?.textContent).toContain('Evening');
  expect(suggestions?.textContent).not.toContain('Retired');
  await act(async () => suggestions?.querySelector<HTMLButtonElement>('button')?.click());
  expect(change).toHaveBeenCalledWith([catalog.tags[0]!.id]);
  await act(async () =>
    root.render(<TagEditor tags={['night']} onChange={change} readOnly={false} projectId="p" />),
  );
  expect(host.querySelector('.tag-suggest')).toBeNull();
  expect(host.querySelector('.tag-chip')?.textContent).toContain('Evening');
});

it('says so when typed text is not a tag of the catalog, and keeps the text', async () => {
  const change = vi.fn();
  setClassifications({ ...catalog, tags: [] });
  await act(async () =>
    root.render(<TagEditor tags={[]} onChange={change} readOnly={false} projectId="p" />),
  );
  const input = host.querySelector('input') as HTMLInputElement;
  expect(input.placeholder).toBe('tags.placeholder');
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    set?.call(input, 'Nuovo');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
  expect(change).not.toHaveBeenCalled();
  expect(input.value).toBe('Nuovo');
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('tags.notInCatalog');
});

it('removes a shared managed tag from mixed legacy and UUID selections', async () => {
  const change = vi.fn();
  setClassifications(catalog);
  await act(async () =>
    root.render(
      <TagPopover
        anchor={() => null}
        x={0}
        y={0}
        projectId="p"
        elements={[
          { id: 'a', tags: ['night'] },
          { id: 'b', tags: [catalog.tags[0]!.id] },
        ]}
        onChange={change}
        onClose={() => {}}
      />,
    ),
  );
  expect(host.querySelector('.tag-chip')?.textContent).toContain('Evening');
  await act(async () => host.querySelector<HTMLButtonElement>('.tag-chip__remove')?.click());
  expect(change).toHaveBeenCalledWith([
    { id: 'a', tags: undefined },
    { id: 'b', tags: undefined },
  ]);
});
it('does not duplicate a legacy tag when adding its managed ID to multiple cards', async () => {
  const change = vi.fn();
  setClassifications(catalog);
  await act(async () =>
    root.render(
      <TagPopover
        anchor={() => null}
        x={0}
        y={0}
        projectId="p"
        elements={[
          { id: 'a', tags: ['night', 'unmanaged'] },
          { id: 'b', tags: [] },
        ]}
        onChange={change}
        onClose={() => {}}
      />,
    ),
  );
  await act(async () => host.querySelector<HTMLButtonElement>('.tag-suggest button')?.click());
  expect(change).toHaveBeenCalledWith([
    { id: 'a', tags: [catalog.tags[0]!.id, 'unmanaged'] },
    { id: 'b', tags: [catalog.tags[0]!.id] },
  ]);
});

it('lets an administrator create a tag with Enter, never by leaving the field', async () => {
  session.admin = true;
  const change = vi.fn();
  setClassifications(catalog);
  await act(async () =>
    root.render(<TagEditor tags={[]} onChange={change} readOnly={false} projectId="p" />),
  );
  const input = host.querySelector('input') as HTMLInputElement;
  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  await type('Tramonto');
  await act(async () => {
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
  expect(change).not.toHaveBeenCalled();
  expect(host.textContent).toContain('tags.pressEnterToCreate');
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(change).toHaveBeenCalledWith([expect.stringMatching(/^[0-9a-f-]{36}$/)]);
});

it('lifts TagPopover into a manual popover, focuses its input on open, and restores focus on close', async () => {
  setClassifications(catalog);
  document.body.append(host);
  const opener = document.createElement('button');
  opener.type = 'button';
  document.body.append(opener);
  opener.focus();
  const onClose = vi.fn();
  try {
    await act(async () =>
      root.render(
        <TagPopover
          x={20}
          y={20}
          anchor={() => opener}
          elements={[{ id: 'a', tags: [] }]}
          projectId="p"
          onChange={vi.fn()}
          onClose={onClose}
        />,
      ),
    );
    const popover = host.querySelector<HTMLElement>('.tag-popover');
    expect(popover?.getAttribute('popover')).toBe('manual');
    const input = popover?.querySelector('input');
    expect(document.activeElement).toBe(input);

    await act(async () => {
      popover?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledOnce();

    await act(async () => root.render(null));
    expect(document.activeElement).toBe(opener);
  } finally {
    opener.remove();
    host.remove();
  }
});

it('repositions TagPopover using viewport-offset fallback coords and ResizeObserver updates', async () => {
  setClassifications(catalog);
  document.body.append(host);
  vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 50, 800, 600));
  let observerCb: ResizeObserverCallback | null = null;
  const origRO = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(cb: ResizeObserverCallback) {
      observerCb = cb;
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  try {
    await act(async () =>
      root.render(
        <TagPopover
          x={40}
          y={60}
          anchor={() => null}
          elements={[{ id: 'a', tags: [] }]}
          projectId="p"
          onChange={vi.fn()}
          onClose={vi.fn()}
        />,
      ),
    );
    const popover = host.querySelector<HTMLElement>('.tag-popover')!;
    // Fallback canvas coords (40, 60) + host offset (100, 50) -> left 140px, top 118px (+8px gap).
    expect(popover.style.getPropertyValue('--ink-layer-left')).toBe('140px');
    expect(popover.style.getPropertyValue('--ink-layer-top')).toBe('118px');

    // Re-rendering with updated coordinates (pan/zoom/drag) repositions live.
    await act(async () =>
      root.render(
        <TagPopover
          x={90}
          y={120}
          anchor={() => null}
          elements={[{ id: 'a', tags: [] }]}
          projectId="p"
          onChange={vi.fn()}
          onClose={vi.fn()}
        />,
      ),
    );
    expect(popover.style.getPropertyValue('--ink-layer-left')).toBe('190px');
    expect(popover.style.getPropertyValue('--ink-layer-top')).toBe('178px');

    // ResizeObserver callback recomputes placement when popover grows past the bottom edge.
    Object.defineProperty(popover, 'offsetHeight', { configurable: true, value: 900 });
    await act(async () => {
      observerCb?.([], {} as ResizeObserver);
    });
    expect(popover.dataset.side).toBe('below');
    expect(popover.style.getPropertyValue('--ink-layer-top')).toBe('8px');
  } finally {
    globalThis.ResizeObserver = origRO;
    host.remove();
  }
});
