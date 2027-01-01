# Phone check: read-only and announcements (BR-SUB-03, BR-SUB-09, ADM-08)

For the PC with the USB phone ([station-device.md](station-device.md)). No new build is needed: there is no new native
module. About 15 minutes. Use the demo business, signed in on the phone as an attendant.

1. Settings on the phone shows version 0.2.0.
2. Open a shift and record one sale. Open the till too, if this person has one.
3. On the platform console, suspend the demo business. On the phone tap **Sync now**: Home says "No new shift or till" and whom to call.
4. Record another sale, a dip and an expense: each is saved, and after the sync it says "Everything is uploaded."
5. Turn on aeroplane mode, close the app completely and open it. Sign in: the notice is still there, and no button opens a shift or a till.
6. Still offline, close the open shift. Turn aeroplane mode off: the closing uploads.
7. Switch user to a manager: signing in works, and Shifts and Reports show the history.
8. On the console, end the suspension. On the phone tap **Sync now**, without signing out: a shift can be opened again.
9. On the console, publish an announcement for today. Tap **Sync now**: with no shift of their own open, the person sees one line on Home. A tap shows the text; the cross puts it away, also after a restart.
10. Open a shift: with another announcement published, nothing of it shows on Home, in the till or over a sale.

Write down the phone, the Android version and any step that went wrong.
