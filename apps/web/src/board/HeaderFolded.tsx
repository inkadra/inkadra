// SPDX-License-Identifier: AGPL-3.0-only
import { Avatar, anchorLayer, Icon } from '@inkadra/ui';
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCardLabel } from './CommentsPanel.tsx';
import { ContextMenu, type MenuItem } from './chrome.tsx';
import type { BoardConnection } from './connection.ts';
import { focusStandIn, useHeaderFold } from './header-fold.ts';
import { editingPeople } from './header-status.tsx';
import type { Peer } from './presence.ts';

/** A layer under a header button; it closes when the button folds away or the header resizes. */
function useHeaderLayer() {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  // Layout effect: showPopover() must run before <Menu> focuses its first item.
  useLayoutEffect(() => {
    const el = layer.current;
    const anchor = button.current;
    const header = anchor?.closest('header');
    if (!open || !el || !anchor) return;
    // As far under the panel as the ⋯ menu.
    const cleanup = anchorLayer(el, anchor, () => setOpen(false), 15);
    const width = header?.clientWidth;
    const resize = new ResizeObserver(() => {
      if (anchor.offsetWidth > 0 && header?.clientWidth === width) return;
      if (el.contains(document.activeElement)) {
        if (anchor.offsetWidth > 0) anchor.focus();
        else if (header) focusStandIn(header, anchor);
      }
      setOpen(false);
    });
    resize.observe(anchor);
    if (header) resize.observe(header);
    return () => {
      resize.disconnect();
      cleanup();
    };
  }, [open]);
  return { open, setOpen, button, layer };
}

/** The path in the header, which folds the rest of the header to keep the title readable. */
export function HeaderPath({
  ancestors,
  above,
  children,
}: {
  /** The boards above this one, for the menu that stands in for them. */
  ancestors: MenuItem[];
  /** The same boards as links. */
  above: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const nav = useRef<HTMLElement>(null);
  useHeaderFold(nav);
  const { open, setOpen, button, layer } = useHeaderLayer();
  return (
    <nav
      ref={nav}
      aria-label={t('nav.breadcrumb')}
      className="ink-header__crumbs"
      data-feedback-secret
    >
      {ancestors.length > 0 && (
        <button
          ref={button}
          type="button"
          className="crumbs__more"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={t('board.showPath')}
          data-ink-tooltip={t('board.showPath')}
          onClick={() => setOpen((was) => !was)}
        >
          …
        </button>
      )}
      {open && (
        <div ref={layer} popover="manual" className="header-layer">
          <ContextMenu
            label={t('nav.breadcrumb')}
            anchor={button}
            items={ancestors}
            onClose={() => setOpen(false)}
          />
        </div>
      )}
      <span className="crumbs__above">{above}</span>
      {children}
    </nav>
  );
}

/** "+2": the people the header has no avatar for; it opens the list of everyone. */
export function MorePeople({
  people,
  writing,
  store,
  shown,
  few,
}: {
  people: Peer[];
  writing: Peer[];
  store: BoardConnection['store'];
  /** How many avatars there are, and how many are left when the header folds them. */
  shown: number;
  few: number;
}) {
  const { t } = useTranslation();
  const { open, setOpen, button, layer } = useHeaderLayer();
  return (
    <>
      <button
        ref={button}
        type="button"
        className="peers__button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('board.peers.label', { count: people.length })}
        onClick={() => setOpen((was) => !was)}
      >
        {/* One of the three shows, by how far the header is folded (board.css). */}
        <span className="peers__rest">+{people.length - shown}</span>
        <span className="peers__rest peers__rest--few">+{people.length - few}</span>
        <span className="peers__rest peers__rest--all">
          <Icon name="people" size={14} />
          {people.length}
        </span>
      </button>
      {open && (
        <PeopleList
          layer={layer}
          people={people}
          writing={writing}
          store={store}
          onClose={() => {
            button.current?.focus();
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

function PeopleList({
  layer,
  people,
  writing,
  store,
  onClose,
}: {
  layer: RefObject<HTMLDivElement | null>;
  people: Peer[];
  writing: Peer[];
  store: BoardConnection['store'];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { label } = useCardLabel(store);
  const editors = editingPeople(writing, label);
  const title = t('board.peers.label', { count: people.length });
  const list = useRef<HTMLDivElement>(null);
  // The parent shows the layer in its own layout effect, after this one.
  useLayoutEffect(() => {
    queueMicrotask(() => list.current?.focus({ preventScroll: true }));
  }, []);
  return (
    <div ref={layer} popover="manual" className="header-layer">
      <div
        ref={list}
        role="dialog"
        aria-label={title}
        tabIndex={-1}
        className="ink-menu header-people"
        data-feedback-secret
        onKeyDown={(e) => {
          // Nothing in the list takes the focus: Tab goes on from the button.
          if (e.key !== 'Escape' && e.key !== 'Tab') return;
          if (e.key === 'Escape') e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
      >
        <p className="menu__heading">{title}</p>
        <ul>
          {people.map((p) => {
            const editor = editors.find((e) => e.id === p.user.id);
            return (
              <li key={p.user.id} style={{ ['--peer' as string]: p.color }}>
                <span className="header-people__avatar">
                  <Avatar name={p.user.name} image={p.user.image} size={24} />
                </span>
                <span className="header-people__name">
                  {p.readOnly ? t('board.peers.viewing', { name: p.user.name }) : p.user.name}
                  {editor && (
                    // Under the name, so without it: every catalogue starts the sentence with it.
                    <small>
                      {t('board.editing.one', { name: '', label: editor.label }).trim()}
                    </small>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
