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

Write down what Paystack really answers for these three, which its documentation leaves open:

- `GET /transaction/verify/<a reference that does not exist>`: the HTTP status and `code`. We expect 400 with
  `transaction_not_found`, or 404.
- `POST /customer/authorization/initialize`: the name of the field with the page's address. We expect `redirect_url`.
- How often, and for how long, a webhook that got a 500 is sent again.
