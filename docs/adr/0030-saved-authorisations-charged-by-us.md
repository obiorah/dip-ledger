# ADR 0030: Dip Ledger charges saved authorisations itself, not Paystack Subscriptions

Date: 1 Jan 2027. Status: accepted (direction given by the CTO in the P1.8 prompt). Serves BIL-02, BIL-04 to BIL-07,
BIL-10 and BR-SUB-02 to BR-SUB-05.

## Decision

BIL-02 allows Paystack subscriptions or saved authorisations. We save the authorisation (a card, or a direct debit
mandate) and charge it ourselves. Our amount changes with the number of stations, proration, volume discount, coupons and
plan versions. With its subscriptions Paystack runs the schedule and does not retry a failed charge; with charge
authorization the schedule and the retries are ours ([recurring payments](https://paystack.com/docs/payments/recurring-charges/)).

## How it works

- **A bill** is what is owed (`billing_bills`): open, then paid or void. **A payment** is one try at collecting it
  (`billing_payments`). **An invoice** is made in the transaction that marks the bill paid.
- **No double charge.** A try is committed with its own reference before Paystack is called. A partial unique index allows
  one try under way per bill, and changes to one business's billing take turns on an advisory lock.
- **No answer means unknown.** The try stays under way and is looked up by reference. It ends as failed only when Paystack
  says it has no such transaction, five minutes or more after we sent it.
- **Only two things mark a payment:** a signed webhook, or our own verify call. The page the customer comes back to only
  makes us ask. Amount, currency and reference must match; otherwise the payment is a `mismatch`, nothing is activated,
  and no more automatic charges are made for that bill.
- **Order does not matter.** A success is final; a later failure is ignored; a success after a failure still counts. A
  success for a bill already paid or void is kept as `surplus` for the platform admin. Nothing is refunded by itself.
- **The state follows the dates.** `subscriptionState` (packages/domain) works out trial, grace and read-only from the
  dates at the moment of asking, so a late worker never leaves a business open or closed too long.
- **The worker finds due work** in `billing_schedule`, a platform table with a tenant id and a time. It then works inside
  `withTenant` like everything else. No BYPASSRLS.
- **Webhooks find their business** from the reference, which contains the tenant id. The signature is checked on the raw
  bytes first. We keep the event's name and id, not its body, because the body holds the authorisation code.
- **Authorisation codes** are encrypted with AES-256-GCM, bound to the tenant (`BILLING_ENCRYPTION_KEY`). They are in no
  log, audit entry or answer to a browser. Card numbers are typed on Paystack's page and never reach us.
- **Invoice numbers** come from a one-row counter, raised in the invoice's own transaction. A trigger allows only +1.
  Nobody can pay until the legal name, address and TIN are in the platform settings.
- **VAT** is added on top as its own line (product owner, 1 Jan 2027), at the dated rate in `vat_rates`.

## Read-only

`apps/api/src/billing/read-only-access.ts` lists every write endpoint and every synced table as allowed or blocked. A
write that is not listed is refused, and a test fails until it is listed. A device counts as knowing only from the sync
in which its app said it understands `read_only`. What it recorded earlier is accepted and flagged.

## Paystack fields we use

Read on 1 Jan 2027 through a search of Paystack's documentation, because the cloud machine cannot open paystack.com, and
from the types in its npm SDK 1.2.2.

| Call                                                                                       | Fields                                                                                                     | Page                                                                          |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `POST /transaction/initialize`                                                             | `email`, `amount` (kobo), `currency`, `reference`, `callback_url`, `channels`; answer `authorization_url`  | [Transactions](https://paystack.com/docs/api/transaction/)                    |
| `POST /transaction/charge_authorization`                                                   | `email` (the one the authorisation was made with), `amount`, `currency`, `reference`, `authorization_code` | [Recurring charges](https://paystack.com/docs/payments/recurring-charges/)    |
| `GET /transaction/verify/:reference`                                                       | `data.status`, `amount`, `currency`, `reference`, `channel`, `gateway_response`, `authorization`           | [Verify](https://paystack.com/docs/payments/verify-payments/)                 |
| `POST /customer/authorization/initialize`, `GET /customer/authorization/verify/:reference` | `channel: direct_debit`, `redirect_url`, `active`, `authorization_code`                                    | [Direct debit](https://paystack.com/docs/payments/direct-debit/)              |
| `POST /customer/authorization/deactivate`                                                  | `authorization_code`                                                                                       | [Customers](https://paystack.com/docs/api/customer/)                          |
| Webhook                                                                                    | `Paystack-Signature: t=…,v1=<key id>:<hex>`, HMAC-SHA512 of `t.body`                                       | [Webhooks](https://paystack.com/docs/v2/developer-tools/integration/webhooks) |

**Still to be confirmed in test mode** (docs/PAYSTACK-TESTING.md): the answer for an unknown reference, the
`redirect_url` name in the mandate's answer, and how often a webhook is sent again.

ADR 0032 adds the mode, test or live, to authorisations, mandates and payments, and lets the keys be set in the console.

## Added on 1 Jan 2027: what was paid for goes along with the payment

A database that is put back to an earlier moment does not know the payments made after it, and would charge the saved card again. So:

- Each payment carries its bill in Paystack's `metadata`, encrypted with `BILLING_ENCRYPTION_KEY` and bound to the business and the
  reference. Paystack cannot read it, and nobody else can write one.
- `restore.sh` sets `paystack_unchecked_since` in `platform_settings`. While it is there, nobody is charged, reminded or made
  read-only, and no payment can be started (`PAYMENTS_BEING_CHECKED`).
- `AfterRestore` asks `GET /transaction` for everything since the last payment we know, a day earlier to be safe, books what is
  missing in the order it was paid, and takes the mark away. `restore.sh` runs it, and the worker until it has succeeded.
- A payment that cannot be booked (no note, or a plan that is gone) makes us forget the saved card, and is named in the log and the audit.
- A webhook about a payment we do not know is booked in the same way. If its bill was paid again meanwhile, it is a surplus.

Invoice numbers are given again in the order of payment. They are the same as before, unless a bank transfer was marked as
paid after that moment.

## Consequences

- We own the retry days (0, 3 and 6) and the charge for changes in a period.
- Losing `BILLING_ENCRYPTION_KEY` means every customer adds their card again.
- Paystack can be replaced behind `src/billing/paystack.ts`.
