/**
 * PROMETHEUS — freeze validation.
 *
 * Takes the candidate selected by the pre-registered rule in evidence/search.json
 * and challenges it: exact snapshot replay, determinism, single-instruction diff,
 * fork outcome, unchanged-copy control, fresh aligned light schedules, and fresh
 * seeds not used during search. Writes evidence/validation.json.
 */
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PARAMS,
  DEFAULT_SCHEDULE,
  W,
  WORLD_VERSION,
  type LightSchedule,
} from '../src/sim/config';
import { alignedSchedule, branchCheckpoints, captureForkSnapshot, runBranch, runFork } from '../src/sim/fork';
import { PROGRAM_LEN } from '../src/sim/isa';
import { stepWorld } from '../src/sim/sim';
import { fromSnapshot, stateHash, toSnapshot } from '../src/sim/snapshot';
import { createWorld, FOUNDER_HEX, lightAt, mod } from '../src/sim/world';
import { replicateSeeds } from '../src/sim/replicate';
import type { Snapshot } from '../src/sim/types';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const FORK_WINDOW = 600;

interface Selected {
  seed: number;
  eventId: number;
  tick: number;
  parentId: number;
  childId: number;
  slot: number;
  from: number;
  to: number;
  fromText: string;
  toText: string;
  fork: {
    snapshotHash: string;
    kept: { lineageBandTicks: number; lineageAliveEnd: number; lineageExtinctAt: number | null };
    restored: { lineageBandTicks: number; lineageAliveEnd: number; lineageExtinctAt: number | null };
  };
}

function main() {
  const search = JSON.parse(readFileSync(resolve(ROOT, 'evidence/search.json'), 'utf8'));
  const sel: Selected = search.search.selected;
  if (!sel) throw new Error('no selected candidate in evidence/search.json');

  // 1. Rebuild the fork snapshot from seed + tick.
  const snap: Snapshot = captureForkSnapshot({ seed: sel.seed, tick: sel.tick, childId: sel.childId });
  const snapAgain = captureForkSnapshot({ seed: sel.seed, tick: sel.tick, childId: sel.childId });
  const snapHash = stateHash(fromSnapshot(snap));
  const replayMatch = snapHash === search.search.candidatesTested.find((c: any) => c.seed === sel.seed && c.eventId === sel.eventId).fork.snapshotHash;
  const reproduceEqual = JSON.stringify(snap) === JSON.stringify(snapAgain);
  if (!replayMatch) throw new Error('snapshot hash differs from search evidence');

  const kid = snap.machines.find((m) => m.id === sel.childId)!;
  const parent = snap.machines.find((m) => m.id === sel.parentId);
  if (!kid) throw new Error('child missing from fork snapshot');

  // Program diff vs founder: count differing slots.
  let founderDiffs = 0;
  const diffSlots: number[] = [];
  const childProg = kid.prog;
  for (let i = 0; i < PROGRAM_LEN; i++) {
    const founderInstr = parseInt(FOUNDER_HEX.slice(i * 4, i * 4 + 4), 16);
    if (parseInt(childProg.slice(i * 4, i * 4 + 4), 16) !== founderInstr) {
      founderDiffs++;
      diffSlots.push(i);
    }
  }

  // 2. Fork: kept vs restored.
  const fork1 = runFork(snap, sel.childId, FORK_WINDOW);
  const fork2 = runFork(snap, sel.childId, FORK_WINDOW);
  const determinism = {
    keptFinalHash: fork1.kept.metrics.finalHash,
    keptFinalHashRepeat: fork2.kept.metrics.finalHash,
    keptEqual: fork1.kept.metrics.finalHash === fork2.kept.metrics.finalHash,
    keptTraceEqual: fork1.kept.metrics.traceHash === fork2.kept.metrics.traceHash,
    restoredFinalHash: fork1.restored.metrics.finalHash,
    restoredFinalHashRepeat: fork2.restored.metrics.finalHash,
    restoredEqual: fork1.restored.metrics.finalHash === fork2.restored.metrics.finalHash,
    restoredTraceEqual: fork1.restored.metrics.traceHash === fork2.restored.metrics.traceHash,
  };
  // Identical-branch check: two "kept" runs must agree; two "restored" runs must agree.
  // Single-instruction difference check: compare serialized fork-start snapshots A/B.
  const snapB = JSON.parse(JSON.stringify(snap));
  const kidB = snapB.machines.find((m: any) => m.id === sel.childId);
  kidB.prog = childProg.slice(0, sel.slot * 4) + (sel.from & 0xffff).toString(16).padStart(4, '0') + childProg.slice(sel.slot * 4 + 4);
  let differingSlots = 0;
  for (let i = 0; i < snap.machines.length; i++) {
    const a = snap.machines[i];
    const b = snapB.machines[i];
    const sameExceptProg = JSON.stringify({ ...a, prog: '' }) === JSON.stringify({ ...b, prog: '' });
    if (!sameExceptProg) differingSlots = 999;
    if (a.prog !== b.prog) {
      for (let j = 0; j < PROGRAM_LEN; j++) {
        if (a.prog.slice(j * 4, j * 4 + 4) !== b.prog.slice(j * 4, j * 4 + 4)) differingSlots++;
      }
    }
  }

  // 3. Unchanged-copy control: restore the instruction and disable all further mutation.
  const snapNoMut = fromSnapshot(snap);
  snapNoMut.params.mutationPerMille = 0;
  const unchangedCopy = runBranch(toSnapshot(snapNoMut), sel.childId, FORK_WINDOW, true);

  // 3b. Sufficiency control: keep the birth edit but disable all further mutation.
  const snapKeptNoMut = fromSnapshot(snap);
  snapKeptNoMut.params.mutationPerMille = 0;
  const keptUnmutated = runBranch(toSnapshot(snapKeptNoMut), sel.childId, FORK_WINDOW, false);

  // 3c. Mutation-rate sensitivity: vary the kernel rate on the same fork snapshot.
  const sensitivityRates = [0, 30, 60, 120, 180, 240, 360, 480, 700, 1000];
  const mutationSensitivity = sensitivityRates.map((perMille) => {
    const s = fromSnapshot(snap);
    s.params.mutationPerMille = perMille;
    const k = runBranch(toSnapshot(s), sel.childId, FORK_WINDOW, false).metrics;
    const r = runBranch(toSnapshot(s), sel.childId, FORK_WINDOW, true).metrics;
    return {
      perMille,
      ratePct: perMille / 10,
      keptBandTicks: k.lineageBandTicks,
      keptAliveEnd: k.lineageAliveEnd,
      keptFinalHash: k.finalHash,
      restoredBandTicks: r.lineageBandTicks,
      restoredAliveEnd: r.lineageAliveEnd,
      restoredExtinctAt: r.lineageExtinctAt,
      restoredFinalHash: r.finalHash,
    };
  });

  // 3d. Sparse checkpoints along both branches (recorded state hashes).
  const checkpointOffsets = [75, 150, 300, 450, 600];
  const checkpoints = {
    offsets: checkpointOffsets,
    kept: branchCheckpoints(snap, sel.childId, FORK_WINDOW, false, checkpointOffsets),
    restored: branchCheckpoints(snap, sel.childId, FORK_WINDOW, true, checkpointOffsets),
  };

  // 4. Founder-only control at the same seed (whole world, mutation disabled).
  const founderWorld = createWorld({ seed: sel.seed, params: { mutationPerMille: 0 } });
  let founderMaxPop = 0;
  for (let t = 0; t < FORK_WINDOW; t++) {
    stepWorld(founderWorld);
    if (founderWorld.machines.length > founderMaxPop) founderMaxPop = founderWorld.machines.length;
    if (founderWorld.machines.length === 0) break;
  }

  // 5. Fresh light schedules, aligned so the primary band is at the same column
  //    on the fork tick (same external condition at the fork), then diverging.
  const forkCenter = mod(snap.schedule.phase + snap.tick * snap.schedule.speed, W);
  const scheduleDefs: Array<{ id: string; desc: string; partial: Partial<LightSchedule> }> = [
    { id: 'F0', desc: 'frozen schedule re-aligned (radius 15, speed 1, one band)', partial: { radius: 15, speed: 1, bands: 1 } },
    { id: 'F1', desc: 'narrow band (radius 11, speed 1)', partial: { radius: 11, speed: 1, bands: 1 } },
    { id: 'F2', desc: 'medium band (radius 13, speed 1)', partial: { radius: 13, speed: 1, bands: 1 } },
    { id: 'F3', desc: 'wide band (radius 17, speed 1)', partial: { radius: 17, speed: 1, bands: 1 } },
    { id: 'F4', desc: 'two bands (radius 13, speed 1)', partial: { radius: 13, speed: 1, bands: 2 } },
    { id: 'F5', desc: 'fast front (radius 15, speed 2)', partial: { radius: 15, speed: 2, bands: 1 } },
    { id: 'F6', desc: 'fast front wide (radius 17, speed 2)', partial: { radius: 17, speed: 2, bands: 2 } },
  ];
  const freshSchedules = scheduleDefs.map((def) => {
    const sched = alignedSchedule({ ...def.partial, id: def.id }, snap.tick, forkCenter);
    const snapF = JSON.parse(JSON.stringify(snap)) as Snapshot;
    snapF.schedule = sched;
    const k = runBranch(snapF, sel.childId, FORK_WINDOW, false).metrics;
    const r = runBranch(snapF, sel.childId, FORK_WINDOW, true).metrics;
    const ratio = k.lineageBandTicks / Math.max(1, r.lineageBandTicks);
    const pass =
      k.lineageAliveEnd > 0 &&
      k.lineageBandTicks >= 3 * Math.max(1, r.lineageBandTicks) &&
      r.lineageExtinctAt !== null &&
      r.lineageExtinctAt <= 150;
    return {
      id: def.id,
      desc: def.desc,
      schedule: sched,
      kept: {
        bandTicks: k.lineageBandTicks,
        coreTicks: k.lineageCoreTicks,
        aliveEnd: k.lineageAliveEnd,
        maxAlive: k.lineageMaxAlive,
        births: k.lineageBirths,
        extinctAt: k.lineageExtinctAt,
        finalHash: k.finalHash,
      },
      restored: {
        bandTicks: r.lineageBandTicks,
        coreTicks: r.lineageCoreTicks,
        aliveEnd: r.lineageAliveEnd,
        extinctAt: r.lineageExtinctAt,
        finalHash: r.finalHash,
      },
      ratio,
      pass,
    };
  });

  // 6. Fresh seeds (100 seeds, not used for search or selection).
  const freshSeeds = Array.from({ length: 100 }, (_, i) => 101 + i);
  const replication = replicateSeeds(freshSeeds);
  const freshSeedResults = replication.results;
  const freshSurvivors = replication.worldsSurvived;
  const freshCandidates = replication.candidates;
  const freshForksPassed = replication.forksPassed;

  // 7. Verify search metrics match this replay.
  const searchCand = search.search.candidatesTested.find((c: any) => c.seed === sel.seed && c.eventId === sel.eventId);
  const metricsMatchSearch =
    searchCand.fork.kept.finalHash === fork1.kept.metrics.finalHash &&
    searchCand.fork.restored.finalHash === fork1.restored.metrics.finalHash &&
    searchCand.fork.kept.lineageBandTicks === fork1.kept.metrics.lineageBandTicks &&
    searchCand.fork.restored.lineageBandTicks === fork1.restored.metrics.lineageBandTicks;

  const childHeading = ['east', 'south', 'west', 'north'][kid.h] as string; // deserialize: kids from snap are serialized, h numeric
  const kidLightAtFork = lightAt(Number(kid.x), snap.tick + 1, snap.schedule);

  const out = {
    worldVersion: WORLD_VERSION,
    generatedBy: 'scripts/freeze-validate.ts',
    recipe: {
      worldVersion: WORLD_VERSION,
      seed: sel.seed,
      forkTick: snap.tick,
      parentId: sel.parentId,
      childId: sel.childId,
      slot: sel.slot,
      from: sel.from,
      to: sel.to,
      fromText: sel.fromText,
      toText: sel.toText,
      window: FORK_WINDOW,
      schedule: DEFAULT_SCHEDULE,
      params: DEFAULT_PARAMS,
      snapshotHash: snapHash,
      snapshotMachines: snap.machines.length,
    },
    snapshot: {
      replayMatch,
      reproduceEqual,
      snapshotHash: snapHash,
      tick: snap.tick,
      machines: snap.machines.length,
      child: {
        id: kid.id,
        parent: kid.parent,
        bornTick: kid.bornTick,
        x: kid.x,
        y: kid.y,
        heading: childHeading,
        lightAtNextTick: kidLightAtFork,
        editSlot: kid.editSlot,
        editFrom: sel.from,
        editTo: sel.to,
      },
      parentStillAlive: parent !== undefined,
      programDiffFromFounder: { differingSlots: founderDiffs, slots: diffSlots },
      forkStartDiff: { differingInstructionSlots: differingSlots },
      metricsMatchSearch,
    },
    prediction:
      'The changed copy inherited an eastward heading. With TURN 3 replaced by WAIT it never turns; it steps once per tick, exactly the speed of the light front, so it should stay inside the band and keep copying. Its family should still be alive at the end of 600 ticks. Restoring TURN 3 should make the family circle on the spot, lose the front, and die out within a few dozen ticks.',
    fork: {
      window: FORK_WINDOW,
      kept: fork1.kept.metrics,
      restored: fork1.restored.metrics,
      contrastBandTicks: fork1.kept.metrics.lineageBandTicks - fork1.restored.metrics.lineageBandTicks,
      keptTraceHash: fork1.kept.metrics.traceHash,
      restoredTraceHash: fork1.restored.metrics.traceHash,
    },
    unchangedCopyControl: unchangedCopy.metrics,
    keptUnmutatedControl: keptUnmutated.metrics,
    determinism,
    founderControl: {
      seed: sel.seed,
      mutationPerMille: 0,
      extinctAt: founderWorld.machines.length === 0 ? founderWorld.tick : null,
      endPop: founderWorld.machines.length,
      maxPop: founderMaxPop,
      births: founderWorld.ledger.births,
    },
    mutationSensitivity,
    checkpoints,
    freshSchedules,
    freshSchedulesSummary: {
      total: freshSchedules.length,
      passed: freshSchedules.filter((f) => f.pass).length,
      failed: freshSchedules.filter((f) => !f.pass).map((f) => f.id),
    },
    freshSeeds: {
      seeds: freshSeeds,
      worldsExtinct: freshSeeds.length - freshSurvivors,
      worldsSurvived: freshSurvivors,
      candidates: freshCandidates,
      forksPassed: freshForksPassed,
      results: freshSeedResults,
    },
  };

  mkdirSync(resolve(ROOT, 'evidence'), { recursive: true });
  writeFileSync(resolve(ROOT, 'evidence/validation.json'), JSON.stringify(out, null, 2));
  console.log('selected', { seed: sel.seed, tick: sel.tick, child: sel.childId, edit: `${sel.fromText} -> ${sel.toText}`, heading: childHeading, lightAtFork: kidLightAtFork, x: kid.x });
  console.log('fork kept', { band: fork1.kept.metrics.lineageBandTicks, aliveEnd: fork1.kept.metrics.lineageAliveEnd, extinct: fork1.kept.metrics.lineageExtinctAt, totalPopEnd: fork1.kept.metrics.totalPopEnd });
  console.log('fork restored', { band: fork1.restored.metrics.lineageBandTicks, aliveEnd: fork1.restored.metrics.lineageAliveEnd, extinct: fork1.restored.metrics.lineageExtinctAt, totalPopEnd: fork1.restored.metrics.totalPopEnd });
  console.log('unchanged-copy control', { band: unchangedCopy.metrics.lineageBandTicks, aliveEnd: unchangedCopy.metrics.lineageAliveEnd, extinct: unchangedCopy.metrics.lineageExtinctAt });
  console.log('kept, mutation disabled control', { band: keptUnmutated.metrics.lineageBandTicks, aliveEnd: keptUnmutated.metrics.lineageAliveEnd, births: keptUnmutated.metrics.lineageBirths });
  console.log('determinism', determinism);
  console.log('diff', founderDiffs, diffSlots, 'forkStartDiff', differingSlots, 'replayMatch', replayMatch, 'metricsMatchSearch', metricsMatchSearch, 'reproduceEqual', reproduceEqual);
  console.log('mutation sweep:', mutationSensitivity.map((m) => `${m.ratePct}%:${m.keptAliveEnd}/${m.restoredAliveEnd}`).join(' '));
  console.log('fresh schedules:');
  for (const f of freshSchedules) console.log('  ', f.id, f.desc, 'kept', f.kept.bandTicks, f.kept.aliveEnd, 'restored', f.restored.bandTicks, f.restored.aliveEnd, 'pass', f.pass);
  console.log('fresh seeds', { extinct: freshSeeds.length - freshSurvivors, survived: freshSurvivors, candidates: freshCandidates, forksPassed: freshForksPassed });
  for (const r of freshSeedResults) if (r.best) console.log('   fresh seed', r.seed, r.best);
}

main();
