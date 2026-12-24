# Brand font files (NFR-16)

`app/fonts.ts` loads these with `next/font/local`, so `next dev` and `next build` need no network and the
faces are served from this app only. Before 24 Dec 2026 they came from `next/font/google`: when the fetch
from Google failed, `next dev` served Arial-based fallback faces without an error, and `next build` stopped.

| File                               | Source (github.com/google/fonts, `main`, `ofl/`) | Source SHA-256      | Kept                           |
| ---------------------------------- | ------------------------------------------------ | ------------------- | ------------------------------ |
| `inter-variable.woff2`             | `inter/Inter[opsz,wght].ttf`                     | `29160a80ff49ddca…` | wght 400–600, opsz fixed at 14 |
| `plus-jakarta-sans-variable.woff2` | `plusjakartasans/PlusJakartaSans[wght].ttf`      | `89b3fb38aa0d275d…` | wght 500–800                   |
| `ibm-plex-mono-500.woff2`          | `ibmplexmono/IBMPlexMono-Medium.ttf`             | `a9b4c49bb299e05b…` | as is                          |
| `ibm-plex-mono-600.woff2`          | `ibmplexmono/IBMPlexMono-SemiBold.ttf`           | `d3c38e55c78f5b0f…` | as is                          |

All four fonts are under the SIL Open Font License 1.1. The licence texts are in `OFL-*.txt`.

## Characters kept

The files keep Latin and Latin Extended, with combining marks and Latin Extended Additional for Yoruba, Igbo and
Hausa names. They also keep punctuation, currency signs including the naira sign ₦ (U+20A6), arrows, geometric
shapes and ✓. `test/brand.test.tsx` reads every file's cmap and fails if ₦ is missing.

These shapes are not in every face. Draw them as SVG, or set them in Inter:

- ✓ is not in Plus Jakarta Sans.
- ▲, ▼ and ● are not in IBM Plex Mono.

## Rebuilding

Use fontTools 4.69 with brotli (`pip install fonttools==4.69.1 brotli`):

```
python tools/subset.py Inter[opsz,wght].ttf inter-variable.woff2 wght=400:600 opsz=14
python tools/subset.py PlusJakartaSans[wght].ttf plus-jakarta-sans-variable.woff2 wght=500:800
python tools/subset.py IBMPlexMono-Medium.ttf ibm-plex-mono-500.woff2
python tools/subset.py IBMPlexMono-SemiBold.ttf ibm-plex-mono-600.woff2
```
