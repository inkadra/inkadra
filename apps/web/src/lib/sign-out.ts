// SPDX-License-Identifier: AGPL-3.0-only
import { clearLocalBoards } from '../board/local-copies.ts';
import { authApi } from './api.ts';

/**
 * Removes what belongs to this person on the device and reloads the page from scratch: the
 * boards, groups, assets, tags, comment drafts and previews kept in memory for the last account
 * go with it (#824), and the same address leads to sign-in, or stays on an invitation.
 * The copies of the person's boards kept on this device go too (#791): the next person on this
 * browser must not find them.
 */
export async function clearDeviceAndReload(userId: string | undefined): Promise<void> {
  if (userId) await clearLocalBoards(userId).catch(() => {});
  try {
    localStorage.removeItem('inkadra.preferences');
    if (userId) localStorage.removeItem(`inkadra.feedback.draft:${userId}`);
    // The themes of the person's projects, kept for PDFs made offline (board/export/settings.ts).
    for (const key of Object.keys(localStorage))
      if (key.startsWith('inkadra.export.theme:')) localStorage.removeItem(key);
  } catch {
    // Private mode or restricted storage: reloading still clears memory.
  }
  window.location.reload();
}

/**
 * Every way of signing out (#831). `useSignOut` asks first when some hold edits the server lacks.
 * A failed request rejects, and the caller says so: the person is still signed in.
 */
export async function signOut(userId: string | undefined): Promise<void> {
  await authApi.signOut();
  await clearDeviceAndReload(userId);
}
