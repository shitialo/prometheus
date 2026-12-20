/// <reference lib="webworker" />
/**
 * PROMETHEUS simulation worker.
 * Runs the shared headless core off the main thread for:
 *  - exhibit replay recording (both branches, 600 ticks + frames)
 *  - in-browser verification
 *  - live worlds (frozen rules, tunable parameters)
 */
import type { LightSchedule, SimParams } from '../sim/config';
import { captureForkSnapshot, runBranch, runFork } from '../sim/fork';
import { programToHex } from '../sim/isa';
import { runBranchDetailed } from '../sim/replay';
import { stepWorld } from '../sim/sim';
import { fromSnapshot, stateHash } from '../sim/snapshot';
import type { Machine, Snapshot, WorldState } from '../sim/types';
import { createWorld, lightAt } from '../sim/world';
import type { FromWorker, LiveFrame, LiveMeta, Recipe, ToWorker } from '../ui/protocol';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

function reply(msg: FromWorker) {
  ctx.postMessage(msg);
}

function validateRecipeEdit(snap: Snapshot, recipe: Recipe): string | null {
  const child = snap.machines.find((m) => m.id === recipe.childId);
  if (!child) return `Machine #${recipe.childId} is not alive at fork tick ${recipe.forkTick}.`;
  if (child.editSlot < 0) return `Machine #${recipe.childId} has no birth edit at fork tick ${recipe.forkTick}.`;
  if (child.editSlot !== recipe.slot || child.editFrom !== recipe.from || child.editTo !== recipe.to) {
    return `Recipe edit (slot ${recipe.slot}: ${recipe.from} → ${recipe.to}) does not match machine #${recipe.childId}'s birth edit (slot ${child.editSlot}: ${child.editFrom} → ${child.editTo}).`;
  }
  return null;
}

function simulate(id: number, recipe: Recipe, snapshot?: Snapshot) {
  const t0 = performance.now();
  const snap = snapshot ?? captureForkSnapshot({ seed: recipe.seed, tick: recipe.forkTick, childId: recipe.childId });
  const invalid = validateRecipeEdit(snap, recipe);
  if (invalid) {
    reply({ type: 'error', id, message: invalid });
    return;
  }
  const snapshotHash = stateHash(fromSnapshot(snap));
  const kept = runBranchDetailed(snap, recipe.childId, recipe.window, false);
  const restored = runBranchDetailed(snap, recipe.childId, recipe.window, true);
  reply({
    type: 'simulated',
    id,
    recipe,
    snapshotHash,
    schedule: snap.schedule,
    kept,
    restored,
    elapsedMs: performance.now() - t0,
  });
}

function verify(id: number, recipe: Recipe, snapshot: Snapshot | undefined, schedules: { id: string; schedule: LightSchedule }[]) {
  const t0 = performance.now();
  const snap = snapshot ?? captureForkSnapshot({ seed: recipe.seed, tick: recipe.forkTick, childId: recipe.childId });
  const invalid = validateRecipeEdit(snap, recipe);
  if (invalid) {
    reply({ type: 'error', id, message: invalid });
    return;
  }
  const hash = stateHash(fromSnapshot(snap));
  const fork1 = runFork(snap, recipe.childId, recipe.window);
  const fork2 = runFork(snap, recipe.childId, recipe.window);
  const schedResults = schedules.map((s) => {
    const snapF: Snapshot = JSON.parse(JSON.stringify(snap));
    snapF.schedule = s.schedule;
    return {
      id: s.id,
      kept: runBranch(snapF, recipe.childId, recipe.window, false).metrics,
      restored: runBranch(snapF, recipe.childId, recipe.window, true).metrics,
    };
  });
  reply({
    type: 'verified',
    id,
    snapshotHash: hash,
    fork: { kept: fork1.kept.metrics, restored: fork1.restored.metrics, snapshotHash: fork1.snapshotHash },
    forkRepeat: { kept: fork2.kept.metrics, restored: fork2.restored.metrics, snapshotHash: fork2.snapshotHash },
    schedules: schedResults,
    elapsedMs: performance.now() - t0,
  });
}

// ---------------------------------------------------------------------------
// Live world
// ---------------------------------------------------------------------------

let liveState: WorldState | null = null;
let liveTimer: ReturnType<typeof setInterval> | null = null;
let liveSpeed = 1;
const LIVE_TPS = 14;
let liveSentMeta = new Set<number>();
let liveMaxPop = 0;
let liveSchedule: LightSchedule = { id: 'live', speed: 1, phase: 0, radius: 15, bands: 1 };

function clearLiveTimer() {
  if (liveTimer !== null) {
    clearInterval(liveTimer);
    liveTimer = null;
  }
}

function makeMeta(m: Machine): LiveMeta {
  return {
    id: m.id,
    parent: m.parent,
    bornTick: m.bornTick,
    tag: m.lineage >= 0 ? 1 : 0,
    editSlot: m.editSlot,
    editFrom: m.editFrom,
    editTo: m.editTo,
    mutId: m.mutId,
    lineage: m.lineage,
    prog: programToHex(m.prog),
  };
}

function postLiveFrame() {
  const state = liveState;
  if (!state) return;
  const n = state.machines.length;
  const ids = new Uint32Array(n);
  const xs = new Uint8Array(n);
  const ys = new Uint8Array(n);
  const hs = new Uint8Array(n);
  const charges = new Uint8Array(n);
  const muts = new Uint8Array(n);
  const metaAdded: LiveMeta[] = [];
  let inBand = 0;
  for (let i = 0; i < n; i++) {
    const m = state.machines[i];
    ids[i] = m.id;
    xs[i] = m.x;
    ys[i] = m.y;
    hs[i] = m.h;
    charges[i] = Math.min(255, m.charge);
    muts[i] = m.lineage >= 0 ? 1 : 0;
    if (lightAt(m.x, state.tick, state.schedule) >= 9) inBand++;
    if (!liveSentMeta.has(m.id)) {
      liveSentMeta.add(m.id);
      metaAdded.push(makeMeta(m));
    }
  }
  if (n > liveMaxPop) liveMaxPop = n;
  const frame: LiveFrame = {
    tick: state.tick,
    n,
    ids,
    xs,
    ys,
    hs,
    charges,
    muts,
    metaAdded,
    births: state.ledger.births,
    deaths: state.ledger.deaths,
    mutations: state.ledger.mutations,
    inBand,
    maxPop: liveMaxPop,
    extinct: n === 0,
    schedule: state.schedule,
    initialPop: state.params.initialPop,
    mutationPerMille: state.params.mutationPerMille,
  };
  reply({ type: 'liveFrame', frame });
}

function liveIntervalMs(): number {
  return Math.max(16, Math.round(1000 / (LIVE_TPS * liveSpeed)));
}

function scheduleLiveTimer() {
  clearLiveTimer();
  if (!liveState) return;
  liveTimer = setInterval(() => {
    if (!liveState) return;
    if (liveState.machines.length === 0) {
      clearLiveTimer();
      return;
    }
    stepWorld(liveState);
    postLiveFrame();
    if (liveState.machines.length === 0) clearLiveTimer();
  }, liveIntervalMs());
}

function liveStart(msg: Extract<ToWorker, { cmd: 'liveStart' }>) {
  clearLiveTimer();
  const params: Partial<SimParams> = {
    mutationPerMille: Math.max(0, Math.min(1000, msg.mutationPerMille)),
    initialPop: msg.initialPop,
    maxPop: 480,
  };
  liveSchedule = {
    id: 'live',
    speed: msg.speed,
    phase: (msg.seed * 17) % 72,
    radius: msg.radius,
    bands: 1,
  };
  liveState = createWorld({ seed: msg.seed, params, schedule: liveSchedule, recordMutations: false });
  liveSentMeta = new Set<number>();
  liveMaxPop = liveState.machines.length;
  liveSpeed = Math.max(0.25, Math.min(16, msg.speedMult || 1));
  postLiveFrame();
  scheduleLiveTimer();
}

ctx.onmessage = (ev: MessageEvent<ToWorker>) => {
  const msg = ev.data;
  try {
    switch (msg.cmd) {
      case 'simulate':
        simulate(msg.id, msg.recipe, msg.snapshot);
        break;
      case 'verify':
        verify(msg.id, msg.recipe, msg.snapshot, msg.schedules);
        break;
      case 'liveStart':
        liveStart(msg);
        break;
      case 'liveSetSpeed':
        liveSpeed = Math.max(0.25, Math.min(16, msg.speedMult));
        if (liveState && liveState.machines.length > 0) scheduleLiveTimer();
        break;
      case 'livePause':
        clearLiveTimer();
        break;
      case 'liveResume':
        liveSpeed = Math.max(0.25, Math.min(16, msg.speedMult || 1));
        scheduleLiveTimer();
        break;
      case 'liveStep':
        if (liveState) {
          for (let i = 0; i < Math.max(1, msg.n); i++) {
            if (liveState.machines.length === 0) break;
            stepWorld(liveState);
          }
          postLiveFrame();
        }
        break;
      case 'liveStop':
        clearLiveTimer();
        liveState = null;
        break;
    }
  } catch (err) {
    const id = 'id' in msg ? msg.id : -1;
    reply({ type: 'error', id, message: err instanceof Error ? err.message : String(err) });
  }
};
