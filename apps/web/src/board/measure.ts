import { useCallback, useEffect, useRef } from 'react';
import type { BoardStore } from './store.ts';

/**
 * One ResizeObserver for every card: reports rendered heights to the store, which uses them
 * for hit testing, culling, snapping and the minimap. Sizes are in world units because cards
 * are laid out inside the scaled world layer and offsetHeight ignores transforms.
 */
const targets = new WeakMap<Element, { id: string; store: BoardStore }>();
let observer: ResizeObserver | null = null;

function getObserver(): ResizeObserver {
  observer ??= new ResizeObserver((entries) => {
    const byStore = new Map<BoardStore, Array<readonly [string, number]>>();
    for (const entry of entries) {
      const t = targets.get(entry.target);
      if (!t) continue;
      const height = (entry.target as HTMLElement).offsetHeight;
      let batch = byStore.get(t.store);
      if (!batch) {
        batch = [];
        byStore.set(t.store, batch);
      }
      batch.push([t.id, height]);
    }
    for (const [store, batch] of byStore) store.setHeights(batch);
  });
  return observer;
}

export function useMeasure(store: BoardStore, id: string, enabled = true) {
  const node = useRef<HTMLElement | null>(null);
  const ref = useCallback(
    (el: HTMLElement | null) => {
      if (node.current) getObserver().unobserve(node.current);
      node.current = el;
      if (el && enabled) {
        targets.set(el, { id, store });
        getObserver().observe(el);
      }
    },
    [store, id, enabled],
  );
  useEffect(
    () => () => {
      if (node.current) getObserver().unobserve(node.current);
    },
    [],
  );
  return ref;
}
