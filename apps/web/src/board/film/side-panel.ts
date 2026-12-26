// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { useIsWide } from '../../lib/phone.ts';
import { closeComments, useReviews } from '../review-store.ts';

/**
 * One side panel at a time beside a film view: on a wide screen the comments take the place of
 * the shot's panel, and the shot they replaced stays selected. The last opened wins.
 */
export function useSidePanel() {
  const wide = useIsWide();
  const comments = useReviews((s) => s.target !== null && !s.preview);
  const hidden = wide && comments;
  // Closing the comments brings the shot's panel back, with the focus they had. Opening a shot
  // leaves the focus where the person clicked, as without comments. In a window that got too
  // narrow both panels show, and the focus stays in the comments.
  const [takeFocus, setTakeFocus] = useState(false);
  if (comments && takeFocus !== wide) setTakeFocus(wide);
  return {
    /** The comments are open in the panel's place. */
    hidden,
    takeFocus,
    /** Call when the person opens a shot: its panel replaces the comments. */
    show: () => {
      if (hidden) closeComments();
      setTakeFocus(false);
    },
  };
}
