import {
  LIGHT_BAND_THRESHOLD,
  LIGHT_CORE_THRESHOLD,
  type LightSchedule,
  type SimParams,
} from './config';
import { stepWorld } from './sim';
import { fromSnapshot, stateHash, toSnapshot } from './snapshot';
import type { Machine, Snapshot, WorldState } from './types';
import { createWorld, lightAt } from './world';

/**
 * Validate that a shared recipe's edit description matches the actual birth edit of the fork
 * child in the snapshot. Returns an error message, or null when the recipe is consistent.
 */
export function validateRecipeEdit(
  snap: Snapshot,
  edit: { childId: number; slot: number; from: number; to: number },
): string | null {
  const child = snap.machines.find((m) => m.id === edit.childId);
  if (!child) return `Machine #${edit.childId} is not alive at fork tick ${snap.tick}.`;
  if (child.editSlot < 0) return `Machine #${edit.childId} has no birth edit at fork tick ${snap.tick}.`;
  if (child.editSlot !== edit.slot || child.editFrom !== edit.from || child.editTo !== edit.to) {
    return `Recipe edit (slot ${edit.slot}: ${edit.from} → ${edit.to}) does not match machine #${edit.childId}'s birth edit (slot ${child.editSlot}: ${child.editFrom} → ${child.editTo}).`;
  }
  return null;
}

export interface BranchMetrics {
  branch: 'kept' | 'restored';
  childId: number;
  lineageMachineTicks: number;
  /** machine-ticks with light >= 9 */
  lineageBandTicks: number;
  /** machine-ticks with light >= 13 */
  lineageCoreTicks: number;
  lineageBirths: number;
  lineageMaxAlive: number;
  lineageAliveEnd: number;
  /** offset (1..window) when the lineage last had a living machine; null if never extinct */
  lineageExtinctAt: number | null;
  totalPopEnd: number;
  totalBirths: number;
  windowMutations: number;
  finalHash: string;
  traceHash: string;
}

export interface TracePoint {
  t: number;
  lineageAlive: number;
  lineageBand: number;
  lineageCore: number;
  lineageBirths: number;
  totalPop: number;
}

export interface BranchResult {
  metrics: BranchMetrics;
  trace: TracePoint[];
}

export interface ForkInput {
  snapshot: Snapshot;
  childId: number;
  window: number;
}

/** Run one history from a fork snapshot. restore=true undoes the child's one edited instruction. */
export function runBranch(snap: Snapshot, childId: number, window: number, restore: boolean): BranchResult {
  const state: WorldState = fromSnapshot(snap);
  const child = state.machines.find((m) => m.id === childId);
  if (!child) throw new Error(`fork child #${childId} not alive at tick ${snap.tick}`);
  if (restore) {
    if (child.editSlot < 0) throw new Error(`fork child #${childId} has no birth edit to restore`);
    child.prog[child.editSlot] = child.editFrom;
  }

  const tagged = new Set<number>([childId]);
  let lineageBirths = 0;
  const onBirth = (parent: Machine, kid: Machine) => {
    if (tagged.has(parent.id)) {
      tagged.add(kid.id);
      lineageBirths++;
    }
  };

  const schedule = state.schedule;
  const startTick = state.tick;
  const startBirths = state.ledger.births;
  const startMutations = state.ledger.mutations;

  const trace: TracePoint[] = [];
  const initialLight = lightAt(child.x, state.tick + 1, schedule);
  trace.push({
    t: 0,
    lineageAlive: 1,
    lineageBand: initialLight >= LIGHT_BAND_THRESHOLD ? 1 : 0,
    lineageCore: initialLight >= LIGHT_CORE_THRESHOLD ? 1 : 0,
    lineageBirths: 0,
    totalPop: state.machines.length,
  });

  let machineTicks = trace[0].lineageBand; // will be overwritten properly below
  let bandTicks = trace[0].lineageBand;
  let coreTicks = trace[0].lineageCore;
  let maxAlive = 1;
  let extinctAt: number | null = null;
  machineTicks = 1;

  for (let k = 1; k <= window; k++) {
    stepWorld(state, onBirth);
    let alive = 0;
    let inBand = 0;
    let inCore = 0;
    for (const m of state.machines) {
      if (tagged.has(m.id)) {
        alive++;
        const l = lightAt(m.x, state.tick, schedule);
        if (l >= LIGHT_BAND_THRESHOLD) inBand++;
        if (l >= LIGHT_CORE_THRESHOLD) inCore++;
      }
    }
    machineTicks += alive;
    bandTicks += inBand;
    coreTicks += inCore;
    if (alive > maxAlive) maxAlive = alive;
    if (alive === 0 && extinctAt === null) extinctAt = k;
    trace.push({
      t: k,
      lineageAlive: alive,
      lineageBand: inBand,
      lineageCore: inCore,
      lineageBirths,
      totalPop: state.machines.length,
    });
  }

  const finalHash = stateHash(state);
  const metrics: BranchMetrics = {
    branch: restore ? 'restored' : 'kept',
    childId,
    lineageMachineTicks: machineTicks,
    lineageBandTicks: bandTicks,
    lineageCoreTicks: coreTicks,
    lineageBirths,
    lineageMaxAlive: maxAlive,
    lineageAliveEnd: trace[trace.length - 1].lineageAlive,
    lineageExtinctAt: extinctAt,
    totalPopEnd: state.machines.length,
    totalBirths: state.ledger.births - startBirths,
    windowMutations: state.ledger.mutations - startMutations,
    finalHash,
    traceHash: hashTrace(trace),
  };

  if (state.tick !== startTick + window) throw new Error('window accounting error');
  return { metrics, trace };
}

export function hashTrace(trace: TracePoint[]): string {
  let h = 0x811c9dc5 >>> 0;
  for (const p of trace) {
    h = Math.imul(h ^ p.t, 0x01000193) >>> 0;
    h = Math.imul(h ^ p.lineageAlive, 0x01000193) >>> 0;
    h = Math.imul(h ^ p.lineageBand, 0x01000193) >>> 0;
    h = Math.imul(h ^ p.lineageBirths, 0x01000193) >>> 0;
    h = Math.imul(h ^ p.totalPop, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export interface Checkpoint {
  offset: number;
  hash: string;
  population: number;
  lineageAlive: number;
}

/** Sparse state checkpoints along one branch (offsets in 1..window). */
export function branchCheckpoints(
  snap: Snapshot,
  childId: number,
  window: number,
  restore: boolean,
  offsets: number[],
): Checkpoint[] {
  const state: WorldState = fromSnapshot(snap);
  const child = state.machines.find((m) => m.id === childId);
  if (!child) throw new Error(`fork child #${childId} not alive at tick ${snap.tick}`);
  if (restore) {
    if (child.editSlot < 0) throw new Error(`fork child #${childId} has no birth edit to restore`);
    child.prog[child.editSlot] = child.editFrom;
  }
  const tagged = new Set<number>([childId]);
  const onBirth = (parent: Machine, kid: Machine) => {
    if (tagged.has(parent.id)) tagged.add(kid.id);
  };
  const wanted = [...offsets].filter((o) => o > 0 && o <= window).sort((a, b) => a - b);
  const out: Checkpoint[] = [];
  let next = 0;
  for (let k = 1; k <= window && next < wanted.length; k++) {
    stepWorld(state, onBirth);
    if (k === wanted[next]) {
      let alive = 0;
      for (const m of state.machines) if (tagged.has(m.id)) alive++;
      out.push({ offset: k, hash: stateHash(state), population: state.machines.length, lineageAlive: alive });
      next++;
    }
  }
  return out;
}

export interface ForkComparison {
  snapshotHash: string;
  kept: BranchResult;
  restored: BranchResult;
}

export function runFork(snap: Snapshot, childId: number, window: number): ForkComparison {
  return {
    snapshotHash: snapshotHashOf(snap),
    kept: runBranch(snap, childId, window, false),
    restored: runBranch(snap, childId, window, true),
  };
}

function snapshotHashOf(snap: Snapshot): string {
  return stateHash(fromSnapshot(snap));
}

export interface ForkSnapshotRequest {
  seed: number;
  tick: number;
  childId: number;
  schedule?: Partial<LightSchedule>;
  params?: Partial<SimParams>;
}

/** Re-run a seed from tick 0 and capture the world at the end of `tick`. */
export function captureForkSnapshot(req: ForkSnapshotRequest): Snapshot {
  const state = createWorld({
    seed: req.seed,
    schedule: req.schedule,
    params: req.params,
    recordMutations: true,
  });
  while (state.tick < req.tick) {
    stepWorld(state);
    if (state.machines.length === 0) throw new Error(`world extinct at ${state.tick}, cannot reach fork tick ${req.tick}`);
  }
  const kid = state.machines.find((m) => m.id === req.childId);
  if (!kid) throw new Error(`child #${req.childId} not alive at tick ${req.tick}`);
  if (kid.editSlot < 0) throw new Error(`child #${req.childId} has no birth edit`);
  return toSnapshot(state);
}

/** Shift a schedule so the primary band is centered at the given column on the given tick. */
export function alignedSchedule(base: Partial<LightSchedule>, tick: number, centerColumn: number): LightSchedule {
  const speed = base.speed ?? 1;
  return {
    id: base.id ?? 'S',
    speed,
    radius: base.radius ?? 15,
    bands: base.bands ?? 1,
    phase: (((centerColumn - tick * speed) % 72) + 72) % 72,
  };
}
