/**
 * Assemble src/data/exhibit.json (the record shipped with the app) from the
 * frozen search + validation evidence and the replayed fork snapshot.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureForkSnapshot } from '../src/sim/fork';
import { disasm, explain, PROGRAM_LEN } from '../src/sim/isa';
import { stateHash, fromSnapshot } from '../src/sim/snapshot';
import { FOUNDER_HEX } from '../src/sim/world';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

function main() {
  const search = JSON.parse(readFileSync(resolve(ROOT, 'evidence/search.json'), 'utf8'));
  const validation = JSON.parse(readFileSync(resolve(ROOT, 'evidence/validation.json'), 'utf8'));
  const recipe = validation.recipe;
  const snap = captureForkSnapshot({ seed: recipe.seed, tick: recipe.forkTick, childId: recipe.childId });
  const hash = stateHash(fromSnapshot(snap));
  if (hash !== recipe.snapshotHash) throw new Error('snapshot hash mismatch while building exhibit');

  const kid = snap.machines.find((m) => m.id === recipe.childId)!;
  const from = recipe.from;
  const to = recipe.to;

  const founderSlots = [];
  for (let i = 0; i < PROGRAM_LEN; i++) {
    const instr = parseInt(FOUNDER_HEX.slice(i * 4, i * 4 + 4), 16);
    founderSlots.push({ index: i, instr, text: disasm(instr), gloss: explain(instr) });
  }

  const passingCandidates = search.search.candidatesTested
    .filter((c: any) => c.fork?.pass)
    .map((c: any) => ({
      seed: c.seed,
      tick: c.tick,
      childId: c.childId,
      slot: c.slot,
      fromText: c.fromText,
      toText: c.toText,
      keptBandTicks: c.fork.kept.lineageBandTicks,
      restoredBandTicks: c.fork.restored.lineageBandTicks,
      keptAliveEnd: c.fork.kept.lineageAliveEnd,
      restoredExtinctAt: c.fork.restored.lineageExtinctAt,
    }));

  const exhibit = {
    exhibitId: 'exhibit-001-riders',
    worldVersion: validation.worldVersion,
    title: 'The Riders',
    kicker: 'EXHIBIT 001 · RECORDED REPLAY · WORLD v1 · SEED 1',
    headline: 'A copy forgot to turn, and the light carried it.',
    deck: 'A band of light sweeps across a small world. Machines burn charge to move; surplus charge makes a copy nearby, with one instruction occasionally changed. At tick 9, one copy stopped turning. Nobody told it to follow the light.',
    recipe: {
      ...recipe,
      recipeString: `prometheus-1;seed=${recipe.seed};tick=${recipe.forkTick};child=${recipe.childId};slot=${recipe.slot};from=${recipe.from};to=${recipe.to};window=${recipe.window}`,
    },
    snapshot: snap,
    featured: {
      childId: recipe.childId,
      parentId: recipe.parentId,
      bornTick: kid.bornTick,
      x: kid.x,
      y: kid.y,
      heading: kid.h,
      headingName: ['east', 'south', 'west', 'north'][kid.h],
      lightAtNextTick: validation.snapshot.child.lightAtNextTick,
      slot: recipe.slot,
      from,
      to,
      fromText: disasm(from),
      toText: disasm(to),
      fromGloss: explain(from),
      toGloss: explain(to),
      founderSlots,
      founderHex: FOUNDER_HEX,
    },
    prediction: validation.prediction,
    outcome: {
      window: validation.fork.window,
      kept: validation.fork.kept,
      restored: validation.fork.restored,
      contrastBandTicks: validation.fork.contrastBandTicks,
      keptTraceHash: validation.fork.keptTraceHash,
      restoredTraceHash: validation.fork.restoredTraceHash,
      unchangedCopy: validation.unchangedCopyControl,
      keptUnmutated: validation.keptUnmutatedControl,
      founderControl: validation.founderControl,
    },
    verification: {
      snapshot: validation.snapshot,
      determinism: validation.determinism,
      mutationSensitivity: validation.mutationSensitivity,
      checkpoints: validation.checkpoints,
      freshSchedules: validation.freshSchedules,
      freshSchedulesSummary: validation.freshSchedulesSummary,
      freshSeeds: {
        seeds: validation.freshSeeds.seeds,
        worldsExtinct: validation.freshSeeds.worldsExtinct,
        worldsSurvived: validation.freshSeeds.worldsSurvived,
        candidates: validation.freshSeeds.candidates,
        forksPassed: validation.freshSeeds.forksPassed,
        examplesTotal: validation.freshSeeds.results.filter((r: any) => r.best).length,
        examples: validation.freshSeeds.results
          .filter((r: any) => r.best)
          .sort((a: any, b: any) => b.best.keptBand - a.best.keptBand)
          .slice(0, 6)
          .map((r: any) => ({ seed: r.seed, ...r.best })),
      },
    },
    search: {
      seeds: search.search.seeds,
      ticksPerSeed: search.search.ticksPerSeed,
      selectionRule: search.search.selectionRule,
      counts: search.search.counts,
      misses: search.search.misses,
      founderControl: {
        worlds: search.search.founderControl.worlds,
        worldsExtinct: search.search.founderControl.worldsExtinct,
        avgExtinctTick: search.search.founderControl.avgExtinctTick,
        avgBirths: search.search.founderControl.avgBirths,
      },
      passingCandidates,
    },
    rules: {
      width: 72,
      height: 40,
      budget: 3,
      moveCost: 2,
      upkeep: 1,
      maxCharge: 60,
      copyThreshold: 40,
      copyCost: 24,
      childCharge: 12,
      maxPop: 480,
      mutationRate: search.frozen.params.mutationPerMille / 10,
      bandRadius: search.frozen.schedule.radius,
      bandSpeed: search.frozen.schedule.speed,
      bandThreshold: 9,
      coreThreshold: 13,
    },
  };

  const outPath = resolve(ROOT, 'src/data/exhibit.json');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(exhibit, null, 2));
  console.log('wrote', outPath, 'snapshot hash', hash, 'machines', snap.machines.length);
}

main();
