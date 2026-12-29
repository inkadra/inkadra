// SPDX-License-Identifier: AGPL-3.0-only
import { frameLabels, storyboardOf } from '@inkadra/canvas-core';
import { type Element, noteImageAssetIds } from '@inkadra/doc-schema';
import { Button, Icon } from '@inkadra/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as Y from 'yjs';
import { formatDateTime } from '../lib/datetime.ts';
import { pickVariant, useAsset, useAssetNames } from './assets.ts';
import { TOOLS } from './chrome.tsx';
import { useSlugline } from './film/storyboard-data.ts';
import { plainText } from './note-text.ts';
import type { TrashItem } from './trash.ts';
import { versionStore } from './versions.ts';

/**
 * What a card's own fields do not say, read in the snapshot it was found in: the number a frame
 * had there and the text of a note (empty for an empty one), by card id.
 */
export function trashWords(
  items: readonly TrashItem[],
  update: Uint8Array,
  boardId: string,
): Array<[string, string]> {
  const wanted = items.filter(({ element: { type } }) => type === 'frame' || type === 'note');
  if (wanted.length === 0) return [];
  const source = versionStore(update, boardId);
  try {
    const labels = frameLabels(storyboardOf([...source.getSnapshot().byId.values()]));
    return wanted.flatMap(({ element: { id, type } }): Array<[string, string]> => {
      if (type === 'frame') return [[id, labels.get(id) ?? '']];
      const body = source.map(id)?.get('body');
      const text = body instanceof Y.XmlFragment ? plainText(body).trim() : '';
      // Pictures alone: neither words nor an empty note.
      if (!text && body instanceof Y.XmlFragment && noteImageAssetIds(body).length) return [];
      return [[id, text]];
    });
  } finally {
    source.destroy();
    source.doc.destroy();
  }
}

/** Long enough for the two lines shown; a screen reader does not read a whole note. */
const TITLE_MAX = 160;

const assetOf = (el: Element) => ('assetId' in el && el.assetId) || undefined;

/** What each deleted card is called, never its internal id. */
function useTitles(items: readonly TrashItem[], words: ReadonlyMap<string, string>): string[] {
  const { t } = useTranslation();
  const slugline = useSlugline();
  const files = useAssetNames(items.flatMap(({ element }) => assetOf(element) ?? []));
  const parts = (el: Element): Array<string | undefined> => {
    if (el.type === 'frame') return [words.get(el.id), el.action];
    if (el.type === 'scene') return [el.number, slugline(el), el.title];
    if (el.type === 'note')
      return [words.get(el.id) === '' ? t('board.note.empty') : words.get(el.id)];
    const fields = el as Element & Record<string, unknown>;
    const own = ['title', 'caption', 'label', 'name', 'url', 'hex']
      .map((key) => fields[key])
      .find((value): value is string => typeof value === 'string' && !!value.trim());
    if (own) return [own];
    if (el.type === 'todo') return [el.items.find((item) => item.text.trim())?.text];
    return [files.get(assetOf(el) ?? '')];
  };
  return items.map(
    ({ element }) =>
      parts(element)
        .map((part) => part?.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .join(' · ')
        .slice(0, TITLE_MAX) || t(`board.types.${element.type}`),
  );
}

export function TrashList({
  items,
  words,
  disabled,
  onRestore,
}: {
  items: readonly TrashItem[];
  words: ReadonlyMap<string, string>;
  disabled: boolean;
  onRestore: (item: TrashItem) => void;
}) {
  const { t } = useTranslation();
  const titles = useTitles(items, words);
  const seen = new Map<string, number>();
  return (
    <ul className="versions__trash-list">
      {items.map((item, i) => {
        const { element } = item;
        const title = titles[i] ?? '';
        // Two empty notes, two pictures with one name: their buttons still differ.
        const nth = (seen.get(title) ?? 0) + 1;
        seen.set(title, nth);
        return (
          <li className="versions__item" key={element.id}>
            <Thumb element={element} />
            <div className="versions__meta">
              <strong>{title}</strong>
              <span>
                {t(`board.types.${element.type}`)} ·{' '}
                {t('trash.savedAt', {
                  date: formatDateTime(item.savedAt, { dateStyle: 'short', timeStyle: 'short' }),
                })}
              </span>
              {element.type === 'board' && <span>{t('trash.boardLinkOnly')}</span>}
            </div>
            <Button
              disabled={disabled}
              aria-label={t('trash.restoreElement', {
                name: nth > 1 ? `${title} (${nth})` : title,
              })}
              onClick={() => onRestore(item)}
            >
              {t('versions.restore')}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

function Thumb({ element }: { element: Element }) {
  const [broken, setBroken] = useState('');
  // The preview of a link or a map is a picture too, but its file name says nothing in a title.
  const preview = 'imageAssetId' in element ? element.imageAssetId : undefined;
  const asset = useAsset(preview || assetOf(element));
  // Without variants pickVariant falls back to the original, too heavy for a row.
  const src = asset && asset !== 'missing' && asset.variants.length ? pickVariant(asset, 128) : '';
  if (src && src !== broken)
    return (
      <img
        className="versions__thumb"
        src={src}
        alt=""
        loading="lazy"
        onError={() => setBroken(src)}
      />
    );
  const icon =
    element.type === 'arrow' ? 'arrow' : TOOLS.find(({ type }) => type === element.type)?.icon;
  return (
    <span className="versions__thumb">
      <Icon name={icon ?? 'file'} size={16} />
    </span>
  );
}
