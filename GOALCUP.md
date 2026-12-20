# PROMETHEUS — GOALCUP

**A browser museum of things nobody programmed on purpose.**
Exhibit 001: **The Riders** — one changed instruction, one family that keeps pace with a moving band of light.

- Live app (static): open the built `dist/index.html` via `npm run preview`, or `npm run dev`
- Repo: <https://github.com/shitialo/prometheus>
- Verify everything from scratch: **`npm ci && npm run verify`**
- Licence: MIT (`LICENSE`)

---

## 1. Purpose

PROMETHEUS is a small, deterministic world of tiny programs, built to let one real,
reproducible surprise be discovered, challenged, and exhibited without hand-waving.

The world starts with 240 copies of a founder program: `MOVE · TURN 3 · JMP 0` — a one-tile
circle. A soft band of light drifts east one column per tick. Standing in light refills charge;
living costs upkeep; moving costs charge; at 40 charge a machine copies a neighbour for 24 (the
child gets 12), and 12% of copies change exactly one instruction. There is no light-sensing
direction instruction, no reward for anything, and no scripted discovery. Extinction is the
normal outcome.

The exhibit is what the field search actually found: at **seed 1, tick 9**, a copy was born with
slot 1 changed from `TURN 3` to `WAIT`. It never turns again, so it keeps the eastward heading it
was born with and steps once per tick — exactly the speed of the light band. Its family rides the
band for the rest of the 600-tick window. **Undo that one instruction** (restore `TURN 3`), run
both histories from the same fork with identical inputs, and the family circles on the spot, loses
the light and goes extinct at +30 ticks.

The app opens directly on that recorded replay (labelled **RECORDED REPLAY**), with one primary
control: **Undo the change**. Within 30 seconds a visitor sees the kept family bloom while the
undone family dies, with a code diff, plain-language prediction, and measured outcome one click
away.

---

## 2. Quick start (exact commands)

Requirements: Node.js 22+ and npm (developed on Node 22.23.2 / npm 10.9.8, Linux x86-64).
No accounts, no network at runtime, no runtime AI, no paid services.

```bash
# from a clean checkout
npm ci                 # locked dependencies (package-lock.json)
npm run dev            # http://127.0.0.1:5173  (static app + module worker)
```

Production build & local static preview:

```bash
npm run build          # tsc --noEmit && vite build -> dist/
npm run preview        # http://127.0.0.1:4173
```

The built `dist/` is a self-contained static site (HTML + JS + CSS + worker chunk, ~225 KB
uncompressed / ~45 KB gzip: 172 kB app JS, 13 kB worker, 23 kB CSS, 20 kB HTML). Open it from any
static file server; no backend; zero external requests at runtime. Vite `base: './'` keeps every
asset path relative, so the same build works at a domain root or a sub-path (tested under
`/sub/` with a plain Python HTTP server, worker included).

---

## 3. Verification from scratch

```bash
npm ci && npm run verify
```

`npm run verify` (`scripts/verify.ts`, ~3 s including npm/tsx startup) exits non-zero on any mismatch and checks:

1. **Frozen world** — `WORLD_VERSION`, params and schedule match `evidence/search.json`; founder
   program is `MOVE · TURN 3 · JMP 0`.
2. **Re-run the field search** (seeds 1–40, 450 ticks each) and compare counts, misses, the
   selected candidate, every fork-tested candidate's metrics and snapshot hash with
   `evidence/search.json`.
3. **Reproduce the featured moment** from seed 1 + fork tick 9 + child id 294: rebuild the fork
   snapshot, hash it (expect `7a6d3e91b553c639`), compare with the bundled snapshot, confirm the
   child's birth edit (`slot 1: TURN 3 → WAIT`) and that the child differs from the founder in
   exactly that one slot.
4. **Fork & determinism** — run kept and restored branches twice each; final hashes and trace
   hashes agree; the two fork starts differ in exactly one instruction slot and no other state;
   sparse checkpoint state hashes at offsets 75/150/300/450/600 reproduce on both branches.
5. **Measured outcome** — kept family alive at 600, ≥ 3× restored band-ticks, restored extinct by
   +150, metrics and trace hashes equal to the record.
6. **Controls** — unchanged-copy control, sufficiency control (kept, mutation disabled), seed-1
   founder-only control, and the 10-step mutation-rate sweep (0–100%, kept survives / restored
   collapses at every rate) match the record.
7. **Fresh light schedules** (F0–F6) — re-run all seven, compare numbers and pass/fail; assert the
   two recorded failures (F5, F6 — front speed 2) are still failures.
8. **Fresh-seed replication** — re-run seeds 101–200 (100 seeds, not used in search or selection)
   and match the recorded counts (82/100 extinct, 18 survivors, 16 candidates, 16/16 forks passed)
   plus the top-example table; also checks internal consistency of the optional extended survey
   (seeds 201–400, regenerate with `npm run survey`).
9. **Build artifacts** — reports `dist/index.html` if present.

All evidence files are byte-deterministic: two consecutive `npm run search && npm run freeze &&
npm run exhibit` (and `npm run survey`) runs produce identical SHA-256 for `evidence/search.json`,
`evidence/validation.json`, `evidence/survey.json` and `src/data/exhibit.json` (wall-clock timings
go to stdout only, never into the record). `npm run verify:clean` repeats all four inside the
clean archive.

Other useful checks:

```bash
npm test               # 23 unit tests (Vitest): determinism, charge conservation, bounded execution, ISA canonicalisation, mutation-kernel invariants, recipe validation, hash parsing/clamping, fuzz invariants, light, extinction/restart, copy cost, fork/diff, checkpoints, fresh schedules, replay-data parity
npm run verify:clean   # git archive HEAD -> npm ci -> npm test -> byte-identical evidence rebuild -> npm run build -> npm run verify
npm run search         # re-run field search, rewrite evidence/search.json
npm run freeze         # re-run fork challenge + fresh schedules + fresh seeds, rewrite evidence/validation.json
npm run exhibit        # rebuild src/data/exhibit.json from evidence + snapshot
npm run survey         # optional extended survey (seeds 201–400, ~3 s) -> evidence/survey.json
```

Rebuilding evidence from scratch (byte-deterministic, ~4 s total):

```bash
npm run search && npm run freeze && npm run exhibit && npm test && npm run build && npm run verify
```

---

## 4. The exhibit & its evidence

### 4.1 Featured fork (the whole claim)

| | Change kept (`WAIT`) | Change undone (`TURN 3`) |
|---|---:|---:|
| Family machine-ticks in light (≥ 9) | **122,927** | **12** |
| Family alive at end of 600-tick window | **479** | **0** |
| Family extinct at | — | **+30 ticks** |
| Family births during window | 3,991 | 0 |
| Whole world population at end | 479 | 0 |
| Branch final hash | `9811475b3a1bd737` | `6da37bd548cbe409` |
| Branch trace hash | `2d2da6e5` | `12fa9f5d` |

- Recipe: `prometheus-1;seed=1;tick=9;child=294;slot=1;from=515;to=768;window=600`
- Fork snapshot: tick 9, 295 machines, hash `7a6d3e91b553c639`; child #0294 at (12, 27),
  heading east, light 14/15 on its next tick; parent #0237.
- One-instruction difference: `from = 515` (`TURN 3` — turn left 90°), `to = 768` (`WAIT` — end
  the turn immediately). Fork starts are byte-identical except that one slot in the child.
- Same RNG state, same light schedule (`speed 1, phase 0, radius 15, bands 1`), same all other
  machines; only the child's copied instruction is restored in branch B.

### 4.2 Prediction (written before the fork runs, then measured)

> The changed copy inherited an eastward heading. With TURN 3 replaced by WAIT it never turns; it
> steps once per tick, exactly the speed of the light front, so it should stay inside the band and
> keep copying. Its family should still be alive at the end of 600 ticks. Restoring TURN 3 should
> make the family circle on the spot, lose the front, and die out within a few dozen ticks.

Outcome: kept 479 alive / 122,927 light-ticks; restored extinct at +30 ticks with 12 light-ticks.
Matched.

### 4.3 Field search (seeds 1–40, 450 ticks, frozen world)

Before fresh trials, the world was tuned openly (band radius 15, start charge 36, initial
population 240, mutation rate 12%) and frozen as `prometheus-1`. Then the search was run and its
selection rule applied mechanically:

> First-generation single-instruction mutations whose pure lineage persists (span ≥ 150 ticks,
> ≥ 150 band-ticks, ≥ 1 living descendant at the 450-tick search end) are ranked by band-ticks
> then living descendants; the top 12 are fork-tested for 600 ticks. A fork passes when the kept
> branch has ≥ 1 living descendant at the end, kept band-ticks ≥ 3× restored band-ticks, and the
> restored lineage goes extinct within 150 ticks. The highest-contrast passing fork wins.

| Search count | Value |
|---|---:|
| Worlds (seeds 1–40) | 40 |
| Worlds extinct before tick 450 | 35 |
| Worlds surviving | 5 |
| Total births observed | 16,352 |
| Mutation events | 1,949 |
| Mutation events that never spent a tick in light | 365 |
| Mutation events that never produced a copy | 1,398 |
| Mutation events below the persistence rule | 1,944 |
| First-generation candidates under the rule | 5 |
| Fork-tested candidates | 5 |
| Forks passed | 5 |
| Founder-only control (mutation disabled) | 40/40 worlds extinct, mean extinction tick 50.15, mean 131.1 births |

All five passing candidates are the same class of event — slot 1 loses its turn — discovered
independently in different seeds:

| Seed | Tick | Slot | Change | Kept band-ticks | Undone band-ticks | Kept alive at 600 |
|---:|---:|---:|---|---:|---:|---:|
| 23 | 9 | 1 | `TURN 3 → JEQ 7, 1` | 113,753 | 15 | 480 |
| **1** | **9** | **1** | **`TURN 3 → WAIT`** | **122,927** | **12** | **479** |
| 33 | 3 | 1 | `TURN 3 → NOP` | 104,357 | 11 | 480 |
| 39 | 2 | 1 | `TURN 3 → LOAD B, 9` | 33,210 | 10 | 480 |
| 16 | 27 | 1 | `TURN 3 → LIGHT B` | 49,692 | 3 | 478 |

Seed 1 won the pre-registered rule on highest contrast (122,915 band-ticks).

### 4.4 Fresh light schedules (challenge after freeze)

Same fork snapshot and child; the schedule is re-aligned so the primary band is at the same
column on the fork tick, then varied. Pass = kept alive at 600, kept band-ticks ≥ 3× undone,
restored extinct within 150 ticks.

| ID | Schedule | Kept band-ticks | Kept alive | Undone band-ticks | Undone alive | Verdict |
|---|---|---:|---:|---:|---:|---|
| F0 | radius 15, speed 1, one band | 122,927 | 479 | 12 | 0 | PASS |
| F1 | radius 11, speed 1 | 101,117 | 478 | 11 | 0 | PASS |
| F2 | radius 13, speed 1 | 104,139 | 480 | 11 | 0 | PASS |
| F3 | radius 17, speed 1 | 117,833 | 480 | 14 | 0 | PASS |
| F4 | two bands, radius 13, speed 1 | 61,633 | 332 | 11 | 0 | PASS |
| F5 | radius 15, **speed 2** | 10 | 0 | 7 | 0 | **FAIL** |
| F6 | two bands, radius 17, **speed 2** | 543 | 2 | 287 | 1 | **FAIL** |

**5 / 7 pass; 2 fail.** The failures are honest and informative: at two tiles per tick a
one-tile-per-tick runner cannot keep pace with the front, so the trick disappears. The effect is
a speed match plus selection, not light-following or sensing.

### 4.5 Fresh-seed replication (not used in search or selection)

Seeds 101–200 (100 fresh seeds) with the frozen world: **82/100** worlds went extinct before the
450-tick search window closed, **18** survived, **16** first-generation candidates appeared (in 15
seeds), and **16/16 fork tests passed**. Every qualifying candidate was again a `TURN 3`
replacement that stops the turn (`LOAD A`, `CHARGE B`, `JEQ`, `NOP`, `JGT`, `LIGHT`, `TURN 0`,
`SUB A, B`). Strongest examples: seed 171 `TURN 3 → NOP` kept 124,756 band-ticks; seed 189
`TURN 3 → TURN 0` kept 123,372; seed 185 `TURN 3 → JGT 14, 6` kept 123,105; seed 135
`TURN 3 → LOAD A, 13` kept 122,544; seed 126 `TURN 3 → JEQ 6, 10` kept 119,165. Same phenomenon,
new weather — reproducible, not guaranteed. (The in-app drawer lists the six strongest of the 15
replication seeds that produced candidates; 16 candidates total.)

**Extended survey (optional, seeds 201–400, `npm run survey` → `evidence/survey.json`):** 172/200
worlds extinct, 28 survived, 27 first-generation candidates, **27/27 fork tests passed**; every
winning edit was again a slot-1 `TURN 3` replacement (classes: `LIGHT A` ×3, `WAIT` ×2, `NOP` ×2,
`LIGHT B` ×2, then `CHARGE A/B`, `JGT`, `JEQ`, `LOAD A/B`, `TURN 0`, `SUB A, B`, `ADD A, B` ×1
each). Combined across seeds 101–400: **254/300 extinct, 46 survived, 43 candidates, 43/43 forks
passed**, zero non-`TURN 3` winners.

### 4.6 Determinism & controls

- Identical runs: kept branch final hash repeated `9811475b3a1bd737`, trace hash repeated
  `2d2da6e5`; restored branch final hash repeated `6da37bd548cbe409`, trace hash repeated
  `12fa9f5d`; snapshot replay hash `7a6d3e91b553c639` reproduced on every run.
- Identical-branch test: two kept runs and two restored runs agree bit-for-bit; a fork where both
  branches are kept is identical (see `npm test` / `npm run verify`).
- Sparse checkpoints (state hashes at offsets 75, 150, 300, 450, 600) are recorded for both
  branches in `validation.json` / `exhibit.json` and reproduced by `npm run verify`; the offset-600
  hashes equal the branch final hashes.
- Unchanged-copy control (restore `TURN 3`, mutation disabled): 12 light-ticks, extinct at +30,
  whole world empty — restoring the one instruction alone removes the trick.
- **Sufficiency control** (keep `WAIT`, disable all further mutation): 131,255 band-ticks, 480
  alive at 600, 3,575 births. The single birth edit alone is enough; the 476 later mutations in
  the normal kept branch are not needed for the trick.
- **Mutation-rate sweep** (same fork snapshot, 10 rates 0–100%, 600 ticks each): kept family
  alive at every rate (275–480 at end; 131,255 band-ticks at 0%, 122,927 at the frozen 12%, 83,041
  at 100%) and restored always extinct at +23…+31 with 12 band-ticks. The contrast is not an
  artifact of the 12% mutation setting.
- Founder-only control at seed 1 (mutation disabled): 113 births, extinct at tick 49.

Raw files: `evidence/search.json`, `evidence/validation.json`, `src/data/exhibit.json` (the
shipped record — also downloadable from the in-app Evidence drawer).

---

## 5. The world (frozen `prometheus-1`)

Shared headless core in `src/sim/` (pure TypeScript, integer arithmetic, no DOM/network). Same core
runs in Node scripts/tests and in the browser Web Worker.

| Rule | Value |
|---|---|
| Grid | 72 × 40 torus (vertical bands, light depends on x) |
| Light | one soft vertical band, radius 15, drifting east 1 col/tick; refill `1 + floor(light/3)` up to 6/tick |
| Upkeep | 1 charge/tick; charge ≤ 0 → machine vanishes |
| Execution bound | 3 instructions per machine per tick |
| Step | `MOVE` costs 2 (blocked by an occupied tile → stays, pays 0) |
| Reproduction | automatic at charge ≥ 40: parent pays 24, child placed on a free ring-1/ring-2 tile with 12 charge (12 dissipated) |
| Mutation | 12% of copies replace exactly one of 16 instructions (uniform opcode 0–15, uniform argument, canonicalised; always differs from the old instruction) |
| Population cap | 480 living machines; copies blocked when full |
| Founder stock | 240 machines, random tiles/headings, 36 charge, program `MOVE · TURN 3 · JMP 0` |
| Registers | A, B = 0–15; `CHARGE` reads `charge >> 2`; `LIGHT` reads current tile (0–15) |

Instruction set (16 opcodes, one 16-bit word each: opcode byte + argument byte):

`NOP · MOVE · TURN arg&3 (0 straight, 1 right, 2 around, 3 left) · WAIT · LIGHT A/B · CHARGE A/B ·
LOAD A/B, imm · ADD A,B · SUB A,B · JMP t · JGT t,imm · JEQ t,imm · JLT t,imm`

There is **no** instruction for sensing light direction, no gradient, no reward, no scripted
behaviour, no copy instruction (copying is a consequence of surplus charge).

RNG: mulberry32 over a scrambled seed; every draw (placement, heading, mutation slot/opcode/arg,
spawn tile) is integer-only and part of the snapshot state.

Rendering: Canvas 2D + Web Worker. The worker records both branches (frames, ancestry metadata,
trace, metrics) and streams live worlds; the main thread draws light band, graticule, batched
trails (6 alpha buckets, 30-tick fade), shape+colour symbology (amber filled dot = kept family,
cyan hollow square = family with change undone, blue dust = other machines), the family-alive
divergence chart, and handles the timeline, inspector, and evidence drawer. Live worlds keep only
the last 120 frames (enough for the 30-tick trails) and prune ancestry metadata beyond 25k ids,
so a live session cannot grow memory without bound; window resizes redraw paused canvases and the
chart immediately.

---

## 6. Three-minute demo route

0:00 — Open the app. It lands on **Exhibit 001 · The Riders**, a labelled **recorded replay**
from seed 1, already playing. Note the founder program (`MOVE · TURN 3 · JMP 0`) and the moving
light band; the amber family of #0294 grows as the band sweeps east.

0:20 — Press **Undo the change**. The stage splits into **MUTATION KEPT** and **CHANGE UNDONE**;
both histories restart at the fork (tick 9) and play synchronised. The code card flips slot 1
from `WAIT` to `TURN 3 (restored)`; the amber family blooms, the cyan family circles and is gone
by +30 ticks. Watch the light-ticks counters diverge.

0:50 — Scrub the timeline to tick 95 / 150 / 600, press step ±1, slow to 0.5×. Click any machine
to inspect its id, ancestry, birth edit and program (try #0294 in each pane); a descendant's
inspector offers **Back to the first copy (#0294) at the fork**. Tick "dim other lineages" off to
see founder stock, or press "inspect #0294's family".

1:20 — The code card states the match plainly (copy 1 tile/tick east = light band 1 tile/tick
east → mismatch 0). Read the family-alive divergence chart and the measured outcome table:
122,927 vs 12 family light-ticks; 479 vs 0 alive at 600; extinction at +30; whole world empty in
the undone branch. The sufficiency line records the kept branch with all further mutation
disabled (131,255 light-ticks, 480 alive).

1:40 — Open **Evidence** (nav or the button). Press **Verify replay in this browser** — five PASS
lines appear in ~0.5 s (snapshot hash, determinism of both branches, recorded outcome, fresh
schedules 5/7 with F5/F6 as honest failures). Skim the field search counts, selection rule, all
five passing candidates, fresh schedules table, mutation-rate sweep, fresh seeds 101–200,
controls, limitations.

2:15 — Press **Copy shareable recipe** (URL hash encodes seed/version/fork tick/child/slot/window).
Optionally edit the hash to another candidate (e.g.
`#replay=prometheus-1;seed=33;tick=3;child=278;slot=1;from=515;to=0;window=600`) — the app
re-simulates that recipe in the worker and shows its fork.

2:35 — Click **Live world**. The frozen rules start in a worker with seed 1, amber = mutated
lineages. The **mutation ticker** lists the latest single-instruction edits at birth (tick, id,
slot, old → new). Change seed to 2 → extinction overlay at tick ~53; launch again / pick another
seed; change mutation chance, band radius (width readout), front speed 2 (watch why the trick
fails there); share the live recipe link.

2:55 — `npm ci && npm run verify` in the repo prints ALL CHECKS PASSED (repeatable from scratch,
~3 s), and `npm run verify:clean` repeats it from a fresh archive checkout and proves the
evidence rebuild is byte-identical.

---

## 7. Limitations & hostile-reviewer notes

- **Speed match, not phototaxis.** The mutation does not sense light; it removes turning. The
  report's failures (F5, F6) show the effect breaks at front speed 2. Do not claim the family
  "follows" light.
- **Rare, not universal.** 35/40 search seeds go extinct before tick 450; only 5 produce a
  qualifying family. Fresh seeds 101–200: 82/100 extinct, 18 survived, 16 candidates (15 seeds),
  16/16 fork tests passed; every winning edit again removed the turn. The winner was selected by
  a pre-registered rule from all passing candidates (all five are disclosed).
- **Finite window.** "Alive at end" means at fork + 600 ticks, at the 480-machine cap — not
  forever; the kept world is crowded.
- **Simple heredity.** One parent, one fixed uniform mutation kernel, no recombination, no
  self-modifying code, 16 fixed slots, 3 executed instructions per tick.
- **Curated world.** 72×40 torus, fixed energy numbers, one band shape, automatic copying. Tuning
  was open (radius 15, start charge 36, population 240, mutation 12%) and frozen before fresh
  schedules/seeds; the search seeds and fresh seeds are disjoint.
- **Fork state.** The fork happens at the end of the birth tick (both parent and child present,
  same RNG state). Branch B edits only the child's copied instruction; siblings and the rest of the
  world are identical. Later mutations in each branch are part of the run; kept branch finishes
  with 479 descendants of #0294 out of 479 total, restored branch ends empty.
- **Single instruction class.** All five search candidates happen to disable the founder's turn.
  That is the finding, not a hidden search bias: the mutation kernel is uniform over opcodes and
  arguments; the rule only rewards lineage persistence in light.
- **No runtime AI, no network, no accounts, no telemetry.** Static bundle; fonts are system
  stacks; all data is bundled or computed locally.

---

## 8. Repository map

```
index.html               static app shell
src/sim/                 shared headless core (pure TS, integer deterministic)
  isa.ts                 16-opcode ISA, disassembly, plain-language glosses
  config.ts              FROZEN world v1 constants (prometheus-1)
  rng.ts                 mulberry32 + seed mixing
  world.ts               light function, founder, createWorld
  sim.ts                 stepWorld (charge, bounded execution, auto-copy, mutation)
  fork.ts                runBranch / runFork / captureForkSnapshot / aligned schedules
  replay.ts              runBranchDetailed (frames + ancestry metadata for the renderer)
  snapshot.ts            serialize / restore / deterministic hashes
src/worker/sim.worker.ts Web Worker: exhibit replay recording, in-browser verify, live worlds
src/ui/main.ts           app state, playback, undo split, inspector, live controls, evidence drawer, hash routing
src/ui/render.ts         Canvas renderer (night atlas, light band, trails, shape symbology, hit test)
src/ui/recipe.ts         pure share-hash parsing/clamping/formatting (replay + live)
src/styles.css           dark museum styling, responsive, reduced-motion support
src/data/exhibit.json    generated exhibit record (snapshot, recipe, outcome, verification, search summary)
scripts/search.ts        field search + pre-registered rule + fork tests -> evidence/search.json
scripts/freeze-validate.ts  fork challenge, controls, fresh schedules, fresh seeds -> evidence/validation.json
scripts/build-exhibit.ts build src/data/exhibit.json from evidence + snapshot
scripts/verify.ts        from-scratch verification (exit non-zero on mismatch)
scripts/survey.ts        optional extended survey (seeds 201–400) -> evidence/survey.json
scripts/clean-install-check.sh  git archive -> npm ci -> test -> byte-identical evidence rebuild -> build -> verify
.github/workflows/ci.yml  GitHub Actions: npm ci -> test -> build -> verify on push/PR
tests/sim.test.ts        19 deterministic unit/evidence/invariant tests
tests/recipe.test.ts     4 hash parsing/clamping/round-trip tests
evidence/*.json          raw search, validation & survey records
docs/screenshots/        rendered UI captures used for QA (refreshed from the final build):
                         01-exhibit-top.png · 02-undo-split.png · 03-outcome-cards.png
                         04-evidence-drawer.png · 04-evidence-verify.png · 05-live-seed1.png
                         06-inspector.png · 06-mobile-split.png · 07-mobile-390x844.png
                         07-mobile-live.png · 08-laptop-1366x768.png
docs/QA.md               browser QA checklist (manual acceptance walk-through)
GOALCUP.md, RECOVERY.md  this document + brief recovery notes
```

---

## 9. Closing status

- Working build at every milestone; pushed to <https://github.com/shitialo/prometheus>.
- GitHub Actions CI (`.github/workflows/ci.yml`, Node 22, actions v5) runs `npm ci`, `npm test`,
  `npm run build`, `npm run verify` on every push; verified green in ~20 s on the public repo
  (<https://github.com/shitialo/prometheus/actions>). README carries the status badge.
- Milestone tags and GitHub releases: **v1.0.0** (core exhibit & evidence) at
  <https://github.com/shitialo/prometheus/releases/tag/v1.0.0> and **v1.0.1** (responsive, a11y
  and robustness polish) at <https://github.com/shitialo/prometheus/releases/tag/v1.0.1>.
- Fresh clone from GitHub (commit `437bbed`) re-checked on a clean machine path: `npm ci` (44
  packages), `npm test` 23/23, `npm run build`, `npm run verify` ALL CHECKS PASSED, and
  `npm run verify:clean` exit 0 — the public repo alone is sufficient to reproduce everything.
- Secret hygiene re-audited: no `.env`/credential/key paths in the full git history, and
  `git grep` across tracked files finds no token/private-key/password patterns or email
  addresses (screenshots included in the path audit).
- Dev-server smoke (`npm run dev`, Vite 8 module worker): load-to-ready 441 ms (worker 120 ms),
  in-browser verify 5/0, only same-origin resources, zero console errors. `npm audit` (prod and
  dev) reports **0 vulnerabilities**; `.nvmrc` pins Node 22.
- Final gates: `npm ci`, `npm test` (23 tests), `npm run build`, `npm run verify` (all checks
  passed), `npm run verify:clean` (fresh archive checkout, evidence byte-identical rebuild). Browser QA at 1440×1000, 1366×768,
  1280×800, 1024×768 and 390×844 with no console errors and no horizontal overflow, **Undo above
  the fold at every size** (a short-viewport media query compacts the hero at ≤840 px height and
  ≥561 px width: at 1366×768 Undo is y 338–393 with 302 px of canvas visible; at 800×600 Undo is
  y 323–377 with 96 px of canvas visible, up from 5 px; 768×1024 keeps the full hero).
  A DOM audit found zero unnamed buttons/inputs, duplicate ids or unlabeled canvases; an
  axe-core audit reported **0 violations** across the exhibit, split+inspector, evidence drawer
  and live world, and was re-run after the responsive changes: still 0 on desktop, mobile
  390×844 (exhibit + split) and landscape 667×375; WCAG contrast computed for the palette (faint text 5.6:1 on bg / 5.2:1 on
  panel); there are zero external resource requests; sub-path hosting was verified under
  `/sub/`; shared-recipe reload and invalid-recipe fallback both work; live history is bounded at
  120 frames; `prefers-reduced-motion: reduce` loads paused at tick 0 with Play and resumes on
  explicit press; phones down to 320×568 are overflow-free in exhibit, split and live states, and
  a ≤560 px phone hero keeps Undo above the fold (375×667: y 447–494; 390×844: y 447–494;
  320×568: y 516–564); landscape phones ≤430 px tall get an ultra-short hero that hides the deck
  paragraph (667×375: Undo y 242–297; 844×390: y 242–297 with 20 px of canvas visible); worker
  replay ≈ 110–145 ms; split-view redraw ≈ 5 ms at the population cap (after warm-up).
- Pointer journey (real clicks, no test hooks): load → **Undo the change** → pause → scrub to tick 95
  → inspect #0294's family → Evidence → **Verify replay in this browser** (5 PASS / 0 FAIL) → Esc →
  Live world → seed 2, mutation 20%, radius 17 → Launch → pause. Completed with zero console errors;
  load-to-ready ≈ 336 ms including a 117 ms worker replay; live world reached tick 28 in ≈ 1.4 s.
- After first load the app works fully offline (CDP network emulation: split, scrub and the
  in-browser verify 5/0 all pass with `navigator.onLine === false`, zero external requests); the
  default load also writes the replay recipe hash into the address bar so the bare URL is
  shareable. Canvas hover was also checked against pixels: hovering a rendered amber
  machine sets `cursor:pointer` (canvas hit-test), and a pointer click there opened Machine #0438
  (“descendant of #0294”); clicking the empty grid clears the inspector.
- Deep-link & hash routing checked: `#live=seed=7;mut=120;radius=13;speed=2` opens Live world
  directly (seed 7, 12%, radius 13, speed 2; tick 34 after 2.2 s); clicking **Exhibit 001**
  loads the replay and rewrites the hash to the recipe; clicking **Live world** restores the live
  config and `#live=` hash; a programmatic `location.hash` change re-routes and restarts live
  with the new rules (seed 3, 6%, radius 17). Zero console errors.
- Shared-recipe window extremes checked: `window=10` loads in ≈330 ms (clock `/ 10`, scrub max 10,
  split/clamp at tick 10 fine); `window=2000` loads in ≈620 ms (worker 333 ms) and split redraw at
  tick 1500 takes ≈11 ms avg — no errors. This test caught and fixed the stage clock total staying
  `/ 600` for custom windows; it now follows the recipe window.
- Keyboard path verified with real key events: Space pauses/resumes, ArrowRight/ArrowLeft step
  ±1 tick, U toggles the undo split and back. Malformed hashes fall back deterministically
  (broken `#replay=` segments load the bundled recipe; non-numeric live params are ignored so the
  defaults apply; live params clamp to seed ≤ 2³¹−1, mutation ≤ slider max 30%, radius 7–21,
  speed 1 or 2). Zero console errors.
- Tampered shared recipes are rejected, not silently mislabelled: the worker validates the
  recipe's slot/from/to against the fork snapshot child (and that the child is alive with a birth
  edit). Mismatched slot, mismatched edit bytes, missing child or a future fork tick each show the
  error toast and fall back to the bundled exhibit; the genuine seed 33 recipe still loads as
  custom. Zero console errors.
- Rapid-interaction stress: 8 undo clicks in 0.24 s end in the consistent single-pane state
  (even count, aria-pressed=false, pane-b hidden); 6 play clicks end playing; 15 random scrubs
  land on the last value paused; six live↔exhibit cycles end on exhibit with tick preserved;
  5 drawer open/Esc cycles end closed; two hash changes 60 ms apart settle on the last hash
  (bundled seed 1) with custom=false. Zero console errors throughout.
- Live-world controls verified end-to-end: seed 2 → extinction overlay at tick 53 (156 births,
  15 mutations) → **Launch again** restarts cleanly; 4× speed; pause + step moves tick 16→17;
  **Random** changed seed 2→984236; front-speed 2 button updates the HUD and the world collapses
  (pop 2 at tick 44); **Copy live recipe link** fallback toast shows
  `…/#live=seed=984236;mut=120;radius=15;speed=2`. Zero console errors.
- Live canvas hit-testing verified with real pixel coordinates: hovering a live machine dot sets
  `cursor: pointer`; a pointer click opens `INSPECTING · LIVE WORLD — Machine #0368 · carries a
  mutation in its ancestry · born tick 28 · parent #0332` with the chain `#0368 ← #0332 ← #0294
  ← …`; no “back to first copy” button in live mode (as intended). Zero errors.
- Evidence drawer is a proper modal dialog (`div role="dialog"` — an `aside` with `role=dialog`
  trips axe `aria-allowed-role`), `aria-modal="true"`, labelled “Evidence, controls and
  limitations”; opening moves focus to the Close button, Tab/Shift+Tab wrap across the 11 drawer
  controls (Tab on last → Close; Shift+Tab on first → last), exhibit shortcuts (e.g. Space) are
  ignored while open, and Escape closes and restores focus to the triggering Evidence nav button.
  axe-core re-run on the open dialog: 0 violations. Zero errors.
- Auto-play loop verified end-to-end: at 4× speed (rAF frames forced by screenshots in the
  headless harness) the tick climbed 230.7 → 276.0 → … → 590.7 → **600** (held at the window
  end) → next frame restarted at **30.7** and kept playing. Zero errors.
