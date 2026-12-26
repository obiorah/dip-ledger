# PR 6 Shift reports: phone against `measurements.json`

Taken on 26 Dec 2026 from the production bundle (`expo start --no-dev --minify`) on a vivo V2520 (720 px wide),
signed in as the manager (Tunde) at Sunrise Ikeja. Today is Saturday 26 December. Older days come from the local
API (`GET /shifts/reports`); the offline pictures were taken with the phone's link to the API and to PowerSync
removed (`adb reverse --remove`), which the app sees as no internet. 360 dp is density 320 (2 px a dp); 412 dp is
density 280 (1.75 px a dp). Sizes come from the phone's own layout dump (`uiautomator`), divided by the density.
The status bar is cropped off every picture. The grey gear on the left edge is Expo's developer tools button; it
is not part of the app and is not in the phone build.

## Pictures

| Screen                                            | 360 dp                        | 412 dp                        | Mockup                    |
| ------------------------------------------------- | ----------------------------- | ----------------------------- | ------------------------- |
| Yesterday (25 Dec), from the phone                | `reports-360.png`             | `reports-412.png`             | `10-reports.png`          |
| Yesterday's station card, a card difference       | `station-card-360.png`        | `station-card-412.png`        | `10-reports.png`          |
| Enter a terminal total (today and yesterday only) | `terminal-form-360.png`       | `terminal-form-412.png`       | none                      |
| Pick a day, the calendar                          | `calendar-360.png`            | `calendar-412.png`            | `11-calendar.png`         |
| An older day from the server (23 Dec)             | `past-day-360.png`            | `past-day-412.png`            | `12-past-day.png`         |
| A shift report of that day, read-only             | `past-report-360.png`         | `past-report-412.png`         | none                      |
| A day with no shift (16 Dec)                      | `empty-day-360.png`           | `empty-day-412.png`           | none                      |
| Offline, a day the phone does not hold (14 Dec)   | `past-day-offline-360.png`    | `past-day-offline-412.png`    | `13-past-day-offline.png` |
| Offline, a day the phone still holds (19 Dec)     | `past-day-phone-copy-360.png` | `past-day-phone-copy-412.png` | none                      |

## Sizes (`measurements.json` "pick a day", and the Switch of `10-reports`)

The mockup is 390 wide. The calendar's columns share the width (`flex: 1`), so they are 30 dp narrower at 360 dp
and 22 dp wider at 412 dp. The 360 dp widths below are worked out from that; the heights are the same at both sizes.

| Part                                 | Mockup             | Phone, 360 dp | Phone, 412 dp | Within 2 dp                         |
| ------------------------------------ | ------------------ | ------------- | ------------- | ----------------------------------- |
| Switch Today / Yesterday / Pick      | 358 x 56           | 328 x 56      | 379 x 56      | Yes (width follows the screen)      |
| One part of it                       | about 117 x 48     | 107 x 48      | 122 x 48      | Yes (height)                        |
| Weekday                              | 53 x 28, 14 sp/500 | 49 x 28       | 57 x 28       | Yes (height; width follows)         |
| Day                                  | 53 x 48, 17 sp/500 | 49 x 48       | 55 x 48       | Yes (height; width follows)         |
| Day, picked                          | ink, white 600     | the same      | the same      | Yes                                 |
| Day radius                           | 12                 | 12            | 12            | Yes                                 |
| Sheet radius, padding top/sides, gap | 20; 12/10; 12      | the same      | the same      | Yes                                 |
| Sheet padding at the bottom          | 20                 | 20 + 64       | 20 + 64       | No: see below                       |
| Cancel                               | not drawn          | 340 x 52      | 392 x 52      | Not in the pack; 48 dp check passes |

**The sheet's bottom padding, 84 against 20 dp.** Android draws the sheet under its navigation bar, and the app has
no safe-area library (it adds no dependency), so the sheet keeps the same fixed 64 dp allowance (`NAV_BAR_ROOM`) as
every screen of the app. Without it, Cancel sat under the navigation bar on the test phone.

## What differs from the mockup, on purpose

- **An older day is read-only.** Its station card lists each terminal and where the difference comes from, but has
  no "Enter a terminal total" and leaves out the sentence on where to enter one; README "Shift reports": entering a
  total stays on today and yesterday.
- **A day the phone still holds opens offline** with the notice "No internet: this is the copy of this day kept on
  this phone." (README: "Offline, show the phone's copy if it still holds that day"). It is read-only too.
- **The line under the day's title gives the count only** ("2 shifts, none still open."): each card's chip says
  whether a shift is closed, waiting or sent back.

## Found and fixed while picturing

- The station card's "Short by ₦12,000.00." ran over "From the day's terminal totals.": Android places a wrapped
  row wrongly under baseline alignment. A figure line with words under its label now lines up at the top
  (`ui.tsx` `Line`).
- At 360 dp a shift card broke "₦286,000.00" inside its digits. The sum no longer shrinks; the difference beside it
  wraps instead (`ShiftsScreen.tsx`).
- Cancel sat under the navigation bar (above).
