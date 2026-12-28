# P1.4 station walk, 28 Dec 2026

Station app on an Android phone (720 x 1608, density 300), installed build from `60f8c2e`, JS from `main` at
`c407b16` (Metro `--no-dev --minify`). API, web, worker and PowerSync on the local stack. Tenant Sunrise Fuels
Ltd (demo), station Ikeja. Offline means the phone's `adb reverse` ports for the API, PowerSync and MinIO were
removed and the app showed "Offline: work is saved on this device".

Pictures are cropped (status bar and system bar) and photo thumbnails are blurred.

## Manager, Tunde Bakare (0002)

| Step                                                                                   | Online / offline | Result                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Opening dip, Tank 1, 1200 mm, water 15 mm                                              | online           | 21,600.0 L from the chart; on the server within a second (`dips-1`, `dips-2`)                                                                                                                                                                                                                         |
| Delivery WB-4471, PMS, 10,000 L into Tank 1, dip 1200 to 1755 mm, nothing sold, ₦890/L | online           | received 9,990.0 L, short 10.0 L, within tolerance, no claim; server row matches (`deliveries-1`, `deliveries-2`)                                                                                                                                                                                     |
| Transfer Ikeja Tank 1 to Lekki Tank 1, truck LAG-118-KT, dips 1755 to 1700 mm          | online           | 990.0 L sent, "On its way"; server row matches (`transfers-1`, `transfers-2`)                                                                                                                                                                                                                         |
| Opening dip, Tank 2, 900 mm                                                            | offline          | "Dip saved: 11,880.0 L", tagged "Not sent yet" (`dips-3`)                                                                                                                                                                                                                                             |
| Open a shift for Ngozi Eze on Pump 7 A, opening meter 1000.00, meter photo             | offline          | saved on the phone, nothing on the server (`photos-1`)                                                                                                                                                                                                                                                |
| Card terminal POS 1, ₦200.50, slip photo                                               | offline          | saved on the phone, nothing on the server (`photos-2`)                                                                                                                                                                                                                                                |
| Reconnect and Sync now                                                                 | online           | dip, shift and terminal total on the server at once; "2 photos waiting to be sent" (`photos-3`) until the MinIO port was reachable, then both photos stored: `meter_photo` on the shift and nozzle, `terminal_summary` on the terminal total, objects in MinIO under the tenant's prefix (`photos-4`) |
| Shift report of a closed shift, See sales                                              | online           | meters, money, counts, card terminals, See sales and Share as PDF; a totals shift says single sales were not recorded (`shf15-1` to `shf15-3`)                                                                                                                                                        |
| Alerts                                                                                 | online           | WET-02 "Opening dip missing" for Lekki and NOT-03 "Device not synced" raised by the worker                                                                                                                                                                                                            |

## Owner, Adaeze Nwosu (0001)

| Step                                                                                 | Online / offline | Result                                                                                                                                          |
| ------------------------------------------------------------------------------------ | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Home                                                                                 | online           | Tanks and dips, Receive a delivery, Transfers shown (`roles-owner-home`)                                                                        |
| Closing dip, Tank 1, 1650 mm                                                         | online           | 29,700.0 L; on the server, created by the owner                                                                                                 |
| Delivery WB-5102, AGO, 5,000 L into Tank 2, dip 900 to 1250 mm, claim note, ₦1,150/L | offline          | received 4,620.0 L, short 380.0 L, claim note asked for; "Not sent yet" (`deliveries-3`, `deliveries-4`)                                        |
| Reconnect                                                                            | online           | delivery on the server, claim opened with the note, WET-04 "Short delivery claim" to the owner, the manager and the accountant (`deliveries-5`) |
| Transfers                                                                            | online           | the manager's transfer listed, "On its way"                                                                                                     |

## Storekeeper, Bola Adeyemi (0006)

| Step                                      | Online / offline | Result                                                                                                                |
| ----------------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------- |
| Home                                      | online           | Pump tests, Tanks and dips, Receive a delivery, Transfers; no Till, Shifts or Reports tabs (`roles-storekeeper-home`) |
| Closing dip, Tank 2, 1240 mm, water 10 mm | offline          | 16,368.0 L, "Not sent yet" (`dips-4`); on the server after reconnecting, created by the storekeeper                   |
| New transfer from Tank 2                  | offline          | "Tanks of other stations are listed only with the internet"; no other AGO tank at Ikeja (`transfers-3`)               |
| New transfer from Tank 2                  | online           | Lekki Tank 2 (AGO) offered (`transfers-4`); not sent                                                                  |
| Alerts                                    | online           | none                                                                                                                  |

## Findings (no fix in this PR)

1. Status words such as "Opening dip due" and "Not taken yet" are set in the figures font.
2. Delivery step 2 opens scrolled down, keeping step 1's scroll position (seen twice).
3. After "Confirm the delivery" the app shows a blank step 1 of a new delivery with no saved message (seen twice).
4. The transfer route line ("Ikeja · Tank 1 (PMS) → Lekki · Tank 1 (PMS)") falls back to the system font.
5. The camera permission screen for a meter photo says "Dip Ledger needs the camera to read the code", the QR scanner's text.
6. In the two-line choice buttons the check mark sits to the left of the centred label.
7. The water field's text is smaller than the dip field's.
8. Local setup: photo uploads go to the presigned `S3_ENDPOINT` (`127.0.0.1:9010`), so a USB phone also needs
   `adb reverse tcp:9010 tcp:9010`. Until then Home says "Everything is uploaded" above "2 photos waiting to be sent".
