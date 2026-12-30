# Brand faces for PDFs (ADR 0022)

pdfkit cannot subset WOFF2, so the PDFs the API draws use static TTF instances of the faces the web serves
(`apps/web/app/fonts`). Each face's OFL licence is beside it.

| File                        | Face              | Weight | Used for            |
| --------------------------- | ----------------- | ------ | ------------------- |
| `plus-jakarta-sans-700.ttf` | Plus Jakarta Sans | 700    | Headings            |
| `inter-400.ttf`             | Inter             | 400    | Body                |
| `inter-600.ttf`             | Inter             | 600    | Labels, emphasis    |
| `ibm-plex-mono-500.ttf`     | IBM Plex Mono     | 500    | Figures and amounts |

To make another weight, with fontTools 4.69 or later (`pip install fonttools brotli`):

```
python tools/static.py ../../../web/app/fonts/<face>.woff2 <face>-<weight>.ttf wght=<weight>
```

Every file must keep ₦ (U+20A6); `test/mart/purchase-orders.test.ts` checks it.
