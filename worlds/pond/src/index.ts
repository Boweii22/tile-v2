/**
 * Pond: one large koi with three small followers, food, ripples and lily pads
 * that can be dragged and flicked between screens.
 *
 * The drawing is ported from the original single-file demo. The demo measured
 * in CSS pixels; here everything is table millimetres. U converts the demo's
 * numbers, so the shapes stay exactly as they were designed.
 */
import {
  clamp,
  defineWorld,
  glideAt,
  glideDone,
  glideRest,
  lerp,
  lerpAngle,
  smooth,
  TAU,
  type Ctx,
  type Device,
  type Glide,
  type Table,
  type TouchEvent,
  type Vec,
  type View,
} from '@tile/sdk';

/** One demo pixel, in mm. */
const U = 0.25;
const SPEED = 165 * U; // mm/s
const TURN = 1.9; // rad/s
const RIPPLE_SPEED = 330 * U; // mm/s
const RIPPLE_LIFE = 2.4; // s
const TAP_SLOP = 4; // mm a finger may wander and still count as a tap
const MAX_FLICK = 1200; // mm/s

export interface Fish {
  x: number;
  y: number;
  a: number;
}
export interface Food {
  key: string;
  x: number;
  y: number;
}
export interface Ripple {
  key: string;
  x: number;
  y: number;
  /** Start, shared seconds. */
  t: number;
  /** Strength (1 = a tap). */
  k: number;
}
export interface Pad {
  x: number;
  y: number;
  r: number;
  /** Pointer holding it, or null. */
  owner: string | null;
  /** When the owner grabbed it (earliest grab wins a tie). */
  grabT: number;
  ox: number;
  oy: number;
  glide: Glide | null;
}
interface Ptr {
  x: number;
  y: number;
  pad: number;
  moved: boolean;
  t: number;
}
export interface PondState {
  fish: Fish;
  aim: { x: number; y: number; eat: boolean } | null;
  at: string | null;
  food: Food[];
  ripples: Ripple[];
  pads: Pad[];
  ptrs: Record<string, Ptr>;
}

// ---------- simulation (leader only) ----------

function deviceSpot(d: Device, fx: number, fy: number): Vec {
  // A point at a fraction of the screen, in the device's own axes, on the table.
  const r = (d.rotation * Math.PI) / 180;
  const lx = (fx - 0.5) * d.width;
  const ly = (fy - 0.5) * d.height;
  return { x: d.x + Math.cos(r) * lx - Math.sin(r) * ly, y: d.y + Math.sin(r) * lx + Math.cos(r) * ly };
}

function pick(s: PondState, table: Table<PondState>): void {
  const devs = table.devices;
  if (devs.length === 0) return;
  const others = devs.length > 1 ? devs.filter((d) => d.id !== s.at) : devs;
  const d = others[Math.floor(table.random() * others.length)] ?? devs[0]!;
  s.at = d.id;
  const p = deviceSpot(d, 0.5 + (table.random() - 0.5) * 0.56, 0.5 + (table.random() - 0.5) * 0.56);
  s.aim = { x: p.x, y: p.y, eat: false };
}

function swim(s: PondState, dt: number, table: Table<PondState>): void {
  const f = s.fish;
  const meal = s.food[0];
  if (meal) s.aim = { x: meal.x, y: meal.y, eat: true };
  else if (!s.aim || s.aim.eat || !table.devices.some((d) => d.id === s.at)) pick(s, table);
  const aim = s.aim;
  if (!aim) return;
  const dx = aim.x - f.x;
  const dy = aim.y - f.y;
  if (Math.hypot(dx, dy) < (aim.eat ? 46 : 105) * U) {
    if (aim.eat && meal) {
      s.ripples.push({ key: `eat@${meal.key}`, x: meal.x, y: meal.y, t: table.time, k: 0.4 });
      s.food.shift();
      s.aim = null;
    } else pick(s, table);
    return;
  }
  let t = Math.atan2(dy, dx) - f.a;
  t = Math.atan2(Math.sin(t), Math.cos(t));
  f.a += clamp(t, -TURN * dt, TURN * dt) * (aim.eat ? 1.7 : 1);
  const v = SPEED * (aim.eat ? 1.25 : 1);
  f.x += Math.cos(f.a) * v * dt;
  f.y += Math.sin(f.a) * v * dt;
}

function onAnyScreen(table: Table<PondState>, p: Vec, inset: number): boolean {
  const q = table.nearestScreen(p, inset);
  return Math.hypot(q.x - p.x, q.y - p.y) < 0.01;
}

function release(pad: Pad, x: number, y: number, vx: number, vy: number, t0: number, table: Table<PondState>): void {
  const sp = Math.hypot(vx, vy);
  if (sp > MAX_FLICK) {
    vx *= MAX_FLICK / sp;
    vy *= MAX_FLICK / sp;
  }
  const rest = glideRest(x, y, vx, vy);
  // Nothing may come to rest in a gap: it drifts onto the nearest screen.
  const r = table.nearestScreen(rest, pad.r * 0.7);
  pad.glide = { x0: x, y0: y, vx, vy, rx: r.x, ry: r.y, t0 };
  pad.owner = null;
  pad.x = x;
  pad.y = y;
}

// ---------- drawing (every screen) ----------

const WID = [0.05, 0.62, 0.9, 1, 1, 0.96, 0.86, 0.72, 0.56, 0.4, 0.27, 0.19];

interface KoiShape {
  body: Path2D;
  spot: Path2D[];
  fin: Path2D;
  tail: Path2D;
  col: string;
  eye: [number, number][];
  e: number;
  len: number;
}

/** Sample points at distances along the trail behind the head. */
function along(trail: Vec[], head: Vec, ds: number[]): Vec[] {
  const o: Vec[] = [];
  let p = head;
  let c = 0;
  let i = 0;
  for (const d of ds) {
    while (i < trail.length - 1) {
      const q = trail[i]!;
      const l = Math.hypot(q.x - p.x, q.y - p.y);
      if (c + l >= d) break;
      c += l;
      p = q;
      i++;
    }
    const q = trail[i] ?? p;
    const l = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    const k = clamp((d - c) / l, 0, 1);
    o.push({ x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k });
  }
  return o;
}

function koi(trail: Vec[], head: Vec, clock: number, lag: number, len: number, side: number, col: string, spots: number[][], still: boolean): KoiShape {
  const n = WID.length;
  const step = len / (n - 1);
  const P = along(trail, head, WID.map((_, i) => lag + i * step));
  const w = len * 0.125;
  const phase = lag / U;
  const wave = still ? 0 : 1;
  const f = P.map((p, i) => {
    const a = P[Math.max(0, i - 1)]!;
    const b = P[Math.min(n - 1, i + 1)]!;
    const an = Math.atan2(a.y - b.y, a.x - b.x);
    const wig = Math.sin(clock * 7 - i * 0.55 + phase) * len * 0.0042 * i * wave + side;
    const nx = -Math.sin(an);
    const ny = Math.cos(an);
    return { x: p.x + nx * wig, y: p.y + ny * wig, nx, ny, an };
  });
  const hull = (a: number, b: number, l: number, r: number): Path2D => {
    const z = new Path2D();
    const L: [number, number][] = [];
    const R: [number, number][] = [];
    for (let i = a; i <= b; i++) {
      const e = b - a < n - 1 && (i === a || i === b) ? 0.55 : 1;
      const q = f[i]!;
      const wi = WID[i]!;
      L.push([q.x + q.nx * w * wi * l * e, q.y + q.ny * w * wi * l * e]);
      R.unshift([q.x - q.nx * w * wi * r * e, q.y - q.ny * w * wi * r * e]);
    }
    const A = [...L, ...R];
    const first = A[0]!;
    const last = A[A.length - 1]!;
    z.moveTo((first[0] + last[0]) / 2, (first[1] + last[1]) / 2);
    A.forEach((q, i) => {
      const m = A[(i + 1) % A.length]!;
      z.quadraticCurveTo(q[0], q[1], (q[0] + m[0]) / 2, (q[1] + m[1]) / 2);
    });
    z.closePath();
    return z;
  };
  type F = (typeof f)[number];
  const loc = (q: F, x: number, y: number): [number, number] => [q.x + Math.cos(q.an) * x + q.nx * y, q.y + Math.sin(q.an) * x + q.ny * y];
  const fin = new Path2D();
  const flap = still ? 0 : Math.sin(clock * 3 + phase) * 0.05;
  for (const s of [1, -1]) {
    const q = f[3]!;
    fin.moveTo(...loc(q, len * 0.05, s * w * 0.8));
    fin.quadraticCurveTo(...loc(q, -len * 0.02, s * len * (0.27 + flap)), ...loc(q, -len * 0.15, s * len * (0.23 + flap)));
    fin.quadraticCurveTo(...loc(q, -len * 0.1, s * len * 0.12), ...loc(q, -len * 0.06, s * w * 0.75));
    fin.closePath();
  }
  const t = f[n - 1]!;
  const sw = still ? 0 : Math.sin(clock * 7 - 6 + phase) * len * 0.05;
  const tail = new Path2D();
  tail.moveTo(...loc(t, len * 0.03, 0));
  tail.quadraticCurveTo(...loc(t, -len * 0.1, len * 0.05 + sw), ...loc(t, -len * 0.27, len * 0.12 + sw));
  tail.quadraticCurveTo(...loc(t, -len * 0.17, sw), ...loc(t, -len * 0.25, -len * 0.1 + sw));
  tail.quadraticCurveTo(...loc(t, -len * 0.1, -len * 0.05 + sw), ...loc(t, len * 0.03, 0));
  const h = f[1]!;
  return {
    body: hull(0, n - 1, 1, 1),
    spot: spots.map((q) => hull(q[0]!, q[1]!, q[2]!, q[3]!)),
    fin,
    tail,
    col,
    eye: [1, -1].map((s) => loc(h, -len * 0.005, s * w * 0.42)),
    e: len * 0.013,
    len,
  };
}

/** The fish's recent path, kept per screen. Rebuilt from the drawn head each frame. */
function trailOf(memo: Record<string, unknown>, head: Fish): Vec[] {
  let trail = memo.trail as Vec[] | undefined;
  const seed = () => {
    trail = [];
    for (let i = 0; i < 260; i++) trail.push({ x: head.x - Math.cos(head.a) * i * 0.75, y: head.y - Math.sin(head.a) * i * 0.75 });
    memo.trail = trail;
  };
  if (!trail || trail.length === 0) seed();
  const p = trail![0]!;
  const d = Math.hypot(head.x - p.x, head.y - p.y);
  if (d > 150) seed();
  else if (d > 0.6) {
    trail!.unshift({ x: head.x, y: head.y });
    if (trail!.length > 260) trail!.length = 260;
  }
  return trail!;
}

function drawWater(c: Ctx, v: View): void {
  const r = v.rect;
  c.fillStyle = '#0b6a68';
  c.fillRect(r.x - 1, r.y - 1, r.w + 2, r.h + 2);
  if (v.detail < 0.3) return;
  const g = 150 * U;
  const clock = v.reducedMotion ? 0 : v.time;
  c.lineWidth = 5 * U;
  c.strokeStyle = 'rgba(150,236,214,.13)';
  const pts = v.detail < 0.6 ? 6 : 10;
  for (let i = Math.floor(r.x / g) - 1; i <= (r.x + r.w) / g + 1; i++) {
    for (let j = Math.floor(r.y / g) - 1; j <= (r.y + r.h) / g + 1; j++) {
      const s = i * 12.9 + j * 78.2;
      const X = (i + 0.5) * g;
      const Y = (j + 0.5) * g;
      const Q: [number, number][] = [];
      for (let k = 0; k < pts; k++) {
        const a = (k / pts) * TAU;
        const R = g * (0.52 + 0.12 * Math.sin(a * 3 + s + clock * 0.8) + 0.08 * Math.sin(a * 2 - clock * 0.6 + s * 2));
        Q.push([X + Math.cos(a) * R, Y + Math.sin(a) * R]);
      }
      const last = Q[pts - 1]!;
      const first = Q[0]!;
      c.beginPath();
      c.moveTo((last[0] + first[0]) / 2, (last[1] + first[1]) / 2);
      for (let k = 0; k < pts; k++) {
        const u = Q[k]!;
        const w = Q[(k + 1) % pts]!;
        c.quadraticCurveTo(u[0], u[1], (u[0] + w[0]) / 2, (u[1] + w[1]) / 2);
      }
      c.stroke();
    }
  }
}

function drawPad(c: Ctx, p: Vec, R: number, i: number, clock: number): void {
  const a = i * 2.1 + Math.sin(clock * 0.5 + i) * 0.08;
  c.fillStyle = 'rgba(3,45,44,.4)';
  c.beginPath();
  c.arc(p.x + 9 * U, p.y + 12 * U, R, 0, TAU);
  c.fill();
  c.save();
  c.translate(p.x, p.y);
  c.rotate(a);
  c.fillStyle = '#3fae5a';
  c.beginPath();
  c.moveTo(R * 0.12, 0);
  c.arc(0, 0, R, 0.24, TAU - 0.24);
  c.closePath();
  c.fill();
  c.strokeStyle = '#2b8547';
  c.lineWidth = 2.5 * U;
  for (let k = 1; k < 9; k++) {
    const b = (k / 9) * TAU;
    c.beginPath();
    c.moveTo(0, 0);
    c.lineTo(Math.cos(b) * R * 0.8, Math.sin(b) * R * 0.8);
    c.stroke();
  }
  if (i === 1) {
    // The lotus.
    for (const [m, col, q] of [
      [8, '#ff9ab8', 0.5],
      [7, '#ffd3df', 0.33],
    ] as const) {
      for (let k = 0; k < m; k++) {
        c.save();
        c.rotate((k / m) * TAU);
        c.fillStyle = col;
        c.beginPath();
        c.ellipse(R * q * 0.7, 0, R * q * 0.62, R * q * 0.3, 0, 0, TAU);
        c.fill();
        c.restore();
      }
    }
    c.fillStyle = '#ffd23f';
    c.beginPath();
    c.arc(0, 0, R * 0.13, 0, TAU);
    c.fill();
  }
  c.restore();
}

function drawRipple(c: Ctx, p: Ripple, now: number): void {
  const t = now - p.t;
  if (t < 0 || t > RIPPLE_LIFE) return;
  const a = 1 - t / RIPPLE_LIFE;
  for (let k = 0; k < 3; k++) {
    const R = (t - k * 0.16) * RIPPLE_SPEED * p.k;
    if (R <= 0) continue;
    c.strokeStyle = `rgba(255,255,255,${0.6 * a * a * (1 - k * 0.25)})`;
    c.lineWidth = (4 - k) * U;
    c.beginPath();
    c.arc(p.x, p.y, R, 0, TAU);
    c.stroke();
  }
}

interface LocalMemo {
  downs: Record<string, { time: number; x: number; y: number; pad: number }>;
  drags: Record<string, { pad: number; ox: number; oy: number; last: Vec }>;
  flings: Record<number, { g: Glide }>;
  taps: { key: string; x: number; y: number; t: number }[];
  src: Record<number, string>;
  /** Pending events already handled, so each is predicted once. */
  done: Record<string, number>;
}

function local(memo: Record<string, unknown>): LocalMemo {
  if (!memo.pond) memo.pond = { downs: {}, drags: {}, flings: {}, taps: [], src: {}, done: {} } satisfies LocalMemo;
  return memo.pond as LocalMemo;
}

function hitPad(pads: readonly Pad[], x: number, y: number): number {
  for (let i = pads.length - 1; i >= 0; i--) {
    const p = pads[i]!;
    if (Math.hypot(p.x - x, p.y - y) < Math.max(p.r, 9) + 4) return i;
  }
  return -1;
}

const tapKey = (pointer: string, downTime: number) => `${pointer}@${Math.round(downTime * 1000)}`;

/**
 * Local prediction, so this screen answers a finger within one frame instead
 * of waiting for the leader's round trip: a tap shows its ripple at once, and
 * a dragged pad sits under the finger. When the shared state catches up the
 * prediction hands over without a jump.
 */
function predict(state: PondState, v: View, L: LocalMemo): void {
  for (const [k, at] of Object.entries(L.done)) if (v.now - at > 5) delete L.done[k];
  for (const e of v.pending) {
    const id = `${e.pointer}/${e.kind}/${e.time}`;
    if (L.done[id] !== undefined) continue;
    L.done[id] = v.now;
    if (e.kind === 'down') {
      L.downs[e.pointer] = { time: e.time, x: e.x, y: e.y, pad: hitPad(state.pads, e.x, e.y) };
    }
    if (e.kind === 'up' || e.kind === 'cancel') {
      const d = L.downs[e.pointer];
      if (d && d.pad < 0 && e.kind === 'up' && Math.hypot(e.x - d.x, e.y - d.y) < TAP_SLOP) {
        const key = tapKey(e.pointer, d.time);
        if (!L.taps.some((t) => t.key === key)) L.taps.push({ key, x: e.x, y: e.y, t: e.time });
      }
      const drag = L.drags[e.pointer];
      if (drag && e.kind === 'up') {
        let vx = e.vx;
        let vy = e.vy;
        const sp = Math.hypot(vx, vy);
        if (sp > MAX_FLICK) {
          vx *= MAX_FLICK / sp;
          vy *= MAX_FLICK / sp;
        }
        const x0 = e.x + drag.ox;
        const y0 = e.y + drag.oy;
        const r = v.nearestScreen(glideRest(x0, y0, vx, vy), (state.pads[drag.pad]?.r ?? 10) * 0.7);
        L.flings[drag.pad] = { g: { x0, y0, vx, vy, rx: r.x, ry: r.y, t0: e.time } };
      }
      delete L.drags[e.pointer];
      delete L.downs[e.pointer];
    }
  }
  for (const t of v.touches) {
    const d = L.downs[t.pointer];
    if (!L.drags[t.pointer] && d && d.pad >= 0) {
      const p = state.pads[d.pad];
      if (p) L.drags[t.pointer] = { pad: d.pad, ox: p.x - d.x, oy: p.y - d.y, last: { x: t.x, y: t.y } };
    }
    const drag = L.drags[t.pointer];
    if (drag) drag.last = { x: t.x, y: t.y };
  }
  // Someone else grabbed it first (earliest touch wins): let go of our version.
  for (const [ptr, drag] of Object.entries(L.drags)) {
    const owner = state.pads[drag.pad]?.owner;
    const mineStillPending = v.pending.some((e) => e.pointer === ptr && e.kind === 'down');
    if (owner && owner !== ptr && !mineStillPending) delete L.drags[ptr];
  }
  const latest = v.latest as PondState | null;
  L.taps = L.taps.filter((t) => v.now - t.t < RIPPLE_LIFE && !(latest && latest.ripples.some((r) => r.key === t.key)));
}

function padPosition(state: PondState, i: number, v: View, L: LocalMemo): { p: Vec; src: string } {
  for (const d of Object.values(L.drags)) if (d.pad === i) return { p: { x: d.last.x + d.ox, y: d.last.y + d.oy }, src: 'drag' };
  const fl = L.flings[i];
  if (fl) {
    const latest = v.latest as PondState | null;
    const shared = latest?.pads[i]?.glide;
    const g = shared && Math.abs(shared.t0 - fl.g.t0) < 0.002 ? shared : fl.g;
    const age = v.now - g.t0;
    const drawn = state.pads[i]?.glide;
    const caughtUp = age >= v.delay * 2 && !!drawn && Math.abs(drawn.t0 - g.t0) < 0.002;
    if (!caughtUp && age < 4) {
      // Run this glide on a clock that starts at the finger and slows to half
      // speed until it meets the shared timeline (now − delay). Then hand over.
      const t = v.now - Math.min(v.delay, age * 0.5);
      return { p: glideAt(g, t), src: 'fling' };
    }
    delete L.flings[i];
  }
  const p = state.pads[i]!;
  return { p: { x: p.x, y: p.y }, src: 'state' };
}

// ---------- the world ----------

export default defineWorld<PondState>({
  id: 'pond',
  title: 'Pond',

  setup(table) {
    const devs = table.devices;
    const on = (i: number, fx: number, fy: number): Vec => {
      const d = devs[i % Math.max(1, devs.length)];
      return d ? deviceSpot(d, fx, fy) : { x: 0, y: 0 };
    };
    const start = on(0, 0.35, 0.5);
    const pads: Pad[] = (
      [
        [0, 0.24, 0.72, 62],
        [1, 0.78, 0.3, 78],
        [2, 0.7, 0.84, 50],
      ] as const
    ).map(([i, fx, fy, r]) => {
      const p = on(i, fx, fy);
      return { x: p.x, y: p.y, r: r * U, owner: null, grabT: 0, ox: 0, oy: 0, glide: null };
    });
    return { fish: { x: start.x, y: start.y, a: -0.2 }, aim: null, at: null, food: [], ripples: [], pads, ptrs: {} };
  },

  step(s, dt, table) {
    swim(s, dt, table);
    s.ripples = s.ripples.filter((r) => table.time - r.t < RIPPLE_LIFE);
    for (const p of s.pads) {
      if (p.owner) continue;
      if (p.glide) {
        const q = glideAt(p.glide, table.time);
        p.x = q.x;
        p.y = q.y;
        if (glideDone(p.glide, table.time)) {
          p.x = p.glide.rx;
          p.y = p.glide.ry;
          p.glide = null;
        }
      } else if (!onAnyScreen(table, p, p.r * 0.7)) {
        // Its screen left the table: drift to one that is still here.
        release(p, p.x, p.y, 0, 0, table.time, table);
      }
    }
  },

  onTouch(e: TouchEvent, s, table) {
    if (e.kind === 'down') {
      // Hit-test against what the person was looking at, not the newer state.
      const seen = table.stateAt(e.seen) ?? s;
      const i = hitPad(seen.pads, e.x, e.y);
      const pad = s.pads[i];
      const seenPad = seen.pads[i];
      if (pad && seenPad) {
        const free = !pad.owner || e.time < pad.grabT; // earliest grab wins
        if (free) {
          pad.owner = e.pointer;
          pad.grabT = e.time;
          pad.ox = seenPad.x - e.x;
          pad.oy = seenPad.y - e.y;
          pad.glide = null;
          pad.x = e.x + pad.ox;
          pad.y = e.y + pad.oy;
        }
        s.ptrs[e.pointer] = { x: e.x, y: e.y, pad: free ? i : -2, moved: false, t: e.time };
      } else {
        s.ptrs[e.pointer] = { x: e.x, y: e.y, pad: -1, moved: false, t: e.time };
      }
      return;
    }
    const ptr = s.ptrs[e.pointer];
    if (!ptr) return;
    if (Math.hypot(e.x - ptr.x, e.y - ptr.y) > TAP_SLOP) ptr.moved = true;
    const pad = ptr.pad >= 0 ? s.pads[ptr.pad] : undefined;
    const held = pad && pad.owner === e.pointer ? pad : undefined;
    if (e.kind === 'move') {
      if (held) {
        held.x = e.x + held.ox;
        held.y = e.y + held.oy;
      }
      return;
    }
    // up or cancel
    delete s.ptrs[e.pointer];
    if (held) {
      release(held, e.x + held.ox, e.y + held.oy, e.kind === 'up' ? e.vx : 0, e.kind === 'up' ? e.vy : 0, e.time, table);
    } else if (e.kind === 'up' && ptr.pad === -1 && !ptr.moved) {
      s.ripples.push({ key: tapKey(e.pointer, ptr.t), x: e.x, y: e.y, t: e.time, k: 1 });
      if (s.ripples.length > 14) s.ripples.shift();
      if (s.food.length < 6) s.food.push({ key: tapKey(e.pointer, ptr.t), x: e.x, y: e.y });
    }
  },

  blend(a, b, f) {
    return {
      ...b,
      fish: { x: lerp(a.fish.x, b.fish.x, f), y: lerp(a.fish.y, b.fish.y, f), a: lerpAngle(a.fish.a, b.fish.a, f) },
      pads: b.pads.map((p, i) => {
        const q = a.pads[i];
        return q ? { ...p, x: lerp(q.x, p.x, f), y: lerp(q.y, p.y, f) } : p;
      }),
    };
  },

  probe(s) {
    return [{ x: s.fish.x, y: s.fish.y }];
  },

  draw(c, s, v) {
    const L = local(v.memo);
    predict(s, v, L);
    const still = v.reducedMotion;
    const clock = still ? 0 : v.time;
    const trail = trailOf(v.memo, s.fish);
    const head = { x: s.fish.x, y: s.fish.y };
    const school = [
      koi(trail, head, clock, 330 * U, 70 * U, 46 * U, '#ff8a3c', [], still),
      koi(trail, head, clock, 270 * U, 78 * U, -52 * U, '#fff6ea', [[2, 5, 1, 0.2]], still),
      koi(trail, head, clock, 210 * U, 64 * U, 40 * U, '#e8391a', [], still),
      koi(trail, head, clock, 0, 190 * U, 0, '#fffaf0', [
        [1, 3, 1, 0.75],
        [4, 7, 0.95, 0.35],
        [8, 10, 0.6, 1],
      ], still),
    ];

    drawWater(c, v);
    for (const f of school) {
      c.save();
      c.translate(10 * U + f.len * 0.05, 14 * U + f.len * 0.07);
      c.fillStyle = 'rgba(3,45,44,.42)';
      c.fill(f.body);
      c.fill(f.tail);
      c.fill(f.fin);
      c.restore();
    }
    for (const f of school) {
      c.globalAlpha = 0.78;
      c.fillStyle = f.col;
      c.fill(f.fin);
      c.fill(f.tail);
      c.globalAlpha = 1;
      c.fill(f.body);
      c.fillStyle = '#e8391a';
      for (const p of f.spot) c.fill(p);
      c.fillStyle = '#10201f';
      for (const e of f.eye) {
        c.beginPath();
        c.arc(e[0], e[1], f.e, 0, TAU);
        c.fill();
      }
    }

    // Food: the shared state's, plus this screen's own taps not in it yet.
    c.fillStyle = '#ffd23f';
    const foods: Vec[] = [...s.food];
    for (const t of L.taps) if (!s.food.some((f) => f.key === t.key)) foods.push(t);
    for (const f of foods) {
      c.beginPath();
      c.arc(f.x, f.y, 8 * U, 0, TAU);
      c.fill();
    }

    // Ripples run on the present clock, from the newest state, so a ripple is
    // the same size on every screen at the same instant and crosses seams truly.
    const latest = (v.latest as PondState | null) ?? s;
    for (const r of latest.ripples) drawRipple(c, r, v.now);
    for (const t of L.taps) if (!latest.ripples.some((r) => r.key === t.key)) drawRipple(c, { ...t, k: 1 }, v.now);

    for (let i = 0; i < s.pads.length; i++) {
      const pad = s.pads[i]!;
      const { p, src } = padPosition(s, i, v, L);
      const changed = L.src[i] !== undefined && L.src[i] !== src;
      L.src[i] = src;
      const shown = smooth(v.memo, `pad${i}`, p, v.now, changed);
      drawPad(c, shown, pad.r, i, clock);
    }
  },
});
