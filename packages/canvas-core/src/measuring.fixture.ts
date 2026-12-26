// SPDX-License-Identifier: MPL-2.0
declare const process: { env: Record<string, string | undefined> };

/** CI measures coverage, which slows the code down: it checks the timings in a run of their own. */
export const MEASURING = Boolean(process.env.INKADRA_COVERAGE);
