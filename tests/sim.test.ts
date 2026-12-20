import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  CHILD_CHARGE,
  COPY_COST,
  DEFAULT_SCHEDULE,
  W,
  WORLD_VERSION,
} from '../src/sim/config';
import { branchCheckpoints, captureForkSnapshot, runBranch, runFork } from '../src/sim/fork';
import { enc, explain, OP, PROGRAM_LEN, programToHex } from '../src/sim/isa';
import { stepWorld, totalCharge } from '../src/sim/sim';
import { cloneState, fromSnapshot, stateHash, toSnapshot } from '../src/sim/snapshot';
import type { Snapshot } from '../src/sim/types';
import { createWorld, FOUNDER_HEX, founderProgram, gainForLight, lightAt } from '../src/sim/world';

const ROOT = resolve(__dirname, '..');
const exhibit = JSON.parse(readFileSync(resolve(ROOT, 'src/data/exhibit.json'), 'utf8'));

describe('deterministic world core', () => {
  it('replays identical seeds and checkpoint restores identically', () => {
    const a = createWorld({ seed: 7, recordMutations: true });
    const b = createWorld({ seed: 7, recordMutations: true });
    for (let i = 0; i < 150; i++) {
      stepWorld(a);
      stepWorld(b);
    }
    expect(stateHash(a)).toBe(stateHash(b));
    const restored = fromSnapshot(toSnapshot(b));
    for (let i = 0; i < 30; i++) {
      stepWorld(a);
      stepWorld(b);
      stepWorld(restored);
    }
    expect(stateHash(restored)).toBe(stateHash(a));
    expect(stateHash(b)).toBe(stateHash(a));
    expect(JSON.stringify(toSnapshot(restored))).toBe(JSON.stringify(toSnapshot(a)));
    // clone is independent
    const c = cloneState(a);
    stepWorld(c);
    expect(c.tick).toBe(a.tick + 1);
  });

  it('conserves charge exactly across light, upkeep, moves, copies and deaths', () => {
    for (const seed of [1, 2, 23]) {
      const state = createWorld({ seed, recordMutations: true });
      const ticks = seed === 1 ? 300 : 120;
      for (let t = 0; t < ticks; t++) {
        stepWorld(state);
        const l = state.ledger;
        const lhs = totalCharge(state);
        const rhs = l.initial + l.lightGained - l.upkeepSpent - l.moveSpent - l.copyDissipated - l.deadCharge;
        expect(lhs).toBe(rhs);
        expect(l.copyDissipated).toBe(l.births * (COPY_COST - CHILD_CHARGE));
        if (state.machines.length === 0) break;
      }
      // occupancy grid matches living machines exactly
      let occCount = 0;
      for (let i = 0; i < state.occ.length; i++) if (state.occ[i] !== 0) occCount++;
      expect(occCount).toBe(state.machines.length);
      for (const m of state.machines) {
        expect(state.occ[m.y * W + m.x]).toBe(m.id);
        expect(m.charge).toBeGreaterThan(0);
        expect(m.x).toBeGreaterThanOrEqual(0);
        expect(m.x).toBeLessThan(W);
      }
    }
  });

  it('bounds execution per tick and clamps jumps', () => {
    // Program: TURN 1; JMP 0 -> with a budget of 3, the loop runs bounded.
    // Stationary light keeps the machine alive without copying (maxPop 1).
    const state = createWorld({ seed: 3, params: { initialPop: 1, mutationPerMille: 0, maxPop: 1 } });
    const m = state.machines[0];
    state.schedule = { id: 'still', speed: 0, phase: m.x, radius: 15, bands: 1 };
    m.h = 0;
    m.charge = 60;
    m.pc = 0;
    for (let i = 0; i < PROGRAM_LEN; i++) m.prog[i] = enc(OP.NOP, 0);
    m.prog[0] = enc(OP.TURN, 1);
    m.prog[1] = enc(OP.JMP, 0);

    stepWorld(state);
    // tick 1: TURN 1 (h=1), JMP 0, TURN 1 (h=2); budget exhausted -> pc = 1
    expect(m.h).toBe(2);
    expect(m.pc).toBe(1);
    stepWorld(state);
    // tick 2: JMP 0, TURN 1 (h=3), JMP 0 -> pc = 0
    expect(m.h).toBe(3);
    expect(m.pc).toBe(0);

    // WAIT ends the turn early: only the WAIT runs.
    const s2 = createWorld({ seed: 3, params: { initialPop: 1, mutationPerMille: 0, maxPop: 1 } });
    const m2 = s2.machines[0];
    s2.schedule = { id: 'still', speed: 0, phase: m2.x, radius: 15, bands: 1 };
    m2.h = 0;
    m2.charge = 60;
    m2.pc = 0;
    for (let i = 0; i < PROGRAM_LEN; i++) m2.prog[i] = enc(OP.NOP, 0);
    m2.prog[0] = enc(OP.WAIT, 0);
    m2.prog[1] = enc(OP.TURN, 1);
    m2.prog[2] = enc(OP.TURN, 1);
    stepWorld(s2);
    expect(m2.h).toBe(0);
    expect(m2.pc).toBe(1);
  });

  it('survives an infinite-loop program without hanging (execution is bounded)', () => {
    const state = createWorld({ seed: 3, params: { initialPop: 1, mutationPerMille: 0, maxPop: 1 } });
    const m = state.machines[0];
    state.schedule = { id: 'still', speed: 0, phase: m.x, radius: 15, bands: 1 };
    m.charge = 60;
    m.pc = 0;
    for (let i = 0; i < PROGRAM_LEN; i++) m.prog[i] = enc(OP.NOP, 0);
    m.prog[0] = enc(OP.JMP, 0);
    for (let t = 0; t < 400; t++) stepWorld(state);
    expect(state.tick).toBe(400);
    expect(state.machines.length).toBe(1);
    expect(m.pc).toBe(0);
  });

  it('models the moving soft light band and its refill curve', () => {
    expect(WORLD_VERSION).toBe('prometheus-1');
    expect(lightAt(0, 0, DEFAULT_SCHEDULE)).toBe(15);
    expect(lightAt(1, 1, DEFAULT_SCHEDULE)).toBe(15);
    expect(lightAt(15, 0, DEFAULT_SCHEDULE)).toBe(1);
    expect(lightAt(16, 0, DEFAULT_SCHEDULE)).toBe(0);
    expect(lightAt(W - 1, W - 1, DEFAULT_SCHEDULE)).toBe(15); // torus wrap
    expect(gainForLight(0)).toBe(0);
    expect(gainForLight(1)).toBe(1);
    expect(gainForLight(15)).toBe(6);
    expect(founderProgram()).toHaveLength(PROGRAM_LEN);
    expect(programToHex(founderProgram())).toBe(FOUNDER_HEX);
  });

  it('can go extinct and restarts deterministically', () => {
    const state = createWorld({ seed: 1, params: { mutationPerMille: 0 } });
    const initHash = stateHash(state);
    let ticks = 0;
    while (state.machines.length > 0 && ticks < 500) {
      stepWorld(state);
      ticks++;
    }
    expect(state.machines.length).toBe(0);
    expect(ticks).toBeGreaterThan(10);
    expect(ticks).toBeLessThan(200);
    const restarted = createWorld({ seed: 1, params: { mutationPerMille: 0 } });
    expect(stateHash(restarted)).toBe(initHash);
  });

  it('copies on surplus charge at a real cost', () => {
    const state = createWorld({ seed: 9, params: { initialPop: 1, mutationPerMille: 0, maxPop: 10 } });
    const m = state.machines[0];
    state.schedule = { id: 'still', speed: 0, phase: m.x, radius: 15, bands: 1 };
    m.charge = 45;
    m.pc = 0;
    for (let i = 0; i < PROGRAM_LEN; i++) m.prog[i] = enc(OP.NOP, 0);
    m.prog[0] = enc(OP.WAIT, 0);
    stepWorld(state);
    // 45 + 6 light - 1 upkeep = 50; copy costs 24 -> parent 26, child 12.
    expect(state.ledger.births).toBe(1);
    expect(state.machines.length).toBe(2);
    expect(m.charge).toBe(26);
    expect(state.ledger.copyDissipated).toBe(12);
    const child = state.machines[1];
    expect(child.charge).toBe(CHILD_CHARGE);
    expect(child.parent).toBe(m.id);
    expect(Math.max(Math.abs(child.x - m.x), Math.abs(child.y - m.y))).toBeLessThanOrEqual(2);
  });
});

describe('featured fork and evidence', () => {
  const recipe = exhibit.recipe as {
    seed: number;
    forkTick: number;
    childId: number;
    parentId: number;
    slot: number;
    from: number;
    to: number;
    window: number;
    snapshotHash: string;
  };

  it('reproduces the featured snapshot from seed, version and fork tick', () => {
    const snap = captureForkSnapshot({ seed: recipe.seed, tick: recipe.forkTick, childId: recipe.childId });
    expect(stateHash(fromSnapshot(snap))).toBe(recipe.snapshotHash);
    expect(exhibit.worldVersion).toBe(WORLD_VERSION);
    const kid = snap.machines.find((m) => m.id === recipe.childId)!;
    expect(kid.editSlot).toBe(recipe.slot);
    expect(kid.editFrom).toBe(recipe.from);
    expect(kid.editTo).toBe(recipe.to);
    expect(exhibit.featured.fromText).toBe('TURN 3');
    expect(exhibit.featured.toText).toBe('WAIT');
    expect(exhibit.featured.headingName).toBe('east');
    expect(exhibit.featured.fromGloss).toBe(explain(recipe.from));
    expect(exhibit.featured.toGloss).toBe(explain(recipe.to));

    // The child program differs from the founder in exactly one slot.
    const diffs: number[] = [];
    for (let i = 0; i < PROGRAM_LEN; i++) {
      const founderInstr = parseInt(FOUNDER_HEX.slice(i * 4, i * 4 + 4), 16);
      if (parseInt(kid.prog.slice(i * 4, i * 4 + 4), 16) !== founderInstr) diffs.push(i);
    }
    expect(diffs).toEqual([recipe.slot]);
  });

  it('forks just after the copy, restoring only one instruction in the other branch', () => {
    const snap = captureForkSnapshot({ seed: recipe.seed, tick: recipe.forkTick, childId: recipe.childId });
    const snapB: Snapshot = JSON.parse(JSON.stringify(snap));
    const kidB = snapB.machines.find((m) => m.id === recipe.childId)!;
    const kidA = snap.machines.find((m) => m.id === recipe.childId)!;
    kidB.prog = kidA.prog.slice(0, recipe.slot * 4) + recipe.from.toString(16).padStart(4, '0') + kidA.prog.slice(recipe.slot * 4 + 4);

    let diffCount = 0;
    for (let i = 0; i < snap.machines.length; i++) {
      const a = snap.machines[i];
      const b = snapB.machines[i];
      expect(a.id).toBe(b.id);
      expect(a.x).toBe(b.x);
      expect(a.y).toBe(b.y);
      expect(a.charge).toBe(b.charge);
      expect(a.pc).toBe(b.pc);
      expect(a.h).toBe(b.h);
      expect(a.editSlot).toBe(b.editSlot);
      for (let j = 0; j < PROGRAM_LEN; j++) {
        if (a.prog.slice(j * 4, j * 4 + 4) !== b.prog.slice(j * 4, j * 4 + 4)) diffCount++;
      }
    }
    expect(diffCount).toBe(1);
    expect(snapB.rng).toBe(snap.rng);
    expect(snapB.tick).toBe(snap.tick);
    expect(snapB.ledger).toEqual(snap.ledger);
  });

  it('keeps the trick and loses it when the change is undone (measured over 600 ticks)', () => {
    const snap = captureForkSnapshot({ seed: recipe.seed, tick: recipe.forkTick, childId: recipe.childId });
    const fork = runFork(snap, recipe.childId, recipe.window);
    const kept = fork.kept.metrics;
    const restored = fork.restored.metrics;

    expect(kept.lineageAliveEnd).toBeGreaterThan(400);
    expect(kept.lineageBandTicks).toBeGreaterThan(100000);
    expect(kept.lineageExtinctAt).toBeNull();
    expect(restored.lineageAliveEnd).toBe(0);
    expect(restored.lineageExtinctAt).not.toBeNull();
    expect(restored.lineageExtinctAt as number).toBeLessThanOrEqual(150);
    expect(kept.lineageBandTicks).toBeGreaterThanOrEqual(3 * Math.max(1, restored.lineageBandTicks));

    // matches recorded evidence
    expect(kept.finalHash).toBe(exhibit.outcome.kept.finalHash);
    expect(restored.finalHash).toBe(exhibit.outcome.restored.finalHash);
    expect(kept.lineageBandTicks).toBe(exhibit.outcome.kept.lineageBandTicks);
    expect(restored.lineageBandTicks).toBe(exhibit.outcome.restored.lineageBandTicks);
    expect(kept.traceHash).toBe(exhibit.outcome.keptTraceHash);
    expect(restored.traceHash).toBe(exhibit.outcome.restoredTraceHash);
  });

  it('the single birth edit suffices even with all further mutation disabled', () => {
    const snap = captureForkSnapshot({ seed: recipe.seed, tick: recipe.forkTick, childId: recipe.childId });
    const s = fromSnapshot(snap);
    s.params.mutationPerMille = 0;
    const keptNoMut = runBranch(toSnapshot(s), recipe.childId, recipe.window, false).metrics;
    expect(keptNoMut.lineageAliveEnd).toBeGreaterThan(400);
    expect(keptNoMut.lineageBandTicks).toBeGreaterThan(100000);
    expect(keptNoMut).toEqual((exhibit as any).outcome.keptUnmutated);
    // and restoring the edit with mutations disabled still collapses (unchanged-copy control)
    const s2 = fromSnapshot(snap);
    s2.params.mutationPerMille = 0;
    const restoredNoMut = runBranch(toSnapshot(s2), recipe.childId, recipe.window, true).metrics;
    expect(restoredNoMut.lineageAliveEnd).toBe(0);
    expect(restoredNoMut.lineageExtinctAt).toBeLessThanOrEqual(150);
  });

  it('makes identical branches agree (determinism of forks)', () => {
    const snap = captureForkSnapshot({ seed: recipe.seed, tick: recipe.forkTick, childId: recipe.childId });
    const a1 = runBranch(snap, recipe.childId, recipe.window, false);
    const a2 = runBranch(snap, recipe.childId, recipe.window, false);
    const b1 = runBranch(snap, recipe.childId, recipe.window, false); // same branch again
    expect(a1.metrics.finalHash).toBe(a2.metrics.finalHash);
    expect(a1.metrics.traceHash).toBe(a2.metrics.traceHash);
    expect(a1.trace).toEqual(a2.trace);
    expect(b1.metrics.finalHash).toBe(a1.metrics.finalHash);

    const r1 = runBranch(snap, recipe.childId, recipe.window, true);
    const r2 = runBranch(snap, recipe.childId, recipe.window, true);
    expect(r1.metrics.finalHash).toBe(r2.metrics.finalHash);
    expect(r1.metrics.traceHash).toBe(r2.metrics.traceHash);
    expect(r1.metrics.finalHash).not.toBe(a1.metrics.finalHash);
  });

  it('records sparse checkpoint hashes that agree with the full branch hashes', () => {
    const snap = captureForkSnapshot({ seed: recipe.seed, tick: recipe.forkTick, childId: recipe.childId });
    const offsets = [75, 150, 300, 450, 600];
    for (const restore of [false, true]) {
      const cp = branchCheckpoints(snap, recipe.childId, recipe.window, restore, offsets);
      const full = runBranch(snap, recipe.childId, recipe.window, restore).metrics;
      expect(cp.map((c) => c.offset)).toEqual(offsets);
      expect(cp[cp.length - 1].hash).toBe(full.finalHash);
      const stored = restore ? (exhibit as any).verification.checkpoints.restored : (exhibit as any).verification.checkpoints.kept;
      expect(cp).toEqual(stored);
    }
  });

  it('re-checks every fresh light schedule and records the honest failures', () => {
    for (const entry of exhibit.verification.freshSchedules as any[]) {
      const snap = JSON.parse(JSON.stringify(exhibit.snapshot)) as Snapshot;
      snap.schedule = entry.schedule;
      const kept = runBranch(snap, recipe.childId, recipe.window, false).metrics;
      const restored = runBranch(snap, recipe.childId, recipe.window, true).metrics;
      expect(kept.lineageBandTicks).toBe(entry.kept.bandTicks);
      expect(kept.lineageAliveEnd).toBe(entry.kept.aliveEnd);
      expect(kept.lineageExtinctAt).toBe(entry.kept.extinctAt);
      expect(kept.finalHash).toBe(entry.kept.finalHash);
      expect(restored.lineageBandTicks).toBe(entry.restored.bandTicks);
      expect(restored.lineageAliveEnd).toBe(entry.restored.aliveEnd);
      expect(restored.lineageExtinctAt).toBe(entry.restored.extinctAt);
      expect(restored.finalHash).toBe(entry.restored.finalHash);
      const pass =
        kept.lineageAliveEnd > 0 &&
        kept.lineageBandTicks >= 3 * Math.max(1, restored.lineageBandTicks) &&
        restored.lineageExtinctAt !== null &&
        restored.lineageExtinctAt <= 150;
      expect(pass).toBe(entry.pass);
    }
    const summary = exhibit.verification.freshSchedulesSummary;
    expect(summary.total).toBe(7);
    expect(summary.passed).toBe(5);
    expect(summary.failed).toEqual(['F5', 'F6']);
  });
});

describe('renderer replay data matches the headless fork', () => {
  it('frames, meta and metrics from runBranchDetailed agree with runBranch', async () => {
    const { runBranchDetailed } = await import('../src/sim/replay');
    const recipe = (exhibit as any).recipe;
    const snap = captureForkSnapshot({ seed: recipe.seed, tick: recipe.forkTick, childId: recipe.childId });
    for (const restore of [false, true]) {
      const plain = runBranch(snap, recipe.childId, recipe.window, restore);
      const detailed = runBranchDetailed(snap, recipe.childId, recipe.window, restore);
      expect(detailed.metrics).toEqual(plain.metrics);
      expect(detailed.trace).toEqual(plain.trace);
      expect(detailed.frames.length).toBe(plain.trace.length);
      expect(Object.keys(detailed.meta).length).toBeGreaterThan(0);
      expect(detailed.meta[String(recipe.childId)].tag).toBe(1);
      // every living machine in every frame has metadata
      for (const f of detailed.frames) {
        expect(f.ids.length).toBe(f.n);
        for (let i = 0; i < f.n; i++) expect(detailed.meta[String(f.ids[i])]).toBeDefined();
      }
    }
  });
});
