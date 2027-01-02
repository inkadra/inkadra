// SPDX-License-Identifier: AGPL-3.0-only
// Heading fonts of the project theme, bundled with the app (OFL-1.1, decision 0057). Only their
// URLs live here: a file is fetched the first time a presentation, export or preview uses it.
import fraunces from '@expo-google-fonts/fraunces/600SemiBold/Fraunces_600SemiBold.ttf?url';
import plex from '@expo-google-fonts/ibm-plex-mono/600SemiBold/IBMPlexMono_600SemiBold.ttf?url';
import grotesk from '@expo-google-fonts/space-grotesk/600SemiBold/SpaceGrotesk_600SemiBold.ttf?url';
import {
  DEFAULT_PROJECT_THEME,
  type ExportSettings,
  type ThemeColor,
  type ThemeFont,
} from '@inkadra/shared';
import { light } from '@inkadra/ui/tokens';

/**
 * One TrueType file per font, for the page and the PDF: both draw the same letters, and fontkit
 * subsets it without Brotli (decision 0057). Inter is the app's.
 */
const FONTS: Record<Exclude<ThemeFont, 'inter'>, { family: string; url: string }> = {
  fraunces: { family: 'Inkadra Fraunces', url: fraunces },
  'space-grotesk': { family: 'Inkadra Space Grotesk', url: grotesk },
  'ibm-plex-mono': { family: 'Inkadra IBM Plex Mono', url: plex },
};

/** The CSS font stack of a heading font, falling back to Inter for what it cannot draw. */
export function headingFamily(font: ThemeFont): string {
  return font === 'inter' ? 'Inter, sans-serif' : `"${FONTS[font].family}", Inter, sans-serif`;
}

/** The file of a heading font; null for Inter, which the app and the export already have. */
export function headingUrl(font: ThemeFont): string | null {
  return font === 'inter' ? null : FONTS[font].url;
}

const loaded = new Map<ThemeFont, Promise<void>>();

/** Adds a heading font (weight 600) to the page once, when something first shows it. */
export function loadHeadingFont(font: ThemeFont): Promise<void> {
  if (font === 'inter' || typeof FontFace === 'undefined') return Promise.resolve();
  let loading = loaded.get(font);
  if (!loading) {
    const { family, url } = FONTS[font];
    loading = new FontFace(family, `url(${url}) format('truetype')`, { weight: '600' }).load().then(
      (face) => {
        document.fonts.add(face);
      },
      () => {
        // Headings stay in Inter; the next use tries again.
        loaded.delete(font);
      },
    );
    loaded.set(font, loading);
  }
  return loading;
}

export interface Theme {
  color: ThemeColor;
  headingFont: ThemeFont;
}

/**
 * The theme to draw with: always the project's colour (decision 0088). An accent stored by an
 * older version is ignored, never deleted.
 */
export function resolveTheme(
  settings: Pick<ExportSettings, 'theme' | 'projectColor'> | null | undefined,
): Theme {
  return {
    color: settings?.projectColor ?? 'neutral',
    headingFont: settings?.theme?.headingFont ?? DEFAULT_PROJECT_THEME.headingFont,
  };
}

/** The accent on screen: the tag colour of the app theme, as the project icon uses it. */
export function screenAccent(color: ThemeColor): string {
  return color === 'neutral' ? 'var(--ink-text-muted)' : `var(--ink-tag-${color})`;
}

function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1, 7), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2 contrast ratio of two #RRGGBB colours, from 1 to 21. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * The accent on white paper: the light theme's darker variant of the same hue, which reads at
 * 4.5:1 like body text (theme.test.ts holds every colour to it), whatever the app shows.
 */
export function paperAccent(color: ThemeColor): string {
  return color === 'neutral' ? light['text-secondary'] : light[`tag-${color}`];
}
