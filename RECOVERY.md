# PROMETHEUS — brief recovery notes

If something is off, these are the things that actually matter. Keep it short.

## Where the truth lives

- **Frozen world constants:** `src/sim/config.ts` (`WORLD_VERSION = 'prometheus-1'`). Changing any
  number here invalidates every hash and evidence file. Do not edit casually.
- **Evidence pipeline (in order):**
  1. `npm run search` → `evidence/search.json` (seeds 1–40, 450 ticks, selection rule, candidate forks)
  2. `npm run freeze` → `evidence/validation.json` (featured fork, controls, fresh schedules F0–F6, fresh seeds 101–200)
  3. `npm run exhibit` → `src/data/exhibit.json` (bundled snapshot + record used by the app)
  4. `npm test && npm run build && npm run verify`
  - Optional: `npm run survey` regenerates `evidence/survey.json` (seeds 201–400, ~3 s); `npm run verify`
    only checks that file's internal consistency, not the re-run, so regenerate it if you change the core.
- **Never hand-edit** `src/data/exhibit.json` or pass/fail flags in evidence JSON. Regenerate; the
  scripts are deterministic.

## If a hash or check differs

1. Confirm you are on the committed tree and ran `npm ci` (locked deps; Node 22+).
2. `npm run search` should reproduce counts `{worlds:40, worldsExtinct:35, totalBirths:16352,
   totalMutations:1949, forkPassed:5}` and selected `seed 1, tick 9, child 294, slot 1,
   515→768 (TURN 3 → WAIT)`. If not, config or core changed (floating point crept in? loop order
   changed?).
3. `npm run freeze && npm run exhibit` restores exact `evidence/validation.json` and
   `src/data/exhibit.json`. Snapshot hash must be `7a6d3e91b553c639`.
4. `npm run verify` exits non-zero on any mismatch and names the failing section.

## Browser / rendering gotchas discovered during QA

- In the automated browser harness the page can report `document.hidden = true`; `requestAnimationFrame`
  then only advances when a screenshot forces a frame. Playback logic is fine in a visible tab.
  For deterministic QA use `window.__prom.pause()` / `seek(t)` — `seek()` redraws synchronously.
- `html { scroll-behavior: smooth }` makes `window.scrollTo` animate; for test scripts set
  `document.documentElement.style.scrollBehavior = 'auto'` first.
- Hash navigation does not reload a document. The app listens for `hashchange` and re-routes
  (`#replay=...` re-simulates from seed/tick in the worker; `#live=...` launches a live world).
  `loadExhibit()` updates the address bar with `history.replaceState` so the URL is always a
  shareable recipe.
- The worker module URL is bundled by Vite (`new Worker(new URL('../worker/sim.worker.ts',
  import.meta.url), {type:'module'})`). Check the production **preview** build too, not only dev.
- Live speed multiplier is a worker-side multiplier (`speedMult`), base 14 ticks/s. If you touch
  live messages, keep `liveStart/liveSetSpeed/liveResume` using `speedMult` — an earlier version
  passed multiplied `ticksPerSecond` and double-applied 2× after pause/resume.
- Evidence drawer buttons: clipboard access can be denied in headless browsers; `copyText()` falls
  back to a toast showing the text. Downloads use Blob URLs.

## Known delicate spots

- `src/sim/sim.ts`: order is light+upkeep → bounded execution → auto-copy; deaths freed from `occ`
  immediately; newborns appended after compaction and do not act until next tick. Charge
  conservation invariant is asserted per tick in tests (`initial + gained - upkeep - moveSpent -
  copyDissipated - deadCharge == sum(living charge)`).
- `src/sim/replay.ts` must stay metric-identical to `src/sim/fork.ts` (test covers this).
- `src/ui/main.ts` bindings: `renderDrawer()` uses `EX.search.passingCandidates` (exhibit.json)
  while counts/misses come from `evidence/search.json` — both are bundled; if you rename fields,
  update the drawer template and `scripts/verify.ts` together.
- `runFork` window is 600; the UI timeline is offset `0..600` from fork tick 9 (absolute tick =
  9 + offset).


## Live memory & resize

- Live frame history is bounded in `src/ui/main.ts` (`LIVE_MAX_FRAMES = 120`; `liveFrames.shift()`
  + `liveRenderer.dropFirstFrame()`, with `liveTickFloat` decremented) so trails stay 30 ticks
  while memory stays flat. Keep the cap comfortably above the 30-tick trail length; if you add a
  live scrubber, you will need a larger cap or a ring buffer with offsets.
- Live ancestry metadata (`liveMeta`) is pruned every 200 ticks for ids more than 25,000 behind the
  newest birth (`LIVE_META_KEEP`); very old ancestry chains may end at a missing parent in
  long-running live sessions (the inspector prints the parent id as plain text).
- A window `resize` listener forces a synchronous redraw when paused (exhibit + chart + live);
  if you add new canvases, include them in that path or they stay at the old backing size until
  the next interaction.


## Accessibility & hosting checks

- Palette contrast on `--bg #050810` / `--panel-solid #0a1220`: ink 16.4/15.4, ink-2
  11.6/10.9, muted 6.7/6.3, **faint 5.6/5.2** (must stay ≥ 4.5 for the 10–12 px footer/labels),
  amber 12.8/11.9, cyan 11.4/10.7, good 11.8/11.0. If you darken `--faint` below ~#73809a it falls
  under WCAG AA for normal text.
- Vite is configured with `base: './'` (`vite.config.ts`) so `dist/` works at any sub-path. If the
  worker fails to load after deployment, check that the relative `assets/sim.worker-*.js` URL is
  reachable from the page path (do not hard-code a leading `/`).
- Accessibility audit: temporarily copy `axe-core/axe.min.js` into `dist/` (never commit it), load
  the built page, inject `axe`, and run `axe.run(document)` on the exhibit, split+inspector,
  drawer, and live states. Expected result: 0 violations. Visible glyph buttons (`−1`, `+1`) use
  `aria-label`s that START with the visible text (e.g. `−1 — step back one tick`); putting the
  glyph at the end fails axe's `label-content-name-mismatch`. Scrollable drawer tables carry
  `tabindex="0"` + `role="region"` + `aria-label`; result columns have `sr-only` headers; the
  brand link has no `aria-label` so its visible text forms the name.


## Layout breakpoint

- `@media (min-width: 561px) and (max-height: 840px)` compacts the hero/topbar for laptop and
  small-window viewports (1366×768, 800×600, 720×540) so the Undo control stays high and some
  canvas is visible above the fold (1366×768: Undo y 338–393, 302 px canvas; 800×600: y 323–377,
  96 px; 720×540: y 343–397, 16 px). Widths 561–899 were previously a gap between this and the
  phone query; keep the 561 boundary in sync with `@media (max-width: 560px)`. If you add hero
  content, re-check `08-laptop-1366x768.png` and the box rects (Undo bottom must stay under
  ~420 px at 1366×768/800×600).
- `@media (max-width: 560px)` compacts the phone hero (topbar 8 px padding, 34 px title, 13 px
  deck, 17 px undo). Measured Undo rects: 375×667 y 447–494, 390×844 y 447–494, 320×568
  y 516–564 — all above the fold, no horizontal overflow. Re-check if you add hero text.
- `@media (max-width: 899px) and (max-height: 430px)` handles landscape phones / very short
  windows: hides `.hero-deck` (the paragraph) and shrinks title/padding so Undo stays visible
  (667×375: hero 126 px, Undo y 242–297; 844×390: same with 20 px of canvas above the fold).
  Do not hide `.hero-note` — it carries the recorded-replay label and the Undo instruction.


## Reduced motion

- `REDUCED_MOTION` in `src/ui/main.ts` reads `prefers-reduced-motion: reduce`. When true, the
  initial replay and split view load paused at tick 0 (`updatePlayButton` shows Play); any explicit
  press of Play (or a step/scrub) moves normally. `window.__prom.getState().reducedMotion` exposes
  the flag for QA; emulate with CDP `Emulation.setEmulatedMedia`
  `features=[{name:'prefers-reduced-motion', value:'reduce'}]` before loading.


## Evidence determinism

- Committed evidence must be byte-deterministic: never store `Date.now()`/timestamps in
  `evidence/*.json` or `src/data/exhibit.json` (wall-clock timings belong on stdout). A single stray
  timing field makes `npm run search` dirty the tree even when every measured value matches.
  Sanity check: run `npm run search && npm run freeze && npm run exhibit && npm run survey`
  twice and compare `sha256sum` of `evidence/search.json`, `evidence/validation.json`,
  `evidence/survey.json`, `src/data/exhibit.json`.


## QA hook (`window.__prom`)

`src/ui/main.ts` exposes a small, side-effect-free diagnostic object for browser QA (it holds no
secrets and is safe to ship):

- `getState()` — ready/mode/split/tick/playing/speed/custom/reducedMotion/workerMs/splitMachines
- `getPerf()` — worker ms + draw timings; `getMetrics()` — kept/restored branch metrics
- `pause()`, `play()`, `seek(t)`, `setSplit(bool)`, `setMode('exhibit'|'live')`
- `openDrawer()`, `closeDrawer()`, `verify()` (same five checks as the drawer button)
- `locateDescendant(branch)` — first mutated descendant for the "back to first copy" check
- `getLive()` — live tick/pop/births/mutations/extinct/metaCount/frames

Offline check: after load, CDP `Network.emulateNetworkConditions` offline → split/scrub and the
in-browser verify still pass (all assets and the worker are already local; zero external requests).

## Rollback

Every milestone was committed and pushed to `https://github.com/shitialo/prometheus`. If a change
breaks the build, `git checkout <last-good-commit> -- .` or hard-reset to the last commit where
`npm ci && npm test && npm run build && npm run verify` passed. The core evidence chain
(`src/sim` + `scripts` + `evidence` + `src/data/exhibit.json`) is self-contained and independent
of the UI.
