/**
 * Pour: every screen is a glass tank seen from the side. Tip a screen (or drag
 * its water) and the water leans and sloshes; tip far enough towards a
 * neighbour and it pours across the real gap as a stream of droplets.
 *
 * Water is counted in whole units (1 unit = 1 mm² of tank cross-section), and
 * units only ever move between tanks and droplets, so the total is exact.
 * The surface is a straight lean plus three standing waves, not a fluid
 * simulation: enough to look like water, cheap enough for a mid-range phone.
 */
import type { Rotation } from '@tile/core';
import { clamp, defineWorld, lerp, TAU, type Ctx, type Table, type TouchEvent, type Vec, type View } from '@tile/sdk';

// ---------- tuning ----------

/** Water pours over the side at this fraction of the screen's height. */
export const RIM = 0.74;
/** A new screen starts this full (of the space below the rim). */
export const START_FILL = 0.42;
/** Tipping the screen by an angle leans the water by GAIN times as much. */
const GAIN = 2.6;
export const MAX_LEAN = 1.2;
const LEAN_W = 7;
const LEAN_Z = 0.42;
const WAVE_G = 2500;
const WAVE_Z = 0.05;
/** Pour rate: units/s = POUR_K × (mm above the rim)^1.5, at most POUR_MAX × width. */
const POUR_K = 16;
const POUR_MAX = 22;
const DROP_MIN = 24;
/** Droplets fall at this many mm/s² on a screen. */
const FALL = 2600;
/** A screen gone this long (s) pours its water out to the nearest screen. */
export const GRACE = 5;
const DRAIN = 4000;
const MAX_DROPS = 160;
export const MAX_FISH = 8;
/** A screen counts as beside a rim if it is within this many mm. */
const LOOK = 150;

const HUES = ['#0b6a68', '#ff9ab8', '#3fae5a', '#e8391a', '#06413f'];
const FISH_COLS = ['#ff8a3c', '#fffaf0', '#e8391a', '#ffd23f'];

// ---------- state ----------

type RGB = [number, number, number];

interface Geo {
  x: number;
  y: number;
  w: number;
  h: number;
  r: Rotation;
}

export interface Tank {
  id: string;
  g: Geo;
  /** Water, whole units. */
  vol: number;
  col: RGB;
  /** Lean of the surface, radians; positive means higher on the right (pours right). */
  lean: number;
  lv: number;
  /** Lean from a finger dragging the water, or null. */
  drag: number | null;
  /** Sending tilt right now. */
  tl: boolean;
  /** Standing waves: amplitudes (mm) and their speeds. */
  a: [number, number, number];
  av: [number, number, number];
  /** Fractional pour carried to the next step, left and right. */
  out: [number, number];
  /** Screen beside the left and right rims, or null. */
  nb: [string | null, string | null];
  /** Shared seconds since the screen went missing, or null. */
  gone: number | null;
  born: number;
  poured: boolean;
  splash: { x: number; t: number; c: RGB }[];
}

export interface Drop {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Water units it carries. */
  v: number;
  c: RGB;
  /** Seconds spent off every screen; past half a second it steers to the nearest one. */
  air: number;
  age: number;
  /** Fish riding along, or -1. */
  f: number;
  /** The screen it was poured towards, or null (then the nearest screen). */
  to: string | null;
}

export interface Fish {
  id: number;
  tank: string | null;
  x: number;
  y: number;
  vx: number;
  vy: number;
  tx: number;
  ty: number;
  c: string;
}

export interface PourState {
  tanks: Tank[];
  drops: Drop[];
  fish: Fish[];
  drags: Record<string, { dev: string; x0: number; a0: number }>;
  next: number;
  /** Every unit ever created (new screens bring water). The total must always equal this. */
  added: number;
  hues: number;
  steps: number;
}

// ---------- geometry ----------

const SC: Record<Rotation, [number, number]> = { 0: [0, 1], 90: [1, 0], 180: [0, -1], 270: [-1, 0] };

function toLocal(g: Geo, p: Vec): Vec {
  const [s, c] = SC[g.r];
  const dx = p.x - g.x;
  const dy = p.y - g.y;
  return { x: c * dx + s * dy + g.w / 2, y: -s * dx + c * dy + g.h / 2 };
}

function toTable(g: Geo, q: Vec): Vec {
  const [s, c] = SC[g.r];
  const lx = q.x - g.w / 2;
  const ly = q.y - g.h / 2;
  return { x: g.x + c * lx - s * ly, y: g.y + s * lx + c * ly };
}

function dirToTable(g: Geo, v: Vec): Vec {
  const [s, c] = SC[g.r];
  return { x: c * v.x - s * v.y, y: s * v.x + c * v.y };
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
/**
 * How high water must reach to spill over a side: the rim, lowered as the
 * screen tips further, so a screen tipped right over empties completely.
 */
const spillAt = (g: Geo, lean: number) => rimOf(g) * (1 - smoothstep(0.55, 1.15, Math.abs(lean)));
/** The closest point on one screen, inset mm in from its edge. */
function nearestOn(g: Geo, p: Vec, inset: number): Vec {
  const q = toLocal(g, p);
  return toTable(g, { x: clamp(q.x, inset, g.w - inset), y: clamp(q.y, inset, g.h - inset) });
}
const inside = (g: Geo, q: Vec) => q.x >= 0 && q.y >= 0 && q.x <= g.w && q.y <= g.h;
const rimOf = (g: Geo) => g.h * RIM;
export const capacity = (g: Geo) => g.w * rimOf(g);

/** Surface line for this much water at this lean: height at the centre, and slope. */
export function surface(vol: number, w: number, lean: number): { c: number; s: number } {
  const s = Math.tan(lean);
  const as = Math.abs(s);
  if (as < 1e-6 || vol >= (as * w * w) / 2) return { c: vol / w, s };
  // The low corner is dry: the water is a triangle against the high wall.
  return { c: Math.sqrt(2 * as * vol) - (as * w) / 2, s };
}

/** Water height (mm above the bottom) at x, waves included; may be negative where dry. */
function heightAt(t: Tank, x: number, line: { c: number; s: number }, waves = 1): number {
  const w = t.g.w;
  let h = line.c + line.s * (x - w / 2);
  for (let i = 0; i < 3; i++) h += waves * t.a[i]! * Math.cos(((i + 1) * Math.PI * x) / w);
  return h;
}

export function totalWater(s: PourState): number {
  let n = 0;
  for (const t of s.tanks) n += t.vol;
  for (const d of s.drops) n += d.v;
  return n;
}

// ---------- colour ----------

function rgb(hex: string): RGB {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const css = (c: RGB, k = 0) => {
  // k > 0 lightens towards cream, k < 0 darkens towards ink.
  const to = k > 0 ? [255, 250, 240] : [16, 32, 31];
  const f = Math.abs(k);
  return `rgb(${Math.round(lerp(c[0], to[0]!, f))},${Math.round(lerp(c[1], to[1]!, f))},${Math.round(lerp(c[2], to[2]!, f))})`;
};
function mix(a: RGB, va: number, b: RGB, vb: number): RGB {
  const t = va + vb;
  if (t <= 0) return [...b] as RGB;
  return [(a[0] * va + b[0] * vb) / t, (a[1] * va + b[1] * vb) / t, (a[2] * va + b[2] * vb) / t];
}

// ---------- rules ----------

function geoOf(d: Table['devices'][number]): Geo {
  return { x: d.x, y: d.y, w: d.width, h: d.height, r: d.rotation };
}

function newTank(s: PourState, d: Table['devices'][number], table: Table<PourState>): Tank {
  const g = geoOf(d);
  const vol = Math.round(START_FILL * capacity(g));
  const t: Tank = {
    id: d.id,
    g,
    vol,
    col: rgb(HUES[s.hues++ % HUES.length]!),
    lean: 0,
    lv: 0,
    drag: null,
    tl: false,
    a: [0, 0, 0],
    av: [0, 0, 0],
    out: [0, 0],
    nb: [null, null],
    gone: null,
    born: table.time,
    poured: false,
    splash: [],
  };
  s.added += vol;
  if (s.fish.length < MAX_FISH) {
    const level = vol / g.w;
    const x = g.w * (0.3 + 0.4 * table.random());
    const y = g.h - level * (0.3 + 0.4 * table.random());
    s.fish.push({ id: s.next++, tank: d.id, x, y, vx: 0, vy: 0, tx: x, ty: y, c: FISH_COLS[s.fish.length % FISH_COLS.length]! });
  }
  return t;
}

/** Which present screen lies beside each rim (looking outwards up to LOOK mm). */
function neighbours(t: Tank, present: Map<string, Geo>): [string | null, string | null] {
  const out: [string | null, string | null] = [null, null];
  const y = t.g.h - rimOf(t.g);
  for (let side = 0; side < 2; side++) {
    const dir = dirToTable(t.g, { x: side ? 1 : -1, y: 0 });
    const start = toTable(t.g, { x: side ? t.g.w : 0, y });
    for (let k = 1; k * 6 <= LOOK && !out[side]; k++) {
      const p = { x: start.x + dir.x * k * 6, y: start.y + dir.y * k * 6 };
      for (const [id, g] of present) {
        if (id !== t.id && inside(g, toLocal(g, p))) {
          out[side] = id;
          break;
        }
      }
    }
  }
  return out;
}

function spawn(s: PourState, t: Tank, side: 0 | 1, units: number, speed: number, table: Table<PourState>): Drop {
  const g = t.g;
  const line = surface(t.vol, g.w, t.lean);
  const top = clamp(heightAt(t, side ? g.w : 0, line), 2, g.h - 2);
  const q = { x: side ? g.w + 0.5 : -0.5, y: g.h - top + 1.5 * table.random() };
  const p = toTable(g, q);
  const v = dirToTable(g, { x: (side ? 1 : -1) * speed, y: (table.random() - 0.5) * 30 - 20 });
  t.vol -= units;
  const d: Drop = { id: s.next++, x: p.x, y: p.y, vx: v.x, vy: v.y, v: units, c: [...t.col] as RGB, air: 0, age: 0, f: -1, to: t.nb[side] };
  s.drops.push(d);
  return d;
}

function absorb(s: PourState, d: Drop, t: Tank, q: Vec, now: number): void {
  t.col = mix(t.col, t.vol, d.c, d.v);
  t.vol += d.v;
  // A splash rocks the surface where it lands.
  const kick = Math.min(5, 0.5 + d.v * 0.03);
  for (let i = 0; i < 3; i++) t.av[i] = t.av[i]! + kick * Math.cos(((i + 1) * Math.PI * q.x) / t.g.w) * (i === 1 ? 1 : 0.5);
  if (t.splash.length === 0 || now - t.splash[t.splash.length - 1]!.t > 0.15) {
    t.splash.push({ x: q.x, t: now, c: [...d.c] as RGB });
    if (t.splash.length > 4) t.splash.shift();
  }
  if (d.f >= 0) {
    const f = s.fish.find((x) => x.id === d.f);
    if (f) {
      f.tank = t.id;
      f.x = clamp(q.x, 6, t.g.w - 6);
      f.y = clamp(q.y, 0, t.g.h - 4);
      f.vx = 0;
      f.vy = 0;
      f.tx = f.x;
      f.ty = f.y;
    }
  }
}

function stepTank(s: PourState, t: Tank, dt: number, table: Table<PourState>): void {
  const g = t.g;
  const tilt = table.tilt(t.id);
  t.tl = tilt !== null;
  const target = t.drag ?? (tilt ? clamp(Math.asin(clamp(tilt.x, -1, 1)) * GAIN, -MAX_LEAN, MAX_LEAN) : 0);

  // The lean has weight: it overshoots a little and settles.
  const acc = -LEAN_W * LEAN_W * (t.lean - target) - 2 * LEAN_Z * LEAN_W * t.lv;
  t.lv += acc * dt;
  t.lean += t.lv * dt;
  if (Math.abs(t.lean) > MAX_LEAN) {
    t.lean = Math.sign(t.lean) * MAX_LEAN;
    t.lv = 0;
  }

  // Standing waves, driven by the lean changing; deeper water sloshes faster.
  const depth = Math.max(4, t.vol / g.w);
  const lim = Math.min(g.h * 0.12, g.w * 0.12, depth * 0.8 + 3);
  for (let i = 0; i < 3; i++) {
    const k = ((i + 1) * Math.PI) / g.w;
    const w = Math.sqrt(WAVE_G * k * Math.tanh(k * depth));
    const force = i === 0 ? -acc * g.w * 0.05 : i === 2 ? -acc * g.w * 0.01 : 0;
    t.av[i] = t.av[i]! + (-w * w * t.a[i]! - 2 * WAVE_Z * w * t.av[i]! + force) * dt;
    t.a[i] = clamp(t.a[i]! + t.av[i]! * dt, -lim, lim);
  }

  // Pour over a rim that has a screen beside it.
  const line = surface(t.vol, g.w, t.lean);
  const rim = spillAt(g, t.lean);
  const capacityNow = capacity(g);
  // Slosh only spills from a tipped screen. A brim-full screen at rest spills
  // by its level alone, so two full screens side by side cannot ping-pong
  // ripples back and forth for ever.
  const tipped = smoothstep(0.15, 0.5, Math.abs(t.lean));
  for (const side of [0, 1] as const) {
    const e = heightAt(t, side ? g.w : 0, line, tipped) - rim - (1 - tipped) * 0.5;
    if (e <= 0 || !t.nb[side] || t.vol <= 0) {
      t.out[side] = 0;
      continue;
    }
    t.poured = true;
    t.out[side] += Math.min(POUR_K * Math.pow(e, 1.5), POUR_MAX * g.w) * dt;
    const min = DROP_MIN * (1 + s.drops.length / 60);
    if (t.out[side] < Math.min(min, t.vol) || s.drops.length >= MAX_DROPS) continue;
    const n = Math.min(t.vol, Math.floor(t.out[side]));
    t.out[side] -= n;
    const d = spawn(s, t, side, n, 110 + 5 * Math.min(e, 40), table);
    // Fish near the pouring rim get swept along; the last of the water takes everyone.
    for (const f of s.fish) {
      if (f.tank !== t.id || d.f >= 0) continue;
      const near = side ? f.x > g.w * 0.6 : f.x < g.w * 0.4;
      const chance = t.vol < capacityNow * 0.12 ? 1 : near ? 0.08 : 0;
      if (table.random() < chance) {
        d.f = f.id;
        f.tank = null;
      }
    }
  }
  // An empty tank keeps no fish: they leave with a last splash of nothing.
  if (t.vol === 0) {
    for (const f of s.fish) {
      if (f.tank !== t.id) continue;
      const side = t.nb[1] ? 1 : t.nb[0] ? 0 : -1;
      if (side < 0) break;
      const d = spawn(s, t, side as 0 | 1, 0, 120, table);
      d.f = f.id;
      f.tank = null;
    }
  }
}

function drain(s: PourState, t: Tank, dt: number, table: Table<PourState>): void {
  // The screen left: its water comes out of where it was, towards the nearest screen.
  const centre = { x: t.g.x, y: t.g.y };
  const n = Math.min(t.vol, Math.ceil(DRAIN * dt));
  const riders = s.fish.filter((f) => f.tank === t.id);
  if (n <= 0 && riders.length === 0) return;
  if (s.drops.length >= MAX_DROPS && riders.length === 0) return;
  const to = table.nearestScreen(centre, 10);
  const dx = to.x - centre.x;
  const dy = to.y - centre.y;
  const len = Math.hypot(dx, dy) || 1;
  const jitter = (table.random() - 0.5) * 40;
  t.vol -= n;
  const d: Drop = {
    id: s.next++,
    x: centre.x + (-dy / len) * jitter,
    y: centre.y + (dx / len) * jitter,
    vx: (dx / len) * 260,
    vy: (dy / len) * 260,
    v: n,
    c: [...t.col] as RGB,
    air: 1,
    age: 0,
    f: -1,
    to: null,
  };
  const rider = riders[0];
  if (rider) {
    d.f = rider.id;
    rider.tank = null;
  }
  s.drops.push(d);
}

function stepDrops(s: PourState, dt: number, present: Tank[], table: Table<PourState>): void {
  const keep: Drop[] = [];
  for (const d of s.drops) {
    d.age += dt;
    let over: Tank | null = null;
    for (const t of present) {
      if (inside(t.g, toLocal(t.g, d))) {
        over = t;
        break;
      }
    }
    if (over) {
      // On a screen, water falls towards that screen's bottom.
      const gdir = dirToTable(over.g, { x: 0, y: FALL });
      d.vx += gdir.x * dt;
      d.vy += gdir.y * dt;
    } else {
      d.air += dt;
      if (d.air > 0.35) {
        // Never lost, never stuck in a gap: steer to the screen it was poured
        // towards, or (if that one has gone) the nearest screen.
        const aim = d.to ? present.find((t) => t.id === d.to) : undefined;
        const to = aim ? nearestOn(aim.g, d, 10) : table.nearestScreen(d, 10);
        const dx = to.x - d.x;
        const dy = to.y - d.y;
        const len = Math.hypot(dx, dy) || 1;
        d.vx += (dx / len) * 5000 * dt;
        d.vy += (dy / len) * 5000 * dt;
        d.vx *= 1 - Math.min(0.5, 2.5 * dt);
        d.vy *= 1 - Math.min(0.5, 2.5 * dt);
      }
    }
    d.x += d.vx * dt;
    d.y += d.vy * dt;

    let landed = false;
    for (const t of present) {
      const q = toLocal(t.g, d);
      if (q.x < 0 || q.x > t.g.w || q.y < -1 || q.y > t.g.h + 40) continue;
      const h = Math.max(0, heightAt(t, q.x, surface(t.vol, t.g.w, t.lean)));
      if (q.y >= t.g.h - h - 0.5) {
        absorb(s, d, t, { x: q.x, y: Math.min(q.y, t.g.h) }, table.time);
        landed = true;
        break;
      }
    }
    // Safety net for impossible tables (every screen moved away at once).
    if (!landed && d.age > 6 && present.length) {
      const to = table.nearestScreen(d, 10);
      const t = present.find((x) => inside(x.g, toLocal(x.g, to))) ?? present[0]!;
      absorb(s, d, t, toLocal(t.g, to), table.time);
      landed = true;
    }
    if (!landed) keep.push(d);
  }
  s.drops = keep;
}

function stepFish(s: PourState, dt: number, table: Table<PourState>): void {
  for (const f of s.fish) {
    if (!f.tank) continue;
    const t = s.tanks.find((x) => x.id === f.tank);
    if (!t) continue;
    const g = t.g;
    const line = surface(t.vol, g.w, t.lean);
    const top = (x: number) => g.h - Math.max(0, heightAt(t, x, line));
    const depth = g.h - top(f.x);
    if (depth < 10) {
      // Too shallow to swim: flip along the sand towards the deep end.
      const deep = top(g.w - 6) < top(6) ? 1 : -1;
      const wet = Math.max(g.h - top(6), g.h - top(g.w - 6)) > 10;
      f.vx = wet ? lerp(f.vx, deep * 70, Math.min(1, 4 * dt)) : f.vx * 0.9;
      f.vy = 0;
      f.y = g.h - 3;
      f.x = clamp(f.x + f.vx * dt, 6, g.w - 6);
      f.tx = f.x;
      f.ty = f.y;
      continue;
    }
    if (Math.hypot(f.tx - f.x, f.ty - f.y) < 5 || table.random() < dt * 0.25) {
      f.tx = g.w * (0.1 + 0.8 * table.random());
      const tt = top(f.tx);
      f.ty = lerp(tt + 7, g.h - 8, table.random());
    }
    const dx = f.tx - f.x;
    const dy = f.ty - f.y;
    const len = Math.hypot(dx, dy) || 1;
    f.vx += ((dx / len) * 30 - f.vx) * Math.min(1, 2 * dt);
    f.vy += ((dy / len) * 30 - f.vy) * Math.min(1, 2 * dt);
    f.x = clamp(f.x + f.vx * dt, 6, g.w - 6);
    f.y = clamp(f.y + f.vy * dt, top(f.x) + 5, g.h - 5);
  }
}

// ---------- the world ----------

export type PourWorld = ReturnType<typeof makeWorld>;

function makeWorld() {
  return defineWorld<PourState>({
    id: 'pour',
    title: 'Pour',
    tilt: true,
    arrowDrag: true,

    setup(table) {
      const s: PourState = { tanks: [], drops: [], fish: [], drags: {}, next: 1, added: 0, hues: 0, steps: 0 };
      for (const d of table.devices) s.tanks.push(newTank(s, d, table));
      return s;
    },

    step(s, dt, table) {
      s.steps++;
      const ids = new Set(table.devices.map((d) => d.id));
      for (const d of table.devices) {
        const t = s.tanks.find((x) => x.id === d.id);
        if (!t) s.tanks.push(newTank(s, d, table));
        else {
          t.g = geoOf(d);
          t.gone = null;
        }
      }
      const present: Tank[] = [];
      const geos = new Map<string, Geo>();
      for (const t of s.tanks) {
        if (ids.has(t.id)) {
          present.push(t);
          geos.set(t.id, t.g);
        } else if (t.gone === null) t.gone = table.time;
      }
      if (s.steps % 15 === 1) for (const t of present) t.nb = neighbours(t, geos);

      for (const t of present) stepTank(s, t, dt, table);
      for (const t of s.tanks) if (t.gone !== null && table.time - t.gone > GRACE && present.length) drain(s, t, dt, table);
      s.tanks = s.tanks.filter((t) => t.gone === null || t.vol > 0 || s.fish.some((f) => f.tank === t.id));
      stepDrops(s, dt, present, table);
      stepFish(s, dt, table);
    },

    onTouch(e: TouchEvent, s, table) {
      if (e.kind === 'down') {
        const t = s.tanks.find((x) => x.id === e.device && x.gone === null);
        if (!t) return;
        s.drags[e.pointer] = { dev: t.id, x0: toLocal(t.g, e).x, a0: t.drag ?? t.lean };
        return;
      }
      const dr = s.drags[e.pointer];
      if (!dr) return;
      const t = s.tanks.find((x) => x.id === dr.dev);
      if (e.kind === 'move') {
        // Push the water the way the finger goes: it piles up on that side.
        if (t) t.drag = clamp(dr.a0 + ((toLocal(t.g, e).x - dr.x0) / t.g.w) * 2.6, -MAX_LEAN, MAX_LEAN);
        return;
      }
      delete s.drags[e.pointer];
      if (t && !Object.values(s.drags).some((d) => d.dev === t.id)) t.drag = null;
      void table;
    },

    blend(a, b, f) {
      const ta = new Map(a.tanks.map((t) => [t.id, t]));
      const da = new Map(a.drops.map((d) => [d.id, d]));
      const fa = new Map(a.fish.map((x) => [x.id, x]));
      return {
        ...b,
        tanks: b.tanks.map((t) => {
          const p = ta.get(t.id);
          if (!p) return t;
          return {
            ...t,
            lean: lerp(p.lean, t.lean, f),
            a: [lerp(p.a[0], t.a[0], f), lerp(p.a[1], t.a[1], f), lerp(p.a[2], t.a[2], f)],
          };
        }),
        drops: b.drops.map((d) => {
          const p = da.get(d.id);
          return p ? { ...d, x: lerp(p.x, d.x, f), y: lerp(p.y, d.y, f) } : d;
        }),
        fish: b.fish.map((x) => {
          const p = fa.get(x.id);
          return p && p.tank === x.tank ? { ...x, x: lerp(p.x, x.x, f), y: lerp(p.y, x.y, f) } : x;
        }),
      };
    },

    probe(s) {
      const out: Vec[] = [];
      for (const f of s.fish) {
        const t = f.tank ? s.tanks.find((x) => x.id === f.tank) : null;
        if (t) out.push(toTable(t.g, f));
        else {
          const d = s.drops.find((x) => x.f === f.id);
          if (d) out.push({ x: d.x, y: d.y });
        }
      }
      return out;
    },

    draw(c, s, v) {
      draw(c, s, v);
    },
  });
}

const pour = makeWorld();
export default pour;

// ---------- drawing ----------

interface Memo {
  col?: RGB;
  colAt?: number;
}

function draw(c: Ctx, s: PourState, v: View): void {
  const me = v.device;
  const g: Geo = { x: me.x, y: me.y, w: me.width, h: me.height, r: me.rotation };
  const t = s.tanks.find((x) => x.id === me.id) ?? null;
  const calm = v.reducedMotion;
  const m = v.memo as Memo;

  c.save();
  c.translate(g.x, g.y);
  c.rotate((g.r * Math.PI) / 180);
  c.translate(-g.w / 2, -g.h / 2);

  // Air above the water.
  c.fillStyle = '#fffaf0';
  c.fillRect(-4, -4, g.w + 8, g.h + 8);

  const sandH = Math.min(9, g.h * 0.05);
  if (t) {
    // New water's colour spreads through the tank over about two seconds.
    const target = t.col;
    const prev = m.col ?? target;
    const k = Math.min(1, (v.dt || 0) / 2 + (m.colAt === undefined ? 1 : 0));
    m.col = [lerp(prev[0], target[0], k), lerp(prev[1], target[1], k), lerp(prev[2], target[2], k)];
    m.colAt = v.now;
    const col = calm ? target : m.col;

    const line = surface(t.vol, g.w, t.lean);
    const waves = calm ? 0.3 : 1;
    const n = Math.max(12, Math.round(48 * v.detail));
    const ys: number[] = [];
    for (let i = 0; i <= n; i++) {
      const x = (g.w * i) / n;
      ys.push(g.h - clamp(heightAt({ ...t, g }, x, line, waves), 0, g.h + 2));
    }
    if (t.vol > 0) {
      c.beginPath();
      c.moveTo(0, g.h + 4);
      for (let i = 0; i <= n; i++) c.lineTo((g.w * i) / n, ys[i]!);
      c.lineTo(g.w, g.h + 4);
      c.closePath();
      c.fillStyle = css(col);
      c.fill();
      // A pale band along the surface and a deeper one near the bottom.
      c.beginPath();
      for (let i = 0; i <= n; i++) c.lineTo((g.w * i) / n, ys[i]!);
      c.lineWidth = 2.4;
      c.lineJoin = 'round';
      c.strokeStyle = css(col, 0.38);
      c.stroke();
    }

    // Splash rings where water landed.
    if (!calm) {
      for (const sp of t.splash) {
        const age = v.time - sp.t;
        if (age < 0 || age > 0.6) continue;
        const sy = g.h - clamp(heightAt({ ...t, g }, sp.x, line, waves), 0, g.h);
        c.beginPath();
        c.ellipse(sp.x, sy, 3 + age * 22, 1 + age * 5, 0, 0, TAU);
        c.lineWidth = 1.6 * (1 - age / 0.6) + 0.3;
        c.strokeStyle = css(sp.c, 0.45);
        c.stroke();
      }
    }

    // Sand: dark and wet.
    c.fillStyle = '#b98a1e';
    c.fillRect(-4, g.h - sandH, g.w + 8, sandH + 4);
    c.fillStyle = '#8f6914';
    for (let i = 0; i < Math.round(g.w / 9); i++) {
      const x = ((i * 37) % 97) / 97 * g.w;
      c.beginPath();
      c.arc(x, g.h - sandH * (0.3 + ((i * 53) % 7) / 12), 0.9, 0, TAU);
      c.fill();
    }

    if (t.vol < capacity(g) * 0.03) drawCrab(c, g, t, v, sandH, calm);

    for (const f of s.fish) if (f.tank === t.id) drawFish(c, f.x, f.y, f.vx, f.c, v, f.id);

    hint(c, s, t, v, g);
  }
  c.restore();

  // Droplets and riding fish, in table space: a stream across the seams.
  for (const d of s.drops) {
    const r = clamp(Math.sqrt(Math.max(d.v, 4)) * 0.42, 1.4, 4.5);
    c.beginPath();
    c.moveTo(d.x - d.vx * 0.025, d.y - d.vy * 0.025);
    c.lineTo(d.x, d.y);
    c.lineWidth = r * 2;
    c.lineCap = 'round';
    c.strokeStyle = css(d.c);
    c.stroke();
    if (d.f >= 0) {
      const f = s.fish.find((x) => x.id === d.f);
      if (f) {
        const q = toLocal(g, d);
        c.save();
        c.translate(g.x, g.y);
        c.rotate((g.r * Math.PI) / 180);
        c.translate(-g.w / 2, -g.h / 2);
        drawFish(c, q.x, q.y, d.vx, f.c, v, f.id, true);
        c.restore();
      }
    }
  }
}

function drawFish(c: Ctx, x: number, y: number, vx: number, col: string, v: View, id: number, flying = false): void {
  const dir = vx < -1 ? -1 : 1;
  const wig = v.reducedMotion ? 0 : Math.sin(v.time * (flying ? 22 : 9) + id) * 0.35;
  c.save();
  c.translate(x, y);
  c.scale(dir, 1);
  c.fillStyle = col;
  // Tail
  c.beginPath();
  c.moveTo(-6, 0);
  c.lineTo(-11, -3.8 + wig * 3);
  c.lineTo(-11, 3.8 + wig * 3);
  c.closePath();
  c.fill();
  // Body
  c.beginPath();
  c.ellipse(0, 0, 7.5, 4, 0, 0, TAU);
  c.fill();
  c.lineWidth = 0.9;
  c.strokeStyle = '#10201f';
  c.stroke();
  c.fillStyle = '#10201f';
  c.beginPath();
  c.arc(4, -1, 0.9, 0, TAU);
  c.fill();
  c.restore();
}

function drawCrab(c: Ctx, g: Geo, t: Tank, v: View, sandH: number, calm: boolean): void {
  const time = calm ? v.time * 0.3 : v.time;
  const x = g.w / 2 + Math.sin(time * 0.6) * g.w * 0.28;
  const y = g.h - sandH - 3.5;
  // Annoyed when its screen is tipped: one claw up, shaking (about 3 times a second at most).
  const cross = Math.abs(t.lean) > 0.25 || t.drag !== null;
  const shake = cross && !calm ? Math.sin(v.time * TAU * 2.5) * 0.35 : 0;
  c.save();
  c.translate(x, y);
  c.strokeStyle = '#10201f';
  c.lineWidth = 0.9;
  c.fillStyle = '#e8391a';
  // legs
  for (const s of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      c.beginPath();
      c.moveTo(s * 3, 1);
      c.lineTo(s * (6 + i * 1.4), 3.5 + Math.sin(time * 8 + i) * (calm ? 0 : 0.5));
      c.stroke();
    }
  }
  // claws
  for (const s of [-1, 1]) {
    const up = cross && s === 1;
    c.save();
    c.translate(s * 5.5, up ? -4 : -1);
    c.rotate(up ? -0.6 + shake : s * 0.3);
    c.beginPath();
    c.ellipse(0, 0, 2.4, 1.8, 0, 0, TAU);
    c.fill();
    c.stroke();
    c.restore();
  }
  // body
  c.beginPath();
  c.ellipse(0, 0, 5, 3.2, 0, 0, TAU);
  c.fill();
  c.stroke();
  // eyes on stalks, frowning when cross
  for (const s of [-1, 1]) {
    c.beginPath();
    c.moveTo(s * 1.6, -2.6);
    c.lineTo(s * 1.9, -5);
    c.stroke();
    c.fillStyle = '#fffaf0';
    c.beginPath();
    c.arc(s * 1.9, -5.4, 1, 0, TAU);
    c.fill();
    c.stroke();
    c.fillStyle = '#10201f';
    c.beginPath();
    c.arc(s * 1.9, -5.3, 0.45, 0, TAU);
    c.fill();
    if (cross) {
      c.beginPath();
      c.moveTo(s * 0.7, -7);
      c.lineTo(s * 2.9, -6.3);
      c.stroke();
    }
    c.fillStyle = '#e8391a';
  }
  c.restore();
}

function hint(c: Ctx, s: PourState, t: Tank, v: View, g: Geo): void {
  let text: string | null = null;
  if (v.devices.length < 2) text = 'Add a screen to pour into';
  else if (!t.poured && v.time - t.born < 40) text = t.tl ? 'Tip towards a screen to pour' : 'Drag the water sideways to pour';
  if (!text) return;
  const size = Math.min(Math.max(4, 17 * v.px), g.h * 0.07, g.w * 0.09);
  c.font = `700 ${size}px Gabarito, system-ui, sans-serif`;
  c.textAlign = 'center';
  c.textBaseline = 'top';
  c.fillStyle = '#10201f';
  c.fillText(text, g.w / 2, Math.max(g.h * 0.16, size * 3), g.w - 8);
  void s;
}
