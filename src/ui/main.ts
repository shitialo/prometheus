import '../styles.css';
import exhibit from '../data/exhibit.json';
import searchData from '../../evidence/search.json';
import validationData from '../../evidence/validation.json';
import type { LightSchedule } from '../sim/config';
import type { BranchMetrics, TracePoint } from '../sim/fork';
import { disasm, explain, programFromHex } from '../sim/isa';
import type { MachineMeta, Frame } from '../sim/replay';
import type { Snapshot } from '../sim/types';
import type { BranchRender, FromWorker, LiveFrame, Recipe } from './protocol';
import { WorldRenderer } from './render';

// ---------------------------------------------------------------------------
// Types & constants
// ---------------------------------------------------------------------------

interface Featured {
  childId: number;
  parentId: number;
  bornTick: number;
  x: number;
  y: number;
  headingName: string;
  lightAtNextTick: number;
  slot: number;
  from: number;
  to: number;
  fromText: string;
  toText: string;
  fromGloss: string;
  toGloss: string;
}

interface ExhibitData {
  exhibitId: string;
  worldVersion: string;
  title: string;
  kicker: string;
  headline: string;
  deck: string;
  recipe: Recipe & { snapshotHash: string; snapshotMachines: number; recipeString: string; schedule: LightSchedule; parentId: number; fromText: string; toText: string };
  snapshot: Snapshot;
  featured: Featured;
  prediction: string;
  outcome: {
    window: number;
    kept: BranchMetrics;
    restored: BranchMetrics;
    contrastBandTicks: number;
    keptTraceHash: string;
    restoredTraceHash: string;
    unchangedCopy: BranchMetrics;
    keptUnmutated?: BranchMetrics;
    founderControl: { seed: number; extinctAt: number | null; endPop: number; maxPop: number; births: number };
  };
  verification: {
    snapshot: Record<string, unknown>;
    determinism: Record<string, unknown>;
    checkpoints?: { offsets: number[]; kept: Array<{ offset: number; hash: string }>; restored: Array<{ offset: number; hash: string }> };
    mutationSensitivity: Array<{
      perMille: number;
      ratePct: number;
      keptBandTicks: number;
      keptAliveEnd: number;
      restoredBandTicks: number;
      restoredAliveEnd: number;
      restoredExtinctAt: number | null;
    }>;
    freshSchedules: Array<{
      id: string;
      desc: string;
      kept: { bandTicks: number; aliveEnd: number; finalHash: string; extinctAt: number | null };
      restored: { bandTicks: number; aliveEnd: number; finalHash: string; extinctAt: number | null };
      ratio: number;
      pass: boolean;
      schedule: LightSchedule;
    }>;
    freshSchedulesSummary: { total: number; passed: number; failed: string[] };
    freshSeeds: {
      seeds: number[];
      worldsExtinct: number;
      worldsSurvived: number;
      candidates: number;
      forksPassed: number;
      examples: Array<Record<string, unknown>>;
      examplesTotal?: number;
    };
  };
  search: typeof searchData.search;
  rules: Record<string, number>;
}

const EX = exhibit as unknown as ExhibitData;
const SEARCH = searchData as unknown as typeof searchData & { search: typeof searchData.search & Record<string, any> };
const VALID = validationData as unknown as Record<string, any>;
const BASE_TPS = 20;
const LIVE_MAX_FRAMES = 120;
const LIVE_META_KEEP = 25000;

interface ExhibitState {
  recipe: Recipe;
  schedule: LightSchedule;
  kept: BranchRender;
  restored: BranchRender;
  snapshotHash: string;
  custom: boolean;
}

interface LiveCfg {
  seed: number;
  mut: number; // per mille
  radius: number;
  front: number;
}

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------

function q<T extends HTMLElement = HTMLElement>(sel: string): T {
  const el = document.querySelector(sel);
  if (!el) throw new Error(`missing element ${sel}`);
  return el as T;
}

function fmt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

const ICON_PLAY = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5l11 7-11 7z" fill="currentColor" stroke="none"/></svg>';
const ICON_PAUSE = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14" stroke-width="2.4"/></svg>';

let toastTimer: number | undefined;
function showToast(msg: string) {
  const t = q('#toast');
  t.textContent = msg;
  t.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove('show'), 2600);
}

async function copyText(text: string, okMsg: string) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(okMsg);
  } catch {
    showToast(text);
  }
}

// ---------------------------------------------------------------------------
// Worker plumbing
// ---------------------------------------------------------------------------

const worker = new Worker(new URL('../worker/sim.worker.ts', import.meta.url), { type: 'module' });
let nextReqId = 1;
const pending = new Map<number, (msg: any) => void>();

worker.addEventListener('message', (ev: MessageEvent<FromWorker>) => {
  const msg = ev.data;
  if (msg.type === 'liveFrame') {
    onLiveFrame(msg.frame);
    return;
  }
  if (msg.type === 'error') {
    const cb = pending.get(msg.id);
    if (cb) {
      pending.delete(msg.id);
      cb(msg);
    } else {
      showToast(msg.message);
    }
    return;
  }
  const cb = pending.get(msg.id);
  if (cb) {
    pending.delete(msg.id);
    cb(msg);
  }
});

function requestWorker<T = any>(payload: Record<string, unknown>): Promise<T> {
  const id = nextReqId++;
  return new Promise((resolve) => {
    pending.set(id, resolve as (msg: any) => void);
    worker.postMessage({ ...payload, id });
  });
}

function sendLive(cmd: string, extra: Record<string, unknown> = {}) {
  worker.postMessage({ cmd, id: nextReqId++, ...extra });
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let ex: ExhibitState | null = null;
let split = false;
const REDUCED_MOTION = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
let playing = false;
let tickFloat = 0;
let speed = 1;
let holdUntil = 0;
let dirty = true;
let inspected: { branch: 'a' | 'b' | 'live'; id: number } | null = null;
let highlight = true;
let mode: 'exhibit' | 'live' = 'exhibit';
let cumA: number[] = [];
let cumB: number[] = [];

let liveRenderer: WorldRenderer | null = null;
let liveFrames: Frame[] = [];
let liveMeta: Record<string, MachineMeta> = {};
let liveCurrent: LiveFrame | null = null;
let liveTickFloat = 0;
let livePlaying = false;
let liveDirty = false;
let liveSpeedMult = 1;
let liveMaxSeenId = 0;
let liveFeed: Array<{ tick: number; text: string }> = [];
const liveCfg: LiveCfg = { seed: 1, mut: 120, radius: 15, front: 1 };

const perf = { workerMs: 0, drawAvg: 0, drawMax: 0, draws: 0, drawTotal: 0 };

const rendererA = new WorldRenderer(q<HTMLCanvasElement>('#canvas-a'));
const rendererB = new WorldRenderer(q<HTMLCanvasElement>('#canvas-b'));
const chartCanvas = q<HTMLCanvasElement>('#chart');
const chartCtx = chartCanvas.getContext('2d') as CanvasRenderingContext2D;

function prefix(trace: TracePoint[], key: 'lineageBand' | 'lineageCore'): number[] {
  const out: number[] = [];
  let acc = 0;
  for (const p of trace) {
    acc += p[key];
    out.push(acc);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Exhibit loading
// ---------------------------------------------------------------------------

function bundledRecipe(): Recipe {
  return {
    worldVersion: EX.recipe.worldVersion,
    seed: EX.recipe.seed,
    forkTick: EX.recipe.forkTick,
    childId: EX.recipe.childId,
    slot: EX.recipe.slot,
    from: EX.recipe.from,
    to: EX.recipe.to,
    window: EX.recipe.window,
  };
}

function recipesEqual(a: Recipe, b: Recipe): boolean {
  return (
    a.worldVersion === b.worldVersion &&
    a.seed === b.seed &&
    a.forkTick === b.forkTick &&
    a.childId === b.childId &&
    a.slot === b.slot &&
    a.from === b.from &&
    a.to === b.to &&
    a.window === b.window
  );
}

async function loadExhibit(recipe: Recipe, custom: boolean) {
  const loading = q('#stage-loading');
  loading.hidden = false;
  loading.innerHTML = '<span class="spinner" aria-hidden="true"></span> Recording 600 ticks in the worker…';
  const payload: Record<string, unknown> = { cmd: 'simulate', recipe };
  if (!custom) payload.snapshot = EX.snapshot;
  let res: any;
  try {
    res = await requestWorker(payload);
  } catch (err) {
    loading.innerHTML = `<span class="error-text">Could not replay that recipe: ${escapeHtml(String(err))}</span>`;
    return;
  }
  if (res.type === 'error') {
    loading.innerHTML = `<span class="error-text">Could not replay that recipe: ${escapeHtml(res.message)}</span>`;
    if (custom) {
      showToast('Unknown recipe — loading the featured exhibit instead.');
      window.setTimeout(() => void loadExhibit(bundledRecipe(), false), 900);
    }
    return;
  }
  perf.workerMs = res.elapsedMs;
  ex = {
    recipe,
    schedule: res.schedule,
    kept: res.kept,
    restored: res.restored,
    snapshotHash: res.snapshotHash,
    custom,
  };
  rendererA.setData(res.kept.frames, res.kept.meta, res.schedule);
  rendererB.setData(res.restored.frames, res.restored.meta, res.schedule);
  cumA = prefix(res.kept.trace, 'lineageBand');
  cumB = prefix(res.restored.trace, 'lineageBand');

  tickFloat = 0;
  holdUntil = 0;
  playing = !REDUCED_MOTION;
  split = false;
  inspected = null;
  q('#inspector').hidden = true;
  q('#panes').classList.remove('split');
  q('#pane-b').hidden = true;
  const undoBtn = q('#undo-btn');
  undoBtn.classList.remove('active');
  undoBtn.setAttribute('aria-pressed', 'false');
  q('#undo-label').textContent = 'Undo the change';
  q('#undo-hint').textContent =
    'Restore the one instruction changed at birth and run both histories from the fork, side by side.';
  const scrub = q<HTMLInputElement>('#scrub');
  scrub.max = String(recipe.window);
  const clockTotal = q('.clock-total');
  if (clockTotal) clockTotal.textContent = `/ ${recipe.window}`;
  scrub.value = '0';

  updateExhibitChrome();
  renderSlot1();
  renderOutcome();
  updatePlayButton();
  loading.hidden = true;
  rendererA.resize();
  rendererB.resize();
  drawChart();
  dirty = true;
  setHashSilently('#replay=' + recipeString(recipe));
}

function updateExhibitChrome() {
  if (!ex) return;
  const r = ex.recipe;
  const f = EX.featured;
  if (!ex.custom) {
    q('#match-block').hidden = false;
    q('#hero-kicker').textContent = EX.kicker;
    q('#hero-deck').innerHTML = EX.deck;
    q('#hero-note').innerHTML =
      '<span class="pill">recorded replay</span><span>This is a real 600-tick replay from seed 1, not a live run. Press <strong>Undo the change</strong> to restore the instruction and run both histories side by side.</span>';
    q('#stage-meta').textContent = `Fork at tick ${r.forkTick} · child #${pad4(r.childId)} · parent #${pad4(EX.recipe.parentId)} · window ${r.window} ticks`;
    q('#code-meta').textContent = `Machine #${pad4(r.childId)} · born tick ${f.bornTick} · parent #${pad4(f.parentId)} · heading ${f.headingName} · light ${f.lightAtNextTick}/15 on its tile at the next tick.`;
    q('#prediction-text').textContent = EX.prediction;
    q('#outcome-note').textContent = 'from the same fork, identical inputs';
    q('#label-a-sub').textContent = `${EX.featured.fromText} → ${EX.featured.toText}`;
    q('#label-b-sub').textContent = `${EX.featured.fromText} restored`;
  } else {
    q('#match-block').hidden = true;
    q('#hero-kicker').textContent = `SHARED RECIPE · ${r.worldVersion.toUpperCase()} · SEED ${r.seed} · TICK ${r.forkTick}`;
    q('#hero-note').innerHTML =
      '<span class="pill cyan">shared recipe</span><span>Re-simulated from a shared recipe in the worker: same world core, same deterministic rules. The recorded evidence below refers to the featured exhibit.</span>';
    q('#stage-meta').textContent = `Shared recipe · seed ${r.seed} · fork at tick ${r.forkTick} · child #${pad4(r.childId)} · window ${r.window} ticks`;
    q('#code-meta').textContent = `Machine #${pad4(r.childId)} · born tick ${r.forkTick} · slot ${r.slot} changed at birth.`;
    q('#prediction-text').textContent =
      'If the one changed instruction matters, the two histories should diverge after the fork. The table below is measured live from the re-simulated branches.';
    q('#outcome-note').textContent = 're-simulated from the shared recipe';
    q('#label-a-sub').textContent = `${disasm(r.from)} → ${disasm(r.to)}`;
    q('#label-b-sub').textContent = `${disasm(r.from)} restored`;
  }
  const su = EX.outcome.keptUnmutated;
  const suEl = q('#sufficiency-line');
  if (!ex.custom && su) {
    suEl.hidden = false;
    suEl.innerHTML = `Sufficiency control: with <strong>all further mutation disabled</strong>, the kept branch still ends with ${fmt(su.lineageAliveEnd)} alive and ${fmt(su.lineageBandTicks)} light-ticks. The single birth edit is enough — later mutations are not required.`;
  } else {
    suEl.hidden = true;
  }
  q('#fresh-line').innerHTML = `${ex.custom ? 'Featured exhibit evidence — ' : ''}Fresh light schedules: <strong>${EX.verification.freshSchedulesSummary.passed} of ${EX.verification.freshSchedulesSummary.total}</strong> passed · failures: ${EX.verification.freshSchedulesSummary.failed.join(', ')} (front speed 2) · <button class="link-btn" id="fresh-open" type="button">see evidence</button>`;
  q('#fresh-open').addEventListener('click', openDrawer);
  const s = q<HTMLInputElement>('#scrub');
  s.max = String(r.window);
}

function glossFor(instr: number, custom: boolean): string {
  if (!custom) {
    if (instr === EX.featured.to) return EX.featured.toGloss;
    if (instr === EX.featured.from) return EX.featured.fromGloss;
  }
  return explain(instr);
}

function renderSlot1() {
  if (!ex) return;
  const row = q('#slot1-row');
  const note = q('#code-note');
  const r = ex.recipe;
  const fromTxt = ex.custom ? disasm(r.from) : EX.featured.fromText;
  const toTxt = ex.custom ? disasm(r.to) : EX.featured.toText;
  if (!split) {
    row.innerHTML = `<span class="idx">01</span><span class="mn"><span class="diff-old">${fromTxt}</span><span class="arrow" aria-hidden="true">→</span><span class="diff-new">${toTxt}</span></span><span class="gl"><strong>${toTxt}</strong> ${glossFor(r.to, ex.custom)}</span>`;
    note.innerHTML = ex.custom
      ? `One instruction changed at birth: <code>${fromTxt}</code> → <code>${toTxt}</code>. The “change undone” branch restores <code>${fromTxt}</code> and leaves everything else identical.`
      : 'The copy never turns again. It walks straight east at one tile per tick — the same speed as the light band — so every step stays in the light.';
  } else {
    row.innerHTML = `<span class="idx">01</span><span class="mn"><span class="diff-restored">${fromTxt}</span><span class="diff-tag">restored</span></span><span class="gl"><strong>${fromTxt}</strong> ${glossFor(r.from, ex.custom)}</span>`;
    note.innerHTML = ex.custom
      ? `The “change undone” branch runs with <code>${fromTxt}</code> restored. Same world, same light schedule, same random state.`
      : 'With TURN 3 restored, the copy circles on its tile. The band slides past in about fifteen ticks; the family loses the light and is gone 30 ticks after the fork.';
  }
}

function renderOutcome() {
  if (!ex) return;
  const k = ex.kept.metrics;
  const r = ex.restored.metrics;
  const rows: Array<[string, string, string, string?]> = [
    ['Family time in light (machine-ticks)', fmt(k.lineageBandTicks), fmt(r.lineageBandTicks), 'band'],
    ['Family alive at end of window', fmt(k.lineageAliveEnd), fmt(r.lineageAliveEnd)],
    ['Family extinct at', k.lineageExtinctAt === null ? '—' : `+${k.lineageExtinctAt} ticks`, r.lineageExtinctAt === null ? '—' : `+${r.lineageExtinctAt} ticks`],
    ['Whole world population at end', fmt(k.totalPopEnd), fmt(r.totalPopEnd)],
    ['Births in the family', fmt(k.lineageBirths), fmt(r.lineageBirths)],
  ];
  q('#outcome-body').innerHTML = rows
    .map(
      ([label, a, b, cls]) =>
        `<tr><td>${label}</td><td class="${cls === 'band' ? 'val-kept' : ''}">${a}</td><td class="${cls === 'band' ? 'val-undone' : ''}">${b}</td></tr>`,
    )
    .join('');
}

// ---------------------------------------------------------------------------
// Exhibit playback & controls
// ---------------------------------------------------------------------------

function updatePlayButton() {
  const btn = q('#play-btn');
  btn.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
  btn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
}

function togglePlay() {
  if (!ex) return;
  playing = !playing;
  holdUntil = 0;
  if (playing && tickFloat >= ex.recipe.window) tickFloat = 0;
  updatePlayButton();
  dirty = true;
}

function setSplit(on: boolean, reset = true) {
  if (!ex) return;
  split = on;
  q('#panes').classList.toggle('split', split);
  q('#pane-b').hidden = !split;
  const undoBtn = q('#undo-btn');
  undoBtn.classList.toggle('active', split);
  undoBtn.setAttribute('aria-pressed', String(split));
  q('#undo-label').textContent = split ? 'Restore the change' : 'Undo the change';
  q('#undo-hint').textContent = split
    ? 'Both histories now run from the same fork: same world, same light, same randomness. Only one instruction differs.'
    : 'Restore the one instruction changed at birth and run both histories from the fork, side by side.';
  renderSlot1();
  if (split && reset) {
    tickFloat = 0;
    holdUntil = 0;
    playing = !REDUCED_MOTION;
    updatePlayButton();
  }
  rendererA.resize();
  rendererB.resize();
  requestAnimationFrame(() => {
    rendererA.resize();
    rendererB.resize();
  });
  dirty = true;
}

function stepBy(delta: number) {
  if (!ex) return;
  playing = false;
  holdUntil = 0;
  tickFloat = Math.max(0, Math.min(ex.recipe.window, Math.round(tickFloat) + delta));
  updatePlayButton();
  dirty = true;
  drawExhibit();
  dirty = false;
}

function drawChart() {
  if (!ex) return;
  const canvas = chartCanvas;
  const ctx = chartCtx;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cw = Math.max(220, canvas.clientWidth || 460);
  const ch = Math.max(60, canvas.clientHeight || 92);
  if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);
  const ml = 28;
  const mr = 10;
  const mt = 8;
  const mb = 16;
  const w = cw - ml - mr;
  const h = ch - mt - mb;
  const win = ex.recipe.window;
  const kept = ex.kept.trace;
  const rest = ex.restored.trace;
  let maxV = 1;
  for (const p of kept) if (p.lineageAlive > maxV) maxV = p.lineageAlive;
  for (const p of rest) if (p.lineageAlive > maxV) maxV = p.lineageAlive;
  maxV = Math.max(10, Math.ceil(maxV / 100) * 100);
  const xOf = (t: number) => ml + (Math.max(0, Math.min(win, t)) / win) * w;
  const yOf = (v: number) => mt + h - (v / maxV) * h;

  ctx.font = '9px ui-monospace, Menlo, Consolas, monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const frac of [0, 0.5, 1]) {
    const y = yOf(maxV * frac);
    ctx.strokeStyle = 'rgba(140, 165, 210, 0.11)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(ml, Math.round(y) + 0.5);
    ctx.lineTo(ml + w, Math.round(y) + 0.5);
    ctx.stroke();
    ctx.fillStyle = 'rgba(140, 155, 185, 0.62)';
    ctx.fillText(fmt(maxV * frac), ml - 5, y);
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = 'rgba(140, 155, 185, 0.62)';
  for (const t of [0, Math.round(win / 4), Math.round(win / 2), Math.round((3 * win) / 4), win]) {
    ctx.fillText(String(t), xOf(t), mt + h + 4);
  }

  const drawSeries = (trace: TracePoint[], color: string, fill: string | null, dashed: boolean) => {
    if (trace.length === 0) return;
    if (fill) {
      ctx.beginPath();
      for (let i = 0; i < trace.length; i++) {
        const x = xOf(trace[i].t);
        const y = yOf(trace[i].lineageAlive);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.lineTo(xOf(trace[trace.length - 1].t), yOf(0));
      ctx.lineTo(xOf(trace[0].t), yOf(0));
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
    }
    ctx.beginPath();
    for (let i = 0; i < trace.length; i++) {
      const x = xOf(trace[i].t);
      const y = yOf(trace[i].lineageAlive);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    ctx.setLineDash(dashed ? [3, 3] : []);
    ctx.stroke();
    ctx.setLineDash([]);
  };
  drawSeries(rest, 'rgba(121, 208, 226, 0.95)', null, true);
  drawSeries(kept, 'rgba(255, 198, 112, 0.98)', 'rgba(255, 196, 110, 0.10)', false);

  // cursor at the current playback position
  const t = Math.max(0, Math.min(win, tickFloat));
  const ti = Math.max(0, Math.min(kept.length - 1, Math.floor(t)));
  const cx = xOf(t);
  ctx.strokeStyle = 'rgba(240, 235, 220, 0.45)';
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 3]);
  ctx.beginPath();
  ctx.moveTo(Math.round(cx) + 0.5, mt);
  ctx.lineTo(Math.round(cx) + 0.5, mt + h);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = 'rgba(255, 208, 138, 0.98)';
  ctx.beginPath();
  ctx.arc(cx, yOf(kept[ti].lineageAlive), 2.6, 0, Math.PI * 2);
  ctx.fill();
  const rt = Math.max(0, Math.min(rest.length - 1, Math.floor(t)));
  ctx.fillStyle = 'rgba(121, 208, 226, 0.98)';
  ctx.beginPath();
  ctx.arc(cx, yOf(rest[rt].lineageAlive), 2.4, 0, Math.PI * 2);
  ctx.fill();

  // end labels
  const kEnd = kept.length ? kept[kept.length - 1].lineageAlive : 0;
  const rEnd = rest.length ? rest[rest.length - 1].lineageAlive : 0;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.font = '10px ui-monospace, Menlo, Consolas, monospace';
  ctx.fillStyle = 'rgba(255, 210, 140, 0.95)';
  ctx.fillText(`${fmt(kEnd)} alive`, ml + w - 2, Math.max(mt + 5, yOf(kEnd) - 10));
  ctx.fillStyle = 'rgba(121, 208, 226, 0.95)';
  ctx.fillText(`${fmt(rEnd)} alive`, ml + w - 2, Math.max(mt + 5, yOf(rEnd) - 10));
  canvas.setAttribute('aria-label', `Line chart of family population over the ${win}-tick window: kept branch ends at ${fmt(kEnd)} alive, undone branch ends at ${fmt(rEnd)} alive.`);
}

function drawExhibit() {
  if (!ex) return;
  const t0 = performance.now();
  const base = { highlightFamily: highlight, featuredId: ex.recipe.childId, showTrails: true };
  rendererA.render(tickFloat, {
    variant: 'kept',
    inspectedId: inspected?.branch === 'a' ? inspected.id : null,
    ...base,
  });
  if (split) {
    rendererB.render(tickFloat, {
      variant: 'restored',
      inspectedId: inspected?.branch === 'b' ? inspected.id : null,
      ...base,
    });
  }
  const dt = performance.now() - t0;
  perf.draws++;
  perf.drawTotal += dt;
  perf.drawAvg = perf.drawTotal / perf.draws;
  if (dt > perf.drawMax) perf.drawMax = dt;
  updateHud();
  drawChart();
}

function updateHud() {
  if (!ex) return;
  const window = ex.recipe.window;
  const ti = Math.max(0, Math.min(window, Math.floor(tickFloat)));
  q('#tick-now').textContent = String(ti).padStart(3, '0');
  const scrub = q<HTMLInputElement>('#scrub');
  if (document.activeElement !== scrub) scrub.value = String(Math.round(tickFloat));
  const kTr = ex.kept.trace;
  const kt = kTr[Math.min(ti, kTr.length - 1)];
  q('#stats-a').textContent = `family ${fmt(kt.lineageAlive)} · in light ${fmt(kt.lineageBand)} · ${fmt(cumA[Math.min(ti, cumA.length - 1)])} light-ticks`;
  if (split) {
    const rTr = ex.restored.trace;
    const rt = rTr[Math.min(ti, rTr.length - 1)];
    q('#stats-b').textContent = `family ${fmt(rt.lineageAlive)} · in light ${fmt(rt.lineageBand)} · ${fmt(cumB[Math.min(ti, cumB.length - 1)])} light-ticks`;
  }
}

// ---------------------------------------------------------------------------
// Inspector
// ---------------------------------------------------------------------------

function openInspector(id: number, branch: 'a' | 'b' | 'live') {
  inspected = { branch, id };
  let meta: Record<string, MachineMeta>;
  let variantLabel: string;
  if (branch === 'live') {
    meta = liveMeta;
    variantLabel = 'live world';
  } else if (branch === 'a') {
    meta = ex!.kept.meta;
    variantLabel = 'mutation kept';
  } else {
    meta = ex!.restored.meta;
    variantLabel = 'change undone';
  }
  const m = meta[String(id)];
  if (!m) return;

  const chain: string[] = [];
  let cur: MachineMeta | undefined = m;
  let guard = 0;
  while (cur && guard++ < 80) {
    chain.push(`#${pad4(cur.id)}`);
    if (cur.parent < 0) break;
    const par: MachineMeta | undefined = meta[String(cur.parent)];
    if (!par) {
      chain.push(`#${pad4(cur.parent)} (before fork)`);
      break;
    }
    if (par.id === cur.id) break;
    cur = par;
  }

  const prog = programFromHex(m.prog);
  const lines: string[] = [];
  for (let i = 0; i < prog.length; i++) {
    const instr = prog[i];
    if ((instr >> 8) === 0) continue;
    lines.push(
      `<div class="code-row ${m.editSlot === i ? 'code-diff' : ''}"><span class="idx">${String(i).padStart(2, '0')}</span><span class="mn">${disasm(instr)}</span><span class="gl">${explain(instr)}</span></div>`,
    );
  }
  if (lines.length === 0) {
    lines.push('<div class="code-row dim"><span class="idx">—</span><span class="mn">NOP × 16</span><span class="gl">does nothing</span></div>');
  }
  const tagLine =
    m.tag === 1
      ? branch === 'b'
        ? 'Descendant of #0294 — this family has TURN 3 restored'
        : branch === 'live'
          ? 'Carries a mutation in its ancestry'
          : 'Descendant of #0294 — the family with the changed instruction'
      : 'Founder stock or another lineage';
  let editLine = '';
  if (m.editSlot >= 0) {
    if (branch === 'b') {
      const restoredInstr = parseInt(m.prog.slice(m.editSlot * 4, m.editSlot * 4 + 4), 16);
      editLine = `<p class="insp-edit">Birth edit undone in this branch — slot ${m.editSlot}: <code>${disasm(m.editFrom)}</code> → <code>${disasm(m.editTo)}</code>, restored to <code>${disasm(restoredInstr)}</code></p>`;
    } else {
      editLine = `<p class="insp-edit">Born with one changed instruction — slot ${m.editSlot}: <code>${disasm(m.editFrom)}</code> → <code>${disasm(m.editTo)}</code></p>`;
    }
  }
  const insp = q('#inspector');
  insp.hidden = false;
  insp.innerHTML = `
    <div class="insp-head">
      <div>
        <div class="card-kicker">INSPECTING · ${variantLabel.toUpperCase()}</div>
        <h2>Machine #${pad4(m.id)}</h2>
      </div>
      <button class="icon-btn" id="inspector-close" aria-label="Close inspector" type="button">
        <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19"/></svg>
      </button>
    </div>
    <div class="insp-grid">
      <div class="insp-info">
        <p class="insp-line"><strong>${tagLine}</strong></p>
        <p class="insp-line">Born tick ${fmt(m.bornTick)} · parent ${m.parent < 0 ? '— (starter)' : '#' + pad4(m.parent)} · ${variantLabel}</p>
        ${editLine}
        <p class="insp-ancestry"><span class="muted">Ancestry</span> ${chain.join(' ← ')}</p>
        ${branch !== 'live' && m.tag === 1 && m.id !== ex?.recipe.childId ? `<div class="insp-actions"><button class="btn-secondary small" id="inspector-back-root" type="button">Back to the first copy (#${pad4(ex!.recipe.childId)}) at the fork</button></div>` : ''}
      </div>
      <div class="code-listing insp-code">${lines.join('')}</div>
    </div>`;
  q('#inspector-close').addEventListener('click', clearInspector);
  const backRoot = document.getElementById('inspector-back-root');
  if (backRoot && ex) {
    backRoot.addEventListener('click', () => {
      tickFloat = 0;
      holdUntil = 0;
      playing = false;
      updatePlayButton();
      openInspector(ex!.recipe.childId, branch === 'b' ? 'b' : 'a');
      dirty = true;
      drawExhibit();
      dirty = false;
    });
  }
  if (branch === 'live') {
    sendLive('livePause');
    livePlaying = false;
    updateLivePlayButton();
    liveDirty = true;
  } else {
    playing = false;
    holdUntil = 0;
    updatePlayButton();
    dirty = true;
  }
}

function clearInspector() {
  inspected = null;
  q('#inspector').hidden = true;
  dirty = true;
  liveDirty = true;
}

function onExhibitCanvasClick(branch: 'a' | 'b', ev: MouseEvent) {
  if (!ex) return;
  const renderer = branch === 'a' ? rendererA : rendererB;
  const id = renderer.hitTest(ev.clientX, ev.clientY, tickFloat);
  if (id !== null) openInspector(id, branch);
  else clearInspector();
}

// ---------------------------------------------------------------------------
// Live mode
// ---------------------------------------------------------------------------

function updateLivePlayButton() {
  const btn = q('#live-play-btn');
  btn.innerHTML = livePlaying ? ICON_PAUSE : ICON_PLAY;
  btn.setAttribute('aria-label', livePlaying ? 'Pause live world' : 'Play live world');
}

function updateLiveChrome() {
  const width = liveCfg.radius * 2 + 1;
  q('#live-meta').textContent = `seed ${liveCfg.seed} · mutation ${liveCfg.mut / 10}% · band radius ${liveCfg.radius} (width ${width}) · front speed ${liveCfg.front} tile${liveCfg.front > 1 ? 's' : ''}/tick`;
  q('#live-mut-out').textContent = `${liveCfg.mut / 10}%`;
  q('#live-radius-out').textContent = String(liveCfg.radius);
  document.querySelectorAll<HTMLButtonElement>('.live-speed-front').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.front) === liveCfg.front);
  });
  document.querySelectorAll<HTMLButtonElement>('.live-speed').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.mult) === liveSpeedMult);
  });
}

function renderLiveFeed() {
  const el = q('#live-feed');
  if (liveFeed.length === 0) {
    el.innerHTML = '<span class="muted">Waiting for the first mutation…</span>';
    return;
  }
  el.innerHTML = liveFeed
    .slice()
    .reverse()
    .map((f, i) => `<div class="feed-line${i === 0 ? ' newest' : ''}"><span class="feed-tick">t${f.tick}</span>${f.text}</div>`)
    .join('');
}

function startLive() {
  if (!liveRenderer) {
    liveRenderer = new WorldRenderer(q<HTMLCanvasElement>('#canvas-live'));
    const liveCanvasEl = q<HTMLCanvasElement>('#canvas-live');
    liveCanvasEl.addEventListener('click', (ev) => {
      if (!liveRenderer || liveFrames.length === 0) return;
      const id = liveRenderer.hitTest(ev.clientX, ev.clientY, liveTickFloat);
      if (id !== null) openInspector(id, 'live');
      else clearInspector();
    });
    liveCanvasEl.addEventListener('mousemove', (ev) => {
      if (!liveRenderer || liveFrames.length === 0) return;
      liveCanvasEl.style.cursor = liveRenderer.hitTest(ev.clientX, ev.clientY, liveTickFloat) !== null ? 'pointer' : '';
    });
    liveCanvasEl.addEventListener('mouseleave', () => {
      liveCanvasEl.style.cursor = '';
    });
  }
  const seedEl = q<HTMLInputElement>('#live-seed');
  liveCfg.seed = Math.min(0x7fffffff, Math.max(1, Math.floor(Number(seedEl.value) || 1)));
  seedEl.value = String(liveCfg.seed);
  liveCfg.mut = Math.round(Number(q<HTMLInputElement>('#live-mut').value) * 10);
  liveCfg.radius = Math.round(Number(q<HTMLInputElement>('#live-radius').value));

  liveFrames = [];
  liveMeta = {};
  liveMaxSeenId = 0;
  liveFeed = [];
  renderLiveFeed();
  liveCurrent = null;
  liveTickFloat = 0;
  livePlaying = true;
  liveDirty = true;
  if (inspected?.branch === 'live') {
    inspected = null;
    q('#inspector').hidden = true;
  }
  q('#live-extinct').hidden = true;
  q('#live-stats').textContent = '—';
  q('#live-hud').textContent = '—';
  q('#live-tick').textContent = '0';

  const sched: LightSchedule = {
    id: 'live',
    speed: liveCfg.front,
    phase: (liveCfg.seed * 17) % 72,
    radius: liveCfg.radius,
    bands: 1,
  };
  liveRenderer.setData([], {}, sched);
  updateLiveChrome();
  sendLive('liveStart', {
    seed: liveCfg.seed,
    mutationPerMille: liveCfg.mut,
    radius: liveCfg.radius,
    speed: liveCfg.front,
    initialPop: 240,
    speedMult: liveSpeedMult,
  });
  setHashSilently('#live=' + liveHashString());
  updateLivePlayButton();
  dirty = true;
}

function onLiveFrame(lf: LiveFrame) {
  if (mode !== 'live' || !liveRenderer) return;
  liveCurrent = lf;
  let feedChanged = false;
  for (const m of lf.metaAdded) {
    liveMeta[String(m.id)] = m;
    if (m.id > liveMaxSeenId) liveMaxSeenId = m.id;
    if (m.editSlot >= 0) {
      liveFeed.push({ tick: m.bornTick, text: `#${pad4(m.id)} · slot ${m.editSlot}: ${disasm(m.editFrom)} → ${disasm(m.editTo)}` });
      feedChanged = true;
    }
  }
  if (feedChanged) {
    if (liveFeed.length > 6) liveFeed = liveFeed.slice(-6);
    renderLiveFeed();
  }
  // Bound live memory: keep the last 120 ticks (enough for 30-tick trails) and
  // prune ancestry metadata for ids far behind the newest birth.
  if (lf.metaAdded.length > 0 && liveMaxSeenId > LIVE_META_KEEP + 5000 && lf.tick % 200 === 0) {
    const floorId = liveMaxSeenId - LIVE_META_KEEP;
    for (const k of Object.keys(liveMeta)) if (Number(k) < floorId) delete liveMeta[k];
  }
  liveRenderer.setSchedule(lf.schedule);
  liveRenderer.setMeta(liveMeta);
  const frame: Frame = {
    t: lf.tick,
    n: lf.n,
    ids: lf.ids,
    xs: lf.xs,
    ys: lf.ys,
    hs: lf.hs,
    charges: lf.charges,
    tags: lf.muts,
  };
  liveFrames.push(frame);
  liveRenderer.appendFrame(frame);
  if (liveFrames.length > LIVE_MAX_FRAMES) {
    liveFrames.shift();
    liveRenderer.dropFirstFrame();
    liveTickFloat = Math.max(0, liveTickFloat - 1);
  }
  q('#live-tick').textContent = fmt(lf.tick);
  q('#live-stats').textContent = `pop ${fmt(lf.n)} · in light ${fmt(lf.inBand)}`;
  q('#live-hud').textContent = `births ${fmt(lf.births)} · deaths ${fmt(lf.deaths)} · mutations ${fmt(lf.mutations)} · max pop ${fmt(lf.maxPop)}`;
  if (lf.extinct) {
    livePlaying = false;
    updateLivePlayButton();
    const overlay = q('#live-extinct');
    overlay.hidden = false;
    q('#live-extinct-text').textContent = `Extinction at tick ${fmt(lf.tick)} — ${fmt(lf.births)} births, ${fmt(lf.mutations)} mutations, no lineage kept pace. The light keeps moving.`;
  }
  liveDirty = true;
}

function drawLive() {
  if (!liveRenderer || liveFrames.length === 0) return;
  liveRenderer.render(liveTickFloat, {
    variant: 'live',
    highlightFamily: false,
    inspectedId: inspected?.branch === 'live' ? inspected.id : null,
    featuredId: null,
    showTrails: true,
  });
}

function showModeView(m: 'exhibit' | 'live') {
  mode = m;
  q('#exhibit-view').hidden = m !== 'exhibit';
  q('#live-view').hidden = m !== 'live';
  document.querySelectorAll<HTMLButtonElement>('.nav-btn').forEach((b) => {
    const active = b.dataset.nav === m;
    b.classList.toggle('active', active);
    if (active) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  document.title = m === 'live' ? 'Live world — PROMETHEUS' : 'PROMETHEUS — The Riders · Exhibit 001';
  lastTs = performance.now();
}

function setMode(m: 'exhibit' | 'live') {
  if (m === 'live') {
    showModeView('live');
    window.scrollTo({ top: 0, behavior: 'auto' });
    startLive();
  } else {
    sendLive('liveStop');
    livePlaying = false;
    liveCurrent = null;
    showModeView('exhibit');
    dirty = true;
    if (ex) setHashSilently('#replay=' + recipeString(ex.recipe));
    else void loadExhibit(bundledRecipe(), false);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }
}

// ---------------------------------------------------------------------------
// Evidence drawer
// ---------------------------------------------------------------------------

let drawerReturnFocus: HTMLElement | null = null;

function openDrawer() {
  const drawer = q<HTMLElement>('#evidence-drawer');
  if (drawer.hidden && document.activeElement instanceof HTMLElement) drawerReturnFocus = document.activeElement;
  q('#drawer-backdrop').hidden = false;
  drawer.hidden = false;
  document.body.classList.add('drawer-open');
  q<HTMLButtonElement>('#close-evidence').focus({ preventScroll: true });
}

function closeDrawer() {
  const wasOpen = !q<HTMLElement>('#evidence-drawer').hidden;
  q('#drawer-backdrop').hidden = true;
  q<HTMLElement>('#evidence-drawer').hidden = true;
  document.body.classList.remove('drawer-open');
  if (wasOpen) {
    const fallback = document.querySelector<HTMLButtonElement>('.nav-btn[data-nav="exhibit"]');
    const target = drawerReturnFocus && drawerReturnFocus.isConnected ? drawerReturnFocus : fallback;
    target?.focus({ preventScroll: true });
    drawerReturnFocus = null;
  }
}

function downloadJson(name: string, obj: unknown) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function recipeUrl(): string {
  if (!ex) return location.href;
  return `${location.origin}${location.pathname}#replay=${recipeString(ex.recipe)}`;
}

function liveHashString(): string {
  return `seed=${liveCfg.seed};mut=${liveCfg.mut};radius=${liveCfg.radius};speed=${liveCfg.front}`;
}

function liveRecipeUrl(): string {
  return `${location.origin}${location.pathname}#live=${liveHashString()}`;
}

function recipeString(r: Recipe): string {
  return `${r.worldVersion};seed=${r.seed};tick=${r.forkTick};child=${r.childId};slot=${r.slot};from=${r.from};to=${r.to};window=${r.window}`;
}

function setHashSilently(hash: string) {
  try {
    history.replaceState(null, '', `${location.pathname}${location.search}${hash}`);
  } catch {
    /* ignore */
  }
}

function renderDrawer() {
  const s = SEARCH.search as any;
  const v = EX.verification;
  const r = EX.recipe;
  const counts = s.counts;
  const misses = s.misses;
  const cands = (EX.search as any).passingCandidates as any[];
  const schedRows = v.freshSchedules
    .map(
      (f) => `<tr>
        <td class="mono">${f.id}</td><td>${escapeHtml(f.desc)}</td>
        <td class="num">${fmt(f.kept.bandTicks)}</td><td class="num">${fmt(f.kept.aliveEnd)}</td>
        <td class="num">${fmt(f.restored.bandTicks)}</td><td class="num">${fmt(f.restored.aliveEnd)}</td>
        <td><span class="verdict ${f.pass ? 'ok' : 'fail'}">${f.pass ? 'PASS' : 'FAIL'}</span></td>
      </tr>`,
    )
    .join('');
  const candRows = cands
    .map(
      (c) => `<tr>
        <td class="mono">${c.seed}</td><td class="mono">${c.tick}</td><td class="mono">${c.slot}</td>
        <td><code>${escapeHtml(c.fromText)} → ${escapeHtml(c.toText)}</code></td>
        <td class="num">${fmt(c.keptBandTicks)}</td><td class="num">${fmt(c.restoredBandTicks)}</td><td class="num">${fmt(c.keptAliveEnd)}</td>
      </tr>`,
    )
    .join('');

  q('#drawer-body').innerHTML = `
    <section class="ev-section">
      <h3>Replay recipe</h3>
      <p class="ev-lead">Every number in the exhibit is reproduced from this recipe alone: world version, seed, fork tick, child id, the one changed slot, and the window. The bundled snapshot is only a convenience — <code>npm run verify</code> rebuilds it from seed 1 and re-runs everything.</p>
      <div class="recipe-box"><code>${escapeHtml(r.recipeString)}</code></div>
      <div class="ev-actions">
        <button class="btn-secondary small" id="ev-copy-link" type="button">Copy shareable link</button>
        <button class="btn-secondary small" id="ev-copy-verify" type="button">Copy verify command</button>
        <button class="btn-secondary small" id="ev-run-verify" type="button">Verify replay in this browser</button>
      </div>
      <div id="verify-results" class="verify-results"></div>
      <p class="ev-small">Snapshot hash <code>${r.snapshotHash}</code> · ${r.snapshotMachines} machines at fork tick ${r.forkTick} · window ${r.window} ticks. Verify command: <code>npm ci &amp;&amp; npm run verify</code>.</p>
    </section>

    <section class="ev-section">
      <h3>The claim, in one paragraph</h3>
      <p>At the fork, the copy <strong>#${pad4(r.childId)}</strong> differs from its parent in exactly one instruction: slot ${r.slot} is <code>${escapeHtml(r.toText)}</code> instead of <code>${escapeHtml(r.fromText)}</code> (the original). Its family carries that change. In the kept branch the family spends <strong>${fmt(EX.outcome.kept.lineageBandTicks)}</strong> machine-ticks in light and has <strong>${fmt(EX.outcome.kept.lineageAliveEnd)}</strong> members alive at the end of the window; with the instruction restored the family spends <strong>${fmt(EX.outcome.restored.lineageBandTicks)}</strong> machine-ticks in light, goes extinct at <strong>+${EX.outcome.restored.lineageExtinctAt}</strong> ticks, and the whole world ends empty. Only one instruction was reverted; all other state, the RNG, and the light schedule are identical.</p>
    </section>

    <section class="ev-section">
      <h3>What the mutation is — and is not</h3>
      <p>It is <strong>not</strong> light-sensing, learning, or a reward-driven trick. The founder circles in place. Replacing <code>TURN 3</code> with <code>WAIT</code> removes the turn; the copy keeps the eastward heading it was born with and steps once per tick — exactly the speed of the light band. That is a speed match plus selection, and it breaks when the front moves two tiles per tick (fresh schedules F5 and F6 below fail).</p>
    </section>

    <section class="ev-section">
      <h3>Field search & selection rule</h3>
      <p class="ev-small">${escapeHtml(s.selectionRule.summary)}</p>
      <div class="stat-grid">
        <div><span class="stat-num">${counts.worlds}</span><span class="stat-label">search worlds (seeds 1–40)</span></div>
        <div><span class="stat-num">${counts.worldsExtinct}</span><span class="stat-label">worlds extinct before tick ${s.ticksPerSeed}</span></div>
        <div><span class="stat-num">${fmt(counts.totalBirths)}</span><span class="stat-label">births observed</span></div>
        <div><span class="stat-num">${fmt(counts.totalMutations)}</span><span class="stat-label">mutation events</span></div>
        <div><span class="stat-num">${counts.firstGenCandidates}</span><span class="stat-label">first-generation candidates</span></div>
        <div><span class="stat-num">${counts.forkPassed}/${counts.forkCandidatesTested}</span><span class="stat-label">fork-tested candidates passed</span></div>
      </div>
      <p class="ev-small">Misses: ${fmt(misses.mutationEventsWithNoBandTime)} of ${fmt(counts.totalMutations)} mutation events never spent a tick in light; ${fmt(misses.mutationEventsWithNoOffspring)} never produced a copy; ${fmt(misses.candidateEventsBelowRule)} fell below the persistence rule; ${misses.worldsExtinctBefore450} worlds went extinct before the 450-tick search window closed. The rule was applied mechanically; all passing candidates are listed, not just the winner.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="Passing search candidates">
        <table class="ev-table">
          <thead><tr><th scope="col">Seed</th><th scope="col">Tick</th><th scope="col">Slot</th><th scope="col">Change</th><th scope="col">Kept band-ticks</th><th scope="col">Undone band-ticks</th><th scope="col">Kept alive at 600</th></tr></thead>
          <tbody>${candRows}</tbody>
        </table>
      </div>
    </section>

    <section class="ev-section">
      <h3>Fresh light schedules</h3>
      <p class="ev-small">Same fork state and same child, with the light band re-aligned to the fork column and then varied. Pass = kept family alive at 600, kept band-ticks ≥ 3× undone, undone extinct within 150 ticks. Failures are kept in the record.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="Fresh light schedules">
        <table class="ev-table">
          <thead><tr><th scope="col">ID</th><th scope="col">Schedule</th><th scope="col">Kept band</th><th scope="col">Kept alive</th><th scope="col">Undone band</th><th scope="col">Undone alive</th><th scope="col"><span class="sr-only">Result</span></th></tr></thead>
          <tbody>${schedRows}</tbody>
        </table>
      </div>
      <p class="ev-small">The two failures are the fast fronts (2 tiles/tick): a one-tile-per-tick runner cannot keep pace, so the trick is a speed match rather than light-following. That is the honest boundary of the exhibit.</p>
    </section>

    <section class="ev-section">
      <h3>Mutation-rate sweep (same fork snapshot)</h3>
      <p class="ev-small">Each row re-runs both branches for 600 ticks with only the mutation kernel's rate changed (the frozen exhibit uses 12%). Kept stays alive and restored collapses at every rate — the contrast is not an artifact of the 12% setting.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="Mutation-rate sweep">
        <table class="ev-table">
          <thead><tr><th scope="col">Rate</th><th scope="col">Kept band-ticks</th><th scope="col">Kept alive</th><th scope="col">Undone band-ticks</th><th scope="col">Undone alive</th><th scope="col">Undone extinct at</th><th scope="col"><span class="sr-only">Result</span></th></tr></thead>
          <tbody>${v.mutationSensitivity
            .map(
              (m: any) =>
                `<tr><td class="mono">${m.ratePct}%</td><td class="num">${fmt(m.keptBandTicks)}</td><td class="num">${fmt(m.keptAliveEnd)}</td><td class="num">${fmt(m.restoredBandTicks)}</td><td class="num">${fmt(m.restoredAliveEnd)}</td><td class="num">${m.restoredExtinctAt === null ? '—' : '+' + m.restoredExtinctAt}</td><td><span class="verdict ${m.keptAliveEnd > 0 && m.restoredAliveEnd === 0 ? 'ok' : 'fail'}">${m.keptAliveEnd > 0 && m.restoredAliveEnd === 0 ? 'PASS' : 'FAIL'}</span></td></tr>`,
            )
            .join('')}</tbody>
        </table>
      </div>
    </section>

    <section class="ev-section">
      <h3>Fresh seeds, not used in the search (${v.freshSeeds.seeds[0]}–${v.freshSeeds.seeds[v.freshSeeds.seeds.length - 1]})</h3>
      <p>${v.freshSeeds.worldsExtinct}/${v.freshSeeds.seeds.length} worlds went extinct before the search window closed; ${v.freshSeeds.worldsSurvived} survived; ${v.freshSeeds.candidates} first-generation candidates appeared; ${v.freshSeeds.forksPassed}/${v.freshSeeds.candidates} fork tests passed. Every qualifying candidate replaced <code>TURN 3</code> with a non-turning instruction. Same phenomenon, new weather — reproducible, not guaranteed. Showing ${v.freshSeeds.examples.length} of ${v.freshSeeds.examplesTotal ?? v.freshSeeds.examples.length} qualifying seeds (${v.freshSeeds.candidates} candidates total; highest kept band-ticks first).</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="Fresh-seed replication examples">
        <table class="ev-table">
          <thead><tr><th scope="col">Seed</th><th scope="col">Tick</th><th scope="col">Change</th><th scope="col">Kept band-ticks</th><th scope="col">Undone band-ticks</th><th scope="col">Undone extinct at</th></tr></thead>
          <tbody>${v.freshSeeds.examples
            .map(
              (e: any) =>
                `<tr><td class="mono">${e.seed}</td><td class="mono">${e.tick}</td><td><code>${escapeHtml(e.fromText)} → ${escapeHtml(e.toText)}</code></td><td class="num">${fmt(e.keptBand)}</td><td class="num">${fmt(e.restoredBand)}</td><td class="num">+${e.restoredExtinctAt}</td></tr>`,
            )
            .join('')}</tbody>
        </table>
      </div>
    </section>

    <section class="ev-section">
      <h3>Controls & determinism</h3>
      <ul class="ev-list">
        <li><strong>Founder-only control</strong> (mutation disabled, seeds 1–40): ${s.founderControl.worldsExtinct}/${s.founderControl.worlds} worlds extinct, mean extinction at tick ${Number(s.founderControl.avgExtinctTick).toFixed(1)}, mean ${Number(s.founderControl.avgBirths).toFixed(0)} births. Seed 1 founder world: extinct at tick ${EX.outcome.founderControl.extinctAt} after ${EX.outcome.founderControl.births} births.</li>
        <li><strong>Unchanged-copy control</strong> (restore the instruction, disable further mutation): band-ticks ${fmt(EX.outcome.unchangedCopy.lineageBandTicks)}, alive at end ${fmt(EX.outcome.unchangedCopy.lineageAliveEnd)}, extinct at +${EX.outcome.unchangedCopy.lineageExtinctAt}. Restoring the instruction alone removes the trick.</li>
        <li><strong>Sufficiency control</strong> (keep the birth edit, disable all further mutation): band-ticks ${fmt(EX.outcome.keptUnmutated?.lineageBandTicks ?? 0)}, alive at end ${fmt(EX.outcome.keptUnmutated?.lineageAliveEnd ?? 0)}, ${fmt(EX.outcome.keptUnmutated?.lineageBirths ?? 0)} births. The single birth edit alone suffices; the 476 later mutations in the normal kept branch are not needed for the trick.</li>
        <li><strong>Identical branches agree:</strong> kept branch run twice → same final hash <code>${EX.outcome.kept.finalHash}</code> and trace hash <code>${EX.outcome.keptTraceHash}</code>; undone branch run twice → same final hash <code>${EX.outcome.restored.finalHash}</code>. Re-running the field search reproduces seed 1, tick 9, child #${pad4(r.childId)}, and all five passing candidates.</li>
        <li><strong>Sparse checkpoints:</strong> state hashes at offsets ${(v.checkpoints?.offsets ?? []).join(', ')} reproduce along both branches (e.g. kept offset ${v.checkpoints?.offsets?.[0]}: <code>${v.checkpoints?.kept?.[0]?.hash ?? ''}</code>; undone offset ${v.checkpoints?.offsets?.[v.checkpoints.offsets.length - 1]}: <code>${v.checkpoints?.restored?.[v.checkpoints.restored.length - 1]?.hash ?? ''}</code>).</li>
      </ul>
    </section>

    <section class="ev-section">
      <h3>Limitations & what to challenge</h3>
      <ul class="ev-list">
        <li><strong>Finite window.</strong> “Alive at the end” means at fork + ${r.window} ticks, not forever. The kept branch sits at the 480-machine population cap, so the world is crowded.</li>
        <li><strong>Simple heredity.</strong> One fixed mutation kernel (uniform opcode, uniform argument) and one parent; no recombination, no self-modifying code. 16 slots, 3 instructions executed per tick, 72×40 torus.</li>
        <li><strong>Rare, not inevitable.</strong> Only 5 of 40 search seeds produced a qualifying family; the other 35 went extinct. The winner is the highest-contrast passing fork under the pre-registered rule, not a cherry-pick from failed runs.</li>
        <li><strong>Boundary conditions.</strong> Fresh schedules pass for band widths 11–17 and two bands at speed 1, but fail at front speed 2. The phenomenon is selection for straight motion at the band’s speed.</li>
        <li><strong>No runtime AI, network, accounts or paid services.</strong> Everything is local TypeScript; the exhibit is a static bundle.</li>
      </ul>
    </section>

    <section class="ev-section">
      <h3>Raw evidence</h3>
      <div class="ev-actions">
        <button class="btn-secondary small" id="ev-dl-search" type="button">search.json</button>
        <button class="btn-secondary small" id="ev-dl-validation" type="button">validation.json</button>
        <button class="btn-secondary small" id="ev-dl-exhibit" type="button">exhibit.json</button>
      </div>
      <p class="ev-small">The same files live in <code>evidence/</code> and <code>src/data/exhibit.json</code> in the repository. Full run and verification instructions are in <code>GOALCUP.md</code>. MIT licence.</p>
    </section>`;

  q('#ev-copy-link').addEventListener('click', () => void copyText(recipeUrl(), 'Shareable recipe link copied.'));
  q('#ev-copy-verify').addEventListener('click', () => void copyText('npm ci && npm run verify', 'Verify command copied.'));
  q('#ev-run-verify').addEventListener('click', () => void runBrowserVerify());
  q('#ev-dl-search').addEventListener('click', () => downloadJson('prometheus-search.json', SEARCH));
  q('#ev-dl-validation').addEventListener('click', () => downloadJson('prometheus-validation.json', VALID));
  q('#ev-dl-exhibit').addEventListener('click', () => downloadJson('prometheus-exhibit.json', exhibit));
}

async function runBrowserVerify() {
  const out = q('#verify-results');
  out.innerHTML = '<div class="verify-line muted">Re-running snapshot, both branches twice, and all seven fresh schedules in the worker…</div>';
  if (!ex) return;
  const schedules = EX.verification.freshSchedules.map((s) => ({ id: s.id, schedule: s.schedule }));
  const payload: Record<string, unknown> = { cmd: 'verify', recipe: ex.recipe, schedules };
  if (!ex.custom) payload.snapshot = EX.snapshot;
  const res: any = await requestWorker(payload);
  if (res.type === 'error') {
    out.innerHTML = `<div class="verify-line fail">Worker error: ${escapeHtml(res.message)}</div>`;
    return;
  }
  const checks: Array<[string, boolean, string]> = [];
  checks.push([
    'Snapshot rebuilt from seed + tick hashes to the recorded value',
    res.snapshotHash === EX.recipe.snapshotHash,
    res.snapshotHash,
  ]);
  checks.push([
    'Kept branch is deterministic (two independent runs agree)',
    res.fork.kept.finalHash === res.forkRepeat.kept.finalHash && res.fork.kept.traceHash === res.forkRepeat.kept.traceHash,
    res.fork.kept.finalHash,
  ]);
  checks.push([
    'Undone branch is deterministic (two independent runs agree)',
    res.fork.restored.finalHash === res.forkRepeat.restored.finalHash && res.fork.restored.traceHash === res.forkRepeat.restored.traceHash,
    res.fork.restored.finalHash,
  ]);
  checks.push([
    'Measured outcome matches the record',
    res.fork.kept.finalHash === EX.outcome.kept.finalHash &&
      res.fork.restored.finalHash === EX.outcome.restored.finalHash &&
      res.fork.kept.lineageBandTicks === EX.outcome.kept.lineageBandTicks &&
      res.fork.restored.lineageBandTicks === EX.outcome.restored.lineageBandTicks,
    `${fmt(res.fork.kept.lineageBandTicks)} vs ${fmt(res.fork.restored.lineageBandTicks)} family light-ticks`,
  ]);
  let schedOk = 0;
  let schedMatch = true;
  for (const got of res.schedules as any[]) {
    const want = EX.verification.freshSchedules.find((s) => s.id === got.id)!;
    const pass =
      got.kept.lineageAliveEnd > 0 &&
      got.kept.lineageBandTicks >= 3 * Math.max(1, got.restored.lineageBandTicks) &&
      got.restored.lineageExtinctAt !== null &&
      got.restored.lineageExtinctAt <= 150;
    if (pass) schedOk++;
    if (
      got.kept.lineageBandTicks !== want.kept.bandTicks ||
      got.restored.lineageBandTicks !== want.restored.bandTicks ||
      got.kept.finalHash !== want.kept.finalHash ||
      got.restored.finalHash !== want.restored.finalHash ||
      pass !== want.pass
    ) {
      schedMatch = false;
    }
  }
  checks.push([
    `Fresh light schedules reproduce (${schedOk}/${res.schedules.length} pass; failures ${EX.verification.freshSchedulesSummary.failed.join(', ')} are honest failures)`,
    schedMatch,
    `kept/undone numbers match the record`,
  ]);
  out.innerHTML =
    checks
      .map(([label, ok, detail]) => `<div class="verify-line ${ok ? 'ok' : 'fail'}"><span class="verify-mark">${ok ? 'PASS' : 'FAIL'}</span> ${escapeHtml(label)} <span class="muted">${escapeHtml(detail)}</span></div>`)
      .join('') + `<div class="verify-line muted">Worker verification took ${Math.round(res.elapsedMs)} ms.</div>`;
}

// ---------------------------------------------------------------------------
// Hash routing
// ---------------------------------------------------------------------------

function parseRecipeHash(hash: string): Recipe | null {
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

function parseLiveHash(hash: string): Partial<LiveCfg> | null {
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

// ---------------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------------

function wireEvents() {
  q('#canvas-a').addEventListener('click', (ev) => onExhibitCanvasClick('a', ev));
  q('#canvas-b').addEventListener('click', (ev) => onExhibitCanvasClick('b', ev));
  for (const [sel, branch] of [
    ['#canvas-a', 'a'],
    ['#canvas-b', 'b'],
  ] as const) {
    const c = q<HTMLCanvasElement>(sel);
    c.addEventListener('mousemove', (ev) => {
      if (!ex) return;
      const r = branch === 'a' ? rendererA : rendererB;
      c.style.cursor = r.hitTest(ev.clientX, ev.clientY, tickFloat) !== null ? 'pointer' : '';
    });
    c.addEventListener('mouseleave', () => {
      c.style.cursor = '';
    });
  }

  q('#undo-btn').addEventListener('click', () => setSplit(!split));
  q('#play-btn').addEventListener('click', togglePlay);
  q('#step-back').addEventListener('click', () => stepBy(-1));
  q('#step-fwd').addEventListener('click', () => stepBy(1));

  document.querySelectorAll<HTMLButtonElement>('.speed-group .seg-btn[data-speed]').forEach((btn) => {
    btn.addEventListener('click', () => {
      speed = Number(btn.dataset.speed);
      document.querySelectorAll('.speed-group .seg-btn[data-speed]').forEach((b) => b.classList.toggle('active', b === btn));
      dirty = true;
    });
  });

  const scrub = q<HTMLInputElement>('#scrub');
  scrub.addEventListener('input', () => {
    if (!ex) return;
    playing = false;
    holdUntil = 0;
    tickFloat = Math.max(0, Math.min(ex.recipe.window, Number(scrub.value)));
    updatePlayButton();
    dirty = true;
    drawExhibit();
    dirty = false;
  });

  q<HTMLInputElement>('#highlight-toggle').addEventListener('change', (ev) => {
    highlight = (ev.target as HTMLInputElement).checked;
    dirty = true;
    liveDirty = true;
  });

  // nav
  document.querySelectorAll<HTMLButtonElement>('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nav = btn.dataset.nav;
      if (nav === 'evidence') openDrawer();
      else if (nav === 'live') setMode('live');
      else setMode('exhibit');
    });
  });
  q('#brand-home').addEventListener('click', (ev) => {
    ev.preventDefault();
    setMode('exhibit');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  q('#goto-live-2').addEventListener('click', () => setMode('live'));
  q('#open-evidence-2').addEventListener('click', openDrawer);
  q('#copy-recipe').addEventListener('click', () => void copyText(recipeUrl(), 'Shareable recipe link copied.'));
  q('#inspect-family-btn').addEventListener('click', () => {
    if (!ex) return;
    const ti = Math.max(0, Math.min(ex.kept.frames.length - 1, Math.floor(tickFloat)));
    const f = ex.kept.frames[ti];
    let found = -1;
    for (let i = 0; i < f.n; i++) {
      if (f.ids[i] === ex.recipe.childId) {
        found = ex.recipe.childId;
        break;
      }
    }
    if (found < 0) {
      for (let i = 0; i < f.n; i++) {
        if (f.tags[i] === 1) {
          found = f.ids[i];
          break;
        }
      }
    }
    if (found >= 0) openInspector(found, 'a');
    else showToast('No living member of the #0294 family at this tick in the kept branch.');
  });

  // drawer
  q('#close-evidence').addEventListener('click', closeDrawer);
  q('#drawer-backdrop').addEventListener('click', closeDrawer);

  // window resize: redraw even while paused so the canvas backing store tracks CSS size
  window.addEventListener('resize', () => {
    dirty = true;
    liveDirty = true;
    if (mode === 'exhibit' && ex && !playing) {
      drawExhibit();
      dirty = false;
    }
    if (mode === 'live' && liveRenderer && liveFrames.length > 0 && !livePlaying) {
      liveTickFloat = liveFrames.length - 1;
      drawLive();
      liveDirty = false;
    }
  });

  // keyboard
  window.addEventListener('keydown', (ev) => {
    const tag = (ev.target as HTMLElement | null)?.tagName ?? '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (ev.key === 'Escape') {
      if (!q('#evidence-drawer').hidden) closeDrawer();
      else if (inspected) clearInspector();
      return;
    }
    if (!q('#evidence-drawer').hidden) {
      // Keep keyboard focus inside the modal evidence dialog; ignore exhibit shortcuts.
      if (ev.key === 'Tab') {
        const drawer = q<HTMLElement>('#evidence-drawer');
        const focusables = Array.from(
          drawer.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], [tabindex="0"]'),
        ).filter((el) => !el.hidden && el.offsetParent !== null);
        if (focusables.length > 0) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          const active = document.activeElement;
          if (ev.shiftKey && (active === first || !drawer.contains(active))) {
            ev.preventDefault();
            last.focus();
          } else if (!ev.shiftKey && (active === last || !drawer.contains(active))) {
            ev.preventDefault();
            first.focus();
          }
        }
      }
      return;
    }
    if (mode !== 'exhibit') return;
    if (ev.key === ' ') {
      ev.preventDefault();
      togglePlay();
    } else if (ev.key === 'ArrowLeft') {
      ev.preventDefault();
      stepBy(-1);
    } else if (ev.key === 'ArrowRight') {
      ev.preventDefault();
      stepBy(1);
    } else if (ev.key === 'u' || ev.key === 'U') {
      setSplit(!split);
    }
  });

  // live controls
  q('#live-launch').addEventListener('click', () => startLive());
  q('#live-restart-btn').addEventListener('click', () => startLive());
  q('#live-restart-2').addEventListener('click', () => startLive());
  q('#live-random-seed').addEventListener('click', () => {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    q<HTMLInputElement>('#live-seed').value = String(1 + (arr[0] % 999999));
    startLive();
  });
  q<HTMLInputElement>('#live-seed').addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') startLive();
  });
  const mutSlider = q<HTMLInputElement>('#live-mut');
  mutSlider.addEventListener('input', () => {
    liveCfg.mut = Number(mutSlider.value) * 10;
    updateLiveChrome();
  });
  mutSlider.addEventListener('change', () => startLive());
  const radiusSlider = q<HTMLInputElement>('#live-radius');
  radiusSlider.addEventListener('input', () => {
    liveCfg.radius = Number(radiusSlider.value);
    updateLiveChrome();
  });
  radiusSlider.addEventListener('change', () => startLive());
  document.querySelectorAll<HTMLButtonElement>('.live-speed-front').forEach((btn) => {
    btn.addEventListener('click', () => {
      liveCfg.front = Number(btn.dataset.front) === 2 ? 2 : 1;
      startLive();
    });
  });
  q('#live-play-btn').addEventListener('click', () => {
    if (!liveCurrent) return;
    if (liveCurrent.extinct) {
      startLive();
      return;
    }
    if (livePlaying) {
      sendLive('livePause');
      livePlaying = false;
    } else {
      sendLive('liveResume', { speedMult: liveSpeedMult });
      livePlaying = true;
    }
    updateLivePlayButton();
  });
  q('#live-step-btn').addEventListener('click', () => {
    if (!liveCurrent || liveCurrent.extinct) return;
    sendLive('livePause');
    livePlaying = false;
    updateLivePlayButton();
    sendLive('liveStep', { n: 1 });
    liveDirty = true;
  });
  document.querySelectorAll<HTMLButtonElement>('.live-speed').forEach((btn) => {
    btn.addEventListener('click', () => {
      liveSpeedMult = Number(btn.dataset.mult);
      updateLiveChrome();
      if (livePlaying) sendLive('liveSetSpeed', { speedMult: liveSpeedMult });
    });
  });
  q('#live-copy-recipe').addEventListener('click', () => void copyText(liveRecipeUrl(), 'Live recipe link copied.'));
}

// ---------------------------------------------------------------------------
// Animation loop
// ---------------------------------------------------------------------------

let lastTs = performance.now();

function raf(ts: number) {
  requestAnimationFrame(raf);
  const dt = Math.min(0.1, (ts - lastTs) / 1000);
  lastTs = ts;

  if (mode === 'exhibit' && ex) {
    if (playing) {
      if (holdUntil > 0) {
        if (ts >= holdUntil) {
          holdUntil = 0;
          tickFloat = 0;
        }
      } else {
        tickFloat += dt * BASE_TPS * speed;
        if (tickFloat >= ex.recipe.window) {
          tickFloat = ex.recipe.window;
          holdUntil = ts + 2800;
        }
      }
      drawExhibit();
    } else if (dirty) {
      drawExhibit();
      dirty = false;
    }
  } else if (mode === 'live' && liveRenderer && liveFrames.length > 0) {
    const target = liveFrames.length - 1;
    if (livePlaying) {
      liveTickFloat += (target - liveTickFloat) * Math.min(1, dt * 16);
      if (target - liveTickFloat < 0.02) liveTickFloat = target;
      drawLive();
    } else if (liveDirty) {
      liveTickFloat = target;
      drawLive();
      liveDirty = false;
    }
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function routeFromHash() {
  const hash = location.hash.slice(1);
  const liveHash = parseLiveHash(hash);
  if (liveHash) {
    Object.assign(liveCfg, liveHash);
    if (liveCfg.seed) q<HTMLInputElement>('#live-seed').value = String(liveCfg.seed);
    q<HTMLInputElement>('#live-mut').value = String(Math.round(liveCfg.mut / 10));
    q<HTMLInputElement>('#live-radius').value = String(liveCfg.radius);
    showModeView('live');
    window.scrollTo({ top: 0, behavior: 'auto' });
    startLive();
    return;
  }
  if (mode !== 'exhibit') {
    sendLive('liveStop');
    livePlaying = false;
    liveCurrent = null;
    showModeView('exhibit');
  }
  const replayHash = parseRecipeHash(hash);
  if (replayHash) {
    const custom = !recipesEqual(replayHash, bundledRecipe());
    await loadExhibit(replayHash, custom);
  } else {
    await loadExhibit(bundledRecipe(), false);
  }
}

async function boot() {
  wireEvents();
  renderDrawer();
  updatePlayButton();
  updateLivePlayButton();
  requestAnimationFrame(raf);
  window.addEventListener('hashchange', () => void routeFromHash());
  await routeFromHash();
}

// Test/diagnostic hook (harmless in production; used by the browser QA pass).
(window as unknown as Record<string, unknown>).__prom = {
  get ready() {
    return ex !== null;
  },
  getState() {
    return {
      ready: ex !== null,
      mode,
      split,
      tick: tickFloat,
      playing,
      speed,
      window: ex?.recipe.window ?? 0,
      custom: ex?.custom ?? false,
      reducedMotion: REDUCED_MOTION,
      workerMs: perf.workerMs,
      splitMachines: ex ? { kept: ex.kept.frames[0]?.n ?? 0, restored: ex.restored.frames[0]?.n ?? 0 } : null,
    };
  },
  getPerf() {
    return { ...perf };
  },
  getMetrics() {
    return ex ? { kept: ex.kept.metrics, restored: ex.restored.metrics } : null;
  },
  pause() {
    playing = false;
    holdUntil = 0;
    updatePlayButton();
    dirty = true;
    if (mode === 'exhibit' && ex) {
      drawExhibit();
      dirty = false;
    }
  },
  play() {
    playing = true;
    holdUntil = 0;
    updatePlayButton();
  },
  seek(t: number) {
    if (!ex) return;
    playing = false;
    holdUntil = 0;
    tickFloat = Math.max(0, Math.min(ex.recipe.window, t));
    updatePlayButton();
    dirty = true;
    drawExhibit();
    dirty = false;
  },
  setSplit(on: boolean) {
    setSplit(on, true);
    if (!playing && ex) {
      drawExhibit();
      dirty = false;
    }
  },
  setMode(m: 'exhibit' | 'live') {
    setMode(m);
  },
  openDrawer,
  closeDrawer,
  verify: runBrowserVerify,
  locateDescendant(branch: 'a' | 'b' = 'a') {
    if (!ex) return null;
    const data = branch === 'a' ? ex.kept : ex.restored;
    const ti = Math.max(0, Math.min(data.frames.length - 1, Math.floor(tickFloat)));
    const f = data.frames[ti];
    for (let i = 0; i < f.n; i++) {
      if (f.tags[i] !== 1 || f.ids[i] === ex.recipe.childId) continue;
      const canvas = branch === 'a' ? q<HTMLCanvasElement>('#canvas-a') : q<HTMLCanvasElement>('#canvas-b');
      const r = canvas.getBoundingClientRect();
      const s = Math.min((r.width - 28) / 72, (r.height - 42) / 40);
      const ox = r.left + 20 + ((r.width - 28) - 72 * s) / 2;
      const oy = r.top + 24 + ((r.height - 42) - 40 * s) / 2;
      return { id: f.ids[i], x: f.xs[i], y: f.ys[i], clientX: ox + (f.xs[i] + 0.5) * s, clientY: oy + (f.ys[i] + 0.5) * s };
    }
    return null;
  },
  locate(id: number, branch: 'a' | 'b' = 'a') {
    if (!ex) return null;
    const data = branch === 'a' ? ex.kept : ex.restored;
    const ti = Math.max(0, Math.min(data.frames.length - 1, Math.floor(tickFloat)));
    const f = data.frames[ti];
    for (let i = 0; i < f.n; i++) {
      if (f.ids[i] !== id) continue;
      const canvas = branch === 'a' ? q<HTMLCanvasElement>('#canvas-a') : q<HTMLCanvasElement>('#canvas-b');
      const r = canvas.getBoundingClientRect();
      const s = Math.min((r.width - 28) / 72, (r.height - 42) / 40);
      const ox = r.left + 20 + ((r.width - 28) - 72 * s) / 2;
      const oy = r.top + 24 + ((r.height - 42) - 40 * s) / 2;
      return { x: f.xs[i], y: f.ys[i], clientX: ox + (f.xs[i] + 0.5) * s, clientY: oy + (f.ys[i] + 0.5) * s };
    }
    return null;
  },
  getLive() {
    return liveCurrent
      ? {
          tick: liveCurrent.tick,
          pop: liveCurrent.n,
          births: liveCurrent.births,
          mutations: liveCurrent.mutations,
          extinct: liveCurrent.extinct,
          metaCount: Object.keys(liveMeta).length,
          frames: liveFrames.length,
        }
      : null;
  },
  startLive() {
    startLive();
  },
};

window.addEventListener('error', (e) => {
  const w = window as unknown as { __errs?: string[] };
  w.__errs = [...(w.__errs ?? []), `error: ${e.message} @ ${e.filename}:${e.lineno}`];
});
window.addEventListener('unhandledrejection', (e) => {
  const w = window as unknown as { __errs?: string[] };
  w.__errs = [...(w.__errs ?? []), `rejection: ${String(e.reason)}`];
});
void boot().catch((err) => {
  const w = window as unknown as { __errs?: string[] };
  w.__errs = [...(w.__errs ?? []), `boot: ${err instanceof Error ? err.stack ?? err.message : String(err)}`];
  const l = document.querySelector<HTMLElement>('#stage-loading');
  if (l) {
    l.hidden = false;
    l.textContent = `Boot error: ${String(err)}`;
  }
});
