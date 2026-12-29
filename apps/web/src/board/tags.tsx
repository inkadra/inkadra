import { normaliseTag } from '@inkadra/canvas-core';
import { MAX_TAGS } from '@inkadra/doc-schema';
import { anchorLayer, Button, Icon, Input } from '@inkadra/ui';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { addClassification, useClassifications } from '../lib/classifications.ts';
import { useIsAdmin } from '../lib/session-context.ts';
import { useProjectTags } from './project-tags.ts';

export { normaliseTag } from '@inkadra/canvas-core';

export function TagList({ tags }: { tags: readonly string[] | undefined }) {
  const { tagLabel } = useClassifications();
  if (!tags || tags.length === 0) return null;
  return (
    <span className="tag-list">
      {tags.map((tag) => (
        <span key={tag} className="tag-chip">
          {tagLabel(tag)}
        </span>
      ))}
    </span>
  );
}

export function TagEditor({
  tags,
  onChange,
  readOnly,
  projectId,
}: {
  tags: readonly string[];
  onChange: (tags: string[] | undefined) => void;
  readOnly: boolean;
  projectId: string;
}) {
  const { catalogs, tagLabel, tagOption } = useClassifications();
  const { t } = useTranslation();
  const id = useId();
  const [draft, setDraft] = useState('');
  const [unknown, setUnknown] = useState<string | null>(null);
  const used = useProjectTags(projectId);
  const full = tags.length >= MAX_TAGS;
  const admin = useIsAdmin();
  const [failed, setFailed] = useState(false);
  /** Enter creates a tag for an administrator; leaving the field never does, it may be a typo. */
  const add = (text: string, create = false) => {
    const option =
      tagOption(text) ?? catalogs.tags.find((o) => o.label.toLowerCase() === normaliseTag(text));
    const tag = option?.id;
    if (!option && admin && create && text.trim()) {
      setUnknown(null);
      setFailed(false);
      addClassification('tags', text).then(
        (created) => {
          setDraft('');
          if (!full) onChange([...tags, created.id]);
        },
        () => setFailed(true),
      );
      return;
    }
    if (!option || option.archived) {
      setUnknown(text.trim());
      return;
    }
    setDraft('');
    setUnknown(null);
    if (!tag || tags.some((value) => (tagOption(value)?.id ?? value) === tag) || full) return;
    onChange([...tags, tag]);
  };
  const remove = (tag: string) => {
    const next = tags.filter((x) => x !== tag);
    onChange(next.length > 0 ? next : undefined);
  };
  const q = normaliseTag(draft);
  const suggestions = catalogs.tags
    .filter(
      (o) =>
        !o.archived &&
        !tags.some((tag) => tagOption(tag)?.id === o.id) &&
        (!q || o.label.toLowerCase().includes(q)),
    )
    .slice(0, 8)
    .map((o) => ({
      tag: o.id,
      count: used.filter((u) => tagOption(u.tag)?.id === o.id).reduce((n, u) => n + u.count, 0),
    }));
  return (
    <div className="tag-editor">
      <span className="tag-list">
        {tags.map((tag) => (
          <span key={tag} className="tag-chip">
            {tagLabel(tag)}
            {!readOnly && (
              <button
                type="button"
                className="tag-chip__remove"
                aria-label={t('tags.remove', { tag: tagLabel(tag) })}
                onClick={() => remove(tag)}
              >
                <Icon name="close" size={10} />
              </button>
            )}
          </span>
        ))}
      </span>
      {!readOnly && (
        <>
          <p className="ink-muted">{t('catalogs.tagHelp')}</p>
          <Input
            id={id}
            value={draft}
            disabled={full}
            placeholder={full ? t('tags.max', { count: MAX_TAGS }) : t('tags.placeholder')}
            aria-label={t('tags.add')}
            aria-invalid={unknown !== null || undefined}
            onChange={(e) => {
              setDraft(e.target.value);
              setUnknown(null);
              setFailed(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                add(draft, true);
              } else if (e.key === 'Backspace' && !draft && tags.length > 0) {
                remove(tags.at(-1) as string);
              }
            }}
            onBlur={() => draft && add(draft)}
          />
          {unknown && (
            <p role="alert" className="ink-muted">
              {t(admin ? 'tags.pressEnterToCreate' : 'tags.notInCatalog', { tag: unknown })}
            </p>
          )}
          {failed && (
            <p role="alert" className="ink-muted">
              {t('tags.createFailed')}
            </p>
          )}
          {suggestions.length > 0 && (
            <div className="tag-suggest">
              <span className="tag-suggest__title">{t('tags.suggested')}</span>
              {suggestions.map((s) => (
                <button
                  key={tagLabel(s.tag)}
                  type="button"
                  className="tag-chip tag-chip--button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => add(s.tag)}
                >
                  {tagLabel(s.tag)}
                  <span className="tag-chip__count">{s.count}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Tags of the selected cards: those on every card are shown; edits apply to all of them. */
export function TagPopover({
  x,
  y,
  elements,
  projectId,
  onChange,
  onClose,
  anchor,
}: {
  x: number;
  y: number;
  anchor: () => HTMLElement | null;
  elements: ReadonlyArray<{ id: string; tags?: string[] | undefined }>;
  projectId: string;
  onChange: (changes: Array<{ id: string; tags: string[] | undefined }>) => void;
  onClose: () => void;
}) {
  const popup = useRef<HTMLDivElement>(null);
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const coords = useRef({ x, y });
  coords.current = { x, y };
  const [opener] = useState(() => document.activeElement);
  const boxRef = useRef({
    getBoundingClientRect: (): DOMRect => {
      const card = anchorRef.current();
      if (card) return card.getBoundingClientRect();
      const host = popup.current?.parentElement?.getBoundingClientRect();
      return new DOMRect(
        (host?.left ?? 0) + coords.current.x,
        (host?.top ?? 0) + coords.current.y,
        0,
        0,
      );
    },
    contains: (target: Node | null) => anchorRef.current()?.contains(target) ?? false,
  });
  const place = useRef(() => {});
  place.current = () => {
    const node = popup.current;
    if (!node) return;
    const rect = boxRef.current.getBoundingClientRect();
    const width = node.offsetWidth;
    const height = node.offsetHeight;
    const gap = 8;
    const fits = (side: 'below' | 'above', margin: number) =>
      side === 'below'
        ? rect.bottom + gap + height <= window.innerHeight - margin
        : rect.top - gap - height >= margin;
    const side = (['below', 'above', 'below', 'above'] as const).find((s, i) =>
      fits(s, i < 2 ? 8 : 0),
    );
    const fitsBelow = side === 'below';
    const below = side !== 'above';
    node.dataset.side = below ? 'below' : 'above';
    node.style.setProperty(
      '--ink-layer-left',
      `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`,
    );
    node.style.setProperty(
      '--ink-layer-top',
      below ? `${fitsBelow ? Math.max(8, rect.bottom + gap) : 8}px` : 'auto',
    );
    node.style.setProperty(
      '--ink-layer-bottom',
      below ? 'auto' : `${Math.max(8, window.innerHeight - rect.top + gap)}px`,
    );
  };
  useLayoutEffect(() => {
    const node = popup.current;
    if (!node) return;
    const cleanup = anchorLayer(node, boxRef.current, () => onCloseRef.current(), 8);
    node
      .querySelector<HTMLElement>('input:not(:disabled), button:not(:disabled)')
      ?.focus({ preventScroll: true });
    return () => {
      cleanup();
      if (opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true });
    };
  }, [opener]);
  // The canvas renders this again on every pan, zoom, drag and resize of a card: follow it live.
  useLayoutEffect(() => place.current());
  // And when content or anchor size changes without a canvas render (e.g. tag suggestions).
  useEffect(() => {
    const node = popup.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const resize = new ResizeObserver(() => place.current());
    for (const el of [node, node.parentElement, anchorRef.current()]) if (el) resize.observe(el);
    return () => resize.disconnect();
  }, []);
  const { t } = useTranslation();
  const { tagOption } = useClassifications();
  const canonical = (values: readonly string[]) => [
    ...new Set(values.map((value) => tagOption(value)?.id ?? value)),
  ];
  const common = canonical(elements[0]?.tags ?? []).filter((tag) =>
    elements.every((e) => canonical(e.tags ?? []).includes(tag)),
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      ref={popup}
      popover="manual"
      className="tag-popover"
      data-chrome
      data-scroll
      role="dialog"
      aria-label={t('tags.title')}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <TagEditor
        tags={common}
        readOnly={false}
        projectId={projectId}
        onChange={(next) => {
          const after = new Set(canonical(next ?? []));
          const added = [...after].filter((tag) => !common.includes(tag));
          const removed = common.filter((tag) => !after.has(tag));
          onChange(
            elements.map((e) => {
              const tags = [
                ...new Set([
                  ...canonical(e.tags ?? []).filter((x) => !removed.includes(x)),
                  ...added,
                ]),
              ].slice(0, MAX_TAGS);
              return { id: e.id, tags: tags.length > 0 ? tags : undefined };
            }),
          );
        }}
      />
      <div className="tag-popover__actions">
        <Button variant="primary" onClick={onClose}>
          {t('tags.done')}
        </Button>
      </div>
    </div>
  );
}
