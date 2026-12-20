import type { Recipe } from './protocol';

export interface LiveCfg {
  seed: number;
  mut: number; // per mille
  radius: number;
  front: number;
}

export function recipeString(r: Recipe): string {
  return `${r.worldVersion};seed=${r.seed};tick=${r.forkTick};child=${r.childId};slot=${r.slot};from=${r.from};to=${r.to};window=${r.window}`;
}

export function parseRecipeHash(hash: string): Recipe | null {
  if (!hash.startsWith('replay=')) return null;
  const body = hash.slice('replay='.length);
  const parts = body.split(';');
  const worldVersion = parts[0];
  const map: Record<string, string> = {};
  for (const p of parts.slice(1)) {
    const i = p.indexOf('=');
    if (i > 0) map[p.slice(0, i)] = p.slice(i + 1);
  }
  const num = (k: string) => Number(map[k]);
  const vals = ['seed', 'tick', 'child', 'slot', 'from', 'to', 'window'].map(num);
  if (!worldVersion || vals.some((v) => !Number.isFinite(v))) return null;
  return {
    worldVersion,
    seed: vals[0],
    forkTick: vals[1],
    childId: vals[2],
    slot: vals[3],
    from: vals[4],
    to: vals[5],
    window: Math.max(1, Math.min(2000, vals[6])),
  };
}

export function liveHashString(cfg: LiveCfg): string {
  return `seed=${cfg.seed};mut=${cfg.mut};radius=${cfg.radius};speed=${cfg.front}`;
}

export function parseLiveHash(hash: string): Partial<LiveCfg> | null {
  if (!hash.startsWith('live=')) return null;
  const map: Record<string, string> = {};
  for (const p of hash.slice(5).split(';')) {
    const i = p.indexOf('=');
    if (i > 0) map[p.slice(0, i)] = p.slice(i + 1);
  }
  const out: Partial<LiveCfg> = {};
  const num = (k: string): number => Number(map[k]);
  if (map.seed && Number.isFinite(num('seed'))) out.seed = Math.min(0x7fffffff, Math.max(1, Math.floor(num('seed'))));
  if (map.mut && Number.isFinite(num('mut'))) out.mut = Math.max(0, Math.min(1000, Math.round(num('mut'))));
  if (map.radius && Number.isFinite(num('radius'))) out.radius = Math.max(7, Math.min(21, Math.round(num('radius'))));
  if (map.speed && Number.isFinite(num('speed'))) out.front = num('speed') === 2 ? 2 : 1;
  return out;
}
