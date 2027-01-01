# Testing email

Locally every email goes to Mailpit (`SMTP_URL`), and nothing is sent. The steps below send real emails from a real
ZeptoMail account, on the PC. Use a token made for this test only, never in a commit, a chat or a screenshot.

1. In ZeptoMail, verify the sender's domain and make a Send Mail token for a test agent. Note the server, the port and the
   user name its SMTP page shows.
2. Check that `.env` has `DATABASE_KEYS_URL` and `PROVIDER_KEYS_ENCRYPTION_KEY`, and that `ZEPTOMAIL_URL` is empty. Run
   `pnpm db:migrate` and restart the API and the worker.
3. In the console, open Settings, then Email, and work through the table.

| #   | Do this                                              | Expect                                                                                               |
| --- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 1   | Fill in the details with a wrong token, and save     | Refused, "Nothing was changed". The email settings on the server stay in use                         |
| 2   | Save with the right token                            | "Set on … by …, ends in …". The email about the change is in Mailpit, as it went the old way         |
| 3   | Press "Send me a test email"                         | It arrives in your own inbox from the sender you set; "Last email sent" shows the time               |
| 4   | Save a sender on a domain ZeptoMail has not verified | Saved, as ZeptoMail checks the sender only on sending. The test email fails and "Last failure" shows |
| 5   | Press "Go back to the one before"                    | The details of step 2 are in use again                                                               |
| 6   | Invite somebody to a business                        | The invitation arrives through ZeptoMail within a minute, without a restart                          |

If ZeptoMail shows another server than `smtp.zeptomail.com`, write it in the task report: it has to be added to the list
(ADR 0032).
