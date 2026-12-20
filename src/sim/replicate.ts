import { LIGHT_BAND_THRESHOLD } from './config';
import { captureForkSnapshot, runFork } from './fork';
import { disasm, programToHex } from './isa';
import { stepWorld } from './sim';
import { createWorld, FOUNDER_HEX, lightAt } from './world';

export interface ReplicationDetail {
  seed: number;
  extinctAt: number | null;
  endPop: number;
  maxPop: number;
  births: number;
  mutations: number;
  candidates: number;
  forksPassed: number;
  best: {
    tick: number;
    slot: number;
    fromText: string;
    toText: string;
    keptBand: number;
    restoredBand: number;
    restoredExtinctAt: number | null;
  } | null;
}

export interface ReplicationSummary {
  seeds: number[];
  ticksPerSeed: number;
  forkWindow: number;
  worldsExtinct: number;
  worldsSurvived: number;
  candidates: number;
  forksPassed: number;
  results: ReplicationDetail[];
}

/**
 * Fresh-seed replication: run the frozen world on seeds that were not used in
 * the field search, apply the same candidate rule, and fork-test.
 * (Used by freeze-validate.ts and verify.ts so the numbers cannot drift apart.)
 */
export function replicateSeeds(seeds: number[], options: { searchTicks?: number; forkWindow?: number } = {}): ReplicationSummary {
  const searchTicks = options.searchTicks ?? 450;
  const forkWindow = options.forkWindow ?? 600;
  const results: ReplicationDetail[] = [];
  let worldsSurvived = 0;
  let candidatesTotal = 0;
  let forksPassedTotal = 0;

  for (const seed of seeds) {
    const st = createWorld({ seed, recordMutations: true });
    const seen = new Set<number>();
    interface Ev {
      id: number;
      tick: number;
      parent: number;
      child: number;
      slot: number;
      from: number;
      to: number;
      founderParent: boolean;
      band: number;
      aliveNow: number;
      lastAlive: number;
    }
    const evs = new Map<number, Ev>();
    let maxPop = 0;

    for (let t = 0; t < searchTicks; t++) {
      stepWorld(st);
      if (st.machines.length > maxPop) maxPop = st.machines.length;
      for (const e of st.mutationLog!) {
        if (seen.has(e.id)) continue;
        seen.add(e.id);
        const par = st.machines.find((m) => m.id === e.parent);
        evs.set(e.id, {
          ...e,
          founderParent: par ? programToHex(par.prog) === FOUNDER_HEX : false,
          band: 0,
          aliveNow: 0,
          lastAlive: e.tick,
        });
      }
      for (const s of evs.values()) s.aliveNow = 0;
      for (const m of st.machines) {
        if (m.lineage < 0) continue;
        const s = evs.get(m.lineage);
        if (!s) continue;
        if (lightAt(m.x, st.tick, st.schedule) >= LIGHT_BAND_THRESHOLD) s.band++;
        s.aliveNow++;
        s.lastAlive = st.tick;
      }
      if (st.machines.length === 0) break;
    }

    const survived = st.machines.length > 0;
    if (survived) worldsSurvived++;
    const cands = [...evs.values()].filter((s) => s.founderParent && s.lastAlive - s.tick >= 150 && s.band >= 150 && s.aliveNow >= 1);
    candidatesTotal += cands.length;
    let passed = 0;
    let best: ReplicationDetail['best'] = null;
    for (const c of cands.slice(0, 3)) {
      try {
        const s = captureForkSnapshot({ seed, tick: c.tick, childId: c.child });
        const f = runFork(s, c.child, forkWindow);
        const ok =
          f.kept.metrics.lineageAliveEnd > 0 &&
          f.kept.metrics.lineageBandTicks >= 3 * Math.max(1, f.restored.metrics.lineageBandTicks) &&
          f.restored.metrics.lineageExtinctAt !== null &&
          f.restored.metrics.lineageExtinctAt <= 150;
        if (ok) {
          passed++;
          forksPassedTotal++;
          if (!best) {
            best = {
              tick: c.tick,
              slot: c.slot,
              fromText: disasm(c.from),
              toText: disasm(c.to),
              keptBand: f.kept.metrics.lineageBandTicks,
              restoredBand: f.restored.metrics.lineageBandTicks,
              restoredExtinctAt: f.restored.metrics.lineageExtinctAt,
            };
          }
        }
      } catch {
        /* ignore capture failures in this exploratory replication */
      }
    }

    results.push({
      seed,
      extinctAt: survived ? null : st.tick,
      endPop: st.machines.length,
      maxPop,
      births: st.ledger.births,
      mutations: st.ledger.mutations,
      candidates: cands.length,
      forksPassed: passed,
      best,
    });
  }

  return {
    seeds: [...seeds],
    ticksPerSeed: searchTicks,
    forkWindow,
    worldsExtinct: seeds.length - worldsSurvived,
    worldsSurvived,
    candidates: candidatesTotal,
    forksPassed: forksPassedTotal,
    results,
  };
}
