// SPDX-License-Identifier: AGPL-3.0-only
import * as Y from 'yjs';
import { listStart } from '../note-text.ts';
import type { NoteBlock } from './board-render.ts';

/**
 * The rich text of a note as print blocks: paragraphs, headings, list and task items, quotes,
 * code and pictures. Inline marks are dropped (decision 0038).
 */
export function noteBlocks(body: unknown): NoteBlock[] {
  if (!(body instanceof Y.XmlFragment)) return [];
  const blocks: NoteBlock[] = [];
  const add = (block: NoteBlock, depth: number) =>
    blocks.push(depth > 0 ? { ...block, depth } : block);
  const walk = (node: unknown, depth: number) => {
    if (!(node instanceof Y.XmlElement)) return;
    const name = node.nodeName;
    if (name === 'bulletList' || name === 'orderedList' || name === 'taskList') {
      let number = listStart(node);
      for (const child of node.toArray()) {
        if (!(child instanceof Y.XmlElement)) continue;
        const mark =
          child.nodeName === 'taskItem'
            ? { checked: String(child.getAttribute('checked')) === 'true' }
            : { marker: name === 'orderedList' ? `${number++}.` : '•' };
        // Only the first paragraph of an item carries its mark.
        child.toArray().forEach((part, i) => {
          if (part instanceof Y.XmlElement && part.nodeName === 'paragraph')
            add({ kind: 'li', text: inline(part), ...(i === 0 ? mark : {}) }, depth + 1);
          else walk(part, depth + 1);
        });
      }
      return;
    }
    if (name === 'blockquote') {
      for (const child of node.toArray()) {
        if (!(child instanceof Y.XmlElement)) continue;
        if (['paragraph', 'heading', 'codeBlock'].includes(child.nodeName))
          add({ kind: 'quote', text: inline(child) }, depth + 1);
        else walk(child, depth + 1);
      }
      return;
    }
    if (name === 'noteImage') {
      add({ kind: 'image', assetId: node.getAttribute('assetId') ?? null }, depth);
      return;
    }
    if (name === 'horizontalRule') return;
    const level = Number(node.getAttribute('level') ?? 1);
    const heading = level <= 1 ? 'h1' : level === 2 ? 'h2' : 'h3';
    const kind = name === 'heading' ? heading : name === 'codeBlock' ? 'code' : 'p';
    add({ kind, text: inline(node) }, depth);
  };
  for (const node of body.toArray()) walk(node, 0);
  return blocks;
}

function inline(node: Y.XmlElement): string {
  let out = '';
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const op of child.toDelta() as Array<{ insert: unknown }>) {
        if (typeof op.insert === 'string') out += op.insert;
      }
    } else if (child instanceof Y.XmlElement) {
      out +=
        child.nodeName === 'hardBreak'
          ? '\n'
          : child.nodeName === 'mention'
            ? `@${child.getAttribute('label') ?? ''}`
            : inline(child);
    }
  }
  return out;
}
