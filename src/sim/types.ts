import type { LightSchedule, SimParams } from './config';
import type { Rng } from './rng';

export interface Machine {
  id: number;
  parent: number;
  bornTick: number;
  /** Instruction change at birth, if any (-1 otherwise). */
  editSlot: number;
  editFrom: number;
  editTo: number;
  /** Mutation event id of this machine's own birth change, or -1. */
  mutId: number;
  /** Most recent mutation event in this machine's ancestry (-1 for founder stock). */
  lineage: number;
  x: number;
  y: number;
  /** heading: 0=E, 1=S, 2=W, 3=N */
  h: number;
  charge: number;
  pc: number;
  a: number;
  b: number;
  age: number;
  prog: Uint16Array;
}

export interface MutationEvent {
  id: number;
  tick: number;
  parent: number;
  child: number;
  slot: number;
  from: number;
  to: number;
}

export interface Ledger {
  initial: number;
  lightGained: number;
  upkeepSpent: number;
  moveSpent: number;
  copyDissipated: number;
  deadCharge: number;
  births: number;
  deaths: number;
  mutations: number;
  copiesBlocked: number;
}

export interface WorldState {
  version: string;
  tick: number;
  nextId: number;
  nextMutId: number;
  rng: Rng;
  schedule: LightSchedule;
  params: SimParams;
  machines: Machine[];
  /** Occupancy grid: machine id at y * W + x, 0 = empty. Derived, not serialized. */
  occ: Int32Array;
  ledger: Ledger;
  /** Optional log of every mutation event (enabled for search/exhibit runs). */
  mutationLog: MutationEvent[] | null;
}

export interface SerializedMachine {
  id: number;
  parent: number;
  bornTick: number;
  editSlot: number;
  editFrom: number;
  editTo: number;
  mutId: number;
  lineage: number;
  x: number;
  y: number;
  h: number;
  charge: number;
  pc: number;
  a: number;
  b: number;
  age: number;
  prog: string;
}

export interface Snapshot {
  version: string;
  tick: number;
  nextId: number;
  nextMutId: number;
  rng: number;
  schedule: LightSchedule;
  params: SimParams;
  ledger: Ledger;
  machines: SerializedMachine[];
}
