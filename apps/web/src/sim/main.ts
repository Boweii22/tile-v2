/**
 * The simulator: several pretend devices on one page, each running the real
 * Session over a pretend network whose delay, jitter, loss and clock error
 * can be changed live. Contributors can build and test a world on one computer.
 */
import '../ui/base.css';
import './sim.css';
import {
  BRAND,
  footprint,
  footprintSize,
  MAX_DEVICES,
  onScreen,
  placeBeside,
  realScheduler,
  Session,
  SimRelay,
  type Device,
  type NetConditions,
  type Rotation,
  type Vec,
} from '@tile/core';
import { requestedWorld, WORLDS } from '../worlds.ts';
import { t } from '../i18n/index.ts';
import { ScreenView } from '../runtime/screen.ts';

type Kind = 'phone' | 'tablet' | 'laptop';
const KINDS: Record<Kind, { width: number; height: number; bezel: number }> = {
  phone: { width: 70, height: 150, bezel: 4 },
  tablet: { width: 180, height: 250, bezel: 7 },
  laptop: { width: 300, height: 190, bezel: 6 },
};

interface VDev {
  id: string;
  kind: Kind;
  x: number;
  y: number;
  rotation: Rotation;
  clockError: number;
  session: Session<unknown>;
  view: ScreenView<unknown>;
  el: HTMLDivElement;
  frame: HTMLDivElement;
  canvas: HTMLCanvasElement;
  tag: HTMLDivElement;
  num: HTMLSpanElement;
  state: HTMLSpanElement;
  dim: HTMLDivElement;
  asleep: boolean;
  /** Pretend tilt sensor, degrees (right edge down is positive), or null for none. */
  tilt: number | null;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const tableEl = $<HTMLDivElement>('table');
const worldId = requestedWorld();
const world = WORLDS[worldId]!.world;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

document.title = `${t('sim.title')} · ${BRAND.name}`;
$('title').textContent = `${BRAND.name} ${t('sim.title').toLowerCase()}`;
$('lede').textContent = t(world.tilt ? 'sim.lede.pour' : 'sim.lede');
$('world-label').textContent = t('sim.world');
const worldSel = $<HTMLSelectElement>('world');
for (const id of Object.keys(WORLDS)) {
  const o = document.createElement('option');
  o.value = id;
  o.textContent = t(`sim.world.${id}` as Parameters<typeof t>[0]);
  o.selected = id === worldId;
  worldSel.append(o);
}
worldSel.addEventListener('change', () => {
  // A room runs one world: switching starts a new simulated room.
  const u = new URL(location.href);
  u.searchParams.set('world', worldSel.value);
  location.href = u.toString();
});
$('clock-note').textContent = t('sim.clockNote');
$('kind-label').textContent = t('sim.add');
$('add').textContent = t('sim.add');
const kindSel = $<HTMLSelectElement>('kind');
for (const k of Object.keys(KINDS) as Kind[]) {
  const o = document.createElement('option');
  o.value = k;
  o.textContent = t(`sim.kind.${k}`);
  kindSel.append(o);
}

// ---------- network controls ----------

const cond: NetConditions = { delay: 150, jitter: 20, loss: 0 };
let clockSpread = 800;

function slider(label: string, min: number, max: number, step: number, value: number, fmt: (v: number) => string, on: (v: number) => void, onDone?: () => void): void {
  const wrap = document.createElement('label');
  wrap.className = 'slider';
  const name = document.createElement('span');
  name.textContent = label;
  const out = document.createElement('output');
  out.textContent = fmt(value);
  const input = document.createElement('input');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  input.addEventListener('input', () => {
    const v = Number(input.value);
    out.textContent = fmt(v);
    on(v);
  });
  if (onDone) input.addEventListener('change', onDone);
  wrap.append(name, out, input);
  $('sliders').append(wrap);
}

const ms = (v: number) => t('ms', { n: v });
slider(t('sim.delay'), 0, 500, 10, cond.delay, ms, (v) => (cond.delay = v));
slider(t('sim.jitter'), 0, 100, 5, cond.jitter, ms, (v) => (cond.jitter = v));
slider(t('sim.loss'), 0, 20, 1, cond.loss * 100, (v) => t('percent', { n: v }), (v) => (cond.loss = v / 100));
slider(t('sim.clock'), 0, 3000, 100, clockSpread, (v) => `± ${ms(v)}`, (v) => (clockSpread = v), () => restart());

// ---------- the table ----------

/** CSS px per table mm, and where table (0, 0) sits in the element. */
let k = 2;
let origin: Vec = { x: 0, y: 0 };
let relay = new SimRelay(realScheduler, cond, 500_000 + Math.random() * 1e6);
let devs: VDev[] = [];
let counter = 0;

function fit(): void {
  const r = tableEl.getBoundingClientRect();
  k = Math.max(0.3, Math.min(2.4, (r.width - 60) / 700));
}

function toTable(clientX: number, clientY: number): Vec {
  const r = tableEl.getBoundingClientRect();
  return { x: (clientX - r.left - origin.x) / k, y: (clientY - r.top - origin.y) / k };
}

function deviceOf(v: VDev): Device {
  const spec = KINDS[v.kind];
  return v.session.device ?? { id: v.id, x: v.x, y: v.y, width: spec.width, height: spec.height, rotation: v.rotation, pxPerMm: k, bezel: spec.bezel, joinedAt: 0 };
}

function button(label: string, on: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.className = 'lt';
  b.type = 'button';
  b.textContent = label;
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    on();
  });
  b.addEventListener('pointerdown', (e) => e.stopPropagation());
  return b;
}

function addDevice(kind: Kind, x: number, y: number, rotation: Rotation = 0, clockError?: number): VDev | null {
  if (devs.length >= MAX_DEVICES) {
    announce(t('sim.full'));
    return null;
  }
  const id = `sim${++counter}`;
  const err = clockError ?? (Math.random() * 2 - 1) * clockSpread;
  const spec = KINDS[kind];
  const session = new Session<unknown>({
    transport: relay.connect(id),
    localNow: () => performance.now() + err,
    logic: world,
    screen: { ...spec, pxPerMm: k, x, y, rotation },
    autoPlace: false,
    seed: (Math.random() * 2 ** 31) | 0,
  });
  const el = document.createElement('div');
  el.className = 'vdev';
  el.tabIndex = 0;
  el.setAttribute('role', 'group');
  const frame = document.createElement('div');
  frame.className = `frame ${kind}`;
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  const dim = document.createElement('div');
  dim.className = 'dim';
  dim.hidden = true;
  frame.append(canvas, dim);
  const tag = document.createElement('div');
  tag.className = 'tag';
  const num = document.createElement('span');
  num.className = 'num';
  const state = document.createElement('span');
  state.className = 'state';
  const v: VDev = {
    id,
    kind,
    x,
    y,
    rotation,
    clockError: err,
    session,
    view: new ScreenView(canvas, session, world, () => reduced.matches),
    el,
    frame,
    canvas,
    tag,
    num,
    state,
    dim,
    asleep: false,
    tilt: null,
  };
  tag.append(num, state);
  el.append(frame, tag);
  el.addEventListener('keydown', (e) => keyMove(v, e));
  el.addEventListener('focus', () => select(v));
  tableEl.append(el);
  devs.push(v);
  session.on((e) => {
    if (v !== devs.find((d) => !d.asleep)) return; // announce once, from one screen
    if (e.type === 'joined') announce(t('announce.joined', { n: session.devices.findIndex((d) => d.id === e.id) + 1 }));
    if (e.type === 'left') announce(t('announce.left', { count: session.devices.length }));
  });
  layout(v);
  return v;
}

function layout(v: VDev): void {
  const spec = KINDS[v.kind];
  const b = spec.bezel * k;
  const w = spec.width * k;
  const h = spec.height * k;
  v.el.style.left = `${origin.x + v.x * k}px`;
  v.el.style.top = `${origin.y + v.y * k}px`;
  const f = v.frame.style;
  f.width = `${w + 2 * b}px`;
  f.height = `${h + 2 * b}px`;
  f.borderRadius = `${(v.kind === 'laptop' ? 11 : 18) * (k / 2.2)}px`;
  f.setProperty('--b', `${b}px`);
  f.transform = `translate(-50%, -50%) rotate(${v.rotation}deg)`;
  // The shadow falls the same way on the table whichever way the device is turned.
  const rad = (-v.rotation * Math.PI) / 180;
  const sx = 5 * Math.cos(rad) - 8 * Math.sin(rad);
  const sy = 5 * Math.sin(rad) + 8 * Math.cos(rad);
  f.setProperty('--sx', `${sx.toFixed(1)}px`);
  f.setProperty('--sy', `${sy.toFixed(1)}px`);
  const c = v.canvas.style;
  c.left = c.top = `${b}px`;
  c.width = `${w}px`;
  c.height = `${h}px`;
  c.borderRadius = `${Math.max(3, (v.kind === 'laptop' ? 5 : 12) * (k / 2.2))}px`;
  const fp = footprintSize(deviceOf(v));
  v.tag.style.left = '0px';
  v.tag.style.top = `${-(fp.h / 2 + spec.bezel) * k - 10}px`;
}

function place(v: VDev, x: number, y: number, rotation = v.rotation): void {
  v.x = x;
  v.y = y;
  v.rotation = rotation;
  v.session.setPosition(x, y, rotation);
  layout(v);
}

function turn(v: VDev): void {
  place(v, v.x, v.y, (((v.rotation + 90) % 360) as Rotation));
}

function setSleep(v: VDev, asleep: boolean): void {
  v.asleep = asleep;
  v.session.setVisible(!asleep);
  showSelected();
  v.dim.hidden = !asleep;
  v.dim.textContent = asleep ? t('sim.asleep') : '';
}

function remove(v: VDev): void {
  v.session.leave();
  v.el.remove();
  devs = devs.filter((d) => d !== v);
  if (selected === v) select(null);
}

// ---------- the selected screen's controls ----------

let selected: VDev | null = null;
const selTitle = $('sel-title');
const selTools = $('sel-tools');

function select(v: VDev | null): void {
  if (selected) selected.el.classList.remove('sel');
  selected = v;
  if (v) v.el.classList.add('sel');
  showSelected();
}

function screenNumber(v: VDev): number {
  const list = v.view.frame?.devices ?? v.session.devices;
  return list.findIndex((d) => d.id === v.id) + 1;
}

function showSelected(): void {
  selTools.textContent = '';
  const v = selected;
  if (!v) {
    selTitle.textContent = '';
    const p = document.createElement('p');
    p.textContent = t('sim.pick');
    selTools.append(p);
    return;
  }
  selTitle.textContent = t('sim.selected', { n: screenNumber(v) || '?', kind: t(`sim.kind.${v.kind}`) });
  selTools.append(
    button(t('sim.rotate'), () => turn(v)),
    button(v.asleep ? t('sim.wake') : t('sim.sleep'), () => setSleep(v, !v.asleep)),
    button(t('sim.drop'), () => relay.setOffline(v.id, 2000)),
    button(t('sim.remove'), () => remove(v)),
  );
  if (world.tilt) selTools.append(tiltSlider(v));
}

function tiltSlider(v: VDev): HTMLElement {
  const wrap = document.createElement('label');
  wrap.className = 'slider';
  const name = document.createElement('span');
  name.textContent = t('sim.tilt');
  const out = document.createElement('output');
  const input = document.createElement('input');
  input.type = 'range';
  input.min = '-40';
  input.max = '40';
  input.step = '1';
  input.value = String(v.tilt ?? 0);
  input.setAttribute('aria-label', t('sim.tilt'));
  const show = () => (out.textContent = v.tilt === null ? t('sim.tiltOff') : t('sim.deg', { n: v.tilt }));
  input.addEventListener('input', () => {
    v.tilt = Number(input.value);
    show();
  });
  input.addEventListener('pointerdown', (e) => e.stopPropagation());
  show();
  wrap.append(name, out, input);
  return wrap;
}

function keyMove(v: VDev, e: KeyboardEvent): void {
  if (e.target !== v.el) return;
  const step = e.shiftKey ? 20 : 5;
  const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
  if (d) {
    e.preventDefault();
    place(v, v.x + d[0]!, v.y + d[1]!);
  } else if (e.key === 'r' || e.key === 'R') {
    e.preventDefault();
    turn(v);
  }
}

function restart(): void {
  const specs = devs.map((d) => ({ kind: d.kind, x: d.x, y: d.y, rotation: d.rotation }));
  for (const d of devs) remove(d);
  relay = new SimRelay(realScheduler, cond, 500_000 + Math.random() * 1e6);
  for (const s of specs) addDevice(s.kind, s.x, s.y, s.rotation);
}

$('add').addEventListener('click', () => {
  const kind = kindSel.value as Kind;
  const spec = KINDS[kind];
  const existing = devs.map(deviceOf);
  const p = placeBeside(existing, { id: 'new', x: 0, y: 0, ...spec, rotation: 0, pxPerMm: k, joinedAt: 0 }, 8);
  addDevice(kind, p.x, p.y);
});

// ---------- pointers: touch the glass, or drag a device by its edge ----------

type Grip =
  | { mode: 'touch'; dev: VDev | null; last: Vec }
  | { mode: 'drag'; dev: VDev; from: Vec; x0: number; y0: number };
const grips = new Map<number, Grip>();

/** Topmost device whose glass (or glass plus bezel) is under p. */
function hit(p: Vec, withBezel: boolean): VDev | null {
  for (let i = devs.length - 1; i >= 0; i--) {
    const v = devs[i]!;
    const d = deviceOf(v);
    if (onScreen(d, p, withBezel ? -KINDS[v.kind].bezel : 0)) return v;
  }
  return null;
}

tableEl.addEventListener('pointerdown', (e) => {
  if ((e.target as HTMLElement).closest('button')) return;
  const p = toTable(e.clientX, e.clientY);
  const glass = hit(p, false);
  const edge = glass ? null : hit(p, true);
  if (!glass && !edge) return;
  tableEl.setPointerCapture(e.pointerId);
  e.preventDefault();
  if (glass) {
    grips.set(e.pointerId, { mode: 'touch', dev: glass.asleep ? null : glass, last: p });
    if (!glass.asleep) glass.view.down(e.pointerId, p, e.timeStamp);
  } else if (edge) {
    edge.frame.classList.add('dragging');
    edge.el.focus({ preventScroll: true });
    select(edge);
    grips.set(e.pointerId, { mode: 'drag', dev: edge, from: p, x0: edge.x, y0: edge.y });
  }
});

tableEl.addEventListener('pointermove', (e) => {
  const g = grips.get(e.pointerId);
  if (!g) return;
  const p = toTable(e.clientX, e.clientY);
  if (g.mode === 'drag') {
    place(g.dev, g.x0 + p.x - g.from.x, g.y0 + p.y - g.from.y);
    return;
  }
  // A real finger leaves the glass at the edge; it may land on the next screen.
  const under = hit(p, false);
  const target = under && !under.asleep ? under : null;
  if (g.dev && g.dev !== target) {
    // The move that carries the finger off the glass is itself motion: count
    // it, so a slow frame does not turn a flick into a standstill.
    g.dev.view.move(e.pointerId, p, e.timeStamp);
    g.dev.view.up(e.pointerId, e.timeStamp);
    g.dev = null;
  }
  if (!g.dev && target) {
    g.dev = target;
    target.view.down(e.pointerId, p, e.timeStamp);
  } else if (g.dev) {
    g.dev.view.move(e.pointerId, p, e.timeStamp);
  }
  g.last = p;
});

function release(e: PointerEvent): void {
  const g = grips.get(e.pointerId);
  if (!g) return;
  grips.delete(e.pointerId);
  if (g.mode === 'drag') g.dev.frame.classList.remove('dragging');
  else if (g.dev) g.dev.view.up(e.pointerId, e.timeStamp, e.type === 'pointercancel');
}
tableEl.addEventListener('pointerup', release);
tableEl.addEventListener('pointercancel', release);

// ---------- readouts ----------

const agreeEl = $('agree');
const pastEl = $('past');
const lostEl = $('lost');
const agreeLog: { at: number; v: number }[] = [];
let lastReadout = 0;

function measure(now: number): void {
  const pts: Vec[] = [];
  for (const v of devs) {
    const s = v.view.frame?.state;
    if (!v.asleep && s && world.probe) pts.push(...world.probe(s).slice(0, 1));
  }
  if (pts.length >= 2) {
    let worst = 0;
    for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) worst = Math.max(worst, Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.y - pts[j]!.y));
    agreeLog.push({ at: now, v: worst });
  }
  while (agreeLog.length && agreeLog[0]!.at < now - 2000) agreeLog.shift();
  if (now - lastReadout < 250) return;
  lastReadout = now;
  if (agreeLog.length > 20) {
    const sorted = agreeLog.map((a) => a.v).sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)]!;
    agreeEl.textContent = t('sim.agree', { mm: p95 < 0.1 ? '0.1' : p95.toFixed(1) });
  } else agreeEl.textContent = t('sim.agreeWaiting');
  const lead = devs.find((d) => d.session.isLeader);
  pastEl.textContent = lead ? t('sim.past', { s: (lead.session.renderDelay / 1000).toFixed(2) }) : '';
  lostEl.textContent = t('sim.lostCount', { n: relay.stats.lost, total: relay.stats.sent });
  for (const v of devs) {
    const fr = v.view.frame;
    const list = fr?.devices ?? v.session.devices;
    const n = list.findIndex((d) => d.id === v.id) + 1;
    const leads = v.session.isLeader;
    v.num.textContent = n > 0 ? String(n) : '·';
    v.num.classList.toggle('leads', leads);
    v.state.textContent = relay.isOffline(v.id) ? t('sim.offline') : leads ? t('sim.leads') : '';
    v.el.setAttribute('aria-label', t('sim.deviceLabel', { kind: t(`sim.kind.${v.kind}`), n: n || '?' }));
  }
  if (selected) selTitle.textContent = t('sim.selected', { n: screenNumber(selected) || '?', kind: t(`sim.kind.${selected.kind}`) });
}

let announceT = 0;
function announce(msg: string): void {
  const el = $('announce');
  el.textContent = msg;
  clearTimeout(announceT);
  announceT = window.setTimeout(() => (el.textContent = ''), 4000);
}

// ---------- loop ----------

function loop(now: number): void {
  requestAnimationFrame(loop);
  const dpr = Math.min(2, devicePixelRatio || 1);
  for (const v of devs) {
    if (v.asleep) continue;
    if (v.tilt !== null) v.session.tilt({ x: Math.sin((v.tilt * Math.PI) / 180), y: 0 });
    const spec = KINDS[v.kind];
    v.view.render(spec.width * k, spec.height * k, dpr, now);
  }
  measure(now);
}

function start(): void {
  fit();
  // A phone, a tablet on its side, and a laptop, with real gaps between.
  // Table mm run from x 0 to 664 and y 0 to 190; centre that in the element.
  const r = tableEl.getBoundingClientRect();
  origin = { x: Math.max(30, (r.width - 664 * k) / 2), y: Math.max(70, (r.height - 190 * k) / 2 + 20) };
  const phone = addDevice('phone', 35, 85);
  const tablet = addDevice('tablet', 35 + 35 + 4 + 10 + 7 + 125, 85, 90);
  if (phone && tablet) addDevice('laptop', 216 + 125 + 7 + 10 + 6 + 150, 95);
  showSelected();
  requestAnimationFrame(loop);
}

new ResizeObserver(() => {
  fit();
  for (const v of devs) layout(v);
}).observe(tableEl);

/** For the browser tests: read-only peeks at the simulation. */
declare global {
  interface Window {
    __sim?: {
      agreement(): number | null;
      leaders(): string[];
      count(): number;
      setConditions(c: Partial<NetConditions>): void;
      fishOn(): (number | null)[];
      remove(i: number): void;
      kill(i: number): void;
      footprints(): { id: string; x: number; y: number; w: number; h: number }[];
      state(i: number): unknown;
      toPage(p: Vec): Vec;
      tilt(i: number, deg: number | null): void;
      select(i: number): void;
    };
  }
}
window.__sim = {
  agreement() {
    if (agreeLog.length < 20) return null;
    const s = agreeLog.map((a) => a.v).sort((a, b) => a - b);
    return s[Math.floor(s.length * 0.95)]!;
  },
  leaders: () => devs.map((d) => d.view.frame?.leader ?? '?'),
  count: () => devs.length,
  setConditions: (c) => Object.assign(cond, c),
  fishOn: () =>
    devs.map((v) => {
      const s = v.view.frame?.state;
      const p = s && world.probe ? world.probe(s)[0] : undefined;
      if (!p) return null;
      const i = devs.findIndex((d) => onScreen(deviceOf(d), p));
      return i;
    }),
  remove: (i) => {
    const v = devs[i];
    if (v) remove(v);
  },
  kill: (i) => {
    // Vanish without saying goodbye: stop ticking and drop off the relay.
    const v = devs[i];
    if (!v) return;
    v.el.remove();
    devs = devs.filter((d) => d !== v);
    relay.setOffline(v.id, 1e9);
  },
  footprints: () => devs.map((v) => ({ id: v.id, ...footprint(deviceOf(v)) })),
  state: (i) => JSON.parse(JSON.stringify(devs[i]?.view.frame?.state ?? null)),
  tilt: (i, deg) => {
    const v = devs[i];
    if (!v) return;
    v.tilt = deg;
    if (deg === null) v.session.tilt(null);
  },
  select: (i) => select(devs[i] ?? null),
  toPage: (p) => {
    const r = tableEl.getBoundingClientRect();
    return { x: r.left + origin.x + p.x * k, y: r.top + origin.y + p.y * k };
  },
};

start();
