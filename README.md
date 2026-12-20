# PROMETHEUS

**A browser museum of things nobody programmed on purpose.**

[![ci](https://github.com/shitialo/prometheus/actions/workflows/ci.yml/badge.svg)](https://github.com/shitialo/prometheus/actions/workflows/ci.yml)

![PROMETHEUS — Exhibit 001: Undo the change, side-by-side replay](docs/screenshots/02-undo-split.png)

**Exhibit 001 — The Riders.** A band of light sweeps across a small deterministic world.
Machines spend charge to move; surplus charge makes a copy nearby, with one instruction
occasionally changed. At tick 9 of seed 1, one copy's `TURN 3` became `WAIT`. Its family now
keeps pace with the light front. Undo that one instruction and the trick disappears.

The app opens directly on the recorded replay (labelled as such) with one primary control:
**Undo the change** — restoring the single edited instruction and running both histories side by
side from the same fork. Scrub, step, inspect any machine's ancestry and program, open the
evidence drawer, change rules and launch a fresh live world.

- Local, static, deterministic TypeScript. No accounts, network, or runtime AI.
- Shared headless simulation core + Web Worker + Canvas. MIT licence.
- Accessible by construction (axe-core clean), respects `prefers-reduced-motion`, and ships
  relative asset paths so `dist/` works at a domain root or any sub-path.

## Run

Node.js 22+ (see `.nvmrc`).

```bash
npm ci
npm run dev                 # http://127.0.0.1:5173
# or production
npm run build && npm run preview   # http://127.0.0.1:4173
```

## Verify from scratch

```bash
npm ci && npm run verify    # re-runs search, rebuilds snapshot, replays forks, fresh schedules/seeds
npm test                    # 22 deterministic tests (2 files)
npm run verify:clean        # clean-archive install + byte-identical evidence rebuild check
```

Full purpose, evidence tables, limitations and a three-minute demo route: **[GOALCUP.md](./GOALCUP.md)**.
Recovery notes: **[RECOVERY.md](./RECOVERY.md)**. Evidence: `evidence/search.json`,
`evidence/validation.json`, `evidence/survey.json`, `src/data/exhibit.json`.

Rendered captures: `docs/screenshots/` (exhibit top, undo split, outcome cards, evidence drawer
& in-browser verify, inspector, live world, mobile and short-laptop layouts). Browser QA
checklist: **[docs/QA.md](./docs/QA.md)**.

Repo: <https://github.com/shitialo/prometheus>
