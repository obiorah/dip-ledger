# PR 7 Remaining screens: phone against `measurements.json`

Taken on 26 Dec 2026 from the production bundle (`expo start --no-dev --minify`) on a vivo V2520 (720 px wide),
signed in as the manager (Tunde) at Sunrise Ikeja. 360 dp is density 320 (2 px a dp); 412 dp is density 280
(1.75 px a dp). Sizes come from the phone's own layout dump (`uiautomator`), divided by the density. The status
bar is cropped off every picture. The grey gear on the left edge is Expo's developer tools button; it is not part
of the app and is not in the phone build.

Two new alerts were added to the local database for the "new" pictures (copies of a seed "Cash variance to
approve", dedupe keys ending `:pr7-proof`), because every seed alert had been read.

## Pictures

| Screen                                               | 360 dp                    | 412 dp                    | Mockup          |
| ---------------------------------------------------- | ------------------------- | ------------------------- | --------------- |
| Sign in, as it opens                                 | `signin-360.png`          | `signin-412.png`          | none            |
| Sign in scrolled to the end: nothing overlaps (S123) | `signin-scrolled-360.png` | `signin-scrolled-412.png` | none            |
| Locked, Unlock in the footer                         | `lock-360.png`            | `lock-412.png`            | `07-lock.png`   |
| Alerts, all read                                     | `alerts-360.png`          | `alerts-412.png`          | `18-alerts.png` |
| Alerts with a new one (amber), Mark all as read      | `alerts-new-360.png`      | `alerts-new-412.png` (\*) | `18-alerts.png` |
| Meters at the price change                           | `meters-360.png`          | `meters-412.png`          | none            |
| Pumps                                                | `pumps-360.png`           | `pumps-412.png`           | none            |
| Pump tests                                           | `pump-tests-360.png`      | `pump-tests-412.png`      | none            |
| Settings                                             | `settings-360.png`        | `settings-412.png`        | none            |

(\*) `alerts-new-412.png` was taken before Mark all as read moved back above the list (commit b9c9b7e); at that
point it sat below the last alert, out of view. `alerts-new-360.png` shows the final place.

Not pictured, covered by tests: Needs attention (the seed holds no refused change now: notifications and offline
tests), Join, Change PIN, Register, Scan and Removed (they need a fresh or removed device: station-setup.test,
private-fields.test).

## Sizes (`measurements.json` "locked")

The mockup is 390 wide. The keys share the width (31.5 % each), so they are about 10 dp narrower at 360 dp and
7 dp wider at 412 dp; the heights are the same at both sizes.

| Part            | Mockup                         | Phone, 360 dp                     | Phone, 412 dp | Within 2 dp                                                                                                             |
| --------------- | ------------------------------ | --------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------- |
| PIN key         | 113 x 64, 600 26 px, radius 14 | 103.5 x 64                        | 119.4 x 64    | yes (height; width by flex)                                                                                             |
| PIN key border  | 1 px #8d8a7d                   | 1 px `line-strong` #8D8A7D        | same          | yes                                                                                                                     |
| PIN key figure  | 26 px                          | 26                                | 26            | yes                                                                                                                     |
| Unlock (footer) | full width, 56 high            | 328 x 56                          | 379 x 56      | yes                                                                                                                     |
| PIN dots        | four 18 x 18 rings             | the PIN field (52 high) with dots | same          | no: README section 3 keeps today's `PinEntry`, whose field serves the screens with two or three PINs (Join, Change PIN) |

## Differences from the mockup, with reasons

- **Mark all as read above the list.** 18-alerts puts it below two alerts. On a real phone the list runs long (the
  test station has over twenty), and below the list it would be out of reach. It stays where it is today.
- **The alert card keeps its words** ("Decide this variance ›"). The whole card is the button, as in the mockup,
  and the words say where it leads, so nothing that worked before is gone.
- **The title says "Notifications"**, as today (`inbox.title`); the bottom bar says Alerts, as in PR 2.
- **Locked and Sign in are left-aligned**, like every other screen header; the mockup centres them. Content is
  the same.
