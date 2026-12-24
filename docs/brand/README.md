# Dip Ledger brand

Agreed with the product owner on 19 Dec 2026: Direction A ("Gauge") with the vertical dipstick gauge as the mark.
Design board: https://claude.ai/artifact/Fc1PTsHyRcdR2b6tmPPuou

## Logo

The mark is a dipstick gauge: a tube with three tick marks and an amber fuel level, on a rounded ink tile.
The wordmark is **Dip** in Plus Jakarta Sans ExtraBold and **Ledger** in Plus Jakarta Sans Medium, set as one word
with tight tracking (-0.02em). The SVGs have the wordmark outlined, so they need no font installed.
The wordmark is ink `#0F1E3D` (white in the reversed files): 15.0:1 on paper, 16.5:1 on white and on ink.

| File                                                | Use                                                        |
| --------------------------------------------------- | ---------------------------------------------------------- |
| `logo/dipledger-logo.svg` / `.png`                  | Full logo on paper or white                                |
| `logo/dipledger-logo-reversed.svg` / `.png`         | Full logo on ink or dark backgrounds                       |
| `logo/dipledger-lockup.svg` / `.png`                | Logo with the "by Brunze" line, on paper or white          |
| `logo/dipledger-lockup-reversed.svg` / `.png`       | Logo with the "by Brunze" line, on ink or dark             |
| `logo/dipledger-mark.svg`, `dipledger-mark-512.png` | Mark alone (tile), avatars, favicon                        |
| `logo/dipledger-mark-reversed.svg`                  | Mark alone on ink backgrounds                              |
| `logo/dipledger-gauge.svg`                          | Gauge without the tile, on light backgrounds               |
| `logo/dipledger-gauge-mono.svg`                     | One-colour gauge (`currentColor`), for receipts and stamps |
| `logo/dipledger-badge-mono.png`                     | White gauge on transparent, 512 px: Web Push `badge`       |

### "by Brunze" endorsement lockup

Agreed with the product owner on 20 Dec 2026. Brunze is the company behind Dip Ledger; "by Brunze" is an
endorsement line, not part of the product name. The name stays **DipLedger**, one word, unchanged.

- "by Brunze" sits under the wordmark, right-aligned to the end of "Ledger", clear of the "g" descender.
- Plus Jakarta Sans Medium (500), not italic, lowercase "by". Its cap height is about a third of the wordmark's.
- Colour: slate `#4A5468` on paper or white (6.9:1 / 7.6:1); slate-on-ink `#B8C0D0` in the reversed lockup (9.0:1).
- The SVGs have the line outlined, so they need no font installed. Don't retype or restyle it.

Which version where:

| Use the lockup (with "by Brunze")                            | Use the plain logo or mark                                    |
| ------------------------------------------------------------ | ------------------------------------------------------------- |
| Website and landing page header, sign-in screens, app splash | App icon, favicon, Android adaptive icon (mark only)          |
| Dip Ledger's own subscription invoices and receipts          | Small headers and nav bars in the web, admin and station apps |
| Sales decks, brochures, posters, email signatures, documents | "Powered by" on tenant receipts, invoices and the portal      |
|                                                              | Thermal receipts (`dipledger-gauge-mono.svg`)                 |

Smallest size for the lockup: 200 px wide on screen (50 mm in print), so "by Brunze" stays readable.
Below that, use the plain logo.

Rules:

- Leave clear space around the logo of at least half the tile's height.
- Smallest sizes: full logo 96 px wide on screen (25 mm in print); mark 16 px.
- Don't recolour the tile, stretch it, add shadows or put the ink tile on ink. Use the reversed files on dark.
- The tenant's own logo goes on receipts, invoices and the customer portal (PLT-14, POS-07, PRT-05).
  Dip Ledger's logo appears only as a small "Powered by" there.
- Thermal receipts (58/80 mm) use `dipledger-gauge-mono.svg` in black.

## Colour

See `tokens.json` (with contrast ratios) and `tokens.css`.

- **Ink `#0F1E3D`** is the main colour: text, primary buttons in the web app, the logo tile.
- **Amber `#F5A300`** is the signal colour: fuel level, highlights, and the primary action button in the
  station app (ink text on amber, 7.9:1, readable in full sun). Never use amber as text on a light background;
  use **amber text `#8A5200`** instead.
- **Paper `#F6F4EE`** is the web background; white is for cards and the station app.
- Status colours are fixed across the product: over `#B42318`, short `#9A5B00`, balanced `#1E7B3A`.
  Never rely on colour alone: always pair with a label or icon (NFR-16).
- Avoid green-and-yellow or red-and-orange pairings that read as a fuel marketer's livery.

All text meets WCAG AA (4.5:1) at least; station-app text aims for 7:1 for sunlight (NFR-16).

## Typography

All free (SIL Open Font License) from Google Fonts, and all checked to contain the Naira sign (₦, U+20A6).

| Role                          | Font              | Weights       |
| ----------------------------- | ----------------- | ------------- |
| Headings, wordmark            | Plus Jakarta Sans | 500, 700, 800 |
| Body and UI                   | Inter             | 400, 500, 600 |
| Money, litres, meter readings | IBM Plex Mono     | 500, 600      |

- Show money and volumes in IBM Plex Mono (or Inter with `font-variant-numeric: tabular-nums`) so columns line up.
- Write money as `₦1,284,500.00` and volume as `26,360.5 L`. Formatting comes from `packages/domain`.
- Do **not** swap in Manrope, DM Sans, Sora, Outfit, Rubik, Figtree, Geist, JetBrains Mono or Barlow:
  their Google Fonts builds have no ₦ glyph.
- Web: load the WOFF2 files in `apps/web/app/fonts` with `next/font/local` (see that folder's README), so no build or dev
  server needs Google. Station app: bundle the TTFs with `expo-font` (offline-first, no runtime download).

## Voice

Plain, short and calm. Say what happened and what to do next, in the station's words
("Closing meter is below opening. Check the reading or record a meter reset."). Icons plus short labels for
station staff; no jargon, no exclamation marks.

## In the apps

- Station app (`apps/station`): `icon.png` and the Android adaptive icon (ink background, white gauge with
  amber level; monochrome layer for themed icons).
- Web and admin (`apps/web`, `apps/admin`): `app/icon.svg` favicon and `app/apple-icon.png`.
- Colours, faces and radii come from `packages/ui` (`@dip-ledger/ui`), built from `tokens.json`: the station
  app imports them in `apps/station/src/ui.tsx`; web and admin import `@dip-ledger/ui/tokens.css` in `globals.css`.
- The faces ship with the apps: the web serves its own copies through `next/font/local`; the station app embeds the TTFs.
- Outputs (reports, emails, push, exports, print) and the brand check that keeps hardcoded colours and fonts
  out: see [outputs.md](outputs.md).
- The lockup is on the sign-in screens (and the station lock screen); headers and the web nav use the plain logo
  or mark; the station splash is ink with the reversed lockup.
