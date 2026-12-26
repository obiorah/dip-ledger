# Review fixes, part A: the changed screens on the phone

Taken on 26 Dec 2026 from the production bundle (`expo start --no-dev --minify`) on a vivo V2520 (720 px wide),
signed in as the manager (Tunde) at Sunrise Ikeja. 360 dp is density 320 (2 px a dp); 412 dp is density 280
(1.75 px a dp). The status bar is cropped off every picture. The grey gear on the left edge is Expo's developer
tools button; it is not part of the app and is not in the phone build.

## Pictures

| Fix                                   | Screen                        | 360 dp                                                               | 412 dp                                   |
| ------------------------------------- | ----------------------------- | -------------------------------------------------------------------- | ---------------------------------------- |
| A1, A3: the shift report as 05-review | Shift screen, waiting for you | `report-360.png`, `report-360-money.png`, `report-360-terminals.png` | `report-412.png`, `report-412-money.png` |
| A2: Sign in at 360 dp                 | Sign in                       | `signin-360.png`, `signin-360-error.png`                             | `signin-412.png`, `signin-412-error.png` |
| A2: a wrong PIN's error in the footer | Locked                        | `locked-360-error.png`                                               | -                                        |

## What each picture shows

- **A1, Meters, Money, Counts and approvals.** The difference shows once, at the top ("Short by ₦2,400.00"),
  with the chip under it. Meters: the pump and product, litres on the right; "1,052.5 to 1,092.5" and the value;
  "at ₦960.00"; then "Pump tests, not sold". Money: Sales by the meters, Card and Transfer, a dark rule, Expected
  cash in bold, then Declared cash. Counts and approvals: each count with its time and its difference. The card
  terminals card keeps "Enter a terminal total" under the report.
- **A3, times written by hand.** "20 Dec, 8:42 am to 20 Dec, 8:43 am" and "Count 1, 20 Dec, 8:43 am" come from
  `formatLagos` / `formatLagosIn`, the date shown because the shift is of another trading day.
- **A2, Sign in at 360 dp.** Every key of the PIN pad and the Sign in button are in view without scrolling. The
  wrong-PIN error sits in the fixed footer above Sign in, so it stays in view. While it shows at 360 dp, "New
  here? Use your invite code" is under the fold of the scrolled part and comes into view with a swipe; at 412 dp
  it stays in view. Locked shows its error in the same place, above Unlock.
