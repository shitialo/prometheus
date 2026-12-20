/**
 * PROMETHEUS — field search.
 *
 * Runs the frozen world on search seeds (1..40), records every mutation event's
 * lineage outcome, applies the pre-registered selection rule, and fork-tests
 * the top candidates. Writes evidence/search.json.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PARAMS,
  DEFAULT_SCHEDULE,
  LIGHT_BAND_THRESHOLD,
  LIGHT_CORE_THRESHOLD,
  WORLD_VERSION,
} from '../src/sim/config';
import { captureForkSnapshot, runFork } from '../src/sim/fork';
import { disasm, programToHex, PROGRAM_LEN } from '../src/sim/isa';
import { stepWorld } from '../src/sim/sim';
import { createWorld, FOUNDER_HEX, lightAt } from '../src/sim/world';
import type { Machine } from '../src/sim/types';

export const SEARCH_SEEDS = Array.from({ length: 40 }, (_, i) => i + 1);
export const SEARCH_TICKS = 450;
export const FORK_WINDOW = 600;
export const TOP_K = 12;

export const SELECTION_RULE = {
  summary:
    'First-generation single-instruction mutations whose pure lineage persists (span >= 150 ticks, >= 150 band-ticks, >= 1 living descendant at the 450-tick search end) are ranked by band-ticks then living descendants; the top 12 are fork-tested for 600 ticks. A fork passes when the kept branch has >= 1 living descendant at the end, kept band-ticks >= 3x restored band-ticks, and the restored lineage goes extinct within 150 ticks. The highest-contrast passing fork wins.',
  minSpanTicks: 150,
  minBandTicks: 150,
  minAliveAtEnd: 1,
  forkWindow: FORK_WINDOW,
  topK: TOP_K,
  passRatio: 3,
  restoredExtinctBy: 150,
};

interface LineageStat {
  id: number;
  tick: number;
  parent: number;
  child: number;
  slot: number;
  from: number;
  to: number;
  fromText: string;
  toText: string;
  founderParent: boolean;
  machineTicks: number;
  bandTicks: number;
  coreTicks: number;
  births: number;
  maxAlive: number;
  lastAlive: number;
  aliveNow: number;
}

interface SeedResult {
  seed: number;
  ticksRun: number;
  extinctAt: number | null;
  births: number;
  mutations: number;
  maxPop: number;
  endPop: number;
  lineageEvents: number;
  eventsNoBand: number;
  eventsNoOffspring: number;
  candidates: LineageStat[];
}

function runSeed(seed: number): SeedResult {
  const state = createWorld({ seed, recordMutations: true });
  const stats = new Map<number, LineageStat>();
  const seenLog = new Set<number>();
  let maxPop = 0;
  let ticksRun = 0;

  const onBirth = (parent: Machine, child: Machine) => {
    if (child.lineage >= 0 && child.mutId !== child.lineage) {
      // births produced by machines carrying this pure lineage
      const s = stats.get(parent.lineage);
      if (s) s.births++;
    }
  };

  for (let t = 0; t < SEARCH_TICKS; t++) {
    stepWorld(state, onBirth);
    ticksRun = state.tick;
    if (state.machines.length > maxPop) maxPop = state.machines.length;

    const log = state.mutationLog!;
    for (const e of log) {
      if (seenLog.has(e.id)) continue;
      seenLog.add(e.id);
      const parent = state.machines.find((m) => m.id === e.parent);
      stats.set(e.id, {
        id: e.id,
        tick: e.tick,
        parent: e.parent,
        child: e.child,
        slot: e.slot,
        from: e.from,
        to: e.to,
        fromText: disasm(e.from),
        toText: disasm(e.to),
        founderParent: parent ? programToHex(parent.prog) === FOUNDER_HEX : false,
        machineTicks: 0,
        bandTicks: 0,
        coreTicks: 0,
        births: 0,
        maxAlive: 0,
        lastAlive: e.tick,
        aliveNow: 0,
      });
    }

    for (const s of stats.values()) s.aliveNow = 0;
    for (const m of state.machines) {
      if (m.lineage < 0) continue;
      const s = stats.get(m.lineage);
      if (!s) continue;
      s.machineTicks++;
      const l = lightAt(m.x, state.tick, state.schedule);
      if (l >= LIGHT_BAND_THRESHOLD) s.bandTicks++;
      if (l >= LIGHT_CORE_THRESHOLD) s.coreTicks++;
      s.aliveNow++;
      if (s.aliveNow > s.maxAlive) s.maxAlive = s.aliveNow;
      s.lastAlive = state.tick;
    }
    if (state.machines.length === 0) break;
  }

  const allStats = [...stats.values()];
  const candidates = allStats.filter(
    (s) =>
      s.founderParent &&
      s.lastAlive - s.tick >= SELECTION_RULE.minSpanTicks &&
      s.bandTicks >= SELECTION_RULE.minBandTicks &&
      s.aliveNow >= SELECTION_RULE.minAliveAtEnd,
  );
  candidates.sort((a, b) => b.bandTicks - a.bandTicks || b.aliveNow - a.aliveNow || a.tick - b.tick);

  return {
    seed,
    ticksRun,
    extinctAt: state.machines.length === 0 ? state.tick : null,
    births: state.ledger.births,
    mutations: state.ledger.mutations,
    maxPop,
    endPop: state.machines.length,
    lineageEvents: stats.size,
    eventsNoBand: allStats.filter((s) => s.bandTicks === 0).length,
    eventsNoOffspring: allStats.filter((s) => s.births === 0).length,
    candidates,
  };
}

export function runSearch() {
  const results: SeedResult[] = [];
  const t0 = Date.now();
  for (const seed of SEARCH_SEEDS) results.push(runSeed(seed));

  // Founder-only (mutation disabled) control runs over the same seeds.
  const founderRuns = SEARCH_SEEDS.map((seed) => {
    const state = createWorld({ seed, params: { mutationPerMille: 0 } });
    let maxPop = 0;
    for (let t = 0; t < SEARCH_TICKS; t++) {
      stepWorld(state);
      if (state.machines.length > maxPop) maxPop = state.machines.length;
      if (state.machines.length === 0) break;
    }
    return {
      seed,
      extinctAt: state.machines.length === 0 ? state.tick : null,
      births: state.ledger.births,
      maxPop,
      endPop: state.machines.length,
    };
  });

  const allCandidates = results.flatMap((r) => r.candidates.map((c) => ({ seed: r.seed, c })));
  allCandidates.sort((a, b) => b.c.bandTicks - a.c.bandTicks || b.c.aliveNow - a.c.aliveNow || a.seed - b.seed);

  // Fork-test the top K candidates.
  const tested: Array<Record<string, unknown>> = [];
  let forkPassed = 0;
  const top = allCandidates.slice(0, TOP_K);
  for (const { seed, c } of top) {
    const entry: Record<string, unknown> = {
      seed,
      eventId: c.id,
      tick: c.tick,
      parentId: c.parent,
      childId: c.child,
      slot: c.slot,
      from: c.from,
      to: c.to,
      fromText: c.fromText,
      toText: c.toText,
      search: {
        bandTicks: c.bandTicks,
        coreTicks: c.coreTicks,
        machineTicks: c.machineTicks,
        births: c.births,
        maxAlive: c.maxAlive,
        endAlive: c.aliveNow,
        span: c.lastAlive - c.tick,
      },
    };
    try {
      const snap = captureForkSnapshot({ seed, tick: c.tick, childId: c.child });
      const kid = snap.machines.find((m) => m.id === c.child)!;
      const parent = snap.machines.find((m) => m.id === c.parent);
      // verify this is a first-generation single-edit child
      let diffs = 0;
      const kidProg = kid.prog;
      for (let i = 0; i < PROGRAM_LEN; i++) {
        const founderInstr = parseInt(FOUNDER_HEX.slice(i * 4, i * 4 + 4), 16);
        if (parseInt(kidProg.slice(i * 4, i * 4 + 4), 16) !== founderInstr) diffs++;
      }
      const fork = runFork(snap, c.child, FORK_WINDOW);
      const kept = fork.kept.metrics;
      const restored = fork.restored.metrics;
      const contrast = kept.lineageBandTicks - restored.lineageBandTicks;
      const pass =
        kept.lineageAliveEnd > 0 &&
        kept.lineageBandTicks >= SELECTION_RULE.passRatio * Math.max(1, restored.lineageBandTicks) &&
        restored.lineageExtinctAt !== null &&
        restored.lineageExtinctAt <= SELECTION_RULE.restoredExtinctBy;
      if (pass) forkPassed++;
      entry.fork = {
        snapshotHash: fork.snapshotHash,
        snapshotTick: snap.tick,
        snapshotMachines: snap.machines.length,
        oneEditFromFounder: diffs === 1 && parent !== undefined,
        kept,
        restored,
        contrast,
        pass,
      };
    } catch (err) {
      entry.error = String(err);
    }
    tested.push(entry);
  }

  const passing = tested
    .filter((e) => (e.fork as { pass?: boolean } | undefined)?.pass)
    .sort((a, b) => {
      const fa = a.fork as { contrast: number; kept: { lineageAliveEnd: number } };
      const fb = b.fork as { contrast: number; kept: { lineageAliveEnd: number } };
      return fb.contrast - fa.contrast || fb.kept.lineageAliveEnd - fa.kept.lineageAliveEnd || (a.tick as number) - (b.tick as number);
    });

  const selected = passing[0] ?? null;


  const out = {
    worldVersion: WORLD_VERSION,
    generatedBy: 'scripts/search.ts',
    runtimeMs: Date.now() - t0,
    frozen: {
      params: DEFAULT_PARAMS,
      schedule: DEFAULT_SCHEDULE,
      founderHex: FOUNDER_HEX,
      founder: ['MOVE', 'TURN 3', 'JMP 0'],
    },
    search: {
      seeds: SEARCH_SEEDS,
      ticksPerSeed: SEARCH_TICKS,
      forkWindow: FORK_WINDOW,
      selectionRule: SELECTION_RULE,
      counts: {
        worlds: SEARCH_SEEDS.length,
        worldsExtinct: results.filter((r) => r.extinctAt !== null).length,
        worldsSurvived: results.filter((r) => r.extinctAt === null).length,
        totalBirths: results.reduce((a, r) => a + r.births, 0),
        totalMutations: results.reduce((a, r) => a + r.mutations, 0),
        lineageEvents: results.reduce((a, r) => a + r.lineageEvents, 0),
        firstGenCandidates: allCandidates.length,
        forkCandidatesTested: tested.length,
        forkPassed,
      },
      misses: {
        mutationEventsWithNoBandTime: results.reduce((a, r) => a + r.eventsNoBand, 0),
        mutationEventsWithNoOffspring: results.reduce((a, r) => a + r.eventsNoOffspring, 0),
        worldsExtinctBefore450: results.filter((r) => r.extinctAt !== null).length,
        candidateEventsBelowRule: results.reduce((a, r) => a + (r.lineageEvents - r.candidates.length), 0),
        forkCandidatesFailed: tested.filter((e) => !(e.fork as { pass?: boolean } | undefined)?.pass).length,
      },
      founderControl: {
        worlds: founderRuns.length,
        worldsExtinct: founderRuns.filter((r) => r.extinctAt !== null).length,
        avgExtinctTick:
          founderRuns.filter((r) => r.extinctAt !== null).reduce((a, r) => a + (r.extinctAt as number), 0) /
          Math.max(1, founderRuns.filter((r) => r.extinctAt !== null).length),
        avgBirths: founderRuns.reduce((a, r) => a + r.births, 0) / founderRuns.length,
        runs: founderRuns,
      },
      perSeed: results.map((r) => ({
        seed: r.seed,
        ticksRun: r.ticksRun,
        extinctAt: r.extinctAt,
        births: r.births,
        mutations: r.mutations,
        maxPop: r.maxPop,
        endPop: r.endPop,
        candidates: r.candidates.length,
      })),
      candidatesTested: tested,
      selected: selected
        ? {
            seed: selected.seed,
            eventId: selected.eventId,
            tick: selected.tick,
            parentId: selected.parentId,
            childId: selected.childId,
            slot: selected.slot,
            from: selected.from,
            to: selected.to,
            fromText: selected.fromText,
            toText: selected.toText,
            fork: selected.fork,
          }
        : null,
    },
  };

  return out;
}

function main() {
  const t0 = Date.now();
  const out = runSearch();
  const here = dirname(fileURLToPath(import.meta.url));
  const outPath = resolve(here, '../evidence/search.json');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log('search complete in', Date.now() - t0, 'ms');
  console.log('counts', out.search.counts);
  console.log('misses', out.search.misses);
  const sel = out.search.selected;
  if (sel) {
    const f = sel.fork as any;
    console.log('selected', { seed: sel.seed, tick: sel.tick, childId: sel.childId, slot: sel.slot, diff: `${sel.fromText} -> ${sel.toText}` });
    console.log('kept', { band: f.kept.lineageBandTicks, aliveEnd: f.kept.lineageAliveEnd, extinctAt: f.kept.lineageExtinctAt });
    console.log('restored', { band: f.restored.lineageBandTicks, aliveEnd: f.restored.lineageAliveEnd, extinctAt: f.restored.lineageExtinctAt });
    console.log('contrast', f.contrast);
  } else {
    console.log('selected: none');
  }
  console.log('passing', out.search.candidatesTested.filter((e: any) => e.fork?.pass).length, 'of', out.search.candidatesTested.length);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
