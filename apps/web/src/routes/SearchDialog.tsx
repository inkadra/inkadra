import type { Board, Project, SearchHit, SearchResult, TagCount } from '@inkadra/shared';
import { Icon, type IconName, KeyCap, useBackdropClick } from '@inkadra/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { boardPath } from '../board/boards.ts';
import { loadTagsForProjects, normaliseTag } from '../board/project-tags.ts';
import { kindIcon } from '../board/views.ts';
import { groupActions, type PaletteAction, useContextActions } from '../commands/actions.ts';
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
  if (hit.kind === 'board') return kindIcon(hit.boardKind ?? 'board');
  return ICONS[hit.elementType ?? ''] ?? 'note';
}

type Mode = 'all' | 'commands' | 'tags';
/** What the first character asks for: `>` or `/` the commands alone, `#` a tag. */
function modeOf(input: string): Mode {
  const first = input.trimStart()[0];
  return first === '>' || first === '/' ? 'commands' : first === '#' ? 'tags' : 'all';
}
const MODES = [
  { mode: 'all', prefix: '', label: 'search.all' },
  { mode: 'commands', prefix: '>', label: 'board.palette.title' },
  { mode: 'tags', prefix: '#', label: 'tags.title' },
] as const;

/**
 * Search across every project the person can open, and the commands of the page: ⌘K or the search
 * buttons open it, `/` opens it on the commands. A guest of a shared link has the commands alone,
 * and nothing is asked to the server.
 */
export function SearchDialog({
  projects = null,
  shared = null,
  onClose,
  actions = [],
  initial = '',
  commandsOnly = false,
}: {
  actions?: PaletteAction[];
  projects?: Project[] | null;
  shared?: Board[] | null;
  onClose: () => void;
  /** The text it opens with. */
  initial?: string;
  commandsOnly?: boolean;
}) {
  const { tagLabel } = useClassifications();
  const { t } = useTranslation();
  // The long placeholder does not fit a phone, and a focused field shows no ellipsis.
  const phone = useIsPhone();
  const navigate = useNavigate();
  const [allProjects, setAllProjects] = useState<Project[] | null>(projects);
  const [availableTags, setAvailableTags] = useState<TagCount[]>([]);
  const [pickedTag, setPickedTag] = useState<string | null>(null);
  const [input, setInput] = useState(initial);
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  // -1 means no row was picked.
  const [picked, setActive] = useState(-1);
  const shownHits = useRef(0);
  const contextual = useContextActions();
  const mode = commandsOnly ? 'commands' : modeOf(input);
  const isTagInput = mode === 'tags';
  const rawAfterHash = input.trimStart().slice(1);
  const hasSpace = rawAfterHash.includes(' ');
  const tagQuery = normaliseTag(hasSpace ? (rawAfterHash.split(/\s+/)[0] ?? '') : rawAfterHash);
  const showingSuggestions =
    isTagInput && !hasSpace && (pickedTag === null || pickedTag.toLowerCase() !== tagQuery);
  // Neither the commands nor a tag still being chosen ask the server anything.
  const searches = mode !== 'commands' && !showingSuggestions;
  const query = useMemo(
    () => (searches ? parseQuery(input, pickedTag) : {}),
    [searches, input, pickedTag],
  );
  // With the query they answer: the results of the text before stay in sight until the new ones
  // arrive, but the keys skip them and a click does nothing, so none is ever opened.
  const [found, setFound] = useState<{ for: typeof query; hits: SearchHit[] } | null>(null);
  const hits = searches ? found?.hits : undefined;
  const hitCount = hits?.length ?? 0;
  const firstRow = found && found.for !== query ? hitCount : 0;
  shownHits.current = hitCount;
  // Tags filter the server search only; actions match the remaining words.
  const actionQuery =
    mode === 'commands'
      ? input.trimStart().replace(/^[>/]/, '')
      : isTagInput
        ? query.q
        : input.replace(/(^|\s)#\S*/g, ' ');
  const groups =
    actionQuery === undefined ? [] : groupActions([...actions, ...contextual], actionQuery);
  const shownActions = groups.flatMap((group) => group.actions);
  function runAction(action: PaletteAction | undefined) {
    if (!action) return;
    onClose();
    action.run();
  }
  const suggestions = showingSuggestions
    ? availableTags.filter((s) => tagLabel(s.tag).toLowerCase().includes(tagQuery)).slice(0, 20)
    : [];
  const count = showingSuggestions ? suggestions.length : hitCount + shownActions.length;
  // Commands and suggested tags start on their first row. Anywhere else nothing is selected until
  // a row is picked or the results arrive, and Enter does nothing.
  const active = Math.min(searches ? picked : Math.max(0, picked), count - 1);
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
    const field = inputRef.current;
    field?.focus();
    // After the prefix it may open with.
    field?.setSelectionRange(field.value.length, field.value.length);
    return () => {
      if (el?.open) el.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [opener]);

  useEffect(() => {
    if (commandsOnly) return;
    if (projects) {
      setAllProjects(projects);
      return;
    }
    loadProjects()
      .then(setAllProjects)
      .catch(() => {});
  }, [projects, commandsOnly]);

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

  function change(next: string) {
    setInput(next);
    setActive(-1);
    if (
      pickedTag &&
      next.trim() !== `#${pickedTag}` &&
      !next.trimStart().startsWith(`#${pickedTag} `)
    ) {
      setPickedTag(null);
    }
  }

  /** The buttons write the prefix, or take it away, so a phone needs no `>` or `#` key. */
  function pickMode(prefix: string) {
    const words = input.trimStart().replace(/^[>/#]\s*/, '');
    // The words would be read as a tag: a new one starts empty.
    change(prefix === '#' ? prefix : prefix + words);
    inputRef.current?.focus();
  }

  function pickTag(tag: string) {
    const normalised = normaliseTag(tagLabel(tag));
    setPickedTag(normalised);
    setInput(`#${normalised}`);
    setActive(-1);
  }

  useEffect(() => {
    if (!query.q && !query.tag) {
      setFound(null);
      setState('idle');
      return;
    }
    setState('loading');
    // Aborted by the next text or on close: an answer that still arrives is ignored.
    const request = new AbortController();
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ ...query, limit: '30' });
      api
        .get<SearchResult>(`/search?${params}`, request.signal)
        .then((r) => {
          if (request.signal.aborted) return;
          setFound({ for: query, hits: r.items });
          setActive(r.items.length > 0 ? 0 : -1);
          setState('idle');
        })
        .catch(() => {
          if (request.signal.aborted) return;
          // An action already picked stays picked: it moves up by the results taken away.
          const gone = shownHits.current;
          setActive((a) => Math.max(-1, a - gone));
          setFound(null);
          setState('error');
        });
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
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
  if (mode === 'commands') note = count === 0 ? t('board.palette.none') : '';
  else if (showingSuggestions) note = count === 0 ? t('search.noTags') : '';
  else if (state !== 'idle') note = t(`search.${state}`);
  else if (hits && count === 0) note = t('search.none', { q: input.trim() });
  const title = t(commandsOnly ? 'board.palette.title' : 'search.title');
  const placeholder = commandsOnly
    ? 'board.palette.placeholder'
    : phone
      ? 'search.title'
      : 'search.placeholder';

  return (
    <dialog
      ref={dialogRef}
      className="search ink-motion-dialog"
      aria-label={title}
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
          placeholder={t(placeholder)}
          aria-label={title}
          role="combobox"
          aria-expanded={true}
          aria-autocomplete="list"
          aria-activedescendant={
            active >= firstRow && active >= 0 ? `search-option-${active}` : undefined
          }
          aria-controls="search-results"
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              onClose();
            } else if (e.key === 'Enter') {
              if (showingSuggestions) {
                const tag = suggestions[active]?.tag ?? tagQuery;
                if (tag) pickTag(tag);
              } else if (active < firstRow) return;
              else if (active < hitCount) open(hits?.[active]);
              else runAction(shownActions[active - hitCount]);
            } else if (count === firstRow) return;
            else if (e.key === 'ArrowDown')
              setActive(Math.max(firstRow, Math.min(count - 1, active + 1)));
            else if (e.key === 'ArrowUp') setActive(Math.max(firstRow, active - 1));
            else return;
            e.preventDefault();
          }}
        />
      </div>
      {!commandsOnly && (
        // biome-ignore lint/a11y/useSemanticElements: three buttons, not a form's fields.
        <div className="search__modes" role="group" aria-label={t('search.modes')}>
          {MODES.map((m) => (
            <button
              key={m.mode}
              type="button"
              aria-pressed={m.mode === mode}
              // The field keeps the focus, and a phone its keyboard.
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => pickMode(m.prefix)}
            >
              {t(m.label)}
              {m.prefix && (
                <span aria-hidden="true">
                  <KeyCap>{m.prefix}</KeyCap>
                </span>
              )}
            </button>
          ))}
        </div>
      )}
      <div className="search__list">
        {searches && !query.q && !query.tag && (
          <p className="ink-muted search__note">{t('search.hint')}</p>
        )}
        <div id="search-results" role="listbox" aria-label={title}>
          {suggestions.length > 0 && (
            // biome-ignore lint/a11y/useSemanticElements: a listbox may only own options and ARIA groups.
            <div role="group" aria-label={t('search.tagSuggestions')}>
              <p aria-hidden="true" className="search__head">
                {t('search.tagSuggestions')}
              </p>
              {suggestions.map((s, i) => (
                <button
                  id={`search-option-${i}`}
                  tabIndex={-1}
                  onPointerDown={(e) => e.preventDefault()}
                  key={s.tag}
                  type="button"
                  role="option"
                  aria-selected={i === active}
                  className="search__item"
                  onMouseMove={() => setActive(i)}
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
              ))}
            </div>
          )}
          {hits && hitCount > 0 && (
            // biome-ignore lint/a11y/useSemanticElements: a listbox may only own options and ARIA groups.
            <div role="group" aria-label={t('search.results')}>
              <p aria-hidden="true" className="search__head">
                {t('search.results')}
              </p>
              {hits.map((hit, i) => (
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
                  onMouseMove={() => i >= firstRow && setActive(i)}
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
            </div>
          )}
          {groups.map(({ group, actions: listed }) => (
            // biome-ignore lint/a11y/useSemanticElements: a listbox may only own options and ARIA groups.
            <div key={group} role="group" aria-label={t(`search.groups.${group}`)}>
              <p aria-hidden="true" className="search__head">
                {t(`search.groups.${group}`)}
              </p>
              {listed.map((action) => {
                const i = hitCount + shownActions.indexOf(action);
                return (
                  <button
                    key={action.id}
                    id={`search-option-${i}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    onPointerDown={(e) => e.preventDefault()}
                    aria-selected={i === active}
                    className="search__item search__item--command"
                    onMouseMove={() => setActive(i)}
                    onClick={() => runAction(action)}
                  >
                    <Icon name={action.icon ?? 'arrow'} size={16} />
                    <span className="search__text">{action.label}</span>
                    {action.hint && <KeyCap>{action.hint}</KeyCap>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        {/* Below the rows: a note that comes and goes while the search runs never moves the
              actions already listed under the pointer. */}
        <div role="status">{note && <p className="ink-muted search__note">{note}</p>}</div>
      </div>
      <p className="search__keys" aria-hidden="true">
        <span>
          <KeyCap>↑↓</KeyCap> {t('settingsUi.find.move')}
        </span>
        <span>
          <KeyCap>{t('settingsUi.find.enter')}</KeyCap>{' '}
          {t(mode === 'commands' ? 'search.run' : 'settingsUi.find.open')}
        </span>
        <span>
          <KeyCap>Esc</KeyCap> {t('search.close')}
        </span>
      </p>
    </dialog>
  );
}
