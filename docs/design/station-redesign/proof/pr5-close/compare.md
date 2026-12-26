# PR 5 Close a shift: phone against `measurements.json`

Taken on 26 Dec 2026 from the production bundle (`expo start --no-dev --minify`) on a vivo V2520 (720 px wide),
signed in as the manager (Tunde) at Sunrise Ikeja, closing Emeka Obi's open shift (not saved) and recounting
Musa Ibrahim's shift that was sent back. 360 dp is density 320 (2 px a dp); 412 dp is density 280 (1.75 px a dp).
Sizes come from the phone's own layout dump (`uiautomator`), divided by the density. The mockup is 390 wide, so
widths at 360 dp are 30 dp less. The status bar is cropped off every picture. The grey gear on the left edge is
Expo's developer tools button; it is not part of the app and is not in the phone build.

## Pictures

| Screen                                   | 360 dp                                           | 412 dp                                           | Mockup         |
| ---------------------------------------- | ------------------------------------------------ | ------------------------------------------------ | -------------- |
| Step 1, Closing meters                   | `close-360-meters.png`                           | `close-412-meters.png`                           | `04-close.png` |
| Step 2, Count the cash, One total        | `close-360-cash.png`                             | `close-412-cash.png`                             | `04-close.png` |
| Step 2, By notes, then Coins and Counted | `close-360-notes.png`, `close-360-notes-sum.png` | `close-412-notes.png`, `close-412-notes-sum.png` | `04-close.png` |
| Step 3, Check the figures                | `close-360-check.png`                            | `close-412-check.png`                            | `17-check.png` |
| Recount, step 1 of 2 (a totals shift)    | `close-360-recount.png`                          | `close-412-recount.png`                          | none           |

## Sizes (`measurements.json` "close shift", and `04-close`, `17-check`)

| Part                        | Mockup    | Phone, 360 dp | Phone, 412 dp | Within 2 dp                    |
| --------------------------- | --------- | ------------- | ------------- | ------------------------------ |
| Step bar, one part          | 115 x 6   | 105 x 6       | 122 x 5.7     | Yes (width follows the screen) |
| Field with its label        | 358 x 97  | 328 x 84      | 379 x 84      | No: see below                  |
| Switch One total / By notes | 358 x 56  | 328 x 56      | 379 x 56      | Yes                            |
| Large difference            | 24/30     | 294 x 30      | 345 x 30.3    | Yes (height)                   |
| Close shift                 | 358 x 56  | 328 x 56      | 379 x 56      | Yes                            |
| Change the figures          | 358 x 50  | 328 x 52      | 379 x 52      | Yes                            |
| Note row: field, sum        | not drawn | 112 x 57, 112 | 163 x 58, 112 | Not in the pack                |

**Field with its label, 84 against 97 dp.** The field is the shared `Field` from PR 1, 56 dp tall with its label above,
as on every other screen of the app (Open a shift, the comment on the shift screen). The close mockup draws a taller
box, 66 dp, for the cash only. Keeping one field height was chosen over a second field; the 48 dp check holds either way.

## What differs from the mockup, on purpose

- **The words of the money lines** are the app's own and the same as on the shift screen (Card, Transfer, Expected cash,
  Declared cash), not the mockup's "Less card sales" and "Cash counted": one set of words for the same figures.
- **No Difference line at the bottom of step 3.** The large difference at the top says it, with ▼ or ▲. A signed
  "-₦500.00" would need a second way of writing money, which the app does not have.
- **Nozzle names in full** ("Pump 3 A · PMS (petrol)", not "1A, PMS"), as the web settled.
- **No "Fill in a sample count" button**: README section 1, mockup only.
- **Step 3 started 6 dp down** when step 2 had been scrolled; found in these pictures and fixed (each step starts at its top).
