// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A part of the app that no longer exists on the server: this tab still runs the build from
 * before a deploy (#832). Chrome, Firefox and Safari word it differently; Vite adds its own for
 * preloaded CSS.
 */
export function isChunkError(error: unknown): boolean {
  return (
    error instanceof Error &&
    /dynamically imported module|Importing a module script failed|Unable to preload CSS/i.test(
      error.message,
    )
  );
}
