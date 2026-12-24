import localFont from 'next/font/local';

// NFR-16, NFR-25: the brand faces (docs/brand/tokens.json `font`), from files in this repo (app/fonts,
// see its README). next/font's Google loader fetched them at build and dev time: when that fetch
// failed, `next dev` quietly served Arial-based fallback faces (the 21 Dec screenshots) and
// `next build` stopped. Local files need no network, and are still served from this app only.
// Each face sets the CSS variable that @dip-ledger/ui/tokens.css reads (--font-display,
// --font-body, --font-figures). Every file carries the naira sign ₦ (U+20A6).
// next/font names each family after its constant: Inter, PlusJakartaSans and IBMPlexMono.
const PlusJakartaSans = localFont({
  src: './fonts/plus-jakarta-sans-variable.woff2',
  weight: '500 800',
  style: 'normal',
  variable: '--font-display',
  display: 'swap',
});

const Inter = localFont({
  src: './fonts/inter-variable.woff2',
  weight: '400 600',
  style: 'normal',
  variable: '--font-body',
  display: 'swap',
});

const IBMPlexMono = localFont({
  src: [
    { path: './fonts/ibm-plex-mono-500.woff2', weight: '500', style: 'normal' },
    { path: './fonts/ibm-plex-mono-600.woff2', weight: '600', style: 'normal' },
  ],
  variable: '--font-figures',
  display: 'swap',
});

/** Class names for <html>, so the three variables are set on every page. */
export const fontVariables = [PlusJakartaSans.variable, Inter.variable, IBMPlexMono.variable].join(
  ' ',
);
