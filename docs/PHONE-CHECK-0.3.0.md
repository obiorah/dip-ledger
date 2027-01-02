# Phone check: station app 0.3.0

For the PC session: one check of everything new in 0.3.0, on a real phone over USB ([station-device.md](station-device.md)). Making
the build takes 10 to 30 minutes of waiting, before the check. The check itself is at most **40 minutes**.

**You need:** the phone with the old app, the PC with the demo data, and a Bluetooth receipt printer if there is one. For the
speed, a phone with 2 GB of memory and Android 8 counts; write down which one you used.

## A. Make the build (once, before the check)

1. `git checkout main`, `git pull`, `pnpm install`. Nothing may be changed in the folder.
2. `eas login`, then `pnpm --filter station apk`. It prints the commit, sends the code to Expo and prints a link. Nothing is set by
   hand: the profile `phone-check` in `apps/station/eas.json` has the addresses.
3. From the page of that link take **two** files: the APK, and under "Build artifacts" `index.android.bundle.map`. Put both in one folder
   named after the version and the commit, such as `0.3.0-1a2b3c4d5e6f`. Without the map nobody can read the places in an error report.

This build holds its own code, so it does **not** need Metro (`pnpm dev` may run it; the phone does not use it). It talks to the PC over
the USB cable only.

## B. Put it over the old app: unsent records stay (5 minutes)

Android keeps the data of an app when a new version with the same name and the same signature goes over it. Both versions are
`com.dipledger.station`, and Expo signs both with the same key. The records, the ones still to send, the registration of the phone and the
offline PINs are all in that data.

**Never remove the old app first, and never tap "Clear storage": both delete what was not sent.**

| Do                                                                                                                   | You must see                                                          |
| -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 1. Start the API, web and PowerSync. Map the ports as in station-device.md, and also `adb reverse tcp:4040 tcp:4040` | Home on the old app says "Online"                                     |
| 2. As Musa Ibrahim (0003, PIN 1234) open a shift. Switch on aeroplane mode. Sell 3 times                             | "… changes waiting to upload". Write the number down                  |
| 3. `adb install -r <the APK>`                                                                                        | "Success"                                                             |
| 4. Still in aeroplane mode, open the app and sign in                                                                 | The same shift, the 3 sales, the same number waiting; Settings: 0.3.0 |
| 5. Aeroplane mode off, **Sync now**                                                                                  | "Everything is uploaded." On the web each sale is there once          |

If step 3 says `INSTALL_FAILED_UPDATE_INCOMPATIBLE`, the old app has another signature. Stop: do not remove it. Connect the old app, let it
upload everything until nothing waits, and only then remove it, install the new one and register the phone again.

## C. Speed (5 minutes)

| Do                                                                                              | You must see                                           |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| 6. Sign out. `pnpm --filter station phone-check start`                                          | Five times, and "PERF-2 … PASSED": each under 4,000 ms |
| 7. `pnpm --filter station phone-check sales`. Sell 10 times at the pump, 10 in the shop. Ctrl+C | "20 sales. PERF-1 … PASSED": each under 300 ms         |

Write the slowest of each down. Use the shop sales for part D. Kemi Adebayo (0007, PIN 8642) is the cashier.

## D. The till, receipts and terminals (10 minutes)

| Do                                                                                                          | You must see                                                                          |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 8. Print the receipt of one sale, or show it                                                                | A QR code with the receipt number                                                     |
| 9. Aeroplane mode on. **Take a return**, **Scan the receipt**, scan that code                               | The sale opens, without a connection. Any other QR code says it is not from a receipt |
| 10. Type the number of the receipt instead                                                                  | The same sale                                                                         |
| 11. Aeroplane mode off. **Close the till**: count the cash, type `POS 1` with ₦500 less than the card sales | The difference, before you close                                                      |
| 12. On the web, the till's report and the card report                                                       | The same difference, once. It is under alerts too                                     |
| 13. Open and close another till with **No slip to enter**                                                   | "Not entered" on the web, never 0.00                                                  |
| 14. As Tunde Bakare (0002, PIN 2468) enter a day total of a terminal again, with another amount             | It asks why. After saving the report shows the total before, who changed it and when  |

## E. Shift report, pumps and drums (6 minutes)

| Do                                                                                                                                                             | You must see                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 15. Close Musa's shift in aeroplane mode. Open its report, **Print**. Once on 58 mm and, if you have it, once on 80 mm                                         | The whole report on paper, nothing cut off at the right                                                                   |
| 16. Switch the printer off, **Print**                                                                                                                          | The report stays on the screen, with **Try again**. Printer on, **Try again**: it prints                                  |
| 17. As Tunde take a pump out of service and put it back                                                                                                        | Putting it back asks for a reason too                                                                                     |
| 18. On the web, Products: give a drum item "When opened, it is sold in litres as …" and its litres. As Bola Adeyemi (0006, PIN 1357), offline: **Open a drum** | One drum less, its litres more, at once. After the sync the web shows the same, and the value of the stock did not change |

## F. People, versions and the plan (10 minutes)

| Do                                                                                                                 | You must see                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 19. **Switch user** to somebody who has used the phone                                                             | Two taps and the PIN                                                                                                                          |
| 20. Sign in as Musa with a connection                                                                              | His PIN 1234 is too easy to guess: he must choose another. 1111 is refused too                                                                |
| 21. On the web invite somebody without an email. On the phone **New here? Use your invite code**, scan the QR code | The code is filled in. Choose a PIN: signed in. The walkthrough starts by itself and names only what this person may do                       |
| 22. Scan the same invitation again                                                                                 | Refused: used                                                                                                                                 |
| 23. Musa opens a shift. On the web take his role away and give him "Mart cashier". **Sync now** on the phone       | Without signing out: no more selling of fuel, but his shift can be closed. The closing waits for a manager on the web. Give him his role back |
| 24. On the PC: `pnpm db:min-app-version 0.4.0 "phone check"`. **Sync now**                                         | "Update Dip Ledger", with 0.4.0. A sale is still saved and waits                                                                              |
| 25. `pnpm db:min-app-version none "phone check"`. **Sync now**                                                     | The notice is gone, and the sale is uploaded                                                                                                  |
| 26. On the console, under **Overrides** of the business, switch the shop till off for a day. **Sync now**          | Nothing of the shop on Home, except an open till, which can be closed. Old reports are there. End the override: the shop is back              |

## G. An error report (4 minutes)

`phone-check errors` stands in for GlitchTip, and for a server with a fault.

| Do                                                                                                                                                | You must see                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 27. In a second window `pnpm --filter station phone-check errors`. Then `adb reverse tcp:4000 tcp:4040`. Sell once, then sign out. Wait 2 minutes | "POST /sync/upload: answered 500". No report yet: the server was not reached                                                 |
| 28. `adb reverse tcp:4000 tcp:4000`. Sign in, **Sync now**                                                                                        | "An error report. This is all of it", with the release `station@0.3.0+` and the commit of part A. The sale is uploaded, once |
| 29. Read the whole report                                                                                                                         | No name, staff number, phone number, amount, PIN or token                                                                    |

## Write down

The phone, its Android version and memory, the commit, the two slowest times, and each step that went differently, with a picture
(`adb exec-out screencap -p > step-12.png`). If the app closed by itself: `adb logcat -b crash -d > crash.txt`.

Not in this check, as they need days: [nothing lost in 72 hours](PHONE-CHECK-NOTHING-LOST.md) and the 12-hour soak test. Both can use this same build.
