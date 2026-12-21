import { IBM_Plex_Mono, Inter, Plus_Jakarta_Sans } from 'next/font/google';

// NFR-16: the brand faces (docs/brand/tokens.json `font`). next/font downloads them at build time and
// serves them from this app, so no page calls a font CDN at run time. Each sets the CSS variable that
// @dip-ledger/ui/tokens.css reads (--font-display, --font-body, --font-figures). latin-ext carries
// the naira sign ₦ (U+20A6).
const display = Plus_Jakarta_Sans({
  subsets: ['latin', 'latin-ext'],
  weight: ['500', '700', '800'],
  variable: '--font-display',
  display: 'swap',
});

const body = Inter({
  subsets: ['latin', 'latin-ext'],
  weight: ['400', '500', '600'],
  variable: '--font-body',
  display: 'swap',
});

const figures = IBM_Plex_Mono({
  subsets: ['latin', 'latin-ext'],
  weight: ['500', '600'],
  variable: '--font-figures',
  display: 'swap',
});

/** Class names for <html>, so the three variables are set on every page. */
export const fontVariables = [display.variable, body.variable, figures.variable].join(' ');
