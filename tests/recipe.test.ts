import { describe, expect, it } from 'vitest';
import { liveHashString, parseLiveHash, parseRecipeHash, recipeString } from '../src/ui/recipe';
import type { Recipe } from '../src/ui/protocol';

const featured: Recipe = {
  worldVersion: 'prometheus-1',
  seed: 1,
  forkTick: 9,
  childId: 294,
  slot: 1,
  from: 515,
  to: 768,
  window: 600,
};

describe('shareable recipe hashes', () => {
  it('round-trips the featured recipe string', () => {
    const str = recipeString(featured);
    expect(str).toBe('prometheus-1;seed=1;tick=9;child=294;slot=1;from=515;to=768;window=600');
    expect(parseRecipeHash('replay=' + str)).toEqual(featured);
  });

  it('rejects malformed replay hashes and clamps the window', () => {
    expect(parseRecipeHash('live=seed=1')).toBeNull();
    expect(parseRecipeHash('replay=prometheus-1;seed=abc;tick=9;child=294;slot=1;from=515;to=768;window=600')).toBeNull();
    expect(parseRecipeHash('replay=prometheus-1;seed=1')).toBeNull();
    const big = parseRecipeHash('replay=prometheus-1;seed=1;tick=9;child=294;slot=1;from=515;to=768;window=99999');
    expect(big?.window).toBe(2000);
    const zero = parseRecipeHash('replay=prometheus-1;seed=1;tick=9;child=294;slot=1;from=515;to=768;window=0');
    expect(zero?.window).toBe(1);
  });

  it('sanitises live hashes: garbage ignored, numeric values clamped', () => {
    expect(parseLiveHash('replay=x')).toBeNull();
    expect(parseLiveHash('live=')).toEqual({});
    expect(parseLiveHash('live=seed=abc;mut=xyz;radius=foo;speed=bar')).toEqual({});
    expect(parseLiveHash('live=seed=999999999999;mut=5000;radius=99;speed=2')).toEqual({
      seed: 0x7fffffff,
      mut: 1000,
      radius: 21,
      front: 2,
    });
    expect(parseLiveHash('live=seed=0;mut=-10;radius=1;speed=3')).toEqual({ seed: 1, mut: 0, radius: 7, front: 1 });
  });

  it('round-trips a live config string', () => {
    const cfg = { seed: 7, mut: 120, radius: 13, front: 2 };
    expect(liveHashString(cfg)).toBe('seed=7;mut=120;radius=13;speed=2');
    expect(parseLiveHash('live=' + liveHashString(cfg))).toEqual(cfg);
  });
});
