# Phone check: read-only and announcements, result (2 Jan 2027)

The check in [PHONE-CHECK-READ-ONLY.md](../../PHONE-CHECK-READ-ONLY.md) (BR-SUB-03, BR-SUB-09, ADM-08), on the
local stack and the demo business.

Phone: vivo V2520, Android 16, app 0.2.0 (development build over USB). Attendant Musa Ibrahim, manager Tunde Bakare.

| Step                                                                                          | Result                                                                                        | Picture                                                                  |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 1. Settings shows 0.2.0                                                                       | Passed                                                                                        | [01](01-settings-0.2.0.png)                                              |
| 2. Shift open, one sale                                                                       | Done (Musa's shift was already open; sale ₦5,000 on Pump 2 B)                                 | none                                                                     |
| 3. Suspend, Sync now: "No new shift or till" and whom to call                                 | Passed                                                                                        | [03](03-suspended-notice.png)                                            |
| 4. Sale, dip and expense saved and uploaded                                                   | Passed (sale and expense as Musa; the dip as Tunde, because an attendant may not record dips) | [04](04-everything-uploaded.png)                                         |
| 5. Offline, app closed and opened, sign in: notice stays, no open button                      | Passed                                                                                        | [05](05-offline-restart-notice.png)                                      |
| 6. Offline close, then back online: the closing uploads                                       | Passed (status on the server: waiting for approval)                                           | [06](06-closed-offline.png)                                              |
| 7. Manager signs in; Shifts and Reports show the history                                      | Passed                                                                                        | [07 shifts](07-manager-shifts.png), [07 reports](07-manager-reports.png) |
| 8. Suspension ended, Sync now without sign-out: a shift can be opened                         | Passed                                                                                        | [08](08-open-a-shift-again.png)                                          |
| 9. Announcement: one line, a tap shows the text, the cross puts it away, also after a restart | Passed                                                                                        | [09](09-announcement-text.png)                                           |
| 10. Own shift open: a second announcement shows nowhere (Home, till, cart, payment)           | Passed (Tunde, whose shift and till were already open)                                        | [10](10-own-shift-no-announcement.png)                                   |

Differences from the written steps:

- Offline was made by removing the USB port forwards to the API, PowerSync and MinIO, not by aeroplane mode,
  because this computer reaches the internet through the phone.
- Home says "Cannot reach the server" for up to about a minute after a sign-in, unlock or restart, until the first
  sync. This is not a failure of a step, but it can worry a user.
- The demo figures in step 6 (meters, cash) were made up for the check.
