# Session 1 phone walk, 30 Dec 2026 (P1.4 fixes and P1.6 expenses)

Demo built from `main` at 8e38f45 and started once. The phone was a real Android phone over USB. The web was the built app, signed in as the owner.
Photo thumbnails are blurred. The status bar is cropped.

| Item                                               | Result                                                                                                                                                                                                  | Pictures                                                                                                                   |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| A delivery and its saved message                   | Pass. WB-3013: 1,003.2 L received; the server row matches                                                                                                                                               | `phone-delivery-saved-message`                                                                                             |
| A dip with a photo taken offline                   | Pass. Tank 1 opening, 1311 mm = 23,598.0 L; the server dip matches and the photo is stored after reconnecting                                                                                           | `phone-dip-photo-offline`, `phone-dip-saved-offline`                                                                       |
| The Home line while a photo waits                  | Pass. "Records are uploaded. 1 photo is waiting to be sent."                                                                                                                                            | `phone-home-photo-waiting`                                                                                                 |
| Expense from shift cash, online, with a photo      | Pass. ₦3,500 Cleaning, approved at once (under ₦20,000); the receipt is stored                                                                                                                          | `phone-expense-shift-cash-form`, `phone-expense-shift-cash-saved`                                                          |
| Expense from till cash, offline, with a photo      | Pass. ₦1,200 Transport, "Not sent yet" while offline, sent on reconnecting; the receipt is stored                                                                                                       | `phone-expense-till-cash-offline-form`, `phone-expense-till-cash-offline-saved`                                            |
| One expense approved after the close (EXP1-03)     | Pass. ₦25,000 waited for approval; the shift closed short ₦25,000; the owner approved it. A new record shows a ₦0 difference after expenses; the count was not changed; the shift then closed by itself | `phone-shift-close-expense-waiting`, `phone-shift-closed`, `web-shift-after-expenses-1440`, `web-shift-after-expenses-390` |
| The phone Expenses screen                          | Pass                                                                                                                                                                                                    | `phone-expenses-list`                                                                                                      |
| The web Expenses page (owed for PR 4, #146)        | Pass                                                                                                                                                                                                    | `web-expenses-1440`, `web-expenses-390`                                                                                    |
| The Tanks dip "Photo" button (owed for PR B, #137) | Pass                                                                                                                                                                                                    | `web-tanks-dip-photo-1440`, `web-tanks-dip-photo-390`                                                                      |
| "Less transfer sales −₦…" on one line (item 3)     | Pass. One line at 390 px; the phone shows "Transfer ₦120,000.00" on one line                                                                                                                            | `web-money-line-transfer-390`, `phone-money-line-transfer`                                                                 |
| The 30-day trend fix (#154)                        | Pass. A bar beyond the scale is cut and shown in the legend; a day with no sales gets an arrow                                                                                                          | `web-tanks-trend-1440`, `web-tanks-trend-390`                                                                              |

## Findings

- The web shift panel and shift report still use the difference at the close for three texts after an expense is approved later:
  - the heading "Short ₦25,000.00", with "Within the limit, so the shift closed by itself";
  - the count line;
  - "Attendant shortage, uncharged".

  The figures after expenses are right. A fix PR follows.

- The phone expense form repeats names: "My till cash" ×2 and "Shift cash of Emeka Obi" ×2. They come from old open shifts and tills in the demo data, and nothing tells them apart.
- In the delivery list, an over delivery reads "Short −3.2 L". Step 3 of the delivery says "Over".
- Home says that a photo is waiting twice.
- Under heavy PC load, a PowerSync checkpoint took 69 s, more than the app's 30 s limit. The first sync said "Could not sync"; the next one worked.
