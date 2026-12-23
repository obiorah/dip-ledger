# Prompt: web app redesign, part A

Paste everything below the line into Claude Code after the two station code fixes from the demo are merged. The station app redesign's
prompt follows when this one is finished, and the tanks work after that.

---

Redesign the web back office (`apps/web`) to match an approved mockup. This is part A of the pack described below.
The 30 Dec merge freeze is lifted: the P1.3 demo was accepted on 23 Dec 2026. Do not start until the two code fixes that followed the
demo are merged (DEV-07 last seen, and Back from an alert in the station app): if either is still open, say so and stop. The DEV-06 upload
item is an ADR only, so do not wait for its review.

**1. Get the pack.** From an up-to-date `main`, on a new branch `feat/web-redesign-fonts-tokens`:

```
git fetch origin claude/project-thread-5rpgmh
git checkout FETCH_HEAD -- docs/design/web-redesign
```

Commit that folder in your first PR.

**2. Study it before writing code.** Read `docs/design/web-redesign/README.md` and `CHECKLIST.md` in full. Open
`docs/design/web-redesign/mockup/index.html` in a browser, click through both roles, and look at every image in `screens/`.
Read the `<style>` block of the mockup and `measurements.json`: take values from them, not from memory or by eye.
Then read the PRD text of SHF-11, SHF-12, SHF-14, SHF-15, BR-SHF-07 to 09, ROLE-03, ROLE-06, RPT-01, RPT-14, NOT-01, NOT-02, NOT-07, NFR-18 and NFR-25.

**3. Compare with the code.** The pack was checked against `main` at `c2f0d3d`. List what has changed since then in `apps/web`,
the shifts and notifications modules and `packages/ui`, and adapt. The PRD wins where it differs from the pack.

**4. Lose nothing.** The product owner's condition for this redesign is that no link, button, form, field, filter, export or message that works today goes
missing. Before you change anything, walk through `CHECKLIST.md` in the running app, fill in **Before**, and add whatever it does not list. Each PR
fills in **After** for the rows it touches, with a screenshot or a test, for the role named, and puts those rows in the PR's text. If an
item cannot stay, stop and ask; do not drop it. Existing tests for these items stay; add one where an item has none and could be lost.

**5. Fix the fonts first.** Section 3 of the README. Show the cause and the proof.

**6. Build part A only,** in the PR order of section 12. Leave part B (Stations today, Sales by day, Which station is
short, the comparison with last week) until shifts, tanks, mart and expenses all record real figures. Leave out everything in section 1.
One thing the product owner asked for by name: "How to tell me" leaves the Notifications page and becomes a section of a new Settings page,
with a Settings link in the menu for everyone (README, sections 6 and 7). Do not change the
station app, business rules or existing permissions. Add no UI or chart library.

**7. Prove it matches.** For each UI PR, take screenshots of the running app at 1440, 1200, 768, 390 and 360 px, put them beside
the matching reference image in the PR, and compare computed styles with `measurements.json`. Fix differences or list them
with the reason. Seed data that shows every state: waiting for you, waiting for the owner, open, closed, short, over, no
difference, meter mismatch, late sync, and nothing to do.

**8. Work by CLAUDE.md:** server-side permissions, `withTenant`, sums in `packages/domain`, no floating point for money or volume,
tests named by requirement ID, no weakened tests, merge each PR only when green on its final commit. Add a line to
`docs/SPRINT-PLAN.md` giving the order from section 2 of the README, tied to finished tasks and not to dates: web part A, then the
station app redesign, then tanks and the later modules, whose sprints move back to make room. Do not edit `docs/PRD.md`.

Finish all of part A, the undrawn pages included, before anything else. Do not start any tanks page: the station app redesign comes next, and
the tanks work after it, so that new pages and screens are built once in the new look.

In the last PR, walk through the whole checklist again as owner, station manager, accountant and storekeeper, and commit it filled in.
Finish with the task report: say how many checklist rows there are, how many pass, and name any that do not. Tick the acceptance checks of section 13 one by one, and list the questions of section 14 with
the default you used.
