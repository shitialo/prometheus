import type { BranchMetrics, TracePoint } from '../sim/fork';
import type { Frame, MachineMeta } from '../sim/replay';
import type { LightSchedule } from '../sim/config';
import type { Snapshot } from '../sim/types';

export interface Recipe {
  worldVersion: string;
  seed: number;
  forkTick: number;
  childId: number;
  slot: number;
  from: number;
  to: number;
  window: number;
}

export interface BranchRender {
  frames: Frame[];
  meta: Record<string, MachineMeta>;
  metrics: BranchMetrics;
  trace: TracePoint[];
}

export interface ScheduleCheckInput {
  id: string;
  schedule: LightSchedule;
}

export interface LiveMeta extends MachineMeta {}

export interface LiveFrame {
  tick: number;
  n: number;
  ids: Uint32Array;
  xs: Uint8Array;
  ys: Uint8Array;
  hs: Uint8Array;
  charges: Uint8Array;
  /** 1 if the machine carries any mutation in its ancestry. */
  muts: Uint8Array;
  metaAdded: LiveMeta[];
  births: number;
  deaths: number;
  mutations: number;
  inBand: number;
  maxPop: number;
  extinct: boolean;
  schedule: LightSchedule;
  initialPop: number;
  mutationPerMille: number;
}

export type ToWorker =
  | { cmd: 'simulate'; id: number; recipe: Recipe; snapshot?: Snapshot }
  | { cmd: 'verify'; id: number; recipe: Recipe; snapshot?: Snapshot; schedules: ScheduleCheckInput[] }
  | {
      cmd: 'liveStart';
      id: number;
      seed: number;
      mutationPerMille: number;
      radius: number;
      speed: number;
      initialPop: number;
      speedMult: number;
    }
  | { cmd: 'liveSetSpeed'; id: number; speedMult: number }
  | { cmd: 'livePause'; id: number }
  | { cmd: 'liveResume'; id: number; speedMult: number }
  | { cmd: 'liveStep'; id: number; n: number }
  | { cmd: 'liveStop'; id: number };

export interface VerifiedScheduleResult {
  id: string;
  kept: BranchMetrics;
  restored: BranchMetrics;
}

export type FromWorker =
  | {
      type: 'simulated';
      id: number;
      recipe: Recipe;
      snapshotHash: string;
      schedule: LightSchedule;
      kept: BranchRender;
      restored: BranchRender;
      elapsedMs: number;
    }
  | {
      type: 'verified';
      id: number;
      snapshotHash: string;
      fork: { kept: BranchMetrics; restored: BranchMetrics; snapshotHash: string };
      forkRepeat: { kept: BranchMetrics; restored: BranchMetrics; snapshotHash: string };
      schedules: VerifiedScheduleResult[];
      elapsedMs: number;
    }
  | { type: 'liveFrame'; frame: LiveFrame }
  | { type: 'error'; id: number; message: string };
