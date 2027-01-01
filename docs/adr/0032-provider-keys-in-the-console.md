# ADR 0032: the Paystack and ZeptoMail settings are set in the platform console

Date: 1 Jan 2027. Status: accepted (asked for by the product owner, approved with limits by the CTO, 1 Jan 2027). Serves
ADM-09 and NFR-05. Changes architecture rule 8 and hard rule 9, which kept every secret in environment settings.

## Decision

A platform admin sets the Paystack keys and the ZeptoMail details on the console's Settings page. Only these two. The
encryption keys, database passwords, `BETTER_AUTH_SECRET` and `PAYSTACK_URL` stay in the environment and are never shown
there: whoever can change that address could redirect payments.

## Who can do what

| Role                     | `provider_settings`                               | `provider_status` |
| ------------------------ | ------------------------------------------------- | ----------------- |
| `app_user` (tenant code) | nothing                                           | nothing           |
| `app_console`            | adds a row; reads every column except the secret  | reads             |
| `app_keys` (new)         | reads; writes a secret again when the key changes | reads and writes  |

`app_keys` can reach no other table. The API and the worker connect as it (`DATABASE_KEYS_URL`) in one class,
`ProviderKeys`. CI checks all three roles (`packages/db/src/rls-check.ts`).

## How it works

- **Each change is a new row**, and the latest is in use. Nothing is changed or deleted, so going back is another new row.
- **Secrets are write-only**, encrypted with AES-256-GCM and bound to their row, with `PROVIDER_KEYS_ENCRYPTION_KEY`. That
  is not `BILLING_ENCRYPTION_KEY`. The page shows the last four characters, who set it and when.
- **Saving** needs the password and a code from the code app that was not just used. Five wrong tries lock the account for
  15 minutes, as at the sign-in. Then the provider is asked whether it takes the value. Only after a yes is the row written
  and used. It is logged, and every admin gets an email through the settings of before the change. Where those no longer
  work, the email goes through the new ones.
- **Going back** to the one before is possible for 7 days, with the same checks.
- **Other processes** read the settings again every 20 seconds.
- **Webhooks** signed with a former key count for 7 days more.
- **Without settings in the console** the environment's are used, and the page says so. If a secret cannot be decrypted,
  email falls back to the environment's server and nothing is charged.

## Test and live

- The mode is read from the key. Each saved authorisation, mandate and payment records it. A bank transfer has none.
- A saved card is found and charged only in its own mode. Going live therefore starts with no saved cards.
- A test payment still open when payments go live pays for nothing, whoever reports it. A webhook signed with a test key
  cannot settle a live payment, nor the other way round.
- A live payment still open after going back to test is asked about with the live key, because it is real money.
- A live key is refused unless `APP_ENVIRONMENT` is `production`. That holds when reading too, so a copy of production's
  database on staging charges nobody. The switch to live asks for the word LIVE.

## Changing the encryption key

1. Put the new key first and the old one after a space in `PROVIDER_KEYS_ENCRYPTION_KEY`. Restart the API and the worker.
2. Run `pnpm platform:admin reseal-keys`.
3. Take the old key out and restart again.

## Two things beyond the request

- **A webhook signing secret** has a field. Paystack now signs with a separate secret
  ([webhooks](https://paystack.com/docs/v2/developer-tools/integration/webhooks)); signing with the secret key is the old
  way. Where the field is empty, the secret key is used.
- **`ZEPTOMAIL_URL`** points to a local stand-in, as `PAYSTACK_URL` does. It is ignored in production.

## Still open

ZeptoMail's documentation names `smtp.zeptomail.com` with port 587 (TLS) or 465 (SSL) and the user name `emailapikey`
([SMTP](https://www.zoho.com/zeptomail/help/smtp-api.html)); read through a search, as the cloud machine cannot open
zoho.com. Only that server can be chosen. An account in another data centre may have another address: if so, it is added to
`ZEPTOMAIL_HOSTS` in `packages/contracts/src/platform.ts`.
