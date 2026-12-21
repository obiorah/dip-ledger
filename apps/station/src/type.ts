import type { TextStyle } from 'react-native';

/**
 * NFR-16: the station app's type faces (docs/brand/tokens.json `font`). The `expo-font` config plugin
 * embeds these files at build time (app.json), and Android names each face after its file, so every
 * weight is its own family. Styles set `fontFamily` only, never `fontWeight`: a weight on top of a
 * single-weight family makes Android fall back to a synthesised or system face.
 */
export const FACES = {
  display500: 'PlusJakartaSans_500Medium',
  display700: 'PlusJakartaSans_700Bold',
  display800: 'PlusJakartaSans_800ExtraBold',
  body400: 'Inter_400Regular',
  body500: 'Inter_500Medium',
  body600: 'Inter_600SemiBold',
  figures500: 'IBMPlexMono_500Medium',
  figures600: 'IBMPlexMono_600SemiBold',
} as const;

/** Headings: Plus Jakarta Sans 700 (800 for the largest display line). */
export const heading = (weight: 700 | 800 = 700): TextStyle => ({
  fontFamily: weight === 800 ? FACES.display800 : FACES.display700,
});

/** Body text and buttons: Inter 400, 500 or 600. */
export const body = (weight: 400 | 500 | 600 = 400): TextStyle => ({
  fontFamily: weight === 600 ? FACES.body600 : weight === 500 ? FACES.body500 : FACES.body400,
});

/** Every ₦ amount, litre figure and meter reading: IBM Plex Mono 500 or 600. */
export const figures = (weight: 500 | 600 = 500): TextStyle => ({
  fontFamily: weight === 600 ? FACES.figures600 : FACES.figures500,
  fontVariant: ['tabular-nums'],
});
