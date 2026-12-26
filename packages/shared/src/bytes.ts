// SPDX-License-Identifier: MPL-2.0

/**
 * A file size as every client prints it, in decimal steps (1 KB = 1,000 B, 1 MB = 1,000,000 B):
 * 4,2 MB in Italian, 4.2 MB in English; one decimal under ten, none above; whole bytes under
 * 1 KB.
 */
export function formatBytes(bytes: number, locale?: string): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const whole = Math.round(bytes);
  if (whole < 1000) return `${whole} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let v = bytes / 1000;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i += 1;
  }
  if (v >= 10 && Math.round(v) >= 1000 && i < units.length - 1) {
    v /= 1000;
    i += 1;
  }
  const digits = v < 10 ? 1 : 0;
  const number = new Intl.NumberFormat(locale, {
    maximumFractionDigits: digits,
    minimumFractionDigits: 0,
  }).format(v);
  return `${number} ${units[i]}`;
}
