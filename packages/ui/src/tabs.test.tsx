// SPDX-License-Identifier: MPL-2.0
// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TabPanel, Tabs } from './tabs.tsx';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const render = (node: ReactNode) => act(async () => root.render(node));

it('moves focus across enabled tabs with Arrow/Home/End without switching until activated', async () => {
  const onChange = vi.fn();
  await render(
    <div>
      <Tabs
        id="views"
        label="Views"
        value="board"
        onChange={onChange}
        items={[
          { id: 'board', label: 'Board', count: 3 },
          { id: 'list', label: 'Shot list', disabled: true },
          { id: 'schedule', label: 'Schedule' },
        ]}
      />
      <TabPanel id="views" value="board">
        Board content
      </TabPanel>
    </div>,
  );
  const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const [boardTab, , scheduleTab] = tabs;
  expect(boardTab?.getAttribute('aria-selected')).toBe('true');
  expect(boardTab?.tabIndex).toBe(0);
  expect(scheduleTab?.tabIndex).toBe(-1);

  const panel = host.querySelector<HTMLElement>('[role="tabpanel"]')!;
  expect(panel.getAttribute('aria-labelledby')).toBe('views-board');

  // ArrowRight skips disabled tab and moves focus to Schedule without calling onChange.
  await act(async () => {
    boardTab?.focus();
    boardTab?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  });
  expect(document.activeElement).toBe(scheduleTab);
  expect(onChange).not.toHaveBeenCalled();

  // Home moves focus back to first enabled tab.
  await act(async () => {
    scheduleTab?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  });
  expect(document.activeElement).toBe(boardTab);

  // Clicking Schedule activates it.
  await act(async () => scheduleTab?.click());
  expect(onChange).toHaveBeenCalledWith('schedule');
});
