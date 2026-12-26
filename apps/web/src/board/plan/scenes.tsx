// SPDX-License-Identifier: AGPL-3.0-only
import {
  createElement,
  type PlanElement,
  type SceneElement,
  updateElement,
} from '@inkadra/canvas-core';
import type { Element } from '@inkadra/doc-schema';
import { Button, Checkbox, Icon } from '@inkadra/ui';
import { type CSSProperties, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useModules } from '../../lib/modules.ts';
import { ContextMenu } from '../chrome.tsx';
import { sceneLabel } from '../film/NeededItems.tsx';
import { type BoardStore, LOCAL } from '../store.ts';

// The focal length in a frame's Ottica field now lives with the plan's links in canvas-core.
export { lensMillimetres } from '@inkadra/canvas-core';

/** Plans of a board that serve a scene, oldest first. */
export function plansOfScene(elements: Iterable<Element>, sceneId: string): PlanElement[] {
  return [...elements]
    .filter((e): e is PlanElement => e.type === 'plan' && !!e.sceneIds?.includes(sceneId))
    .sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * A new set plan for a scene, the same card a plan made on the canvas and linked to the scene
 * is, placed under the scene: a storyboard has no canvas to draw it on (decision 0121).
 */
export function addScenePlan(store: BoardStore, scene: SceneElement, userId: string): string {
  store.undo.stopCapturing();
  const plan = createElement(
    store.doc,
    'plan',
    { x: scene.x, y: scene.y + (scene.h ?? 0) + 40 },
    { sceneIds: [scene.id] },
    { userId, origin: LOCAL },
  );
  store.undo.stopCapturing();
  return plan.id;
}

/** The scenes a plan serves live in canvas-core (decision 0116). */
export { scenesOfPlan } from '@inkadra/canvas-core';

/**
 * Links between plans and scenes travel in the address: `?plan=<id>` opens a plan in its editor
 * over the view that is open (the canvas, or on a storyboard the plan alone), and a scene opens
 * as any card does, `?el=<id>` in the board's first view: a storyboard brings it into view, a
 * board's canvas selects it (decision 0121).
 */
export function usePlanNav() {
  const [, setParams] = useSearchParams();
  return {
    openPlan: useCallback(
      (id: string) =>
        setParams((p) => {
          const next = new URLSearchParams(p);
          next.set('plan', id);
          return next;
        }),
      [setParams],
    ),
    openScene: useCallback(
      (id: string) =>
        setParams((p) => {
          const next = new URLSearchParams(p);
          next.delete('view');
          next.set('el', id);
          return next;
        }),
      [setParams],
    ),
  };
}

/** Takes `key` out of the address once handled, as a search result's `el` is. */
export function useTakeParam(key: string): [string | null, () => void] {
  const [params, setParams] = useSearchParams();
  const value = params.get(key);
  const take = useCallback(
    () =>
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          next.delete(key);
          return next;
        },
        { replace: true },
      ),
    [key, setParams],
  );
  return [value, take];
}

/** "Scene 5 · Scene 7": the scenes of a plan, each a link to the scene in the storyboard. */
export function SceneBadges({
  scenes,
  onOpen,
}: {
  scenes: readonly SceneElement[];
  onOpen?: ((id: string) => void) | undefined;
}) {
  const { t } = useTranslation();
  if (scenes.length === 0) return null;
  return (
    <span className="plan__badges">
      {scenes.map((s) =>
        onOpen ? (
          <button
            key={s.id}
            type="button"
            className="plan__badge"
            data-no-drag=""
            title={sceneLabel(s, t)}
            onClick={(e) => {
              e.stopPropagation();
              onOpen(s.id);
            }}
          >
            {t('board.plan.links.scene', { number: s.number || '—' })}
          </button>
        ) : (
          <span key={s.id} className="plan__badge">
            {t('board.plan.links.scene', { number: s.number || '—' })}
          </span>
        ),
      )}
    </span>
  );
}

/**
 * "Collega a una scena": the scenes of the board with a box each, a search on top. A plan may
 * serve several scenes of the same set (decision 0062).
 */
export function ScenePicker({
  store,
  plan,
  scenes,
  style,
  onClose,
}: {
  store: BoardStore;
  plan: PlanElement;
  scenes: readonly SceneElement[];
  style?: CSSProperties;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const linked = new Set(plan.sceneIds ?? []);
  const q = query.trim().toLocaleLowerCase();
  const shown = q ? scenes.filter((s) => sceneLabel(s, t).toLocaleLowerCase().includes(q)) : scenes;
  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) onClose();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', esc, true);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', esc, true);
    };
  }, [onClose]);
  const toggle = (id: string) => {
    const next = linked.has(id)
      ? (plan.sceneIds ?? []).filter((s) => s !== id)
      : [...(plan.sceneIds ?? []), id];
    store.undo.stopCapturing();
    updateElement(store.doc, plan.id, { sceneIds: next.length ? next : undefined }, LOCAL);
    store.undo.stopCapturing();
  };
  return (
    <div
      ref={box}
      className="plan-scenes ink-motion-pop"
      role="dialog"
      aria-label={t('board.plan.linkScene')}
      style={style}
      data-chrome=""
    >
      <div className="plan-scenes__title">{t('board.plan.linkScene')}</div>
      <label className="plan-lib__search">
        <Icon name="search" size={13} />
        <input
          type="search"
          aria-label={t('board.plan.searchScene')}
          placeholder={t('board.plan.searchScene')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <ul className="plan-scenes__list">
        {shown.map((s) => (
          <li key={s.id}>
            <label className="plan-scenes__item">
              <Checkbox checked={linked.has(s.id)} onChange={() => toggle(s.id)} />
              <span>{sceneLabel(s, t)}</span>
            </label>
          </li>
        ))}
        {shown.length === 0 && <li className="plan-lib__hint">{t('board.plan.noScenes')}</li>}
      </ul>
    </div>
  );
}

/**
 * "Pianta del set" on a scene: opens its plan, or a menu when the scene has several. When it has
 * none, "New set plan" for an editor (`onNew` makes it and gives its id), otherwise nothing.
 */
export function ScenePlanButton({
  plans,
  compact,
  onNew,
}: {
  plans: readonly PlanElement[];
  /** The short chip of the schedule. */
  compact?: boolean;
  onNew?: (() => string) | undefined;
}) {
  const { t } = useTranslation();
  const { openPlan } = usePlanNav();
  // Set plan off (decision 0121): the scene's plans still open; no new one is offered.
  const create = useModules().offers('menus', 'newScenePlan') ? onNew : undefined;
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  if (plans.length === 0)
    return create ? (
      <Button
        icon="map"
        aria-label={t('board.plan.newForScene')}
        data-ink-tooltip={t('board.plan.newForScene')}
        onClick={() => openPlan(create())}
      >
        <span className="film-compact-btn__label">{t('board.plan.newForScene')}</span>
      </Button>
    ) : null;
  const name = (p: PlanElement) =>
    p.title ? `${t('board.plan.name')} · ${p.title}` : t('board.plan.name');
  return (
    <>
      <Button
        {...(compact
          ? {}
          : {
              icon: 'map' as const,
              'aria-label': t('board.plan.name'),
              'data-ink-tooltip': t('board.plan.name'),
            })}
        className={compact ? 'plan-chip' : undefined}
        onClick={(e) => {
          const [only] = plans;
          if (plans.length === 1 && only) openPlan(only.id);
          else {
            const r = e.currentTarget.getBoundingClientRect();
            setMenu({ x: r.left, y: r.bottom + 4 });
          }
        }}
      >
        {compact && <Icon name="map" size={12} />}
        {compact ? (
          t('board.plan.short')
        ) : (
          <span className="film-compact-btn__label">{t('board.plan.name')}</span>
        )}
      </Button>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={plans.map((p) => ({ label: name(p), action: () => openPlan(p.id) }))}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
}
