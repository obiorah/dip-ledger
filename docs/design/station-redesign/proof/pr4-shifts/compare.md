# PR 4 Shifts, the shift screen and Open a shift: phone against `measurements.json`

Taken on 26 Dec 2026 from the production bundle (`expo start --no-dev --minify`) on a vivo V2520 (720 px wide),
signed in as the manager (Tunde) and the attendant (Musa) at Sunrise Ikeja. 360 dp is density 320 (2 px a dp);
412 dp is density 280 (1.75 px a dp). Sizes come from the phone's own layout dump (`uiautomator`), divided by the
density. The mockup is 390 wide, so widths at 360 dp are 30 dp less. The status bar is cropped off every picture.
The grey gear on the left edge is Expo's developer tools button; it is not part of the app and is not in the
phone build.

## Pictures

| Screen                              | 360 dp                     | 412 dp                                                  | Mockup                 |
| ----------------------------------- | -------------------------- | ------------------------------------------------------- | ---------------------- |
| Shifts, manager (Waiting, Open tab) | `shifts-manager-360.png`   | `shifts-manager-412.png`, `shifts-manager-412-open.png` | `06-shifts.png`        |
| Shifts, attendant (no tabs)         | `shifts-attendant-360.png` | `shifts-attendant-412.png`                              | `06-shifts.png`        |
| Shift screen, open shift            | `shift-open-360.png`       | `shift-open-412.png`, `shift-open-412-more.png`         | `14-manager-shift.png` |
| Shift screen, waiting for you       | `shift-waiting-360.png`    | `shift-waiting-412.png`, `shift-waiting-412-decide.png` | `05-review.png`        |
| Open a shift, manager               | `open-manager-360.png`     | `open-manager-412.png`                                  | `15-open.png`          |
| Open a shift, reason box            | `open-reason-360.png`      | `open-reason-412.png`                                   | `15-open.png`          |

## Shift screen, waiting (`measurements.json` "review")

| Part               | Mockup          | Phone, 360 dp | Phone, 412 dp | Within 2 dp     |
| ------------------ | --------------- | ------------- | ------------- | --------------- |
| Difference         | 225 x 30, 24/30 | 264 x 30      | 263 x 30.3    | Yes (height)    |
| Chip, waiting      | 122 x 28        | 122.5 x 29    | 124.6 x 29.1  | Yes; see below  |
| Comment field      | 358 x 56        | 328 x 56      | 379 x 56.6    | Yes (height)    |
| Approve, Send back | 174 x 56        | 159 x 56      | 184.6 x 56    | Yes (height)    |
| Line, total line   | 358 x 89, x 43  | -             | -             | PR 6, see below |

## Shifts cards (`measurements.json` "manager home", the shift card)

| Part                   | Mockup    | Phone, 360 dp | Phone, 412 dp | Within 2 dp   |
| ---------------------- | --------- | ------------- | ------------- | ------------- |
| Shift card, one nozzle | 358 x 121 | 328 x 125.5   | 379 x 125.7   | No; see below |
| Chip, open             | 73 x 28   | 74.5 x 29     | -             | Yes           |
| Open a shift, footer   | 358 x 56  | 328 x 56      | 379 x 56      | Yes (height)  |

Reasons for differences:

- **Widths** scale with the screen: every part spans the screen less 16 dp a side, as in the mockup; two buttons
  side by side share it with a 12 dp gap.
- **Difference width** is the words: the app says "Short by ₦2,400.00." (the wording the web settled), the mockup
  a shorter figure. The height is 30, as in the pack, with no font padding added on Android.
- **Chip width** at 412 dp is 0.6 dp over: Inter on Android sets "Waiting for you" a little wider than the browser.
- **Shift card height** is 4.5 dp over. The pack measured the card on Home; the card on Shifts has the same three
  lines (name and chip, nozzles and times, money and difference), and each Android text line is about 1.5 dp
  taller than the browser's 20.3 px. A card with two nozzles or "Totals are entered when this shift closes." is
  taller again, by its extra line.
- **Line and total line** belong to the shared report body (`ReportBody`), which PR 6 redoes with the shift
  reports. Its meters still show as typed ("1052.50") and its litres as "0 litres"; PR 6 moves them to
  `formatMeter` and `formatVolume`. (Correction, 26 Dec: PR 6 left the old layout; the review fixes, part A,
  move it to 05-review's Meters, Money and Counts and approvals, see `../review-a/compare.md`.)

## Against the mockups

- `06-shifts`: cards by Waiting, Open and Closed with counts for managers and owners; the attendant sees their own
  shifts without tabs. Open a shift is in a fixed footer above the bottom bar. Matches.
- `05-review`: the difference with its mark, the chip under it, then one short line; Approve and Send back
  level in a fixed footer, both 56 tall; the comment field before them. Matches.
- `14-manager-shift`: close. "Not counted yet" is 18 sp, smaller than the mockup's figure size, because it is
  words, not money. "Mark meter as seen" is left out: it is not a button in the app today, and this redesign
  adds no new actions. The Meters list shows each nozzle's opening meter, as the screen does today, without the mockup's
  price and litres; adding them is a suggestion for later, not part of this PR.
- `15-open`: the reason in an amber box with the four reasons one to a row and the note under them; Open shift
  in a fixed footer. Matches.
