# PR 1 shared parts: phone against `measurements.json`

Taken on 26 Dec 2026 from the production bundle (`expo start --no-dev --minify`) on a vivo V2520 (720 px wide),
signed in as the station manager (Tunde) at Sunrise Ikeja. 360 dp is density 320 (2 px a dp); 412 dp is density 280
(1.75 px a dp). Sizes are read from the phone's own layout dump (`uiautomator`), divided by the density.

| Part                | Mockup (`measurements.json`, mockup `<style>`) | Phone, 360 dp        | Phone, 412 dp | Within 2 dp |
| ------------------- | ---------------------------------------------- | -------------------- | ------------- | ----------- |
| Header Back arrow   | 48 x 48 ("lock button" size)                   | 48 x 48              | 48 x 48       | Yes         |
| Title               | 700 24 px / 28.8, height 29                    | height 29            | height 29     | Yes         |
| Screen side padding | 16                                             | 16 (card at x 16)    | 16            | Yes         |
| Card                | padding 16, radius 14, 1 px line               | padding 16, 328 wide | padding 16    | Yes         |
| Section heading     | 700 18 px / 22.5, height 23                    | height 22            | height 22     | Yes         |
| Choice (pick)       | 64 high, 2 px strong line; picked ink + tick   | 64 high              | 64 high       | Yes         |
| Second button       | 52 high, 2 px ink border, radius 12            | 52 high              | 52 high       | Yes         |
| Main button         | 56 high, radius 12                             | 56 high              | 56 high       | Yes         |

Reasons for differences, none over 2 dp:

- The grey gear at the right is the development client's own tools bubble. It is not part of the app and is not in the phone build.
- The main button of Open a shift still scrolls with the form; it moves to the footer in PR 4 (Shifts, the shift screen and Open a shift).
- Home keeps today's tiles until PR 2 (bottom bar and Home); only the shared header and parts changed here.
