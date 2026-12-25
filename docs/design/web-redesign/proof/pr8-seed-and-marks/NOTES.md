# Seed --today on a new database, and drawn marks

## 1. `pnpm db:seed --today` on an empty database

Run on 25 Dec 2026 against a new database (`dipledger_fresh`, since dropped) with its own API on port 4001:
`pnpm db:migrate`, `pnpm db:seed`, then `pnpm db:seed --today`.

- Before: `--today` stopped at "Musa Ibrahim's shifts was rejected: PERMISSION_DENIED Missing permission shift.open",
  because the normal seed dated Musa's and Tunde's roles at the moment it ran.
- Now the normal seed dates every demo person's membership and roles from 1 Dec 2026, 05:00 UTC (`DEMO_SINCE` in
  `packages/db/scripts/seed-people.ts`). The permission check is unchanged.
- `--today` added the whole day: Halima closed with no difference, Musa short ₦6,500 (opening meter +12.5 L),
  Chidi short ₦15,000, Emeka open since the day before, Funke open, POS 1 ₦558,000 against ₦570,000.
- In the database: 12 uploads applied, 0 rejected; shifts 2 open, 1 closed, 2 waiting for a decision; every role and
  membership dated 2026-12-01 05:00Z. A second `--today` printed "Nothing added."

## 2. ▼ ▲ ✓ ● drawn in the shared `Mark`

The four marks are small inline SVGs, 0.62 em square, on the text's baseline, `aria-hidden` and not focusable.
Any other mark (↩) stays text.

`cards.txt` and `cards-1440.png`, `cards-1200.png`, `cards-390.png`: owner, demo data of 25 Dec.

| Width | Sales value | Litres sold | Cash difference ("▼ Short ₦21,500.00") | Open shifts |
| ----- | ----------- | ----------- | -------------------------------------- | ----------- |
| 1440  | 25 px       | 25 px       | 24.1 px, ▼ 15 × 15 px                  | 25 px       |
| 1200  | 25 px       | 25 px       | 25 px                                  | 25 px       |
| 390   | 25 px       | 25 px       | 25 px                                  | 25 px       |

`cards-long-*.png` and `cards-long.txt`: the long figures (₦1,234,567.89 short and the others) still fit at
1401, 1400, 1131, 561 and 360 px.

## 3. Every page, main 15c7177 beside this PR

`two-builds/`: owner and manager, 1440 and 390 px, including `staff--manage` and `station--change`.
`compare.json` lists the changed pixels per view; the page-head clock is masked.

Changed outside the clock, 8 views, all intended: Home and Shifts for owner and manager at 1440 and 390, where
▼ ✓ ● are now drawn at the size of the words. Every other page and inner view is unchanged.
