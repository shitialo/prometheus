import { H, W } from './config';
import { programFromHex, programToHex } from './isa';
import { Rng } from './rng';
import type { Machine, SerializedMachine, Snapshot, WorldState } from './types';
import { zeroLedger } from './world';

export function serializeMachine(m: Machine): SerializedMachine {
  return {
    id: m.id,
    parent: m.parent,
    bornTick: m.bornTick,
    editSlot: m.editSlot,
    editFrom: m.editFrom,
    editTo: m.editTo,
    mutId: m.mutId,
    lineage: m.lineage,
    x: m.x,
    y: m.y,
    h: m.h,
    charge: m.charge,
    pc: m.pc,
    a: m.a,
    b: m.b,
    age: m.age,
    prog: programToHex(m.prog),
  };
}

export function deserializeMachine(sm: SerializedMachine): Machine {
  return {
    id: sm.id,
    parent: sm.parent,
    bornTick: sm.bornTick,
    editSlot: sm.editSlot,
    editFrom: sm.editFrom,
    editTo: sm.editTo,
    mutId: sm.mutId,
    lineage: sm.lineage,
    x: sm.x,
    y: sm.y,
    h: sm.h,
    charge: sm.charge,
    pc: sm.pc,
    a: sm.a,
    b: sm.b,
    age: sm.age,
    prog: programFromHex(sm.prog),
  };
}

/** Stable, serializable snapshot of the entire simulation state. */
export function toSnapshot(state: WorldState): Snapshot {
  return {
    version: state.version,
    tick: state.tick,
    nextId: state.nextId,
    nextMutId: state.nextMutId,
    rng: state.rng.state >>> 0,
    schedule: { ...state.schedule },
    params: { ...state.params },
    ledger: { ...state.ledger },
    machines: state.machines.map(serializeMachine),
  };
}

export function fromSnapshot(snap: Snapshot): WorldState {
  const machines = snap.machines.map(deserializeMachine);
  const occ = new Int32Array(W * H);
  for (const m of machines) occ[m.y * W + m.x] = m.id;
  return {
    version: snap.version,
    tick: snap.tick,
    nextId: snap.nextId,
    nextMutId: snap.nextMutId,
    rng: new Rng(snap.rng),
    schedule: { ...snap.schedule },
    params: { ...snap.params },
    machines,
    occ,
    ledger: snap.ledger ? { ...zeroLedger(), ...snap.ledger } : zeroLedger(),
    mutationLog: null,
  };
}

export function cloneState(state: WorldState): WorldState {
  return fromSnapshot(toSnapshot(state));
}

/** 32-bit FNV-1a + djb2 combined into a 16-hex-char digest. */
export function hashString(s: string): string {
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 5381 >>> 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = (Math.imul(h2, 33) + c) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

export function snapshotHash(snap: Snapshot): string {
  return hashString(JSON.stringify(snap));
}

export function stateHash(state: WorldState): string {
  return snapshotHash(toSnapshot(state));
}
