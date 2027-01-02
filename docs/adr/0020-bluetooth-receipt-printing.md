# 0020: Receipts: ESC/POS bytes of our own, sent over Bluetooth by @kuka-printer/escpos

- Status: proposed (27 December 2026), P1.5 PR 5 (POS-07, POS-08, POS-13).
- Date: 27 December 2026
- Builds on: "Never add a POS terminal SDK" in [CLAUDE.md](../../CLAUDE.md); [0005](0005-station-dev-builds-on-a-usb-phone.md)
  (one dev build on the phone); hard rule 5 (offline first).

## Context

POS-07 asks for a printed receipt on a 58 mm or 80 mm Bluetooth thermal printer, from an Android phone that
may be offline. The cheap printers sold in Nigeria (Xprinter, Goojprt, MTP-II and their clones) speak ESC/POS
over Bluetooth Classic (SPP); few speak BLE. A POS terminal SDK is ruled out. React Native has no Bluetooth
Classic of its own, so a native module is needed, and the installed phone build must keep working without it.

Libraries looked at on 26 December 2026, for Expo SDK 58 (`expo ~58.1.3`) and React Native 0.88.2:

| Library                                       | Licence    | Bluetooth            | Notes                                                                                                                                                      |
| --------------------------------------------- | ---------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@kuka-printer/escpos` 1.1.0                  | MIT        | Classic SPP, Android | Expo config plugin; raw bytes; paired-device list; turns an image into printer raster bytes natively. New, one maintainer. Legacy `NativeModules` interop. |
| `react-native-bluetooth-classic` 1.73.0-rc.17 | MIT        | Classic SPP          | Long-lived and widely used; only release candidates since 2023 (last 19 Nov 2025); no image raster, no Expo plugin.                                        |
| `@vioku/react-native-escpos` 0.3.0            | MIT        | Classic and BLE      | Nitro module; 0.x and young; brings its own receipt builder, which we do not want.                                                                         |
| `react-native-thermal-printer-driver` 0.1.1   | MIT        | Classic              | 0.1; little use.                                                                                                                                           |
| `react-native-ble-plx`                        | Apache-2.0 | BLE only             | Maintained, but most of the printers in question are not BLE.                                                                                              |

## Decision

1. **The receipt bytes are ours and pure.** The layout is `receiptLayout` in `packages/domain/src/receipt.ts`,
   the same one the emailed receipt uses (`receiptPlainText`), 32 columns on 58 mm and 48 on 80 mm. The ESC/POS
   commands are in `apps/station/src/till/escpos.ts`: initialise, code page 0, align, bold, double size,
   feed and partial cut, which every ESC/POS printer takes. Both are unit tested; nothing in them touches
   Bluetooth. A printout writes amounts as `NGN 1,250.00` and turns any other non-ASCII character into one
   ASCII character, because a thermal printer's own fonts have no ₦.
2. **Bluetooth goes through `@kuka-printer/escpos` 1.1.0 behind an interface** (`ReceiptPrinter` in
   `apps/station/src/till/printer.ts`: paired printers, send bytes, raster a logo, open Bluetooth settings).
   The library is `require`d only when the till first needs a printer, inside `try`, and `isAvailable()` is
   checked; on a build without it the printer screen says "This needs the new app" and selling carries on.
   Its Expo plugin is added with `includeLegacyLocationPermission: false` (Android 12+ needs only
   `BLUETOOTH_CONNECT` and `BLUETOOTH_SCAN`; older Android asks for location to list devices).
3. **Pairing is Android's.** The till lists bonded printers and keeps the chosen one, with its paper width, in a
   local-only SQLite table (`till_printer`); nothing about the printer syncs.
4. **The logo is made once, online.** When a printer is chosen, the phone fetches the tenant's logo through
   `GET /settings` and the library turns it into raster bytes (192 px wide on 58 mm, 256 px on 80 mm), kept
   with the printer choice. Printing then needs no network. A new logo shows after the printer is chosen again.
5. **A print never blocks a sale.** The sale is saved first; printing runs after, in the background. A failure
   says "The receipt did not print. The sale is saved: reprint it from Sales and returns." A reprint is
   marked REPRINT.
6. **Emailed receipts (POS-13) go through the worker**, never from the phone: the phone saves a
   `receipt_emails` row (sale and address, for that receipt only); its upload queues a job on its own BullMQ
   queue, which builds the receipt from the server's stored sale and sends it with the mail service, at most
   once, trying five times.

7. **The shift report prints the same way** (SHF-15, 2 January 2027): `report-print.ts` lays out the texts of the
   screen and the PDF in the printer's columns. It uses the printer chosen for receipts, or lets the person choose
   one. A failed print leaves the report on the screen with "Try again". The logo of the shift PDF is kept on the
   phone (`business_logo`, local only), fetched once while online and again when it changes.
8. **A receipt ends with a QR code of its number (POS-09), and nothing else is in the code.** `receipt-qr.ts` draws it
   as raster (`GS v 0`, like the logo), because few cheap printers have a QR command. `qrcode` (MIT, plain JavaScript,
   already used on the web) works it out on the phone, so there is no native change. The emailed receipt is plain
   text and has the number only.

## Consequences

- If `@kuka-printer/escpos` stops working on a later React Native (its legacy native module) or is
  abandoned, only `kukaPrinter()` in `printer.ts` changes: `react-native-bluetooth-classic` is the fallback,
  with the logo then rastered in JavaScript. The bytes, layout and tests stay.
- Not yet proven on a real phone and printer: POS-07 stays partly done until a 58 mm and an 80 mm printer
  both print from the new build.
- The app needs a new build (native module and permissions). The installed build keeps selling without
  printing.
- BLE-only printers are not supported.
