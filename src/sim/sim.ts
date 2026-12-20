import { H, W } from './config';
import { canonicalize, OP, PROGRAM_LEN } from './isa';
import type { Machine, WorldState } from './types';

export type OnBirth = (parent: Machine, child: Machine) => void;
import { gainForLight, lightAt, mod } from './world';

export const DIR_X = [1, 0, -1, 0];
export const DIR_Y = [0, 1, 0, -1];

/** Pick a free tile on the Chebyshev ring 1, then ring 2, uniformly via RNG. */
function pickSpawn(
  x: number,
  y: number,
  occ: Int32Array,
  rng: WorldState['rng'],
): { x: number; y: number } | null {
  for (let ring = 1; ring <= 2; ring++) {
    const cells: number[] = [];
    for (let dy = -ring; dy <= ring; dy++) {
      for (let dx = -ring; dx <= ring; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
        const tx = mod(x + dx, W);
        const ty = mod(y + dy, H);
        if (occ[ty * W + tx] === 0) cells.push(ty * W + tx);
      }
    }
    if (cells.length > 0) {
      const idx = cells[rng.int(cells.length)];
      return { x: idx % W, y: Math.floor(idx / W) };
    }
  }
  return null;
}

/**
 * Advance the world by exactly one tick.
 *
 * Order of operations (deterministic, IDs ascending, newborns act next tick):
 *   1. light refill, minus upkeep; charge <= 0 -> depleted, vanishes
 *   2. execute up to stepBudget instructions
 *   3. if charge >= copyThreshold, copy nearby for copyCost (child gets childCharge)
 */
export function stepWorld(state: WorldState, onBirth?: OnBirth): void {
  const t = state.tick + 1;
  const p = state.params;
  const sched = state.schedule;
  const ledger = state.ledger;
  const occ = state.occ;
  const rng = state.rng;
  const machines = state.machines;
  const n = machines.length;
  const newborns: Machine[] = [];
  let aliveCount = n;

  for (let i = 0; i < n; i++) {
    const m = machines[i];
    if (m.charge <= 0) {
      // already dead (should not be in the list, defensive)
      occ[m.y * W + m.x] = 0;
      aliveCount--;
      continue;
    }

    // --- 1. light + upkeep ------------------------------------------------
    const lightHere = lightAt(m.x, t, sched);
    let gain = gainForLight(lightHere);
    if (m.charge + gain > p.maxCharge) gain = p.maxCharge - m.charge;
    m.charge += gain;
    ledger.lightGained += gain;
    m.charge -= p.upkeep;
    ledger.upkeepSpent += p.upkeep;
    if (m.charge <= 0) {
      if (m.charge < 0) {
        ledger.deadCharge += -m.charge;
        m.charge = 0;
      }
      occ[m.y * W + m.x] = 0;
      ledger.deaths++;
      aliveCount--;
      continue;
    }
    m.age++;

    // --- 2. bounded execution --------------------------------------------
    let used = 0;
    let dead = false;
    while (used < p.stepBudget) {
      used++;
      const instr = m.prog[m.pc & (PROGRAM_LEN - 1)];
      const op = (instr >> 8) & 15;
      const arg = instr & 255;
      m.pc = (m.pc + 1) & (PROGRAM_LEN - 1);

      switch (op) {
        case OP.NOP:
          break;
        case OP.MOVE: {
          if (m.charge < p.moveCost) {
            ledger.deadCharge += m.charge;
            m.charge = 0;
            dead = true;
            break;
          }
          const tx = mod(m.x + DIR_X[m.h], W);
          const ty = mod(m.y + DIR_Y[m.h], H);
          const oi = ty * W + tx;
          if (occ[oi] === 0) {
            occ[m.y * W + m.x] = 0;
            m.x = tx;
            m.y = ty;
            occ[oi] = m.id;
            m.charge -= p.moveCost;
            ledger.moveSpent += p.moveCost;
          }
          // blocked by another machine: stay put, pay nothing
          break;
        }
        case OP.TURN:
          m.h = (m.h + (arg & 3)) & 3;
          break;
        case OP.WAIT:
          break;
        case OP.LIGHT_A:
          m.a = lightHere;
          break;
        case OP.LIGHT_B:
          m.b = lightHere;
          break;
        case OP.CHARGE_A:
          m.a = Math.min(15, m.charge >> 2);
          break;
        case OP.CHARGE_B:
          m.b = Math.min(15, m.charge >> 2);
          break;
        case OP.LOAD_A:
          m.a = arg & 15;
          break;
        case OP.LOAD_B:
          m.b = arg & 15;
          break;
        case OP.ADD:
          m.a = (m.a + m.b) & 15;
          break;
        case OP.SUB:
          m.a = (m.a - m.b) & 15;
          break;
        case OP.JMP:
          m.pc = arg & 15;
          break;
        case OP.JGT:
          if (m.a > (arg & 15)) m.pc = (arg >> 4) & 15;
          break;
        case OP.JEQ:
          if (m.a === (arg & 15)) m.pc = (arg >> 4) & 15;
          break;
        case OP.JLT:
          if (m.a < (arg & 15)) m.pc = (arg >> 4) & 15;
          break;
        default:
          break;
      }
      if (dead) break;
      if (op === OP.WAIT) break;
    }

    if (!dead && m.charge <= 0) {
      // paying for a move with the last of its charge is depletion
      ledger.deadCharge += Math.max(0, m.charge);
      m.charge = 0;
      dead = true;
    }
    if (dead) {
      occ[m.y * W + m.x] = 0;
      ledger.deaths++;
      aliveCount--;
      continue;
    }

    // --- 3. automatic copy on surplus ------------------------------------
    if (m.charge >= p.copyThreshold && aliveCount < p.maxPop) {
      const spot = pickSpawn(m.x, m.y, occ, rng);
      if (!spot) {
        ledger.copiesBlocked++;
      } else {
        const prog = new Uint16Array(m.prog);
        let editSlot = -1;
        let editFrom = 0;
        let editTo = 0;
        let mutId = -1;
        let lineage = m.lineage;

        if (p.mutationPerMille > 0 && rng.int(1000) < p.mutationPerMille) {
          const slot = rng.int(PROGRAM_LEN);
          const from = prog[slot];
          let to = from;
          for (let tries = 0; tries < 8 && to === from; tries++) {
            to = canonicalize(rng.int(16), rng.int(256));
          }
          if (to !== from) {
            prog[slot] = to;
            editSlot = slot;
            editFrom = from;
            editTo = to;
            mutId = state.nextMutId++;
            lineage = mutId;
            ledger.mutations++;
            if (state.mutationLog) {
              state.mutationLog.push({
                id: mutId,
                tick: t,
                parent: m.id,
                child: state.nextId,
                slot,
                from,
                to,
              });
            }
          }
        }

        const cost = Math.min(m.charge, p.copyCost);
        m.charge -= cost;
        ledger.copyDissipated += cost - p.childCharge;

        const cid = state.nextId++;
        const child: Machine = {
          id: cid,
          parent: m.id,
          bornTick: t,
          editSlot,
          editFrom,
          editTo,
          mutId,
          lineage,
          x: spot.x,
          y: spot.y,
          h: m.h,
          charge: p.childCharge,
          pc: 0,
          a: 0,
          b: 0,
          age: 0,
          prog,
        };
        occ[spot.y * W + spot.x] = cid;
        newborns.push(child);
        aliveCount++;
        ledger.births++;
        if (onBirth) onBirth(m, child);
      }
    }
  }

  // Compact: drop the dead, append newborns (IDs stay ascending).
  let write = 0;
  for (let i = 0; i < n; i++) {
    if (machines[i].charge > 0) machines[write++] = machines[i];
  }
  machines.length = write;
  for (let i = 0; i < newborns.length; i++) machines.push(newborns[i]);
  state.tick = t;
}

/** Sum of living charge — used by the conservation test. */
export function totalCharge(state: WorldState): number {
  let s = 0;
  for (const m of state.machines) s += m.charge;
  return s;
}
