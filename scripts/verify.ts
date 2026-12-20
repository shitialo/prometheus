/**
 * PROMETHEUS — verify the exhibit from scratch.
 *
 * Re-runs the search, rebuilds the fork snapshot from seed + version + tick,
 * replays both histories, checks determinism, the one-instruction diff, the
 * unchanged-copy control, all fresh light schedules (including the recorded
 * failures), and the fresh-seed replication. Exits non-zero on any mismatch.
 *
 *   npm run verify
 */
import { readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PARAMS, DEFAULT_SCHEDULE, WORLD_VERSION } from '../src/sim/config';
import { branchCheckpoints, captureForkSnapshot, runBranch, runFork } from '../src/sim/fork';
import { disasm, PROGRAM_LEN } from '../src/sim/isa';
import { stepWorld } from '../src/sim/sim';
import { fromSnapshot, stateHash, toSnapshot } from '../src/sim/snapshot';
import { createWorld, FOUNDER_HEX } from '../src/sim/world';
import { replicateSeeds } from '../src/sim/replicate';
import { runSearch } from './search';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  if (ok) {
    console.log(`  PASS  ${name}${detail ? ' — ' + detail : ''}`);
  } else {
    failures++;
    console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`);
  }
}

function main() {
  const exhibit = JSON.parse(readFileSync(resolve(ROOT, 'src/data/exhibit.json'), 'utf8'));
  const storedSearch = JSON.parse(readFileSync(resolve(ROOT, 'evidence/search.json'), 'utf8'));
  const recipe = exhibit.recipe;

  console.log('PROMETHEUS verify — world', WORLD_VERSION);
  console.log('\n[1] Frozen world');
  check('world version matches exhibit', WORLD_VERSION === exhibit.worldVersion);
  check('frozen params match evidence', JSON.stringify(storedSearch.frozen.params) === JSON.stringify(DEFAULT_PARAMS));
  check('frozen schedule matches evidence', JSON.stringify(storedSearch.frozen.schedule) === JSON.stringify(DEFAULT_SCHEDULE));
  check('founder program matches evidence', storedSearch.frozen.founderHex === FOUNDER_HEX, FOUNDER_HEX.slice(0, 12) + '…');
  check('exhibit rules match frozen params', exhibit.rules.bandRadius === DEFAULT_SCHEDULE.radius && exhibit.rules.mutationRate === DEFAULT_PARAMS.mutationPerMille / 10);

  console.log('\n[2] Re-run field search (seeds 1..40)');
  const freshSearch = runSearch();
  const storedCounts = JSON.stringify(storedSearch.search.counts);
  const freshCounts = JSON.stringify(freshSearch.search.counts);
  check('search counts reproduce', storedCounts === freshCounts, freshCounts);
  const ss = storedSearch.search.selected;
  const fs = freshSearch.search.selected as any;
  check(
    'selected candidate reproduces',
    !!ss && !!fs && ss.seed === fs.seed && ss.tick === fs.tick && ss.childId === fs.childId && ss.slot === fs.slot && ss.from === fs.from && ss.to === fs.to,
    fs ? `seed ${fs.seed}, tick ${fs.tick}, child #${fs.childId}, ${fs.fromText} -> ${fs.toText}` : 'none',
  );
  check(
    'selected fork metrics reproduce',
    !!ss && !!fs && JSON.stringify(ss.fork.kept) === JSON.stringify(fs.fork.kept) && JSON.stringify(ss.fork.restored) === JSON.stringify(fs.fork.restored),
  );
  const storedTested = storedSearch.search.candidatesTested.map((c: any) => ({
    seed: c.seed,
    tick: c.tick,
    slot: c.slot,
    from: c.from,
    to: c.to,
    pass: c.fork?.pass,
    keptBand: c.fork?.kept?.lineageBandTicks,
    restoredBand: c.fork?.restored?.lineageBandTicks,
    snapshotHash: c.fork?.snapshotHash,
  }));
  const freshTested = freshSearch.search.candidatesTested.map((c: any) => ({
    seed: c.seed,
    tick: c.tick,
    slot: c.slot,
    from: c.from,
    to: c.to,
    pass: c.fork?.pass,
    keptBand: c.fork?.kept?.lineageBandTicks,
    restoredBand: c.fork?.restored?.lineageBandTicks,
    snapshotHash: c.fork?.snapshotHash,
  }));
  check('all fork-tested candidates reproduce', JSON.stringify(storedTested) === JSON.stringify(freshTested), `${freshTested.length} tested, ${freshTested.filter((c: any) => c.pass).length} passed`);
  check('selection rule unchanged', JSON.stringify(storedSearch.search.selectionRule) === JSON.stringify(freshSearch.search.selectionRule));

  console.log('\n[3] Reproduce the featured moment from seed, version and inputs');
  const snap = captureForkSnapshot({ seed: recipe.seed, tick: recipe.forkTick, childId: recipe.childId });
  const snapHash = stateHash(fromSnapshot(snap));
  check('snapshot hash matches recipe', snapHash === recipe.snapshotHash, snapHash);
  check('bundled snapshot matches replayed snapshot', JSON.stringify(exhibit.snapshot) === JSON.stringify(snap));
  check('snapshot tick is just after the copy', snap.tick === recipe.forkTick && snap.machines.some((m) => m.id === recipe.childId && m.bornTick === recipe.forkTick));
  const kid = snap.machines.find((m) => m.id === recipe.childId)!;
  check('child birth edit matches recipe', kid.editSlot === recipe.slot && kid.editFrom === recipe.from && kid.editTo === recipe.to, `${disasm(recipe.from)} -> ${disasm(recipe.to)}`);
  let diffs: number[] = [];
  for (let i = 0; i < PROGRAM_LEN; i++) {
    const founderInstr = parseInt(FOUNDER_HEX.slice(i * 4, i * 4 + 4), 16);
    if (parseInt(kid.prog.slice(i * 4, i * 4 + 4), 16) !== founderInstr) diffs.push(i);
  }
  check('child differs from founder in exactly one instruction', diffs.length === 1 && diffs[0] === recipe.slot, `slot ${diffs.join(',')}`);

  console.log('\n[4] Fork branches and single-instruction diff');
  const fork1 = runFork(snap, recipe.childId, recipe.window);
  const fork2 = runFork(snap, recipe.childId, recipe.window);
  check('kept branch is deterministic', fork1.kept.metrics.finalHash === fork2.kept.metrics.finalHash && fork1.kept.metrics.traceHash === fork2.kept.metrics.traceHash);
  check('restored branch is deterministic', fork1.restored.metrics.finalHash === fork2.restored.metrics.finalHash && fork1.restored.metrics.traceHash === fork2.restored.metrics.traceHash);
  // One-instruction difference between fork starts
  const stateA = fromSnapshot(snap);
  const stateB = fromSnapshot(snap);
  const childB = stateB.machines.find((m) => m.id === recipe.childId)!;
  childB.prog[childB.editSlot] = childB.editFrom;
  let slotDiff = 0;
  let fieldSame = stateA.machines.length === stateB.machines.length;
  for (let i = 0; i < stateA.machines.length; i++) {
    const a = stateA.machines[i];
    const b = stateB.machines[i];
    if (a.id !== b.id || a.x !== b.x || a.y !== b.y || a.h !== b.h || a.charge !== b.charge || a.pc !== b.pc || a.a !== b.a || a.b !== b.b || a.age !== b.age || a.parent !== b.parent) fieldSame = false;
    for (let j = 0; j < PROGRAM_LEN; j++) if (a.prog[j] !== b.prog[j]) slotDiff++;
  }
  check('fork starts differ in exactly one instruction slot, nothing else', fieldSame && slotDiff === 1, `${slotDiff} slot change(s)`);
  check('restored branch equal to two "kept" runs (identical branches agree)', runBranch(snap, recipe.childId, recipe.window, false).metrics.finalHash === runBranch(snap, recipe.childId, recipe.window, false).metrics.finalHash);

  console.log('\n[5] Measured outcome matches the prediction');
  const kept = fork1.kept.metrics;
  const restored = fork1.restored.metrics;
  check('kept metrics match exhibit record', JSON.stringify(kept) === JSON.stringify(exhibit.outcome.kept));
  check('restored metrics match exhibit record', JSON.stringify(restored) === JSON.stringify(exhibit.outcome.restored));
  check('kept trace hash matches record', kept.traceHash === exhibit.outcome.keptTraceHash);
  check('restored trace hash matches record', restored.traceHash === exhibit.outcome.restoredTraceHash);
  check('kept family alive at end of window', kept.lineageAliveEnd > 0, `${kept.lineageAliveEnd} alive`);
  check('kept family keeps the light', kept.lineageBandTicks >= 100000, `${kept.lineageBandTicks} band-ticks`);
  check('restored family loses the light and goes extinct', restored.lineageExtinctAt !== null && restored.lineageExtinctAt <= 150 && restored.lineageAliveEnd === 0, `extinct at +${restored.lineageExtinctAt}`);
  check('kept band-ticks >= 3x restored', kept.lineageBandTicks >= 3 * Math.max(1, restored.lineageBandTicks), `${kept.lineageBandTicks} vs ${restored.lineageBandTicks}`);

  const cpOffsets = exhibit.verification.checkpoints.offsets as number[];
  const cpKept = branchCheckpoints(snap, recipe.childId, recipe.window, false, cpOffsets);
  const cpRestored = branchCheckpoints(snap, recipe.childId, recipe.window, true, cpOffsets);
  check(
    'sparse checkpoint hashes match for both branches',
    JSON.stringify(cpKept) === JSON.stringify(exhibit.verification.checkpoints.kept) &&
      JSON.stringify(cpRestored) === JSON.stringify(exhibit.verification.checkpoints.restored) &&
      cpKept[cpKept.length - 1].hash === kept.finalHash &&
      cpRestored[cpRestored.length - 1].hash === restored.finalHash,
    `offsets ${cpOffsets.join(', ')}`,
  );

  console.log('\n[6] Controls');
  const snapNoMut = fromSnapshot(snap);
  snapNoMut.params.mutationPerMille = 0;
  const unchanged = runBranch(toSnapshot(snapNoMut), recipe.childId, recipe.window, true).metrics;
  check('unchanged-copy control matches record', JSON.stringify(unchanged) === JSON.stringify(exhibit.outcome.unchangedCopy), `extinct at +${unchanged.lineageExtinctAt}`);
  const snapKeptNoMut = fromSnapshot(snap);
  snapKeptNoMut.params.mutationPerMille = 0;
  const keptUnmutated = runBranch(toSnapshot(snapKeptNoMut), recipe.childId, recipe.window, false).metrics;
  check(
    'sufficiency control (kept, all further mutation disabled) matches record',
    JSON.stringify(keptUnmutated) === JSON.stringify(exhibit.outcome.keptUnmutated) && keptUnmutated.lineageAliveEnd > 400 && keptUnmutated.lineageBandTicks >= 100000,
    `${keptUnmutated.lineageBandTicks} band-ticks, ${keptUnmutated.lineageAliveEnd} alive — the birth edit alone suffices`,
  );
  const founderWorld = createWorld({ seed: recipe.seed, params: { mutationPerMille: 0 } });
  let founderMax = 0;
  for (let t = 0; t < recipe.window; t++) {
    stepWorld(founderWorld);
    if (founderWorld.machines.length > founderMax) founderMax = founderWorld.machines.length;
    if (founderWorld.machines.length === 0) break;
  }
  check(
    'founder-only control matches record',
    founderWorld.tick === exhibit.outcome.founderControl.extinctAt && founderWorld.ledger.births === exhibit.outcome.founderControl.births && founderWorld.machines.length === 0,
    `extinct at ${founderWorld.tick}, ${founderWorld.ledger.births} births`,
  );

  console.log('\n[6b] Mutation-rate sensitivity (same fork snapshot, kernel rate 0–100%)');
  let sensOk = true;
  for (const entry of exhibit.verification.mutationSensitivity as any[]) {
    const sK = fromSnapshot(snap);
    sK.params.mutationPerMille = entry.perMille;
    const k = runBranch(toSnapshot(sK), recipe.childId, recipe.window, false).metrics;
    const sR = fromSnapshot(snap);
    sR.params.mutationPerMille = entry.perMille;
    const r = runBranch(toSnapshot(sR), recipe.childId, recipe.window, true).metrics;
    const ok =
      k.lineageBandTicks === entry.keptBandTicks &&
      k.lineageAliveEnd === entry.keptAliveEnd &&
      k.finalHash === entry.keptFinalHash &&
      r.lineageBandTicks === entry.restoredBandTicks &&
      r.lineageAliveEnd === entry.restoredAliveEnd &&
      r.lineageExtinctAt === entry.restoredExtinctAt &&
      r.finalHash === entry.restoredFinalHash &&
      k.lineageAliveEnd > 0 &&
      r.lineageAliveEnd === 0;
    if (!ok) sensOk = false;
  }
  check(
    'mutation-rate sweep reproduces (10 rates; kept survives, restored collapses at every rate)',
    sensOk,
    (exhibit.verification.mutationSensitivity as any[]).map((m: any) => `${m.ratePct}%:${m.keptAliveEnd}/${m.restoredAliveEnd}`).join(' '),
  );

  console.log('\n[7] Fresh light schedules (including failures)');
  for (const entry of exhibit.verification.freshSchedules as any[]) {
    const snapF = JSON.parse(JSON.stringify(snap));
    snapF.schedule = entry.schedule;
    const k = runBranch(snapF, recipe.childId, recipe.window, false).metrics;
    const r = runBranch(snapF, recipe.childId, recipe.window, true).metrics;
    const pass =
      k.lineageAliveEnd > 0 &&
      k.lineageBandTicks >= 3 * Math.max(1, r.lineageBandTicks) &&
      r.lineageExtinctAt !== null &&
      r.lineageExtinctAt <= 150;
    const match =
      k.lineageBandTicks === entry.kept.bandTicks &&
      k.lineageAliveEnd === entry.kept.aliveEnd &&
      k.finalHash === entry.kept.finalHash &&
      r.lineageBandTicks === entry.restored.bandTicks &&
      r.lineageAliveEnd === entry.restored.aliveEnd &&
      r.finalHash === entry.restored.finalHash &&
      pass === entry.pass;
    check(
      `${entry.id} ${entry.desc}`,
      match,
      `${pass ? 'PASS' : 'FAIL'} — kept ${k.lineageBandTicks} band / ${k.lineageAliveEnd} alive vs restored ${r.lineageBandTicks} / ${r.lineageAliveEnd}`,
    );
  }
  const schedSummary = exhibit.verification.freshSchedulesSummary;
  check('fresh-schedule summary honest (5 pass / 2 fail)', schedSummary.total === 7 && schedSummary.passed === 5 && JSON.stringify(schedSummary.failed) === JSON.stringify(['F5', 'F6']));

  console.log('\n[8] Fresh-seed replication (seeds 101..200, not used in search or selection)');
  const fs0 = exhibit.verification.freshSeeds;
  const rep = replicateSeeds(fs0.seeds);
  check(
    'fresh-seed replication counts match record',
    rep.worldsSurvived === fs0.worldsSurvived && rep.worldsExtinct === fs0.worldsExtinct && rep.candidates === fs0.candidates && rep.forksPassed === fs0.forksPassed,
    `${rep.worldsSurvived}/${rep.seeds.length} survived, ${rep.candidates} candidates, ${rep.forksPassed} forks passed`,
  );
  const repExamples = (rep.results.filter((r) => r.best) as Array<{ best: { keptBand: number } }>).map((r) => r.best.keptBand).sort((a, b) => b - a).slice(0, 6);
  check(
    'fresh-seed example table matches record',
    JSON.stringify(repExamples) === JSON.stringify((fs0.examples as Array<{ keptBand: number }>).map((e) => e.keptBand)),
    `top examples ${repExamples.join(', ')}`,
  );

  // Optional extended survey (seeds 201–400): regenerate with `npm run survey`; check internal consistency.
  if (existsSync(resolve(ROOT, 'evidence/survey.json'))) {
    const survey = JSON.parse(readFileSync(resolve(ROOT, 'evidence/survey.json'), 'utf8'));
    const c = survey.counts;
    const consistent =
      c.worlds === survey.seeds.count &&
      c.worldsExtinct + c.worldsSurvived === c.worlds &&
      c.candidates === survey.candidateSeeds.reduce((a: number, r: { candidates: number }) => a + r.candidates, 0) &&
      c.forksPassed === survey.candidateSeeds.reduce((a: number, r: { forksPassed: number }) => a + r.forksPassed, 0) &&
      survey.allWinnersSlot1TurnLoss === true &&
      survey.candidateSeeds.every((r: any) => r.best.fromText === 'TURN 3' && r.best.slot === 1);
    check(
      'extended survey (seeds 201–400) is internally consistent (npm run survey regenerates)',
      consistent,
      `${c.worldsExtinct}/${c.worlds} extinct, ${c.worldsSurvived} survived, ${c.candidates} candidates, ${c.forksPassed} forks passed`,
    );
  }

  console.log('\n[9] Build artifacts');
  if (existsSync(resolve(ROOT, 'dist/index.html'))) {
    const size = statSync(resolve(ROOT, 'dist/index.html')).size;
    check('dist/index.html exists', size > 0, `${size} bytes (run ` + '`npm run build`' + ' for a fresh build)');
  } else {
    console.log('  INFO  dist/ not built yet — run `npm run build`');
  }

  console.log('\n' + (failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`));
  if (failures > 0) process.exit(1);
}

main();
