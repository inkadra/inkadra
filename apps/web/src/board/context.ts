import type { Element } from '@inkadra/doc-schema';
import type { Board, BoardCount } from '@inkadra/shared';
import type { Editor } from '@tiptap/react';
import { createContext, type ReactNode, useContext } from 'react';
import type { BoardStore } from './store.ts';

export interface BoardContextValue {
  store: BoardStore;
  readOnly: boolean;
  projectId: string;
  boardId: string;
  userId: string;
  /** Boards of the project, for the titles of board cards. */
  boards: Board[] | null;
  setEditing: (id: string | null) => void;
  setCropping?: (id: string | null) => void;
  openElement?: (element: Element) => void;
  openBoard: (boardId: string) => void;
  setNoteEditor: (editor: Editor | null) => void;
  /** Shot number of each frame, from the scenes it sits in. */
  frameLabels: ReadonlyMap<string, string>;
  /** Credit of the map data on map pictures (Instance.maps). */
  mapAttribution?: string | undefined;
  /** Leaflet URL of the tiles of interactive maps, from Inkadra; unset when maps are off. */
  mapTiles?: string | undefined;
  mapSatelliteAttribution?: string | undefined;
  /** A short confirmation toast, such as a copied colour (#308). */
  notify?: ((text: string) => void) | undefined;
}

/**
 * What every card reads: only what stays the same while people work. What changes with the zoom,
 * the other boards or the card being edited goes in a context or a prop of the cards it concerns.
 */
export const BoardContext = createContext<BoardContextValue | null>(null);

/** Zoom rounded to a power of two, to pick image sizes without re-rendering on every step. */
export const ScaleContext = createContext(1);

/** What each board holds, for the counts on board cards; not for guests. */
export const BoardCountsContext = createContext<ReadonlyMap<string, BoardCount> | null>(null);

/**
 * Cards beyond which a board counts as large for pictures: only the moving pictures in view
 * that `playingPictures` picks play on their own, instead of all of them at once.
 */
export const LARGE_BOARD = 60;

/**
 * The image cards whose moving picture plays on a large board; null on a smaller board, where
 * all of them play. Its own context, so that only image cards re-render when it changes.
 */
export const PlayingContext = createContext<ReadonlySet<string> | null>(null);

/**
 * True on the guest page of a share link: guests do not receive internal fields (decision
 * 0013), so cards leave out what would otherwise show as a default, such as a frame's
 * production status.
 */
export const GuestModeContext = createContext(false);

/**
 * The person can write the project's crew (a project editor), not only edit this board: the crew
 * API needs it (decision 0091), so controls that link crew rows show only then.
 */
export const CrewEditorContext = createContext(false);

export function useBoard(): BoardContextValue {
  const ctx = useContext(BoardContext);
  if (!ctx) throw new Error('useBoard outside BoardContext');
  return ctx;
}

/** Extra controls a page draws on each card, such as the picks of the guest page. */
export const CardExtrasContext = createContext<((element: Element) => ReactNode) | null>(null);
