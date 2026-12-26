# PR 2 bottom bar and Home: phone against `measurements.json`

Taken on 26 Dec 2026 from the production bundle (`expo start --no-dev --minify`) on a vivo V2520 (720 px wide),
signed in as the station manager (Tunde), the attendant (Musa) and the storekeeper (Bola) at Sunrise Ikeja.
360 dp is density 320 (2 px a dp); 412 dp is density 280 (1.75 px a dp). Sizes come from the phone's own layout
dump (`uiautomator`), divided by the density. The mockup is 390 wide, so widths at 360 dp are 30 dp less.
The status bar is cropped off every picture.

| Part            | Mockup (`measurements.json` "attendant home") | Phone, 360 dp           | Phone, 412 dp | Within 2 dp |
| --------------- | --------------------------------------------- | ----------------------- | ------------- | ----------- |
| Greeting        | 700 24 px / 28.8, height 29                   | height 29               | height 29     | Yes         |
| Lock button     | 48 x 48                                       | 48 x 48                 | 48 x 48       | Yes         |
| Sync bar        | 358 wide, radius 12, padding 8 x 14           | 328 wide                | 380 wide      | Yes (width) |
| Main button     | 324 x 56, amber                               | 296 x 56                | 348 x 56      | Yes         |
| Second button   | 156 x 52, 2 px ink border                     | 142 x 52                | 168 x 52      | Yes         |
| Large figure    | 600 24 px / 31.2 IBM Plex Mono                | 24 px / 31              | 24 px / 31    | Yes         |
| Price card      | 173 x 106, padding 14                         | 157 x 106               | 183 x 106     | Yes         |
| Tile            | 173 x 93, padding 14                          | 158 x 94.5              | 183 x 94      | Yes         |
| Bottom bar item | 95 x 64                                       | 87 x 64                 | 100 x 64      | Yes         |
| Bottom bar      | 390 x 79, 1 px line on top                    | 79 + 48 navigation room | 79 + 48       | See below   |

Reasons for differences:

- **Bottom bar height.** The bar is the mockup's 79 dp plus 48 dp of room for Android's own navigation bar
  (`BAR_NAV_ROOM` in `apps/station/src/ui.tsx`), because the app draws edge to edge and the app has no safe-area
  library to read the real inset. Adding one would be a new dependency. The 48 dp is the tallest 3-button bar.
- **Sync bar height.** It is taller than the mockup's 60 dp because it keeps the "Last synced" line (DEV-07,
  added to the PRD after the mockup). On 360 dp the line wraps to a second line.
- **Open shift rows (manager).** The mockup shows only the amount; the phone keeps "N sales · ₦amount" because the
  sale count was on these cards before, and nothing that works today goes missing.
- **Record a sale.** The mockup's button has a fuel-pump icon; the shared `Button` takes no icon yet, so it is words
  only. It is amber only when nothing in Needs you comes first (one amber button a screen).
- **Price names.** The phone shows the product's full name from the tenant's setup ("PMS (petrol)", "per litre");
  the mockup's "PMS", "a litre" are its own sample data.
- The grey gear at the left is the development client's own tools bubble. It is not part of the app and is not in
  the phone build.

Found on the phone and fixed in this PR:

- Today's sales value broke in the middle of the number at 360 dp; figures now stay on one line and shrink to fit.
- A totals shift's sentence was set in the figures font; it now uses the body font.
- Text scrolled under the status bar icons; a white strip now covers the status bar.
- The attendant's card showed the amount twice ("0 sales · ₦0.00" above "₦0.00"); it now shows the count above the
  amount, as in the mockup.
- Two shifts with meters due at a price change counted as one in Needs you, and both buttons were amber.

Pictures: `home-manager-360.png` (top), `home-manager-360-today.png`, `home-manager-360-more.png`,
`home-manager-412.png`, `home-manager-412-shifts.png`, `home-attendant-360.png`, `home-attendant-360-more.png`,
`home-attendant-412.png`, `home-storekeeper-360.png`, `home-storekeeper-412.png`.
