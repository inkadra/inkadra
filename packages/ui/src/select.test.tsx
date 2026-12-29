// SPDX-License-Identifier: MPL-2.0
// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Select } from './select.tsx';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const render = (node: ReactNode) => act(async () => root.render(node));

it('exposes both prefix and selected value in the accessible name when prefix is set', async () => {
  const onChange = vi.fn();
  await render(
    <Select
      prefix="Status"
      value="active"
      onChange={onChange}
      options={[
        { value: 'all', label: 'All' },
        { value: 'active', label: 'Active' },
      ]}
    />,
  );
  const trigger = host.querySelector<HTMLButtonElement>('button[role="combobox"]')!;
  // Must NOT override text with aria-label={prefix}, which hides the selected value.
  expect(trigger.hasAttribute('aria-label')).toBe(false);
  const prefixEl = trigger.querySelector('.ink-select__prefix')!;
  expect(prefixEl.hasAttribute('aria-hidden')).toBe(false);
  const labelledBy = trigger.getAttribute('aria-labelledby') ?? '';
  const parts = labelledBy
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent?.trim());
  expect(parts).toEqual(['Status', 'Active']);
});

it('opens the listbox, navigates options skipping disabled ones, and selects via keyboard', async () => {
  const onChange = vi.fn();
  await render(
    <Select
      aria-label="Lens"
      value="35"
      onChange={onChange}
      options={[
        { value: '24', label: '24mm' },
        { value: '35', label: '35mm' },
        { value: '50', label: '50mm', disabled: true },
        { value: '85', label: '85mm' },
      ]}
    />,
  );
  const trigger = host.querySelector<HTMLButtonElement>('button[role="combobox"]')!;
  expect(trigger.getAttribute('aria-expanded')).toBe('false');

  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  });
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  const listbox = host.querySelector<HTMLElement>('[role="listbox"]')!;
  expect(document.activeElement).toBe(listbox);

  // ArrowDown skips the disabled 50mm option and lands on 85mm.
  await act(async () => {
    listbox.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  });
  const activeId = listbox.getAttribute('aria-activedescendant')!;
  expect(document.getElementById(activeId)?.textContent).toBe('85mm');

  await act(async () => {
    listbox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(onChange).toHaveBeenCalledWith('85');
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(trigger);
});

it('supports type-to-select while closed and closes on Escape without changing value', async () => {
  const onChange = vi.fn();
  await render(
    <Select aria-label="Role" value="editor" onChange={onChange}>
      <option value="editor">Editor</option>
      <option value="owner">Owner</option>
      <option value="viewer">Viewer</option>
    </Select>,
  );
  const trigger = host.querySelector<HTMLButtonElement>('button[role="combobox"]')!;
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', bubbles: true }));
  });
  expect(onChange).toHaveBeenCalledWith('viewer');

  await act(async () => trigger.click());
  const listbox = host.querySelector<HTMLElement>('[role="listbox"]')!;
  await act(async () => {
    listbox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(trigger);
});
