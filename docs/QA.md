# PROMETHEUS — Browser QA checklist

Everything here was run against the production build (`npm run build && npm run preview`,
http://127.0.0.1:4173) in Chromium. Automated checks (`npm test`, `npm run verify`,
`npm run verify:clean`) cover the numbers; this checklist covers the visitor journey.

## Automated gates (must all pass first)

```bash
npm ci
npm test            # 17/17
npm run build
npm run verify      # ALL CHECKS PASSED
npm run verify:clean  # exit 0, evidence rebuild byte-identical
```

## Exhibit 001 — default load

- [ ] Page opens on **Exhibit 001 · The Riders**, kicker reads `EXHIBIT 001 · RECORDED REPLAY ·
      FROZEN WORLD v1 · SEED 1` (labelled as a recorded replay, not live).
- [ ] **Undo the change** is visible without scrolling at 1440×1000, 1366×768, 1024×768,
      390×844, 375×667, 320×568 (y positions in GOALCUP §9).
- [ ] Load-to-ready ≈ 350 ms; worker replay ≈ 110–150 ms; no console errors.
- [ ] Address bar hash is `#replay=prometheus-1;seed=1;tick=9;child=294;slot=1;from=515;to=768;window=600`.
- [ ] Playback loops: reaches tick 600, holds, restarts.
- [ ] Transport: pause/play, ±1 step, 0.5×/1×/2×/4×, scrub; clock total shows `/ 600`.

## Undo the change — split view

- [ ] Pressing **Undo the change** (or `U`) splits the stage into **MUTATION KEPT** (amber) and
      **CHANGE UNDONE** (cyan), both restarting at the fork tick 9.
- [ ] Code card flips slot 1 from `WAIT` to `TURN 3 (restored)`; speed-match block reads copy
      1 tile/tick east = light band 1 tile/tick east → mismatch 0.
- [ ] At tick 95 the stats diverge (kept family alive in light, undone family shrinking); by
      +30 ticks the undone family is extinct; at 600 kept has 479 alive, undone world empty.
- [ ] Family-alive divergence chart and outcome table show 122,927 vs 12 family light-ticks,
      479 vs 0 alive, extinction at +30, 3,991 vs 0 births.
- [ ] Sufficiency line (131,255 light-ticks, 480 alive at 0% further mutation) and fresh-schedule
      line (5 of 7 passed; F5/F6 fail at front speed 2) are visible.
- [ ] Pressing **Restore the change** returns to single pane.

## Inspect a family

- [ ] Click **inspect #0294’s family** → inspector shows Machine #0294 (born tick 9, parent
      #0237, `TURN 3 → WAIT`).
- [ ] Hovering a rendered machine dot changes the cursor to pointer; clicking opens that machine.
- [ ] In a descendant’s inspector, **Back to the first copy (#0294) at the fork** jumps to tick 0
      with #0294 focused; in the restored pane the birth edit line says the edit was undone.
- [ ] Clicking empty grid clears the inspector; `Esc` does too.

## Evidence drawer

- [ ] Nav **Evidence** or the button opens a modal dialog (`role=dialog`, `aria-modal`), focus
      lands on Close, Tab/Shift+Tab wrap inside, Space no longer controls playback.
- [ ] **Verify replay in this browser** shows 5 PASS / 0 FAIL in ~0.5 s.
- [ ] Tables: field search counts, passing candidates (5), fresh schedules F0–F6 (5 pass / 2 fail),
      mutation-rate sweep (10 rates), fresh seeds 101–200 (16/16), controls.
- [ ] Recipe shows `prometheus-1;seed=1;tick=9;child=294;slot=1;from=515;to=768;window=600`
      and snapshot hash `7a6d3e91b553c639`; download buttons trigger JSON files.
- [ ] `Esc` or backdrop closes; focus returns to the Evidence nav button.

## Sharing, hashes, errors

- [ ] **Copy shareable recipe** copies the replay URL (or shows a toast fallback).
- [ ] Reloading the URL reproduces the same exhibit (custom=false for the bundled recipe).
- [ ] Seed 33 recipe `#replay=prometheus-1;seed=33;tick=3;child=278;slot=1;from=515;to=0;window=600`
      loads as a custom replay (kicker `SHARED RECIPE · PROMETHEUS-1 · SEED 33 · TICK 3`).
- [ ] Tampered recipe (wrong slot / from / to, dead child, future tick) shows an error toast and
      falls back to the bundled exhibit.
- [ ] Broken `#replay=` or malformed `#live=` params fall back/ignore deterministically.
- [ ] `#live=seed=7;mut=120;radius=13;speed=2` opens Live world directly; nav to Exhibit 001
      loads the replay and rewrites the hash; back to Live restores the config.

## Live world

- [ ] Seed 2 → extinction overlay at tick 53 (“156 births, 15 mutations…”); **Launch again**
      restarts.
- [ ] Sliders (mutation 0–30 %, radius 7–21) and front speed 1/2 change the HUD; launch applies
      them; speed 2 collapses the world (matches F5/F6).
- [ ] 0.5×/1×/2×/4× live speed, pause, +1 step; **Random** seed; **Copy live recipe link**
      produces `#live=seed=…;mut=…;radius=…;speed=…`.
- [ ] Mutation ticker lists the latest six edits (tick, id, slot, old → new).
- [ ] Hover/click a live machine opens the live inspector with ancestry; no “back to first copy”.

## Keyboard, accessibility, resilience

- [ ] `Space` play/pause, `←`/`→` step, `U` undo/restore, `Esc` closes drawer/inspector.
- [ ] `prefers-reduced-motion: reduce` loads paused at tick 0 with Play; explicit Play works.
- [ ] axe-core: 0 violations (desktop exhibit, split+inspector, drawer open, live, mobile 390,
      landscape 667×375).
- [ ] No horizontal overflow at 320×568, 375×667, 390×844, 667×375, 768×1024, 800×600, 1024×768,
      1366×768, 1440×1000, 1920×1080.
- [ ] Works offline after first load (split, scrub, in-browser verify still 5/0).
- [ ] JavaScript disabled → styled `<noscript>` banner appears, static copy still readable.
- [ ] Rapid clicking (undo ×8, play ×6, scrubs, mode thrash, drawer thrash, hash race) ends in a
      consistent state with zero console errors.

## Measured results

Numbers and timings for every item above are recorded in **GOALCUP.md §9 (Closing status)** and
**RECOVERY.md**. Screenshots from the final build: `docs/screenshots/` (11 captures).
