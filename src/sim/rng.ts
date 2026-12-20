/** Deterministic 32-bit PRNG (mulberry32). Integer math only. */
export class Rng {
  state: number;

  constructor(state: number) {
    this.state = state >>> 0;
  }

  nextU32(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  }

  int(n: number): number {
    return this.nextU32() % n;
  }

  clone(): Rng {
    return new Rng(this.state);
  }
}

/** Scramble a human seed into a well-mixed initial RNG state. */
export function mixSeed(seed: number): number {
  let h = (seed ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}
