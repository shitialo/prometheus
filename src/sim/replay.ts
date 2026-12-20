import { LIGHT_BAND_THRESHOLD, LIGHT_CORE_THRESHOLD, type LightSchedule } from './config';
import { hashTrace, type BranchMetrics, type TracePoint } from './fork';
import { programToHex } from './isa';
import { stepWorld } from './sim';
import { fromSnapshot, stateHash } from './snapshot';
import type { Machine, Snapshot } from './types';
import { lightAt } from './world';

/** One recorded tick of positions (parallel arrays, sorted by machine id). */
export interface Frame {
  t: number;
  n: number;
  ids: Uint32Array;
  xs: Uint8Array;
  ys: Uint8Array;
  hs: Uint8Array;
  charges: Uint8Array;
  /** 1 if the machine is a descendant of the featured fork child. */
  tags: Uint8Array;
}

export interface MachineMeta {
  id: number;
  parent: number;
  bornTick: number;
  tag: number;
  editSlot: number;
  editFrom: number;
  editTo: number;
  mutId: number;
  lineage: number;
  prog: string;
}

export interface DetailedBranch {
  frames: Frame[];
  meta: Record<string, MachineMeta>;
  metrics: BranchMetrics;
  trace: TracePoint[];
}

/**
 * Same simulation as runBranch(), but also records every frame and machine
 * metadata for the renderer and the ancestry inspector.
 */
export function runBranchDetailed(snap: Snapshot, childId: number, window: number, restore: boolean): DetailedBranch {
  const state = fromSnapshot(snap);
  const child = state.machines.find((m) => m.id === childId);
  if (!child) throw new Error(`fork child #${childId} not alive at tick ${snap.tick}`);
  if (restore) {
    if (child.editSlot < 0) throw new Error(`fork child #${childId} has no birth edit to restore`);
    child.prog[child.editSlot] = child.editFrom;
  }

  const tagged = new Set<number>([childId]);
  let lineageBirths = 0;
  const meta: Record<string, MachineMeta> = {};
  const addMeta = (m: Machine, tag: number) => {
    meta[String(m.id)] = {
      id: m.id,
      parent: m.parent,
      bornTick: m.bornTick,
      tag,
      editSlot: m.editSlot,
      editFrom: m.editFrom,
      editTo: m.editTo,
      mutId: m.mutId,
      lineage: m.lineage,
      prog: programToHex(m.prog),
    };
  };

  const snapshotMachines = snap.machines;
  for (const m of state.machines) addMeta(m, m.id === childId ? 1 : 0);

  const makeFrame = (t: number): Frame => {
    const n = state.machines.length;
    const ids = new Uint32Array(n);
    const xs = new Uint8Array(n);
    const ys = new Uint8Array(n);
    const hs = new Uint8Array(n);
    const charges = new Uint8Array(n);
    const tags = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const m = state.machines[i];
      ids[i] = m.id;
      xs[i] = m.x;
      ys[i] = m.y;
      hs[i] = m.h;
      charges[i] = Math.max(0, Math.min(255, m.charge));
      tags[i] = tagged.has(m.id) ? 1 : 0;
    }
    return { t, n, ids, xs, ys, hs, charges, tags };
  };

  const onBirth = (parent: Machine, kid: Machine) => {
    if (tagged.has(parent.id)) {
      tagged.add(kid.id);
      lineageBirths++;
      addMeta(kid, 1);
    } else {
      addMeta(kid, 0);
    }
  };

  const schedule = state.schedule;
  const startTick = state.tick;
  const startBirths = state.ledger.births;
  const startMutations = state.ledger.mutations;

  const frames: Frame[] = [];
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
  frames.push(makeFrame(0));

  let machineTicks = 1;
  let bandTicks = trace[0].lineageBand;
  let coreTicks = trace[0].lineageCore;
  let maxAlive = 1;
  let extinctAt: number | null = null;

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
    trace.push({ t: k, lineageAlive: alive, lineageBand: inBand, lineageCore: inCore, lineageBirths, totalPop: state.machines.length });
    frames.push(makeFrame(k));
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

  void snapshotMachines;
  return { frames, meta, metrics, trace };
}

export interface FrameData {
  t: number;
  n: number;
  ids: Uint32Array;
  xs: Uint8Array;
  ys: Uint8Array;
  hs: Uint8Array;
  charges: Uint8Array;
  tags: Uint8Array;
}

export type { LightSchedule };
