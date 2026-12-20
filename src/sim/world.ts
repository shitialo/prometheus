import {
  DEFAULT_PARAMS,
  DEFAULT_SCHEDULE,
  H,
  LIGHT_MAX,
  W,
  WORLD_VERSION,
  type LightSchedule,
  type SimParams,
} from './config';
import { enc, OP, PROGRAM_LEN, programToHex } from './isa';
import { Rng, mixSeed } from './rng';
import type { Ledger, Machine, WorldState } from './types';

export function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

/** Light on column x at absolute tick t (0..15). Pure function of x and t. */
export function lightAt(x: number, tick: number, schedule: LightSchedule): number {
  let best = 0;
  for (let b = 0; b < schedule.bands; b++) {
    const center = mod(schedule.phase + tick * schedule.speed + Math.floor((b * W) / schedule.bands), W);
    let d = Math.abs(x - center);
    if (d > W - d) d = W - d;
    if (d <= schedule.radius) {
      const level = LIGHT_MAX - Math.floor((d * (LIGHT_MAX - 1)) / schedule.radius);
      if (level > best) best = level;
    }
  }
  return best;
}

/** Refill per tick from light: 0, or 1 + floor(light / 3) => 1..6. */
export function gainForLight(light: number): number {
  if (light <= 0) return 0;
  return Math.min(6, 1 + Math.floor(light / 3));
}

export function zeroLedger(): Ledger {
  return {
    initial: 0,
    lightGained: 0,
    upkeepSpent: 0,
    moveSpent: 0,
    copyDissipated: 0,
    deadCharge: 0,
    births: 0,
    deaths: 0,
    mutations: 0,
    copiesBlocked: 0,
  };
}

/** The founder program: step, turn left, loop. */
export function founderProgram(): Uint16Array {
  const p = new Uint16Array(PROGRAM_LEN);
  p[0] = enc(OP.MOVE, 0);
  p[1] = enc(OP.TURN, 3);
  p[2] = enc(OP.JMP, 0);
  for (let i = 3; i < PROGRAM_LEN; i++) p[i] = enc(OP.NOP, 0);
  return p;
}

export const FOUNDER_HEX = programToHex(founderProgram());

export interface CreateOptions {
  seed: number;
  schedule?: Partial<LightSchedule>;
  params?: Partial<SimParams>;
  recordMutations?: boolean;
}

export function createWorld(opts: CreateOptions): WorldState {
  const params: SimParams = { ...DEFAULT_PARAMS, ...(opts.params ?? {}) };
  const schedule: LightSchedule = { ...DEFAULT_SCHEDULE, ...(opts.schedule ?? {}) };
  const rng = new Rng(mixSeed(opts.seed));
  const machines: Machine[] = [];
  const occ = new Int32Array(W * H);
  const ledger = zeroLedger();
  let nextId = 1;

  let attempts = 0;
  while (machines.length < params.initialPop && attempts < params.initialPop * 40) {
    attempts++;
    const x = rng.int(W);
    const y = rng.int(H);
    if (occ[y * W + x] !== 0) continue;
    const id = nextId++;
    const h = rng.int(4);
    const m: Machine = {
      id,
      parent: -1,
      bornTick: 0,
      editSlot: -1,
      editFrom: 0,
      editTo: 0,
      mutId: -1,
      lineage: -1,
      x,
      y,
      h,
      charge: params.startCharge,
      pc: 0,
      a: 0,
      b: 0,
      age: 0,
      prog: founderProgram(),
    };
    machines.push(m);
    occ[y * W + x] = id;
    ledger.initial += params.startCharge;
  }

  return {
    version: WORLD_VERSION,
    tick: 0,
    nextId,
    nextMutId: 1,
    rng,
    schedule,
    params,
    machines,
    occ,
    ledger,
    mutationLog: opts.recordMutations ? [] : null,
  };
}
