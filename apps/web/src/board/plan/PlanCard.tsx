// SPDX-License-Identifier: AGPL-3.0-only
import { type PlanElement, planCardWords, planTitle } from '@inkadra/canvas-core';
import type { Element } from '@inkadra/doc-schema';
import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useInRouterContext } from 'react-router';
import { useBoard } from '../context.ts';
import type { BoardStore } from '../store.ts';
import { PlanDrawing } from './PlanDrawing.tsx';
import { SceneBadges, usePlanNav } from './scenes.tsx';
import './plan.css';
import './outputs.css';

function LinkedScenes({ scenes }: { scenes: Parameters<typeof SceneBadges>[0]['scenes'] }) {
  return <SceneBadges scenes={scenes} onOpen={usePlanNav().openScene} />;
}

/** The title and the words of a plan's card live in canvas-core (decision 0116). */
export { planCardWords, planTitle };

/**
 * Selects only the board elements a plan card depends on (its base plan, linked location,
 * linked scenes and variant family count) so unrelated board edits do not re-render the card.
 */
function usePlanCardRelated(store: BoardStore, element: PlanElement): ReadonlyMap<string, Element> {
  const cache = useRef<{
    element: PlanElement;
    byId: ReadonlyMap<string, Element>;
    base: Element | undefined;
    location: Element | undefined;
    scenes: readonly (Element | undefined)[];
    familyCount: number;
    related: ReadonlyMap<string, Element>;
  } | null>(null);

  const getSnapshot = useCallback(() => {
    const byId = store.getSnapshot().byId;
    const prev = cache.current;
    if (prev && prev.element === element && prev.byId === byId) return prev.related;

    const baseEl = element.variantOf ? byId.get(element.variantOf) : undefined;
    const base = baseEl?.type === 'plan' ? baseEl : undefined;
    const owner = base ?? element;
    const location = owner.locationId ? byId.get(owner.locationId) : undefined;
    const sceneIds = (element.sceneIds ? element : owner).sceneIds ?? [];
    const scenes = sceneIds.map((id) => byId.get(id));
    const baseId = element.variantOf ?? element.id;
    let familyCount = 0;
    for (const el of byId.values()) {
      if (el.type === 'plan' && (el.id === baseId || el.variantOf === baseId)) familyCount += 1;
    }

    if (
      prev &&
      prev.element === element &&
      prev.base === base &&
      prev.location === location &&
      prev.familyCount === familyCount &&
      prev.scenes.length === scenes.length &&
      scenes.every((s, i) => s === prev.scenes[i])
    ) {
      prev.byId = byId;
      return prev.related;
    }

    const related = new Map<string, Element>();
    if (base) related.set(base.id, base);
    if (location) related.set(location.id, location);
    for (const s of scenes) if (s) related.set(s.id, s);
    for (const el of byId.values()) {
      if (el.type === 'plan' && (el.id === baseId || el.variantOf === baseId))
        related.set(el.id, el);
    }
    cache.current = { element, byId, base, location, scenes, familyCount, related };
    return related;
  }, [store, element]);

  return useSyncExternalStore(store.subscribe, getSnapshot);
}

/**
 * A set plan on the board (#335, decision 0111): its drawing without the grid, then its name
 * (the title, else the linked location) with the chips of its scenes, and the counts of its
 * setups, cameras and lights with the power they draw. Double click (or Enter) edits it; a guest
 * opens the read-only view.
 */
export function PlanCard({ element }: { element: PlanElement }) {
  const { t, i18n } = useTranslation();
  const { store } = useBoard();
  const related = usePlanCardRelated(store, element);
  const { plan, scenes, title, chips } = useMemo(
    () => planCardWords(element, related, t, i18n.language),
    [element, related, t, i18n.language],
  );
  return (
    <div className="plan plan--card">
      <div className="plan__body card__media">
        <PlanDrawing plan={plan} background />
      </div>
      <div className="plan__foot">
        <div className="plan__head">
          <span className="plan__title">{title}</span>
          {useInRouterContext() ? (
            <LinkedScenes scenes={scenes} />
          ) : (
            <SceneBadges scenes={scenes} />
          )}
        </div>
        {chips.length > 0 && (
          <div className="plan__chips">
            {chips.map((c) => (
              <span key={c} className="plan__count">
                {c}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
