# Testing payments

## On a local stack, without Paystack

`pnpm --filter api paystack:fake` starts a stand-in that moves no money. It prints the three `PAYSTACK_…` lines for your
`.env`; restart the API and the worker after adding them. Its payment page has a Pay and a Refuse button, and it sends
signed webhooks to the local API. Type `failed`, `processing` or `lost_after` into it to choose what the next charge of a
saved card does.

Payments open only when the platform's legal name, address and TIN are set (ADM-09). Until the admin console exists, put
**test** values in the local database:

```sql
INSERT INTO platform_settings (key, value) VALUES
  ('legal_name', 'Test Platform Ltd'), ('legal_address', 'Test address'), ('tin', 'TEST');
```

## With Paystack's test mode, on the PC

Use **test** keys only, in `.env`, never in a commit, a chat or a screenshot.

1. In the Paystack dashboard, switch to Test mode. Copy the test secret key into `PAYSTACK_SECRET_KEY`. Leave
   `PAYSTACK_URL` empty.
2. Paystack must reach the local API. Open a tunnel to port 4000, and set the test webhook URL in the dashboard to
   `<tunnel>/billing/paystack/webhook`. Copy the webhook signing secret into `PAYSTACK_WEBHOOK_SECRETS`.
3. Set the test platform details as above, and restart the API and the worker.
4. Work through the table. Paystack lists its test cards under
   [Test payments](https://paystack.com/docs/payments/test-payments/).

| #   | Do this                                                                                                       | Expect                                                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 1   | As the owner of a trial business with 1 station, choose Starter, monthly, and pay with the reusable test card | Paystack's page asks ₦43,000.00. Billing shows Starter, active, and the card's last 4 digits. An invoice arrives by email |
| 2   | In the dashboard, send the same event again                                                                   | 200, and still one invoice                                                                                                |
| 3   | Choose a plan, close Paystack's page, and come back                                                           | Not paid. Choosing again works                                                                                            |
| 4   | Pay with a test card that is declined                                                                         | Not paid, with Paystack's reason                                                                                          |
| 5   | Add a station                                                                                                 | Within a minute the saved card is charged for the days left                                                               |
| 6   | Move `current_period_ends_at` into the past in the local database, and `billing_schedule.next_at` to now      | The renewal is charged once, with a new invoice                                                                           |
| 7   | Stop the tunnel, and repeat step 6                                                                            | The payment still counts: the worker asks Paystack itself                                                                 |
| 8   | Choose direct debit and approve it with the test bank details                                                 | Processing first, and active only when Paystack says it succeeded                                                         |
| 9   | Remove the card                                                                                               | It is gone from Billing, and the dashboard shows the authorisation as deactivated                                         |

### The keys in the console (ADR 0032)

With `DATABASE_KEYS_URL` and `PROVIDER_KEYS_ENCRYPTION_KEY` in `.env`, and test keys only:

| #   | Do this                                                                            | Expect                                                                                                              |
| --- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 10  | In the console, open Settings, then Payments, and save a made-up `sk_test_` key    | Refused; the key in `.env` stays in use                                                                             |
| 11  | Save the real test keys, with the webhook signing secret if the dashboard has one  | "Set on … by …, ends in …", mode Test, and an email to every admin                                                  |
| 12  | Copy the webhook address into the dashboard (with the tunnel's host), and pay once | The payment counts, and "Last webhook received" shows the time                                                      |
| 13  | Make a new test key in the dashboard, and save it                                  | Payments go on without a restart. Renewals use the saved card as before                                             |
| 14  | Try to save a live key                                                             | Refused: this is not the production server. Do not paste a real live key for this; type `sk_live_x` and `pk_live_x` |

Going live happens on production only. End every business that paid with a test card first: its plan would run on to the
end of the period it got for a test payment.

Write down what Paystack really answers for these four, which its documentation leaves open. Note too whether it accepts `GET /transaction?perPage=1`, which the console's check uses:

- `GET /transaction?perPage=100&page=1&from=<a moment>` (the check after a restore): whether `from` counts from when a payment was
  made, whether each has our `metadata`, and what a page after the last one holds. We expect an empty list. Six or more payments
  in test mode are enough, with `perPage=5`.
- `GET /transaction/verify/<a reference that does not exist>`: the HTTP status and `code`. We expect 400 with
  `transaction_not_found`, or 404.
- `POST /customer/authorization/initialize`: the name of the field with the page's address. We expect `redirect_url`.
- How often, and for how long, a webhook that got a 500 is sent again.
