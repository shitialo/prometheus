import { H, LIGHT_MAX, W, type LightSchedule } from '../sim/config';
import type { Frame, MachineMeta } from '../sim/replay';

export interface RenderOptions {
  variant: 'kept' | 'restored' | 'live';
  highlightFamily: boolean;
  inspectedId: number | null;
  featuredId?: number | null;
  showTrails?: boolean;
}

interface RGB {
  r: number;
  g: number;
  b: number;
}

const COLORS: Record<RenderOptions['variant'], { family: RGB; other: RGB; shape: 'dot' | 'square' }> = {
  kept: { family: { r: 255, g: 198, b: 112 }, other: { r: 132, g: 158, b: 204 }, shape: 'dot' },
  live: { family: { r: 255, g: 198, b: 112 }, other: { r: 132, g: 158, b: 204 }, shape: 'dot' },
  restored: { family: { r: 123, g: 210, b: 228 }, other: { r: 132, g: 158, b: 204 }, shape: 'square' },
};

function rgba(c: RGB, a: number): string {
  const alpha = Math.max(0, Math.min(1, a));
  return `rgba(${c.r},${c.g},${c.b},${alpha.toFixed(3)})`;
}

function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

function bandLevel(x: number, tick: number, sched: LightSchedule): number {
  let best = 0;
  for (let b = 0; b < sched.bands; b++) {
    const center = mod(sched.phase + tick * sched.speed + Math.floor((b * W) / sched.bands), W);
    let d = Math.abs(x - center);
    if (d > W - d) d = W - d;
    if (d < sched.radius) {
      const lvl = LIGHT_MAX - (d * (LIGHT_MAX - 1)) / sched.radius;
      if (lvl > best) best = lvl;
    }
  }
  return best;
}

const TRAIL_LEN = 30;
const ALPHA_LEVELS = 6;

export class WorldRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private frames: Frame[] = [];
  private frameIndex: Map<number, number>[] = [];
  private schedule: LightSchedule | null = null;
  private stars: { x: number; y: number; r: number; a: number }[] = [];
  private ox = 0;
  private oy = 0;
  private s = 1;
  private layoutW = 0;
  private layoutH = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas context unavailable');
    this.ctx = ctx;

    let seed = 0x5eed1a3;
    const rnd = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0xffffffff;
    };
    for (let i = 0; i < 70; i++) {
      this.stars.push({ x: rnd(), y: rnd(), r: 0.35 + rnd() * 0.85, a: 0.035 + rnd() * 0.09 });
    }
  }

  setSchedule(schedule: LightSchedule) {
    this.schedule = schedule;
  }

  setMeta(_meta: Record<string, MachineMeta>) {
    // metadata is held by the main thread for the inspector; kept for API symmetry
  }

  setData(frames: Frame[], meta: Record<string, MachineMeta>, schedule: LightSchedule) {
    this.schedule = schedule;
    void meta;
    this.frames = frames.slice();
    this.rebuildIndex();
  }

  appendFrame(frame: Frame) {
    this.frames.push(frame);
    const map = new Map<number, number>();
    for (let i = 0; i < frame.n; i++) map.set(frame.ids[i], i);
    this.frameIndex.push(map);
  }

  /** Drop the oldest frame (bounded live history). */
  dropFirstFrame() {
    this.frames.shift();
    this.frameIndex.shift();
  }

  clear() {
    this.frames = [];
    this.frameIndex = [];
  }

  private rebuildIndex() {
    this.frameIndex = this.frames.map((f) => {
      const map = new Map<number, number>();
      for (let i = 0; i < f.n; i++) map.set(f.ids[i], i);
      return map;
    });
  }

  frameCount(): number {
    return this.frames.length;
  }

  /** Force a backing-store resize check (call after layout changes). */
  resize() {
    this.layoutW = 0;
  }

  private ensureLayout(): { cw: number; ch: number } {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cw = Math.max(200, this.canvas.clientWidth);
    const ch = Math.max(120, this.canvas.clientHeight);
    if (this.layoutW !== cw || this.layoutH !== ch || this.canvas.width !== Math.round(cw * dpr) || this.canvas.height !== Math.round(ch * dpr)) {
      this.layoutW = cw;
      this.layoutH = ch;
      this.canvas.width = Math.round(cw * dpr);
      this.canvas.height = Math.round(ch * dpr);
      const ml = 20;
      const mt = 24;
      const mr = 8;
      const mb = 18;
      const availW = cw - ml - mr;
      const availH = ch - mt - mb;
      const s = Math.min(availW / W, availH / H);
      this.s = s;
      this.ox = ml + (availW - W * s) / 2;
      this.oy = mt + (availH - H * s) / 2;
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { cw, ch };
  }

  render(tickFloat: number, opts: RenderOptions) {
    const { cw, ch } = this.ensureLayout();
    const ctx = this.ctx;
    const { ox, oy, s } = this;
    const worldW = W * s;
    const worldH = H * s;

    // --- background -------------------------------------------------------
    const bg = ctx.createLinearGradient(0, 0, 0, ch);
    bg.addColorStop(0, '#050912');
    bg.addColorStop(0.55, '#070d1a');
    bg.addColorStop(1, '#081120');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, cw, ch);

    // stars (night atlas)
    for (const st of this.stars) {
      ctx.fillStyle = `rgba(200,215,240,${st.a.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(st.x * cw, st.y * ch, st.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // world backdrop
    ctx.fillStyle = 'rgba(7, 13, 26, 0.72)';
    ctx.fillRect(ox, oy, worldW, worldH);

    // --- frame selection --------------------------------------------------
    const len = this.frames.length;
    const tick = Math.max(0, Math.min(len - 1, tickFloat));
    const i0 = Math.floor(tick);
    const i1 = Math.min(i0 + 1, len - 1);
    const frac = Math.max(0, Math.min(1, tick - i0));
    const f0 = this.frames[i0];
    const f1 = this.frames[i1];
    const map1 = this.frameIndex[i1];
    const sched = this.schedule;

    // --- light band -------------------------------------------------------
    if (sched) {
      for (let x = 0; x < W; x++) {
        const lvl = bandLevel(x, tick, sched);
        if (lvl <= 0) continue;
        const a = lvl / LIGHT_MAX;
        ctx.fillStyle = `rgba(255, 213, 140, ${(0.028 + 0.135 * Math.pow(a, 1.55)).toFixed(3)})`;
        ctx.fillRect(ox + x * s, oy, s + 0.6, worldH);
      }
      // fine vertical hatching inside the lit region (shape as well as colour)
      ctx.strokeStyle = 'rgba(255, 226, 170, 0.045)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x <= W; x++) {
        const lvl = bandLevel(x - 0.5, tick, sched);
        if (lvl > 4) {
          const px = Math.round(ox + x * s) + 0.5;
          ctx.moveTo(px, oy);
          ctx.lineTo(px, oy + worldH);
        }
      }
      ctx.stroke();

      // bracket over the primary lit band
      const center = mod(sched.phase + tick * sched.speed, W);
      const start = center - sched.radius;
      const end = center + sched.radius;
      if (start >= 0 && end <= W) {
        const x1 = ox + start * s;
        const x2 = ox + end * s;
        const y = oy - 5.5;
        ctx.strokeStyle = 'rgba(255, 218, 150, 0.34)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x1, y + 3);
        ctx.lineTo(x1, y);
        ctx.lineTo(x2, y);
        ctx.lineTo(x2, y + 3);
        ctx.stroke();
      }
    }

    // --- graticule & rulers ----------------------------------------------
    ctx.strokeStyle = 'rgba(130, 160, 210, 0.055)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 8; x < W; x += 8) {
      const px = Math.round(ox + x * s) + 0.5;
      ctx.moveTo(px, oy);
      ctx.lineTo(px, oy + worldH);
    }
    for (let y = 8; y < H; y += 8) {
      const py = Math.round(oy + y * s) + 0.5;
      ctx.moveTo(ox, py);
      ctx.lineTo(ox + worldW, py);
    }
    ctx.stroke();

    ctx.strokeStyle = 'rgba(155, 180, 225, 0.2)';
    ctx.strokeRect(ox + 0.5, oy + 0.5, worldW - 1, worldH - 1);

    ctx.fillStyle = 'rgba(150, 165, 195, 0.55)';
    ctx.font = '9px ui-monospace, Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    for (let x = 0; x < W; x += 12) {
      const px = ox + x * s;
      ctx.fillText(String(x), px, oy - 11);
      ctx.strokeStyle = 'rgba(155, 180, 225, 0.28)';
      ctx.beginPath();
      ctx.moveTo(Math.round(px) + 0.5, oy - 8);
      ctx.lineTo(Math.round(px) + 0.5, oy - 5);
      ctx.stroke();
    }
    ctx.textAlign = 'right';
    for (let y = 10; y < H; y += 10) {
      ctx.fillText(String(y), ox - 6, oy + y * s + 3);
    }
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(150, 165, 195, 0.5)';
    ctx.fillText('E →', ox + worldW, oy + worldH + 12);

    if (!f0) return;

    // --- trails -----------------------------------------------------------
    if (opts.showTrails !== false && i0 > 0) {
      const colors = COLORS[opts.variant];
      const paths: Path2D[][] = [[], []];
      for (let k = 0; k < 2; k++) for (let l = 0; l < ALPHA_LEVELS; l++) paths[k][l] = new Path2D();
      const maxBack = Math.min(TRAIL_LEN, i0);
      for (let j = 0; j < f0.n; j++) {
        const id = f0.ids[j];
        const kind = f0.tags[j] ? 1 : 0;
        let px = f0.xs[j];
        let py = f0.ys[j];
        for (let k = 1; k <= maxBack; k++) {
          const idx = this.frameIndex[i0 - k].get(id);
          if (idx === undefined) break;
          const fk = this.frames[i0 - k];
          const nx = fk.xs[idx];
          const ny = fk.ys[idx];
          if (Math.abs(nx - px) > W / 2 || Math.abs(ny - py) > H / 2) break;
          const level = Math.min(ALPHA_LEVELS - 1, Math.floor((k / TRAIL_LEN) * ALPHA_LEVELS));
          const p = paths[kind][level];
          p.moveTo(ox + (px + 0.5) * s, oy + (py + 0.5) * s);
          p.lineTo(ox + (nx + 0.5) * s, oy + (ny + 0.5) * s);
          px = nx;
          py = ny;
        }
      }
      const dimFactor = opts.highlightFamily ? 0.38 : 0.8;
      ctx.lineCap = 'round';
      for (let kind = 0; kind < 2; kind++) {
        const col = kind === 1 ? colors.family : colors.other;
        const base = kind === 1 ? 0.62 : 0.34 * dimFactor;
        for (let level = 0; level < ALPHA_LEVELS; level++) {
          const ageNorm = (level + 0.5) / ALPHA_LEVELS;
          const alpha = base * Math.pow(1 - ageNorm, 1.35);
          if (alpha < 0.012) continue;
          ctx.strokeStyle = rgba(col, alpha);
          ctx.lineWidth = kind === 1 ? 1.2 : 0.8;
          ctx.stroke(paths[kind][level]);
        }
      }
    }

    // --- machines ---------------------------------------------------------
    const colors = COLORS[opts.variant];
    const otherAlpha = opts.highlightFamily ? 0.32 : 0.62;
    const rOther = Math.max(1.15, s * 0.1);
    const rFam = Math.max(2.0, s * 0.185);

    interface Mark {
      id: number;
      px: number;
      py: number;
      fam: boolean;
    }
    const others: Mark[] = [];
    const fams: Mark[] = [];
    for (let j = 0; j < f0.n; j++) {
      const id = f0.ids[j];
      let x = f0.xs[j];
      let y = f0.ys[j];
      const k = map1.get(id);
      if (k !== undefined && frac > 0) {
        const x1 = f1.xs[k];
        const y1 = f1.ys[k];
        if (Math.abs(x1 - x) <= 1.2 && Math.abs(y1 - y) <= 1.2) {
          x = x + (x1 - x) * frac;
          y = y + (y1 - y) * frac;
        }
      }
      const px = ox + (x + 0.5) * s;
      const py = oy + (y + 0.5) * s;
      const fam = f0.tags[j] === 1;
      (fam ? fams : others).push({ id, px, py, fam });
    }

    // other machines: faint dust
    ctx.fillStyle = rgba(colors.other, otherAlpha);
    for (const m of others) {
      ctx.beginPath();
      ctx.arc(m.px, m.py, rOther, 0, Math.PI * 2);
      ctx.fill();
    }

    // family
    if (colors.shape === 'dot') {
      for (const m of fams) {
        ctx.fillStyle = rgba(colors.family, 0.13);
        ctx.beginPath();
        ctx.arc(m.px, m.py, rFam * 2.7, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = rgba(colors.family, 0.96);
        ctx.beginPath();
        ctx.arc(m.px, m.py, rFam, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255, 248, 232, 0.75)';
        ctx.beginPath();
        ctx.arc(m.px, m.py, rFam * 0.38, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      const half = Math.max(2.0, s * 0.17);
      for (const m of fams) {
        ctx.fillStyle = rgba(colors.family, 0.1);
        ctx.fillRect(m.px - half * 2, m.py - half * 2, half * 4, half * 4);
        ctx.strokeStyle = rgba(colors.family, 0.95);
        ctx.lineWidth = 1.4;
        ctx.strokeRect(m.px - half, m.py - half, half * 2, half * 2);
        ctx.fillStyle = rgba(colors.family, 0.9);
        ctx.beginPath();
        ctx.arc(m.px, m.py, Math.max(0.8, half * 0.32), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // featured copy reticle
    if (opts.featuredId != null) {
      const all = f0.ids;
      for (let j = 0; j < f0.n; j++) {
        if (all[j] !== opts.featuredId) continue;
        const k = map1.get(opts.featuredId);
        let x = f0.xs[j];
        let y = f0.ys[j];
        if (k !== undefined && frac > 0) {
          const x1 = f1.xs[k];
          const y1 = f1.ys[k];
          if (Math.abs(x1 - x) <= 1.2 && Math.abs(y1 - y) <= 1.2) {
            x += (x1 - x) * frac;
            y += (y1 - y) * frac;
          }
        }
        const px = ox + (x + 0.5) * s;
        const py = oy + (y + 0.5) * s;
        const ringR = Math.max(6.5, s * 0.62);
        ctx.strokeStyle = rgba(colors.family, 0.75);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(px, py, ringR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(240, 236, 220, 0.55)';
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.arc(px, py, ringR + 3, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(244, 238, 222, 0.85)';
        ctx.font = '9px ui-monospace, Menlo, Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(`#${opts.featuredId}`, px, py - ringR - 5);
        break;
      }
    }

    // inspected machine
    if (opts.inspectedId != null) {
      for (let j = 0; j < f0.n; j++) {
        if (f0.ids[j] !== opts.inspectedId) continue;
        const px = ox + (f0.xs[j] + 0.5) * s;
        const py = oy + (f0.ys[j] + 0.5) * s;
        ctx.strokeStyle = 'rgba(255, 250, 235, 0.95)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(px, py, Math.max(8, s * 0.7), 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = 'rgba(255, 250, 235, 0.95)';
        ctx.font = '10px ui-monospace, Menlo, Consolas, monospace';
        ctx.textAlign = 'left';
        ctx.fillText(`#${opts.inspectedId}`, px + 12, py - 8);
        break;
      }
    }

    // fade the stage edges very slightly for focus
    const vig = ctx.createRadialGradient(cw / 2, ch / 2, Math.min(cw, ch) * 0.35, cw / 2, ch / 2, Math.max(cw, ch) * 0.72);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(0,0,0,0.22)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, cw, ch);
  }

  /** Find the machine at a click position in the current integer frame. */
  hitTest(clientX: number, clientY: number, tickFloat: number): number | null {
    if (this.frames.length === 0) return null;
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const i0 = Math.max(0, Math.min(this.frames.length - 1, Math.floor(tickFloat)));
    const f = this.frames[i0];
    let best: number | null = null;
    let bestD = Infinity;
    const reach = Math.max(8, this.s * 0.55);
    for (let j = 0; j < f.n; j++) {
      const px = this.ox + (f.xs[j] + 0.5) * this.s;
      const py = this.oy + (f.ys[j] + 0.5) * this.s;
      const d = (px - x) * (px - x) + (py - y) * (py - y);
      if (d <= reach * reach && d < bestD) {
        bestD = d;
        best = f.ids[j];
      }
    }
    return best;
  }
}
