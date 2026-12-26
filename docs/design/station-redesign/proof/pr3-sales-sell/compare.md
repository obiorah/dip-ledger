# PR 3 Sales list and Record a sale: phone against `measurements.json`

Taken on 26 Dec 2026 from the production bundle (`expo start --no-dev --minify`) on a vivo V2520 (720 px wide),
signed in as the attendant (Musa) at Sunrise Ikeja, with the manager (Tunde) approving a late void by PIN.
360 dp is density 320 (2 px a dp); 412 dp is density 280 (1.75 px a dp). Sizes come from the phone's own layout
dump (`uiautomator`), divided by the density. The mockup is 390 wide, so widths at 360 dp are 30 dp less.
The status bar is cropped off every picture.

## Record a sale (`measurements.json` "record a sale")

| Part                  | Mockup             | Phone, 360 dp | Phone, 412 dp | Within 2 dp  |
| --------------------- | ------------------ | ------------- | ------------- | ------------ |
| Back button           | 48 x 48            | 48 x 48       | 48 x 48       | Yes          |
| Nozzle choice         | 173 x 67           | 159 x 68      | 185 x 68      | Yes (height) |
| Switch Naira / Litres | 190 x 56           | 190 x 56      | 190 x 56      | Yes          |
| Switch part, on       | 90 x 48            | 90 x 48       | 90 x 48       | Yes          |
| Amount field          | 358 x 68, 30 px    | 328 x 68      | 379 x 68      | Yes (height) |
| Paid by choice        | (same as a choice) | 103 x 64      | 120 x 64      | See below    |
| Fixed footer          | 390 x 85           | 360 x 85      | 412 x 85      | Yes          |
| Save button           | 358 x 56, amber    | 328 x 56      | 379 x 56      | Yes (height) |

## Sales (`measurements.json` "sales")

| Part         | Mockup             | Phone, 360 dp | Phone, 412 dp | Within 2 dp |
| ------------ | ------------------ | ------------- | ------------- | ----------- |
| Hour heading | 358 x 39, 600 16px | 328 x 39.5    | 379 x 40      | Yes         |
| Sale row     | 358 x 63           | 328 x 62.5    | 379 x 63      | Yes         |
| Amount       | 86 x 20, Plex Mono | 86 x 24.5     | 87 x 24       | See below   |
| Void button  | 324 x 52           | 294 x 56      | 340 x 56      | See below   |

Reasons for differences:

- **Widths** scale with the screen: every part spans the screen less 16 dp a side, as in the mockup.
- **Paid by choices** are three to a row, as in the mockup, so they are a third of the width. The mockup draws a
  cash, card or transfer icon on each; the shared `Choices` takes no icon, so they are words only.
- **Amount height** is the line height of the figures font (23.2 px in the mockup too); the mockup's 20 is the
  text box without its line height.
- **Void button** is the shared destructive `Button`, 56 tall like every main button on the phone; the mockup's
  52 is its second-button size. It stays 56 so the one red button is as easy to hit as Save.
- **Rows with a reference or a void** are taller than 63, by one line each: the reference (S048) and
  "Voided: reason" (S049) are kept, the mockup's sample has neither.
- **Subtitle.** The phone keeps the attendant's name under "Sales", as before; the mockup's "Pump 1, 2:09 pm to
  now" is its own sample. The shift's nozzles and start time move to the shift screen in PR 4.
- **The switch and the summary card stay fixed** above the list, and only the list scrolls, so the count and
  sum stay in sight in a shift of 600 sales.
- The grey gear at the left is the development client's own tools bubble. It is not part of the app and is not in
  the phone build.

Found on the phone and fixed in this PR:

- Times read "05:30" on the phone but "5:30 am" in the tests, because the phone's Intl ignores the format asked
  for. Times are now worked out by hand from West Africa Time (UTC+1, no daylight saving), the same everywhere.
- On a voided sale, "Voided: Wrong amount" on the right pushed "5.263 L" onto a second line at 360 dp; the note
  now sits under the time.
- A screen reader heard a voided sale as if it were live, and never heard the reference; the row's label now
  carries both.

Pictures:

- Record a sale: `sell-attendant-360.png` (cash by naira, the price-change notice), `sell-litres-card-360.png`
  (by litres, card, reference), `sell-saved-360.png`, `sell-attendant-412.png`, `sell-saved-412.png`.
- Sales: `sales-list-360.png`, `sales-card-360.png` (the Card switch), `sales-void-form-360.png`,
  `sales-void-manager-360.png` (after two minutes, the manager's number and PIN), `sales-voided-360.png`,
  `sales-list-412.png`.
