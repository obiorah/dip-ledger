# Running the station app on an Android phone over USB

The station app (`apps/station`) is tested on a real Android phone (8.0 or later) connected by USB
([ADR 0005](adr/0005-station-dev-builds-on-a-usb-phone.md)). The phone reaches Metro, the API and PowerSync on
this machine through `adb reverse`, so every URL stays `localhost`.

## 1. Install adb (once)

Only Android platform-tools is needed, not Android Studio.

1. Download "SDK Platform-Tools for Windows" from https://developer.android.com/tools/releases/platform-tools.
2. Unzip it to `%LOCALAPPDATA%\Android\platform-tools` and add that folder to `PATH`.
3. Check: `adb version`.

## 2. Connect the phone (each session)

1. On the phone: Settings → About phone → tap "Build number" seven times. Then Developer options → USB debugging on.
2. Plug it in and accept the "Allow USB debugging?" prompt (tick "Always allow").
3. `adb devices` must list the phone as `device` (not `unauthorized`).
4. Map the ports (again after every reconnect):

```sh
adb reverse tcp:8081 tcp:8081   # Metro (METRO_PORT)
adb reverse tcp:4000 tcp:4000   # API (API_PORT)
adb reverse tcp:8080 tcp:8080   # PowerSync (POWERSYNC_PORT)
adb reverse tcp:9010 tcp:9010   # The file store, where photos go (FILE_STORE_PORT)
adb reverse --list
```

With these, `EXPO_PUBLIC_API_URL=http://localhost:4000` and `SYNC_URL=http://localhost:8080` in `.env` work
on the phone as they do on the machine. Without the file store's line, records upload but photos wait.

## 3. Install the development build (when native code changes)

The app uses native modules (op-sqlite for PowerSync), so it runs in a development build, not Expo Go. EAS
builds it in Expo's cloud from `apps/station/eas.json`:

```sh
npm install -g eas-cli
eas login
cd apps/station
EAS_NO_VCS=1 EAS_PROJECT_ROOT="$(git rev-parse --show-toplevel)" eas build -p android --profile development
```

`EAS_NO_VCS=1` packs the working folder by `.easignore` (repo root) instead of a git clone, whose history holds the
design pictures: the upload is under 2 MB instead of 173 MB, which a weak connection dropped. `EAS_PROJECT_ROOT`
keeps the whole monorepo in it. Keep `.easignore` in step with `.gitignore`: it must leave out `.env` and
`google-services.json`.

When it finishes, download the APK from the build page and install it:

```sh
adb install -r path/to/build.apk
```

Push messages (NOT-01) need two things from the Firebase project, set up once in the Expo project:

- its Android config, `google-services.json` (Firebase console → Project settings → the Android app). Keep it at
  `apps/station/google-services.json`. It is gitignored: never commit it. Builds on this machine
  (`expo run:android`, `eas build --local`) pick it up from there. Cloud builds don't get gitignored files, so load
  it once into the Expo project, from `apps/station`, as the secret file `GOOGLE_SERVICES_JSON`:
  `eas env:set development --name GOOGLE_SERVICES_JSON --type file --value ./google-services.json --visibility secret`
  (`eas env:create` is the older name of this command). Run it again when the file changes.
- a service account key for FCM V1, uploaded with `eas credentials` (Android → Google Service Account → push
  notifications). Expo's push service uses it; the app and our server never see it.

Without them the app works, but gets no push messages.

Rebuild only after a native dependency or `app.json` changes. JavaScript changes reload from Metro.

## 3a. An APK that needs no Metro

`pnpm --filter station apk` builds the profile `phone-check`: a release build with its own code inside, for a phone whose server is
this PC over USB. Use it for speed, for the soak test and for phone checks; [the check of 0.3.0](PHONE-CHECK-0.3.0.md) says how it is
made and installed. It goes over the development build, or back, with `adb install -r`, and the data stays. A release build may talk to
a server without https only when that is `localhost` (`app.config.ts`).

A release build needs the workspace packages built; `eas-build-post-install` in `apps/station/package.json` does that in Expo's cloud.

## 4. Run

```sh
pnpm infra:up && pnpm db:migrate && pnpm db:seed
pnpm dev            # API, web and Metro
pnpm sync:up        # PowerSync, once the API is up
```

Open "Dip Ledger" on the phone; the development client connects to Metro at `localhost:8081` (or type
`http://localhost:8081` in its "Enter URL manually" box). Register the device with a code from the back office
(Devices → Register a device), then sign in with a staff number and PIN that `pnpm db:seed` printed.

## 5. Screenshots

```sh
adb exec-out screencap -p > docs/screenshots/<sprint>/<name>.png
```

Use `exec-out`, not `shell`: `adb shell screencap` rewrites line endings on Windows and corrupts the PNG.

## 6. Soak test: a 12-hour shift (DEV-11)

`pnpm --filter station soak` keeps the app busy over USB for 12 hours and says whether it stayed up. Use a phone
with 2 GB of memory or less, set up as in steps 1 to 4, signed in as a manager, on a charger-grade USB port. Put
the folder with `adb` on `PATH`, or its full path in `ADB`, and stop the computer from sleeping.

```sh
SOAK_PIN=<the PIN> pnpm --filter station soak    # 12 hours; the PIN unlocks the app when it locks
pnpm --filter station soak --minutes 20          # a short check that everything works
pnpm --filter station soak --report <file>       # the report of an earlier run
```

Each minute it syncs or opens the pumps screen, cuts the connection for 10 minutes in every hour, and records the
app's process, memory and "isn't responding" notices in `apps/station/soak/results/` (not committed). It never
touches the phone while another app is on screen. It says DEV-11 **passed** only for 12 hours or more, on 2 GB or
less, with the app on screen throughout and never stopped. The development build uses more memory than a release
build, so a pass with it is the stricter one. P1.3 adds sales to what it does.

## Troubleshooting

- **"Unable to load script" / no connection to Metro:** the reverse mappings are gone. Run step 2.4 again.
- **Sign-in says there is no connection:** the API is not running, or port 4000 is not reversed.
- **Home says "Offline" while the API works:** PowerSync is not running (`pnpm sync:up`) or port 8080 is not
  reversed.
- **No push messages:** `last_error` in `notification_deliveries` has the reason. `InvalidCredentials` means the FCM V1
  key is missing from the Expo project.
- **`unauthorized` in `adb devices`:** unplug, revoke USB debugging authorisations on the phone, plug in again.
