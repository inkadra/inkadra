// SPDX-License-Identifier: MPL-2.0
// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Checkbox, ChoiceTile, RadioGroup, Segmented, Switch } from './controls.tsx';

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

it('toggles Switch on Enter and reflects indeterminate state on Checkbox', async () => {
  const onToggle = vi.fn();
  await render(
    <div>
      <Switch aria-label="Auto save" checked={false} onChange={(e) => onToggle(e.target.checked)} />
      <Checkbox aria-label="Select all" indeterminate checked={false} onChange={() => {}} />
    </div>,
  );
  const sw = host.querySelector<HTMLInputElement>('[role="switch"]')!;
  expect(sw.getAttribute('aria-checked')).toBe('false');
  await act(async () => {
    sw.focus();
    sw.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(onToggle).toHaveBeenCalledWith(true);

  const cb = host.querySelector<HTMLInputElement>('input[aria-label="Select all"]')!;
  expect(cb.indeterminate).toBe(true);
});

it('renders RadioGroup, Segmented and ChoiceTile and updates selection on change', async () => {
  const onTheme = vi.fn();
  const onDensity = vi.fn();
  const onTile = vi.fn();
  await render(
    <div>
      <RadioGroup
        label="Theme"
        hint="Follows system by default"
        value="dark"
        onChange={onTheme}
        options={[
          { value: 'light', label: 'Light', description: 'Bright surfaces' },
          { value: 'dark', label: 'Dark' },
        ]}
      />
      <Segmented
        label="Density"
        value="cozy"
        onChange={onDensity}
        options={[
          { value: 'cozy', label: 'Cozy' },
          { value: 'compact', label: 'Compact' },
        ]}
      />
      <ChoiceTile name="role" value="editor" checked={false} onChange={onTile}>
        Editor
      </ChoiceTile>
    </div>,
  );
  const lightRadio = host.querySelector<HTMLInputElement>('input[value="light"]')!;
  await act(async () => lightRadio.click());
  expect(onTheme).toHaveBeenCalledWith('light');

  const compactRadio = host.querySelector<HTMLInputElement>('input[value="compact"]')!;
  await act(async () => compactRadio.click());
  expect(onDensity).toHaveBeenCalledWith('compact');

  const tileRadio = host.querySelector<HTMLInputElement>('input[value="editor"]')!;
  await act(async () => tileRadio.click());
  expect(onTile).toHaveBeenCalledOnce();
});
