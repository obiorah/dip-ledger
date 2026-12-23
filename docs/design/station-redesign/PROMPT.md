# Prompt: station app redesign

Paste everything below the line into Claude Code as soon as the web redesign's part A is merged, before the tanks work starts.

---

Redesign the station app (`apps/station`) to match an approved mockup.
Do not start if part A of the web redesign is not merged yet: say so and stop.

**1. Get the pack.** From an up-to-date `main`, on a new branch `feat/station-redesign-shared-parts`:

```
git fetch origin claude/project-thread-5rpgmh
git checkout FETCH_HEAD -- docs/design/station-redesign
```

Commit that folder in your first PR.

**2. Study it before writing code.** Read `docs/design/station-redesign/README.md` and `CHECKLIST.md` in full. Open `docs/design/station-redesign/mockup/index.html`
in a browser at phone width, click through both roles, online and offline, and look at every image in `screens/`. Take sizes and colours from
`measurements.json` and the mockup's `<style>` block, not by eye. Then read the PRD text of SHF-01 to SHF-17, BR-SHF-01 to 13, ROLE-03, DEV-03,
DEV-06, DEV-07, DEV-11, NFR-01, NFR-03, NFR-16, NFR-17 and NFR-25.

**3. Compare with the code.** The pack was checked against `main` at `c2f0d3d`, before the station fixes that followed the P1.3 demo (last synced time, Back after opening an alert). List what has changed since then in `apps/station`, the shifts
module and `packages/ui`, and adapt. The PRD wins
where it differs from the pack.

**4. Lose nothing.** The product owner's condition for this redesign is that no button, form, field or message that works today goes missing. Before you change anything,
walk through `CHECKLIST.md` in the running app, fill in **Before**, and add whatever it does not list. Each PR fills in **After** for the rows it touches, with a screenshot or a
test, for the role named, and puts those rows in the PR's text. If an item cannot stay, stop and ask; do not drop it.

**5. Build it** in the PR order of section 7. Leave out everything in section 1. Keep everything in section 3. Two things the product owner asked for by name:
See sales lists every sale of the shift, and Shift reports has a day picker for any past day.

**6. Prove it matches.** For each PR, put screenshots of the running app at 360 and 412 dp beside the matching reference image, and compare sizes
with `measurements.json`. Seed data that shows every state: open, waiting for you, waiting for the owner, recount, closed, short, over, no
difference, meter mismatch, price change due, offline with changes waiting, a refused change, 600 sales in one shift, and reports a month back.

**7. Work by CLAUDE.md:** writes on the phone first, sums in `packages/domain`, no floating point for money or volume, tests named by requirement
ID, no weakened tests, merge each PR only when green on its final commit. Do not edit `docs/PRD.md`.

In the last PR, walk through the whole checklist again as attendant, station manager, owner and storekeeper, and commit it filled in.
Make one phone build at the end and say how to install it. The tanks work comes next, in the new look. Finish with the task report: say how many
checklist rows there are, how many pass, and name any that do not. Tick the acceptance checks of section 8 one by one, and
list the questions of section 9 with the default you used.
