# Prompt: station app redesign

Paste everything below the line into Claude Code once the web redesign's part A is merged.

---

Redesign the station app (`apps/station`) to match an approved mockup.
Do not start if part A of the web redesign is not merged yet: say so and stop.

**1. Get the pack.** From an up-to-date `main`, on a new branch `feat/station-redesign-shared-parts`:

```
git fetch origin claude/project-thread-5rpgmh
git checkout FETCH_HEAD -- docs/design/station-redesign
```

Commit that folder in your first PR.

**2. Study it before writing code.** Read `docs/design/station-redesign/README.md` in full. Open `docs/design/station-redesign/mockup/index.html`
in a browser at phone width, click through both roles, online and offline, and look at every image in `screens/`. Take sizes and colours from
`measurements.json` and the mockup's `<style>` block, not by eye. Then read the PRD text of SHF-01 to SHF-17, BR-SHF-01 to 13, ROLE-03, DEV-03,
DEV-06, DEV-07, DEV-11, NFR-01, NFR-03, NFR-16, NFR-17 and NFR-25.

**3. Compare with the code.** The pack was written against `main` at `439bdad`, before the station fixes that followed the P1.3 demo. List what has changed since then in `apps/station`, the shifts
module and `packages/ui`, and adapt. Tanks, deliveries, mart and expenses may have added screens: give them the same shared parts. The PRD wins
where it differs from the pack.

**4. Build it** in the PR order of section 7. Leave out everything in section 1. Keep everything in section 3. Two things the product owner asked for by name:
See sales lists every sale of the shift, and Shift reports has a day picker for any past day.

**5. Prove it matches.** For each PR, put screenshots of the running app at 360 and 412 dp beside the matching reference image, and compare sizes
with `measurements.json`. Seed data that shows every state: open, waiting for you, waiting for the owner, recount, closed, short, over, no
difference, meter mismatch, price change due, offline with changes waiting, a refused change, 600 sales in one shift, and reports a month back.

**6. Work by CLAUDE.md:** writes on the phone first, sums in `packages/domain`, no floating point for money or volume, tests named by requirement
ID, no weakened tests, merge each PR only when green on its final commit. Do not edit `docs/PRD.md`.

Make one phone build at the end and say how to install it. Finish with the task report, tick the acceptance checks of section 8 one by one, and
list the questions of section 9 with the default you used.
