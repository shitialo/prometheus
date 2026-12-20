/**
 * PROMETHEUS — extended field survey (optional, seeds 201–400).
 *
 * Repeats the fresh-seed replication on 200 more disjoint seeds to check that
 * the phenomenon (and the dominant edit class) is not a small-sample fluke.
 * Not part of the default verify path (which re-runs seeds 101–200); regenerate
 * with `npm run survey`. Writes evidence/survey.json.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PARAMS, DEFAULT_SCHEDULE, WORLD_VERSION } from '../src/sim/config';
import { replicateSeeds } from '../src/sim/replicate';

function main() {
  const t0 = Date.now();
  const seeds = Array.from({ length: 200 }, (_, i) => 201 + i);
  const rep = replicateSeeds(seeds);
  const classes = new Map<string, number>();
  const rows: Array<Record<string, unknown>> = [];
  let allSlot1TurnLoss = true;
  for (const r of rep.results) {
    if (!r.best) continue;
    classes.set(r.best.toText, (classes.get(r.best.toText) ?? 0) + 1);
    if (r.best.fromText !== 'TURN 3' || r.best.slot !== 1) allSlot1TurnLoss = false;
    rows.push({
      seed: r.seed,
      candidates: r.candidates,
      forksPassed: r.forksPassed,
      best: r.best,
    });
  }
  const out = {
    generatedBy: 'scripts/survey.ts',
    worldVersion: WORLD_VERSION,
    frozen: { params: DEFAULT_PARAMS, schedule: DEFAULT_SCHEDULE },
    seeds: { first: seeds[0], last: seeds[seeds.length - 1], count: seeds.length },
    ticksPerSeed: rep.ticksPerSeed,
    forkWindow: rep.forkWindow,
    counts: {
      worlds: seeds.length,
      worldsExtinct: rep.worldsExtinct,
      worldsSurvived: rep.worldsSurvived,
      candidates: rep.candidates,
      forksPassed: rep.forksPassed,
    },
    winningEditClasses: [...classes.entries()].sort((a, b) => b[1] - a[1]).map(([toText, count]) => ({ toText, count })),
    allWinnersSlot1TurnLoss: allSlot1TurnLoss,
    candidateSeeds: rows,
  };
  const here = dirname(fileURLToPath(import.meta.url));
  const outPath = resolve(here, '../evidence/survey.json');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log(
    `survey seeds ${seeds[0]}–${seeds[seeds.length - 1]}: ${rep.worldsExtinct}/${seeds.length} extinct, ${rep.worldsSurvived} survived, ${rep.candidates} candidates, ${rep.forksPassed} forks passed; all slot-1 TURN 3: ${allSlot1TurnLoss}; ${Date.now() - t0} ms`,
  );
}

main();
