// The brand tokens for every app. docs/brand/tokens.json is the source: tokens.test.ts fails if these differ.
// No React Native or DOM imports here, so the station app, web and admin can all use it.

export const color = {
  ink: '#0F1E3D',
  'ink-raised': '#22386E',
  amber: '#F5A300',
  'amber-text': '#8A5200',
  'amber-tint': '#FFF4E0',
  paper: '#F6F4EE',
  surface: '#FFFFFF',
  slate: '#4A5468',
  'slate-on-ink': '#B8C0D0',
  line: '#DCD9CF',
  'status-over': '#B42318',
  'status-short': '#9A5B00',
  'status-balanced': '#1E7B3A',
  'balanced-tint': '#EEF7F3',
  'ink-tint': '#E6EAF4',
  'over-tint': '#FBE6E3',
  'line-soft': '#EBE8DF',
  'line-strong': '#8D8A7D',
} as const;

export type ColorName = keyof typeof color;

export const font = {
  display: { family: 'Plus Jakarta Sans', weights: [500, 700, 800] },
  body: { family: 'Inter', weights: [400, 500, 600] },
  figures: { family: 'IBM Plex Mono', weights: [500, 600] },
} as const;

export const radius = { sm: 6, md: 10, lg: 14, xl: 20 } as const;

/** NFR-16: the smallest tap target in the station app, and the one for a primary action. */
export const touchTarget = { stationMinDp: 48, stationPrimaryDp: 56 } as const;
