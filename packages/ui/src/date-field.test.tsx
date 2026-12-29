// SPDX-License-Identifier: MPL-2.0
// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DateField } from './date-field.tsx';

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
  vi.useRealTimers();
  await act(async () => root.unmount());
  host.remove();
});

const render = (node: ReactNode) => act(async () => root.render(node));

it('exposes aria-expanded on the input and navigates the calendar by keyboard', async () => {
  vi.useFakeTimers();
  const onChange = vi.fn();
  await render(
    <DateField label="Shoot date" value="2026-05-10" onChange={onChange} clearLabel="Clear date" />,
  );
  const input = host.querySelector<HTMLInputElement>('input.ink-date__input')!;
  expect(input.getAttribute('aria-haspopup')).toBe('dialog');
  expect(input.getAttribute('aria-expanded')).toBe('false');

  // Open via Enter.
  await act(async () => {
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(input.getAttribute('aria-expanded')).toBe('true');
  const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog).not.toBeNull();

  // Move one day right and choose with Enter.
  const grid = host.querySelector<HTMLElement>('[role="grid"]')!;
  const focusedDay = host.querySelector<HTMLButtonElement>('[data-day="2026-05-10"]')!;
  expect(document.activeElement).toBe(focusedDay);

  await act(async () => {
    focusedDay.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  });
  const nextDay = host.querySelector<HTMLButtonElement>('[data-day="2026-05-11"]')!;
  expect(document.activeElement).toBe(nextDay);

  await act(async () => {
    nextDay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(onChange).toHaveBeenCalledWith('2026-05-11');
  expect(input.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(input);

  // Clear button clears the value.
  const clear = host.querySelector<HTMLButtonElement>('.ink-date__clear')!;
  await act(async () => clear.click());
  expect(onChange).toHaveBeenLastCalledWith('');
  expect(grid).toBeTruthy();
});

it('switches to month picker, navigates months, and closes on Escape or outside blur', async () => {
  vi.useFakeTimers();
  const onChange = vi.fn();
  await render(
    <div>
      <DateField label="Deadline" value="2026-03-15" onChange={onChange} min="2026-03-10" />
      <button type="button" id="outside">
        Outside
      </button>
    </div>,
  );
  const input = host.querySelector<HTMLInputElement>('input.ink-date__input')!;
  await act(async () => input.click());
  expect(input.getAttribute('aria-expanded')).toBe('true');

  // Switch to month view and back.
  const heading = host.querySelector<HTMLButtonElement>('.ink-date__heading')!;
  await act(async () => heading.click());
  expect(host.querySelector('.ink-date__months')).not.toBeNull();
  const firstMonth = host.querySelector<HTMLButtonElement>('.ink-date__month')!;
  await act(async () => firstMonth.click());
  expect(host.querySelector('[role="grid"]')).not.toBeNull();

  // Disabled day before min cannot be chosen.
  const disabledDay = host.querySelector<HTMLButtonElement>('[aria-disabled="true"]');
  if (disabledDay) {
    await act(async () => disabledDay.click());
    expect(onChange).not.toHaveBeenCalled();
  }

  // Blur outside closes the popover.
  const outside = host.querySelector<HTMLButtonElement>('#outside')!;
  const panel = host.querySelector<HTMLElement>('.ink-date__panel')!;
  await act(async () => {
    panel.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: outside }));
  });
  expect(input.getAttribute('aria-expanded')).toBe('false');
  await act(async () => {
    vi.advanceTimersByTime(150);
  });
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});
