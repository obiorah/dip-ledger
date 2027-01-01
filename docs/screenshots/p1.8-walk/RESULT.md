# P1.8 walk, 1 Jan 2027

The built web app, API and worker on a local stack, with the fake Paystack, at 1440 and 390 px. Passed at both widths; no
page was wider than the screen.

| #   | Step                                                           | Result                                               |
| --- | -------------------------------------------------------------- | ---------------------------------------------------- |
| 1   | A new business signs up, with a code by email                  | Lands in the setup wizard                            |
| 2   | Sets up details, a station, a tank with dip chart, pump, price | Each step saved                                      |
| 3   | Adds a 4th station during the trial                            | Refused: up to 3 stations, with the way to the plans |
| 4   | Pays for Starter, 3 stations, with a card                      | ₦129,000.00 with VAT, and an invoice                 |
| 5   | An attendant opens a shift                                     | Accepted                                             |
| 6   | The renewal's charge is refused                                | "Your plan is not paid", with the last day to pay    |
| 7   | The 7 days end, with the shift still open                      | Read-only on every page; a new price is refused      |
| 8   | The attendant closes the shift                                 | Closed                                               |
| 9   | The owner pays what is open                                    | ₦129,000.00, and a second invoice                    |
| 10  | A new price and a new shift                                    | Both accepted, 4 seconds after paying                |

Browser errors: only the two refusals of steps 3 and 7.

What was not real:

- There is no phone in the cloud. Steps 5, 8 and 10 send what the station app sends, to the same address
  (`POST /sync/upload`), as an attendant signed in on a registered device.
- Time was moved by changing the dates of the subscription in the local database (steps 6 and 7).
- Paystack was the local fake. The walk with its test mode is in `docs/PAYSTACK-TESTING.md`.
