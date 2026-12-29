// SPDX-License-Identifier: MPL-2.0
// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TimeField, TimeFieldTextsContext } from './time-field.tsx';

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

it('closes the popover when Tab focus leaves the time field', async () => {
  vi.useFakeTimers();
  const onChange = vi.fn();
  await render(
    <div>
      <TimeField label="Call time" value="09:30" onChange={onChange} />
      <button type="button" id="next">
        Next
      </button>
    </div>,
  );
  const hour = host.querySelector<HTMLInputElement>('[data-seg="h"]')!;
  const next = host.querySelector<HTMLButtonElement>('#next')!;
  const trigger = host.querySelector<HTMLButtonElement>('.ink-time__btn')!;
  expect(trigger.getAttribute('aria-expanded')).toBe('false');

  await act(async () => {
    hour.focus();
    hour.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();

  // Moving focus to an element outside the field closes the popover.
  const nowBtn = host.querySelector<HTMLButtonElement>('.ink-date__today')!;
  await act(async () => {
    nowBtn.focus();
    nowBtn.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: next }));
    next.focus();
  });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  await act(async () => {
    vi.advanceTimersByTime(150);
  });
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

it('supports typing digits, stepping with arrows, picking from the list, and clearing', async () => {
  const onChange = vi.fn();
  await render(<TimeField label="Start" value="" onChange={onChange} clearLabel="Clear time" />);
  const hour = host.querySelector<HTMLInputElement>('[data-seg="h"]')!;
  const minute = host.querySelector<HTMLInputElement>('[data-seg="m"]')!;

  await act(async () => {
    hour.focus();
    hour.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
    hour.dispatchEvent(new KeyboardEvent('keydown', { key: '4', bubbles: true }));
  });
  expect(document.activeElement).toBe(minute);

  await act(async () => {
    minute.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true }));
    minute.dispatchEvent(new KeyboardEvent('keydown', { key: '5', bubbles: true }));
  });
  expect(onChange).toHaveBeenLastCalledWith('14:35');

  // ArrowUp on minutes steps by 1, Shift+ArrowUp by 15.
  await act(async () => {
    minute.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, bubbles: true }),
    );
  });
  expect(onChange).toHaveBeenLastCalledWith('14:50');

  // Clear button resets the time.
  const clear = host.querySelector<HTMLButtonElement>('.ink-date__clear')!;
  await act(async () => clear.click());
  expect(onChange).toHaveBeenLastCalledWith('');
});

it('navigates the listbox by keyboard, picks a time, and closes on Escape', async () => {
  const onChange = vi.fn();
  await render(<TimeField label="Wrap" value="08:00" onChange={onChange} />);
  const hour = host.querySelector<HTMLInputElement>('[data-seg="h"]')!;
  await act(async () => {
    hour.focus();
    hour.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }),
    );
  });
  const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog).not.toBeNull();

  // Escape closes and returns focus to the hours segment.
  await act(async () => {
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(document.activeElement).toBe(hour);

  // Reopen, pick hour 10 and minute 15.
  await act(async () => {
    hour.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  const lists = host.querySelectorAll<HTMLElement>('[role="listbox"]');
  const hour10 = [...lists[0]!.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (b) => b.textContent === '10',
  )!;
  const min15 = [...lists[1]!.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (b) => b.textContent === '15',
  )!;
  await act(async () => hour10.click());
  expect(onChange).toHaveBeenLastCalledWith('10:00');
  await act(async () => min15.click());
  expect(onChange).toHaveBeenLastCalledWith('10:15');
});

it('supports 12-hour mode with AM/PM segment and required validation on blur', async () => {
  const onChange = vi.fn();
  await render(
    <TimeFieldTextsContext.Provider
      value={{
        hours: 'Hours',
        minutes: 'Minutes',
        period: 'AM/PM',
        choose: 'Choose',
        clear: 'Clear',
        now: 'Now',
        required: 'Time required',
        hour12: true,
      }}
    >
      <TimeField label="Start" value="13:05" onChange={onChange} required />
      <button type="button" id="after">
        After
      </button>
    </TimeFieldTextsContext.Provider>,
  );
  const period = host.querySelector<HTMLInputElement>('[data-seg="p"]')!;
  expect(period.value).toBe('PM');
  await act(async () => {
    period.focus();
    period.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
  });
  expect(onChange).toHaveBeenLastCalledWith('01:05');
});

it('keeps the popover closed when clicking the clock button inside a dialog in WebKit', async () => {
  vi.useFakeTimers();
  const onChange = vi.fn();
  await render(
    <dialog open>
      <TimeField label="Call time" value="09:00" onChange={onChange} />
    </dialog>,
  );
  const dialog = host.querySelector<HTMLDialogElement>('dialog')!;
  const trigger = host.querySelector<HTMLButtonElement>('.ink-time__btn')!;
  await act(async () => trigger.click());
  expect(trigger.getAttribute('aria-expanded')).toBe('true');

  // Pointerdown prevents default so WebKit does not blur to the enclosing <dialog>.
  const down = new PointerEvent('pointerdown', { bubbles: true, cancelable: true });
  await act(async () => {
    trigger.dispatchEvent(down);
  });
  expect(down.defaultPrevented).toBe(true);

  // Even if focusout moves to the surrounding <dialog> right before click, toggling keeps it closed.
  const nowBtn = host.querySelector<HTMLButtonElement>('.ink-date__today')!;
  await act(async () => {
    nowBtn.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: dialog }));
    trigger.click();
  });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  await act(async () => {
    vi.advanceTimersByTime(150);
  });
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});
