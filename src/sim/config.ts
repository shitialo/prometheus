/**
 * FROZEN WORLD v1 — parameters for the exhibit.
 *
 * These numbers were tuned openly during development and then frozen before
 * fresh validation. Changing anything here changes WORLD_VERSION semantics.
 */

export const WORLD_VERSION = 'prometheus-1';

/** World grid (torus). */
export const W = 72;
export const H = 40;

/** Machine economy. All integer. */
export const STEP_BUDGET = 3;
export const MAX_CHARGE = 60;
export const START_CHARGE = 36;
export const UPKEEP = 1;
export const MOVE_COST = 2;
export const COPY_THRESHOLD = 40;
export const COPY_COST = 24;
export const CHILD_CHARGE = 12;
export const MAX_POP = 480;
export const INITIAL_POP = 240;
export const MUTATION_PER_MILLE = 120; // 12% of copies change one instruction

/** Light band (one soft vertical band, moving east one tile per tick). */
export const LIGHT_MAX = 15;
export const LIGHT_RADIUS = 15;
export const LIGHT_BAND_THRESHOLD = 9; // light >= 9 counts as "in the band"
export const LIGHT_CORE_THRESHOLD = 13;

/** Founder: walk forward, turn left, repeat. A 1-tile clockwise circle. */
export const FOUNDER_SOURCE = ['MOVE', 'TURN 3', 'JMP 0'];

export interface LightSchedule {
  id: string;
  /** columns per tick (positive = east) */
  speed: number;
  /** center column at tick 0 */
  phase: number;
  /** distance from center with non-zero light */
  radius: number;
  /** number of evenly spaced bands */
  bands: number;
}

export const DEFAULT_SCHEDULE: LightSchedule = {
  id: 'S0',
  speed: 1,
  phase: 0,
  radius: LIGHT_RADIUS,
  bands: 1,
};

export interface SimParams {
  stepBudget: number;
  maxCharge: number;
  startCharge: number;
  upkeep: number;
  moveCost: number;
  copyThreshold: number;
  copyCost: number;
  childCharge: number;
  maxPop: number;
  mutationPerMille: number;
  initialPop: number;
}

export const DEFAULT_PARAMS: SimParams = {
  stepBudget: STEP_BUDGET,
  maxCharge: MAX_CHARGE,
  startCharge: START_CHARGE,
  upkeep: UPKEEP,
  moveCost: MOVE_COST,
  copyThreshold: COPY_THRESHOLD,
  copyCost: COPY_COST,
  childCharge: CHILD_CHARGE,
  maxPop: MAX_POP,
  mutationPerMille: MUTATION_PER_MILLE,
  initialPop: INITIAL_POP,
};

export function cloneParams(p: SimParams): SimParams {
  return { ...p };
}

export function cloneSchedule(s: LightSchedule): LightSchedule {
  return { ...s };
}
