// SPDX-License-Identifier: AGPL-3.0-only
import { Icon, type IconName, KeyCap, Menu } from '@inkadra/ui';
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { menuFloor, placeMenu } from '../menus/place-menu.ts';

export interface ProjectMenuItem {
  label: string;
  action: () => void;
  icon?: IconName;
  disabled?: boolean;
  /** Goes after Export project…, at the end of the menu (Archive). */
  trailing?: boolean;
  /** Goes first, set apart from the rest (Select). */
  leading?: boolean;
  /** The key that does the same, shown at the end of the row. */
  keys?: string;
  /** Destructive: set apart at the end, in the danger colour. */
  danger?: boolean;
  /** A colour choice: consecutive swatches share one row, after their `label` heading. */
  swatch?: { color: string; checked: boolean; group: string };
}

/**
 * A ⋯ / right-click menu: opens at an element or a point, moves focus in, closes on Escape,
 * Tab or a press outside, and gives focus back. Returns `open`, whether it is open, the
 * focus target to return to and the layer to render.
 */
export function useMenu(label: string, items: ProjectMenuItem[]) {
  const [menu, setMenu] = useState<{ x: number; y: number; above: number } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const close = () => {
    setMenu(null);
    opener.current?.focus();
  };
  // Measured, so the separator, swatches and touch rows count, and kept above the phone's tabs.
  useLayoutEffect(() => {
    const node = menuRef.current;
    if (!menu || !node) return;
    node.style.maxHeight = '';
    const { top, maxHeight } = placeMenu(menu.y, menu.above, node.offsetHeight, menuFloor());
    node.style.top = `${top}px`;
    node.style.maxHeight = maxHeight ? `${maxHeight}px` : '';
  }, [menu]);
  /** Opens at `anchor`; focus returns to `focus` when the menu or its dialog closes. */
  const open = (anchor: HTMLElement, focus: HTMLElement | null, x?: number, y?: number) => {
    opener.current = focus;
    const rect = anchor.getBoundingClientRect();
    setMenu({
      x: Math.max(8, Math.min(x ?? rect.left, window.innerWidth - 240)),
      y: y ?? rect.bottom,
      above: y ?? rect.top,
    });
  };
  const choose = (item: ProjectMenuItem) => () => {
    close();
    item.action();
  };
  const button = (item: ProjectMenuItem) =>
    item.swatch ? (
      <button
        key={item.label}
        type="button"
        role="menuitemradio"
        aria-checked={item.swatch.checked}
        aria-label={item.label}
        style={{ '--swatch': item.swatch.color } as CSSProperties}
        disabled={item.disabled}
        onClick={choose(item)}
      />
    ) : (
      <button
        key={item.label}
        type="button"
        role="menuitem"
        className={item.danger ? 'ink-menu__item is-danger' : 'ink-menu__item'}
        disabled={item.disabled}
        onClick={choose(item)}
      >
        {item.icon && <Icon name={item.icon} size={14} />}
        {item.label}
        {item.keys && <KeyCap>{item.keys}</KeyCap>}
      </button>
    );
  const rows: ReactNode[] = [];
  items.forEach((item, i) => {
    const previous = items[i - 1];
    if ((item.danger && !previous?.danger && i > 0) || (previous?.leading && !item.leading))
      rows.push(<hr key={`sep-${item.label}`} className="project-context-menu__separator" />);
    if (!item.swatch) rows.push(button(item));
    else if (previous?.swatch?.group !== item.swatch.group) {
      const { group } = item.swatch;
      rows.push(
        <div key={`label-${group}`} className="project-context-menu__label" aria-hidden="true">
          {group}
        </div>,
        // biome-ignore lint/a11y/useSemanticElements: Menu swatch group inside role="menu".
        <div
          key={`row-${group}`}
          role="group"
          aria-label={group}
          className="project-context-menu__swatches"
        >
          {items.filter((other) => other.swatch?.group === group).map(button)}
        </div>,
      );
    }
  });
  const layer =
    menu &&
    items.length > 0 &&
    createPortal(
      <Menu
        // A new place (another right click) is a new menu: the focus goes in again.
        key={`${menu.x},${menu.y}`}
        ref={menuRef}
        label={label}
        className="project-context-menu"
        style={{ left: menu.x, top: menu.y }}
        anchor={opener}
        onClose={(reason) => (reason === 'outside' ? setMenu(null) : close())}
      >
        {rows}
      </Menu>,
      opener.current?.closest('dialog') ?? document.body,
    );
  return { open, close, isOpen: !!menu, opener, layer };
}

/** Roving focus and selection for every tile/swatches group. */
export function radioKeys(event: KeyboardEvent<HTMLDivElement>) {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key))
    return;
  const items = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)'),
  ];
  if (!items.length) return;
  event.preventDefault();
  const current = items.indexOf(document.activeElement as HTMLButtonElement);
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? items.length - 1
        : (current + (['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1) + items.length) %
          items.length;
  items[next]?.focus();
  items[next]?.click();
}
