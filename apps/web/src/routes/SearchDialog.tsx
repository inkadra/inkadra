import type { Board, Project, SearchHit, SearchResult, TagCount } from '@inkadra/shared';
import { Icon, type IconName, KeyCap, useBackdropClick } from '@inkadra/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { boardPath } from '../board/boards.ts';
import { loadTagsForProjects, normaliseTag } from '../board/project-tags.ts';
import { type PaletteAction, rankActions, useContextActions } from '../commands/actions.ts';
import { api } from '../lib/api.ts';
import { useClassifications } from '../lib/classifications.ts';
import { useIsPhone } from '../lib/phone.ts';
import { loadProjects } from './projects.ts';
import './search.css';

const DEBOUNCE_MS = 180;
/** The longest `q` the server accepts (`SearchQuery`); longer ones are refused. */
const MAX_QUERY = 200;

/** "#luce notte" searches the tag "luce" for "notte"; "notte" searches text only. */
export function parseQuery(
  input: string,
  pickedTag: string | null = null,
): { q?: string; tag?: string } {
  const text = input.trim();
  if (pickedTag && (text === `#${pickedTag}` || text.startsWith(`#${pickedTag} `))) {
    const rest = text
      .slice(pickedTag.length + 1)
      .trim()
      .slice(0, MAX_QUERY);
    return { tag: pickedTag, ...(rest.length >= 2 ? { q: rest } : {}) };
  }
  const tag = /(^|\s)#(\S+)/.exec(text)?.[2];
  const q = text
    .replace(/(^|\s)#\S+/, ' ')
    .trim()
    .slice(0, MAX_QUERY);
  return { ...(q.length >= 2 ? { q } : {}), ...(tag ? { tag } : {}) };
}

const ICONS: Record<string, IconName> = {
  note: 'note',
  image: 'image',
  link: 'link',
  file: 'file',
  todo: 'todo',
  color: 'color',
  column: 'column',
  board: 'board',
  scene: 'scene',
  frame: 'frame',
  arrow: 'arrow',
  character: 'user',
  location: 'pin',
  // Not cards: a person of the crew and the location of a shooting day.
  crew: 'people',
  shootingDay: 'calendar',
};

/** Results that are no card open a view: the crew the Troupe, a shooting day the Schedule. */
const HIT_VIEWS: Record<string, string | undefined> = { crew: 'troupe', shootingDay: 'schedule' };

function iconOf(hit: SearchHit): IconName {
  if (hit.kind === 'project') return 'home';
  if (hit.kind === 'board') return hit.boardKind === 'storyboard' ? 'storyboard' : 'board';
  return ICONS[hit.elementType ?? ''] ?? 'note';
}

/** Search across every project the person can open; ⌘K or the search buttons open it. */
export function SearchDialog({
  projects,
  shared,
  onClose,
  actions = [],
}: {
  actions?: PaletteAction[];
  projects: Project[] | null;
  shared: Board[] | null;
  onClose: () => void;
}) {
  const { tagLabel } = useClassifications();
  const { t } = useTranslation();
  // The long placeholder does not fit a phone, and a focused field shows no ellipsis.
  const phone = useIsPhone();
  const navigate = useNavigate();
  const [allProjects, setAllProjects] = useState<Project[] | null>(projects);
  const [availableTags, setAvailableTags] = useState<TagCount[]>([]);
  const [pickedTag, setPickedTag] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  // -1 means nothing is selected: Enter then does nothing until a row is picked.
  const [active, setActive] = useState(-1);
  const seq = useRef(0);
  const shownHits = useRef(0);
  const contextual = useContextActions();
  // Tags filter the server search only; actions match the remaining words.
  const actionQuery = input.replace(/(^|\s)#\S*/g, ' ');
  const shownActions = rankActions([...actions, ...contextual], actionQuery);
  const query = useMemo(() => parseQuery(input, pickedTag), [input, pickedTag]);
  // With the query they answer: the results of the text before stay in sight until the new ones
  // arrive, but the keys skip them and a click does nothing, so none is ever opened.
  const [found, setFound] = useState<{ for: typeof query; hits: SearchHit[] } | null>(null);
  const hits = found?.hits;
  const hitCount = hits?.length ?? 0;
  const firstRow = found && found.for !== query ? hitCount : 0;
  shownHits.current = hitCount;
  const resultCount = hitCount + shownActions.length;
  function runAction(action: PaletteAction | undefined) {
    if (!action) return;
    onClose();
    action.run();
  }
  useEffect(() => {
    document.getElementById(`search-option-${active}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const backdrop = useBackdropClick(() => onClose());
  // Read during the first render, before showModal/focus moves focus into the field.
  const [opener] = useState(() => document.activeElement);
  useEffect(() => {
    const el = dialogRef.current;
    if (el && !el.open) el.showModal();
    inputRef.current?.focus();
    return () => {
      if (el?.open) el.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [opener]);

  useEffect(() => {
    if (projects) {
      setAllProjects(projects);
      return;
    }
    loadProjects()
      .then(setAllProjects)
      .catch(() => {});
  }, [projects]);

  const isTagInput = input.trimStart().startsWith('#');
  // Tags are fetched once the person types '#': most searches never need them.
  useEffect(() => {
    if (!isTagInput) return;
    const ids = [
      ...new Set([
        ...(allProjects ?? []).map((p) => p.id),
        ...(shared ?? []).map((b) => b.projectId),
      ]),
    ];
    if (ids.length === 0) return;
    let alive = true;
    loadTagsForProjects(ids)
      .then((tags) => {
        if (alive) setAvailableTags(tags);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [isTagInput, allProjects, shared]);

  const rawAfterHash = input.trimStart().slice(1);
  const hasSpace = rawAfterHash.includes(' ');
  const tagQuery = normaliseTag(hasSpace ? (rawAfterHash.split(/\s+/)[0] ?? '') : rawAfterHash);
  const showingSuggestions =
    isTagInput && !hasSpace && (pickedTag === null || pickedTag.toLowerCase() !== tagQuery);
  const suggestions = showingSuggestions
    ? availableTags.filter((s) => tagLabel(s.tag).toLowerCase().includes(tagQuery)).slice(0, 20)
    : [];

  useEffect(() => {
    const count = showingSuggestions ? suggestions.length : resultCount;
    setActive((current) => Math.min(current, count - 1));
  }, [resultCount, showingSuggestions, suggestions.length]);

  function pickTag(tag: string) {
    const normalised = normaliseTag(tagLabel(tag));
    setPickedTag(normalised);
    setInput(`#${normalised}`);
    setActive(-1);
  }

  useEffect(() => {
    const n = ++seq.current;
    if (!query.q && !query.tag) {
      setFound(null);
      setState('idle');
      return;
    }
    setState('loading');
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ ...query, limit: '30' });
      api
        .get<SearchResult>(`/search?${params}`)
        .then((r) => {
          if (n !== seq.current) return;
          setFound({ for: query, hits: r.items });
          setActive(r.items.length > 0 ? 0 : -1);
          setState('idle');
        })
        .catch(() => {
          if (n !== seq.current) return;
          // An action already picked stays picked: it moves up by the results taken away.
          const gone = shownHits.current;
          setActive((a) => Math.max(-1, a - gone));
          setFound(null);
          setState('error');
        });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  function open(hit: SearchHit | undefined) {
    if (!hit) return;
    onClose();
    const root = allProjects?.find((p) => p.id === hit.projectId)?.rootBoardId;
    if (hit.kind === 'project' || !hit.boardId) {
      navigate(`/p/${hit.projectId}`);
      return;
    }
    const path = boardPath(hit.projectId, hit.boardId, root);
    if (hit.kind === 'board') {
      navigate(path);
      return;
    }
    // The crew and the shooting days have views of their own.
    const view = HIT_VIEWS[hit.elementType ?? ''];
    if (view) {
      navigate(`${path}?view=${view}`);
      return;
    }
    // Cards open selected in the board's first view: the canvas, or the storyboard at its frame
    // or scene, which sends any other card to the cards outside it (decision 0121).
    navigate(`${path}?${new URLSearchParams({ el: hit.elementId ?? '' })}`);
  }

  let note = '';
  if (showingSuggestions) note = suggestions.length === 0 ? t('search.noTags') : '';
  else if (state !== 'idle') note = t(`search.${state}`);
  else if (!hits) note = t('search.hint');
  else if (resultCount === 0) note = t('search.none', { q: input.trim() });

  return (
    <dialog
      ref={dialogRef}
      className="search ink-motion-dialog"
      aria-label={t('search.title')}
      {...backdrop}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="search__field">
        <Icon name="search" size={16} />
        <input
          ref={inputRef}
          className="search__input"
          autoFocus
          value={input}
          placeholder={t(phone ? 'search.title' : 'search.placeholder')}
          aria-label={t('search.title')}
          role="combobox"
          aria-expanded={true}
          aria-autocomplete="list"
          aria-activedescendant={
            active >= (showingSuggestions ? 0 : firstRow) &&
            (showingSuggestions ? suggestions.length : resultCount) > active
              ? `search-option-${active}`
              : undefined
          }
          aria-controls="search-results"
          onChange={(e) => {
            const next = e.target.value;
            setInput(next);
            setActive(next.trimStart().startsWith('#') ? 0 : -1);
            if (
              pickedTag &&
              next.trim() !== `#${pickedTag}` &&
              !next.trimStart().startsWith(`#${pickedTag} `)
            ) {
              setPickedTag(null);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              onClose();
              e.preventDefault();
              return;
            }
            if (showingSuggestions) {
              const count = suggestions.length;
              if (e.key === 'ArrowDown') {
                setActive((a) => Math.max(0, Math.min(count - 1, a + 1)));
                e.preventDefault();
              } else if (e.key === 'ArrowUp') {
                setActive((a) => Math.max(0, a - 1));
                e.preventDefault();
              } else if (e.key === 'Enter') {
                if (suggestions[active]) {
                  pickTag(suggestions[active].tag);
                } else if (tagQuery) {
                  pickTag(tagQuery);
                }
                e.preventDefault();
              }
              return;
            }
            const count = resultCount;
            if (count === firstRow && e.key !== 'Enter') return;
            if (e.key === 'ArrowDown')
              setActive((a) => Math.max(firstRow, Math.min(count - 1, a + 1)));
            else if (e.key === 'ArrowUp') setActive((a) => Math.max(firstRow, a - 1));
            else if (e.key === 'Enter') {
              if (active < firstRow) return;
              if (active < hitCount) open(hits?.[active]);
              else runAction(shownActions[active - hitCount]);
            } else return;
            e.preventDefault();
          }}
        />
      </div>
      <div className="search__list">
        <div id="search-results" role="listbox" aria-label={t('search.title')}>
          {showingSuggestions ? (
            suggestions.map((s, i) => (
              <button
                id={`search-option-${i}`}
                tabIndex={-1}
                onPointerDown={(e) => e.preventDefault()}
                key={s.tag}
                type="button"
                role="option"
                aria-selected={i === active}
                className="search__item"
                onMouseEnter={() => setActive(i)}
                onClick={() => pickTag(s.tag)}
              >
                <Icon name="tag" size={16} />
                <span className="search__text">
                  <span className="search__title">#{tagLabel(s.tag)}</span>
                  <span className="search__where">
                    {t('search.tagCardCount', { count: s.count })}
                  </span>
                </span>
              </button>
            ))
          ) : (
            <>
              {hits?.map((hit, i) => (
                <button
                  id={`search-option-${i}`}
                  tabIndex={-1}
                  onPointerDown={(e) => e.preventDefault()}
                  key={`${hit.kind}-${hit.boardId}-${hit.elementId ?? hit.projectId}`}
                  type="button"
                  role="option"
                  aria-selected={i === active && i >= firstRow}
                  aria-disabled={i < firstRow || undefined}
                  className="search__item"
                  onMouseEnter={() => i >= firstRow && setActive(i)}
                  onClick={() => i >= firstRow && open(hit)}
                >
                  <Icon
                    name={iconOf(hit)}
                    contentKind={hit.kind === 'board' ? (hit.boardKind ?? 'board') : undefined}
                    size={16}
                  />
                  <span className="search__text">
                    <span className="search__title">{hit.title}</span>
                    {hit.snippet && hit.snippet !== hit.title && (
                      <span className="search__snippet">{hit.snippet}</span>
                    )}
                    <span className="search__where">
                      {hit.kind === 'project'
                        ? t('search.kinds.project')
                        : [hit.boardTitle, t('search.inProject', { project: hit.projectName })]
                            .filter(Boolean)
                            .join(' · ')}
                      {hit.tags.length > 0 && ` · #${hit.tags.map(tagLabel).join(' #')}`}
                    </span>
                  </span>
                </button>
              ))}
              {shownActions.length > 0 && (
                // biome-ignore lint/a11y/useSemanticElements: a listbox may only own options and ARIA groups.
                <div role="group" aria-label={t('search.actions')}>
                  <p aria-hidden="true" className="ink-muted search__note">
                    {t('search.actions')}
                  </p>
                  {shownActions.map((action, i) => (
                    <button
                      key={action.id}
                      id={`search-option-${hitCount + i}`}
                      type="button"
                      role="option"
                      tabIndex={-1}
                      onPointerDown={(e) => e.preventDefault()}
                      aria-selected={hitCount + i === active}
                      className="search__item"
                      onMouseEnter={() => setActive(hitCount + i)}
                      onClick={() => runAction(action)}
                    >
                      <Icon name="arrow" size={16} />
                      <span className="search__text">{action.label}</span>
                      {action.hint && <KeyCap>{action.hint}</KeyCap>}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
        {/* Below the rows: a note that comes and goes while the search runs never moves the
              actions already listed under the pointer. */}
        <div role="status">{note && <p className="ink-muted search__note">{note}</p>}</div>
      </div>
    </dialog>
  );
}
