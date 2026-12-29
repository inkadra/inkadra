// SPDX-License-Identifier: AGPL-3.0-only
import type { UserSummary } from '@inkadra/shared';
import { anchorLayer, Icon, type IconName } from '@inkadra/ui';
import type { Transaction } from '@tiptap/pm/state';
import type { Editor } from '@tiptap/react';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import * as Y from 'yjs';
import { useStoryboard } from './film/storyboard-data.ts';
import { toggleSelectedHeading } from './note.tsx';
import { useReviews } from './review-store.ts';
import type { BoardStore } from './store.ts';
import { startUpload } from './uploads.ts';
import './note-sheet.css';

/**
 * The phone tools of a full-screen note (#110, mockup screen 4): a bar that stays above the
 * on-screen keyboard, the `/` menu (shot, to-do, picture) and `@` mentions. A note edited on
 * the board has the same `@` list, `NoteMentionPicker`.
 */

export interface Trigger {
  char: '@' | '/';
  query: string;
}

/** A `@` or `/` typed at the start of a word, and what follows it up to the caret. */
export function parseTrigger(before: string): Trigger | null {
  const match = /(?:^|\s)([@/])([^\s@/]{0,30})$/u.exec(before);
  if (!match) return null;
  return { char: match[1] as '@' | '/', query: match[2] ?? '' };
}

interface Found extends Trigger {
  from: number;
  to: number;
}

function findTrigger(editor: Editor): Found | null {
  const { selection } = editor.state;
  if (!selection.empty || !selection.$from.parent.isTextblock) return null;
  const { $from } = selection;
  // Mentions and other atoms read as a placeholder, so `@Giulia /` still starts a menu.
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '￼');
  const trigger = parseTrigger(before);
  if (!trigger) return null;
  return { ...trigger, from: $from.pos - trigger.query.length - 1, to: $from.pos };
}

interface Item {
  key: string;
  icon?: IconName;
  label: string;
  hint?: string;
  disabled?: boolean;
  run: () => void;
}

/** The menu's state follows the editor: it opens on a trigger and closes when it is gone. */
function useTrigger(editor: Editor | null) {
  const [found, setFound] = useState<Found | null>(null);
  const [dismissed, setDismissed] = useState<number | null>(null);
  useEffect(() => {
    if (!editor) return;
    const read = () => {
      const next = editor.isFocused ? findTrigger(editor) : null;
      setFound(next);
      // A list closed with Escape opens again for an `@` typed anew in the same place.
      if (!next) setDismissed(null);
    };
    editor.on('transaction', read);
    editor.on('focus', read);
    editor.on('blur', read);
    return () => {
      editor.off('transaction', read);
      editor.off('focus', read);
      editor.off('blur', read);
    };
  }, [editor]);
  const open = found && found.from !== dismissed ? found : null;
  return { found: open, dismiss: () => setDismissed(found?.from ?? null) };
}

/** The people a `@` names: the first six whose name holds what follows it. */
function mentionItems(editor: Editor, found: Found, people: readonly UserSummary[]): Item[] {
  const query = found.query.toLocaleLowerCase();
  return people
    .filter((p) => p.name.toLocaleLowerCase().includes(query))
    .slice(0, 6)
    .map((person) => ({
      key: person.id,
      label: person.name,
      run: () => {
        editor
          .chain()
          .focus()
          .insertContentAt({ from: found.from, to: found.to }, [
            { type: 'mention', attrs: { id: person.id, label: person.name } },
            { type: 'text', text: ' ' },
          ])
          .run();
      },
    }));
}

/**
 * The list of a note's `@` and `/` menus, shown while it is open. The editor keeps the focus (and
 * a phone its keyboard): its arrows, Enter, Tab and Escape drive the list, which it names to
 * assistive technology with aria-activedescendant.
 */
function NoteMenu({
  editor,
  items,
  label,
  empty,
  reset,
  onEscape,
  menuRef,
  className,
  style,
  popover,
}: {
  editor: Editor;
  items: Item[];
  label: string;
  empty?: string;
  /** Changes when the list is another one: it starts again at its first item. */
  reset: string;
  onEscape: () => void;
  menuRef?: RefObject<HTMLDivElement | null>;
  className: string;
  style?: CSSProperties;
  popover?: 'manual';
}) {
  const id = useId();
  const [active, setActive] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new list starts at its first item
  useEffect(() => setActive(0), [reset]);
  const enabled = items.filter((item) => !item.disabled);
  const menuId = `${id}-menu`;
  const activeKey = enabled[active]?.key;

  useEffect(() => {
    const dom = editor.view.dom;
    dom.setAttribute('aria-controls', menuId);
    dom.setAttribute('aria-autocomplete', 'list');
    if (activeKey) dom.setAttribute('aria-activedescendant', `${id}-item-${activeKey}`);
    return () => {
      dom.removeAttribute('aria-controls');
      dom.removeAttribute('aria-autocomplete');
      dom.removeAttribute('aria-activedescendant');
    };
  }, [editor, menuId, id, activeKey]);

  const onKeyDown = (event: globalThis.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onEscape();
      return;
    }
    if (enabled.length === 0) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((n) => (n + step + enabled.length) % enabled.length);
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      enabled[active]?.run();
    }
  };
  const keys = useRef(onKeyDown);
  keys.current = onKeyDown;
  useEffect(() => {
    // Captured on the editor's wrapper, so the menu goes before ProseMirror's own keys.
    const host = editor.view.dom.parentElement;
    if (!host) return;
    const listen = (event: globalThis.KeyboardEvent) => keys.current(event);
    host.addEventListener('keydown', listen, true);
    return () => host.removeEventListener('keydown', listen, true);
  }, [editor]);

  return (
    <div
      ref={menuRef}
      id={menuId}
      className={className}
      role="listbox"
      aria-label={label}
      style={style}
      popover={popover}
      // The editor keeps the focus and the phone its keyboard; a finger still scrolls the list.
      onPointerDown={(e) => e.preventDefault()}
    >
      {items.length === 0 && empty && <p className="note-phone-menu__empty">{empty}</p>}
      {items.map((item) => {
        const index = enabled.indexOf(item);
        return (
          // biome-ignore lint/a11y/useKeyWithClickEvents: the keys are the editor's, which keeps the focus and names this option with aria-activedescendant.
          <div
            key={item.key}
            id={`${id}-item-${item.key}`}
            role="option"
            tabIndex={-1}
            aria-selected={index === active}
            aria-disabled={item.disabled || undefined}
            className="note-phone-menu__item"
            onClick={() => !item.disabled && item.run()}
          >
            {item.icon && <Icon name={item.icon} size={18} />}
            <span>
              {item.label}
              {item.hint && <small>{item.hint}</small>}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * The `@` list of a note edited on the board or in the desktop side panel, the same as the
 * phone's. It hangs from the `@` in the top layer, so neither the card nor the floating shell
 * covers it, at any zoom.
 */
export function NoteMentionPicker({ editor }: { editor: Editor }) {
  const { t } = useTranslation();
  const people = useReviews((s) => s.people);
  const { found, dismiss } = useTrigger(editor);
  const layer = useRef<HTMLDivElement>(null);
  const items = found?.char === '@' ? mentionItems(editor, found, people) : [];
  const from = items.length > 0 && found ? found.from : null;
  const close = useRef(dismiss);
  close.current = dismiss;
  useLayoutEffect(() => {
    const el = layer.current;
    if (from === null || !el) return;
    const at = {
      getBoundingClientRect: () => {
        const c = editor.view.coordsAtPos(from);
        return new DOMRect(c.left, c.top, 0, c.bottom - c.top);
      },
      contains: () => false,
    };
    const release = anchorLayer(el, at, () => close.current());
    // A pan or a zoom of the board moves the `@` away: the list closes rather than float apart.
    const canvas = editor.view.dom.closest('.canvas');
    const moves = new MutationObserver(() => {
      if (canvas?.classList.contains('canvas--moving')) close.current();
    });
    if (canvas) moves.observe(canvas, { attributes: true, attributeFilter: ['class'] });
    return () => {
      moves.disconnect();
      release();
    };
  }, [editor, from]);
  if (from === null || !found) return null;
  return (
    <NoteMenu
      editor={editor}
      items={items}
      label={t('board.note.mentions')}
      reset={found.query}
      onEscape={dismiss}
      menuRef={layer}
      className="note-phone-menu note-mention-layer ink-popover"
      popover="manual"
    />
  );
}

/** Removes every `noteImage` for `assetId` straight from the Yjs fragment (after the note closed). */
export function removeNoteImages(parent: Y.XmlFragment | Y.XmlElement, assetId: string) {
  const children = parent.toArray();
  for (let i = children.length - 1; i >= 0; i -= 1) {
    const child = children[i];
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.nodeName === 'noteImage' && child.getAttribute('assetId') === assetId)
      parent.delete(i, 1);
    else removeNoteImages(child, assetId);
  }
}

export function NotePhoneTools({
  editor,
  fragment,
  store,
  projectId,
  boardId,
  inset,
  onError,
}: {
  editor: Editor | null;
  fragment?: Y.XmlFragment | null;
  store: BoardStore;
  projectId: string | undefined;
  boardId: string | undefined;
  inset: number;
  onError: (message: string) => void;
}) {
  const { t } = useTranslation();
  const file = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const people = useReviews((s) => s.people);
  const { frames, labels } = useStoryboard(store);
  const { found, dismiss } = useTrigger(editor);
  const [pickingFrame, setPickingFrame] = useState(false);
  const [, rerender] = useState(0);
  useEffect(() => {
    if (!editor) return;
    // Pressed states follow the selection.
    const bump = () => rerender((n) => n + 1);
    editor.on('selectionUpdate', bump);
    editor.on('transaction', bump);
    return () => {
      editor.off('selectionUpdate', bump);
      editor.off('transaction', bump);
    };
  }, [editor]);
  const query = found?.query.toLocaleLowerCase() ?? '';

  // The shot list has no trigger in the text to follow, and a phone has no Escape: it closes when
  // this person moves on. Another person's edit also moves the selection, and is no reason to.
  useEffect(() => {
    if (!editor || !pickingFrame) return;
    const close = () => setPickingFrame(false);
    const onTransaction = ({ transaction: tr }: { transaction: Transaction }) => {
      if ((tr.docChanged || tr.selectionSet) && !tr.getMeta(ySyncPluginKey)?.isChangeOrigin)
        close();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) close();
    };
    editor.on('transaction', onTransaction);
    editor.on('blur', close);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      editor.off('transaction', onTransaction);
      editor.off('blur', close);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [editor, pickingFrame]);

  const pickPicture = useCallback(() => file.current?.click(), []);

  const insertPicture = (picked: File) => {
    if (!editor || !projectId || !boardId) return;
    const noteBody = fragment;
    startUpload({
      file: picked,
      projectId,
      boardId,
      // Closed before the server created the file: the upload goes on, the note is left as is.
      onAsset: (assetId) => {
        if (editor.isDestroyed) return;
        editor.chain().focus().insertContent({ type: 'noteImage', attrs: { assetId } }).run();
      },
      onFailed: (_assetId, refused) => {
        if (!refused) onError(t('board.note.pictureFailed'));
      },
      onCancelled: (assetId) => {
        if (!assetId) return;
        if (!editor.isDestroyed) {
          editor.commands.command(({ tr, state }) => {
            state.doc.descendants((node, pos) => {
              if (node.type.name === 'noteImage' && node.attrs.assetId === assetId)
                tr.delete(tr.mapping.map(pos), tr.mapping.map(pos + node.nodeSize));
            });
            return true;
          });
        } else if (noteBody?.doc) {
          noteBody.doc.transact(() => removeNoteImages(noteBody, assetId));
        }
      },
    });
  };

  const clearTrigger = () => {
    if (editor && found)
      editor.chain().focus().deleteRange({ from: found.from, to: found.to }).run();
  };

  let items: Item[] = [];
  let listLabel = '';
  if (editor && pickingFrame) {
    listLabel = t('board.note.slash.frame');
    items = frames.map((frame) => {
      const label = labels.get(frame.id) ?? t('board.types.frame');
      return {
        key: frame.id,
        icon: 'film',
        label,
        ...(frame.action ? { hint: frame.action } : {}),
        run: () => {
          const href =
            projectId && boardId
              ? `${window.location.origin}/p/${projectId}/b/${boardId}?el=${encodeURIComponent(frame.id)}`
              : null;
          editor
            .chain()
            .focus()
            .insertContent([
              {
                type: 'text',
                text: label,
                ...(href ? { marks: [{ type: 'link', attrs: { href } }] } : {}),
              },
              { type: 'text', text: ' ' },
            ])
            .run();
          setPickingFrame(false);
        },
      };
    });
  } else if (editor && found?.char === '/') {
    listLabel = t('board.note.slash.label');
    items = [
      {
        key: 'frame',
        icon: 'film' as const,
        label: t('board.note.slash.frame'),
        hint: frames.length ? t('board.note.slash.frameHint') : t('board.note.slash.noFrames'),
        disabled: frames.length === 0,
        run: () => {
          clearTrigger();
          setPickingFrame(true);
        },
      },
      {
        key: 'todo',
        icon: 'todo' as const,
        label: t('board.note.slash.todo'),
        hint: t('board.note.slash.todoHint'),
        run: () => {
          clearTrigger();
          editor.chain().focus().toggleList('taskList', 'taskItem').run();
        },
      },
      {
        key: 'image',
        icon: 'image' as const,
        label: t('board.note.slash.image'),
        hint: t('board.note.slash.imageHint'),
        disabled: !projectId || !boardId,
        run: () => {
          clearTrigger();
          pickPicture();
        },
      },
    ].filter((item) => item.label.toLocaleLowerCase().startsWith(query));
  } else if (editor && found?.char === '@') {
    listLabel = t('board.note.mentions');
    items = mentionItems(editor, found, people);
  }
  const open = items.length > 0 || pickingFrame;

  const tool = (
    key: string,
    label: string,
    content: ReactNode,
    run: () => void,
    pressed?: boolean,
  ) => (
    <button
      key={key}
      type="button"
      className="note-phone-bar__tool"
      aria-label={label}
      aria-pressed={pressed}
      disabled={!editor}
      // The editor keeps the focus, and so the phone keeps its keyboard.
      onPointerDown={(e) => e.preventDefault()}
      onClick={run}
    >
      {content}
    </button>
  );
  const chain = () => editor?.chain().focus();
  /** A menu opens only at the start of a word: after a letter, a space goes first. */
  const trigger = (char: '@' | '/') => {
    const last = editor?.state.selection.$from.nodeBefore?.text?.slice(-1);
    return last && !/\s/u.test(last) ? ` ${char}` : char;
  };

  return (
    <div className="note-phone-tools">
      {editor && open && (
        <NoteMenu
          editor={editor}
          items={items}
          label={listLabel}
          empty={t('board.note.slash.noFrames')}
          reset={`${found?.char}:${query}:${pickingFrame}`}
          onEscape={() => {
            setPickingFrame(false);
            dismiss();
          }}
          menuRef={menu}
          className="note-phone-menu ink-popover"
          style={{ transform: `translateY(${-inset}px)` }}
        />
      )}
      <div
        className="note-phone-bar"
        role="toolbar"
        aria-label={t('board.note.toolbar')}
        style={{ transform: `translateY(${-inset}px)` }}
      >
        {tool(
          'style',
          t('board.note.style'),
          <span aria-hidden="true">Aa</span>,
          () => editor && toggleSelectedHeading(editor),
          editor?.isActive('heading') ?? false,
        )}
        {tool(
          'bold',
          t('board.format.bold'),
          <Icon name="bold" size={18} />,
          () => chain()?.toggleBold().run(),
          editor?.isActive('bold') ?? false,
        )}
        {tool(
          'italic',
          t('board.format.italic'),
          <Icon name="italic" size={18} />,
          () => chain()?.toggleItalic().run(),
          editor?.isActive('italic') ?? false,
        )}
        {tool(
          'list',
          t('board.format.list'),
          <Icon name="list" size={18} />,
          () => chain()?.toggleBulletList().run(),
          editor?.isActive('bulletList') ?? false,
        )}
        {tool(
          'todo',
          t('board.contextual.taskList'),
          <Icon name="todo" size={18} />,
          () => chain()?.toggleList('taskList', 'taskItem').run(),
          editor?.isActive('taskList') ?? false,
        )}
        {tool('mention', t('board.note.mention'), <span aria-hidden="true">@</span>, () =>
          chain()?.insertContent(trigger('@')).run(),
        )}
        {projectId &&
          boardId &&
          tool('image', t('board.note.slash.image'), <Icon name="image" size={18} />, pickPicture)}
        {tool(
          'slash',
          t('board.note.slash.label'),
          <span aria-hidden="true">/</span>,
          () => chain()?.insertContent(trigger('/')).run(),
          found?.char === '/' || pickingFrame,
        )}
      </div>
      <input
        ref={file}
        type="file"
        accept="image/*"
        hidden
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const picked = e.target.files?.[0];
          e.target.value = '';
          if (picked) insertPicture(picked);
        }}
      />
    </div>
  );
}
