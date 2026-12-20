/**
 * PROMETHEUS instruction set.
 *
 * A program is 16 instructions. Each instruction is a 16-bit word:
 *   high byte = opcode (0..15), low byte = argument (0..255).
 * Registers A and B hold tiny values (0..15).
 * There is no instruction for sensing light direction, no instruction for
 * copying (surplus charge reproduces automatically), and no reward channel.
 */

export const PROGRAM_LEN = 16;

export const OP = {
  NOP: 0,
  MOVE: 1,
  TURN: 2,
  WAIT: 3,
  LIGHT_A: 4,
  LIGHT_B: 5,
  CHARGE_A: 6,
  CHARGE_B: 7,
  LOAD_A: 8,
  LOAD_B: 9,
  ADD: 10,
  SUB: 11,
  JMP: 12,
  JGT: 13,
  JEQ: 14,
  JLT: 15,
} as const;

export const OP_NAMES: string[] = [
  'NOP',
  'MOVE',
  'TURN',
  'WAIT',
  'LIGHT A',
  'LIGHT B',
  'CHARGE A',
  'CHARGE B',
  'LOAD A',
  'LOAD B',
  'ADD',
  'SUB',
  'JMP',
  'JGT',
  'JEQ',
  'JLT',
];

export function enc(op: number, arg = 0): number {
  return ((op & 15) << 8) | (arg & 255);
}

export function opOf(instr: number): number {
  return (instr >> 8) & 15;
}

export function argOf(instr: number): number {
  return instr & 255;
}

/** Canonical form: arguments that an opcode ignores are always zero. */
export function canonicalize(op: number, arg: number): number {
  op &= 15;
  arg &= 255;
  switch (op) {
    case OP.NOP:
    case OP.MOVE:
    case OP.WAIT:
    case OP.LIGHT_A:
    case OP.LIGHT_B:
    case OP.CHARGE_A:
    case OP.CHARGE_B:
    case OP.ADD:
    case OP.SUB:
      return enc(op, 0);
    case OP.TURN:
      return enc(op, arg & 3);
    case OP.LOAD_A:
    case OP.LOAD_B:
    case OP.JMP:
      return enc(op, arg & 15);
    default:
      // JGT / JEQ / JLT: high nibble = target, low nibble = immediate
      return enc(op, arg);
  }
}

export const TURN_NAMES = ['straight', 'right', 'around', 'left'];

/** Compact mnemonic for listings. */
export function disasm(instr: number): string {
  const op = opOf(instr);
  const arg = argOf(instr);
  switch (op) {
    case OP.NOP:
      return 'NOP';
    case OP.MOVE:
      return 'MOVE';
    case OP.TURN:
      return `TURN ${arg & 3}`;
    case OP.WAIT:
      return 'WAIT';
    case OP.LIGHT_A:
      return 'LIGHT A';
    case OP.LIGHT_B:
      return 'LIGHT B';
    case OP.CHARGE_A:
      return 'CHARGE A';
    case OP.CHARGE_B:
      return 'CHARGE B';
    case OP.LOAD_A:
      return `LOAD A, ${arg & 15}`;
    case OP.LOAD_B:
      return `LOAD B, ${arg & 15}`;
    case OP.ADD:
      return 'ADD A, B';
    case OP.SUB:
      return 'SUB A, B';
    case OP.JMP:
      return `JMP ${arg & 15}`;
    case OP.JGT:
      return `JGT ${(arg >> 4) & 15}, ${arg & 15}`;
    case OP.JEQ:
      return `JEQ ${(arg >> 4) & 15}, ${arg & 15}`;
    case OP.JLT:
      return `JLT ${(arg >> 4) & 15}, ${arg & 15}`;
    default:
      return '???';
  }
}

/** Plain-language gloss for the code inspector. */
export function explain(instr: number): string {
  const op = opOf(instr);
  const arg = argOf(instr);
  switch (op) {
    case OP.NOP:
      return 'do nothing';
    case OP.MOVE:
      return 'step forward — costs 2 charge';
    case OP.TURN:
      return `turn ${TURN_NAMES[arg & 3]}`;
    case OP.WAIT:
      return 'end turn, wait for next tick';
    case OP.LIGHT_A:
      return 'read light on this tile into A (0–15)';
    case OP.LIGHT_B:
      return 'read light on this tile into B (0–15)';
    case OP.CHARGE_A:
      return 'read own charge ÷ 4 into A (0–15)';
    case OP.CHARGE_B:
      return 'read own charge ÷ 4 into B (0–15)';
    case OP.LOAD_A:
      return `set A = ${arg & 15}`;
    case OP.LOAD_B:
      return `set B = ${arg & 15}`;
    case OP.ADD:
      return 'A = A + B (mod 16)';
    case OP.SUB:
      return 'A = A − B (mod 16)';
    case OP.JMP:
      return `jump to instruction ${arg & 15}`;
    case OP.JGT:
      return `if A > ${arg & 15}, jump to ${(arg >> 4) & 15}`;
    case OP.JEQ:
      return `if A = ${arg & 15}, jump to ${(arg >> 4) & 15}`;
    case OP.JLT:
      return `if A < ${arg & 15}, jump to ${(arg >> 4) & 15}`;
    default:
      return '';
  }
}

export function programToHex(prog: ArrayLike<number>): string {
  let out = '';
  for (let i = 0; i < PROGRAM_LEN; i++) {
    out += (prog[i] & 0xffff).toString(16).padStart(4, '0');
  }
  return out;
}

export function programFromHex(hex: string): Uint16Array {
  const prog = new Uint16Array(PROGRAM_LEN);
  for (let i = 0; i < PROGRAM_LEN; i++) {
    prog[i] = parseInt(hex.slice(i * 4, i * 4 + 4), 16) & 0xffff;
  }
  return prog;
}
