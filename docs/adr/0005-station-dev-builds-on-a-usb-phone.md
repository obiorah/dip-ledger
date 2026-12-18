# 0005: Station app development builds run on a USB phone, built by EAS

- Status: proposed (P1.2, DEV-03), the product owner's choice of 18 December 2026
- Date: 18 December 2026

## Context

CLAUDE.md allows testing the Android app on an emulator or on a USB phone. This machine cannot run the Android
emulator well, and DEV-03 adds native modules (`@op-engineering/op-sqlite` for PowerSync), so Expo Go no longer
works: the app needs a development build.

## Decision

1. Test on a real Android phone over USB, with only Android platform-tools (`adb`) installed locally. `adb
reverse` maps the phone's `localhost` ports 8081 (Metro), 4000 (API) and 8080 (PowerSync) to the machine, so
   the app uses the same `localhost` URLs as everything else and no LAN address is hard-coded.
2. Build the development client with **EAS Build** (Expo's cloud) on the free tier, profile `development` in
   `apps/station/eas.json`. It is a developer tool, not part of the product: nothing at runtime depends on it,
   and no tenant data goes to it. The Expo project is linked in `app.json` (`extra.eas.projectId`, `owner`).
3. Screenshots come from the phone with `adb exec-out screencap -p`.

The steps are in [docs/station-device.md](../station-device.md).

## Consequences

- A rebuild is needed only when native dependencies or `app.json` change; JavaScript reloads from Metro.
- The free tier queues builds; a build can take 10 to 30 minutes. If that becomes a problem, a local Gradle
  build needs the Android SDK and a JDK.
- Moving the Expo project to a company-owned Expo account later changes `owner` in `app.json` only.
