/**
 * Wire protocol. Every message that arrives from the network is untrusted:
 * it is checked here against a schema and dropped if malformed, oversized or
 * too frequent. Text is only ever treated as text.
 */
import { isRotation, type Device } from './geometry.ts';

export const PROTOCOL_VERSION = 1;
export const MAX_DEVICES = 24;
/** Largest message accepted, in characters of JSON. Snapshots are the biggest. */
export const MAX_MESSAGE = 256 * 1024;

export type PointerKind = 'down' | 'move' | 'up' | 'cancel';

/** One touch input. Positions are table mm; times are shared ms. */
export interface InputItem {
  /** Per-device sequence number. */
  q: number;
  k: PointerKind;
  /** Pointer number on the sending device. */
  p: number;
  x: number;
  y: number;
  /** When it happened, shared ms. */
  at: number;
  /** The render time of the frame the person was looking at, shared ms. */
  seen: number;
  /** Velocity, mm/s. */
  vx: number;
  vy: number;
}

export interface DevMsg {
  t: 'dev';
  dev: Device;
  /** Page visible (not asleep or in a background tab). */
  vis: boolean;
  /** Holds a copy of the world state, so it may lead. */
  has: boolean;
  /** Render delay this device needs, ms. */
  need: number;
}

export interface SnapMsg {
  t: 'snap';
  /** Simulation time of this state, shared ms. */
  s: number;
  /** Room-wide render delay, ms. */
  delay: number;
  /** Random generator state. */
  rng: number;
  /** Highest input sequence applied, per device. */
  acks: Record<string, number>;
  /** World state: plain JSON, checked by shape only. */
  w: unknown;
}

export interface InputMsg {
  t: 'in';
  items: InputItem[];
}

export interface PlaceMsg {
  t: 'place';
  id: string;
  x: number;
  y: number;
  rotation: Device['rotation'];
}

export interface ByeMsg {
  t: 'bye';
}

/** "I have the arrange map open": every screen shows its big number. */
export interface HintMsg {
  t: 'hint';
  arrange: boolean;
}

/**
 * Which way gravity pulls across this screen, as fractions of g in the
 * screen's own axes (x right, y down). Sent while tilt is on; the newest wins,
 * so a lost one is simply replaced by the next.
 */
export interface TiltMsg {
  t: 'tilt';
  x: number;
  y: number;
}

/** Messages between devices (relayed or peer to peer). */
export type PeerMsg = DevMsg | SnapMsg | InputMsg | PlaceMsg | ByeMsg | HintMsg | TiltMsg;

/** Clock ping, device → relay. */
export interface PingMsg {
  t: 'ping';
  id: number;
  t0: number;
}

/** Clock reply, relay → device. */
export interface PongMsg {
  t: 'pong';
  id: number;
  t0: number;
  ts: number;
}

// ---------- small checkers ----------

const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const isId = (v: unknown): v is string => typeof v === 'string' && ID_RE.test(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown, lo = -1e7, hi = 1e7): v is number => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const time = (v: unknown): v is number => num(v, -1e13, 1e13);
const int = (v: unknown, lo = 0, hi = 2 ** 31): v is number => num(v, lo, hi) && Number.isInteger(v);

/**
 * Accept only plain JSON (no prototypes, no huge nesting, finite numbers,
 * bounded strings). The world decides what it means; this only bounds it.
 */
export function isPlainJson(v: unknown, budget = { nodes: 20_000 }, depth = 0): boolean {
  if (--budget.nodes < 0 || depth > 10) return false;
  if (v === null || typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v === 'string') return v.length <= 2_000;
  if (Array.isArray(v)) return v.length <= 5_000 && v.every((x) => isPlainJson(x, budget, depth + 1));
  if (isObj(v)) {
    if (Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null) return false;
    for (const k of Object.keys(v)) {
      if (k.length > 64 || k === '__proto__' || k === 'constructor' || k === 'prototype') return false;
      if (!isPlainJson(v[k], budget, depth + 1)) return false;
    }
    return true;
  }
  return false;
}

export function isDevice(v: unknown): v is Device {
  return (
    isObj(v) &&
    isId(v.id) &&
    num(v.x, -1e5, 1e5) &&
    num(v.y, -1e5, 1e5) &&
    num(v.width, 10, 3000) &&
    num(v.height, 10, 3000) &&
    isRotation(v.rotation) &&
    num(v.pxPerMm, 0.5, 40) &&
    num(v.bezel, 0, 60) &&
    time(v.joinedAt)
  );
}

function isInput(v: unknown): v is InputItem {
  return (
    isObj(v) &&
    int(v.q, 0) &&
    (v.k === 'down' || v.k === 'move' || v.k === 'up' || v.k === 'cancel') &&
    int(v.p, 0, 1e6) &&
    num(v.x, -1e5, 1e5) &&
    num(v.y, -1e5, 1e5) &&
    time(v.at) &&
    time(v.seen) &&
    num(v.vx, -1e5, 1e5) &&
    num(v.vy, -1e5, 1e5)
  );
}

/** Check a device-to-device message. Returns null for anything not exactly right. */
export function parsePeerMsg(v: unknown): PeerMsg | null {
  if (!isObj(v)) return null;
  switch (v.t) {
    case 'dev':
      return isDevice(v.dev) && typeof v.vis === 'boolean' && typeof v.has === 'boolean' && num(v.need, 0, 10_000)
        ? { t: 'dev', dev: pickDevice(v.dev), vis: v.vis, has: v.has, need: v.need }
        : null;
    case 'snap': {
      if (!time(v.s) || !num(v.delay, 0, 10_000) || !int(v.rng, -(2 ** 31), 2 ** 31) || !isObj(v.acks)) return null;
      const acks: Record<string, number> = {};
      const keys = Object.keys(v.acks);
      if (keys.length > MAX_DEVICES * 4) return null;
      for (const k of keys) {
        const a = v.acks[k];
        if (!isId(k) || !int(a, 0)) return null;
        acks[k] = a;
      }
      if (!isPlainJson(v.w)) return null;
      return { t: 'snap', s: v.s, delay: v.delay, rng: v.rng, acks, w: v.w };
    }
    case 'in': {
      if (!Array.isArray(v.items) || v.items.length === 0 || v.items.length > 64) return null;
      const items: InputItem[] = [];
      for (const it of v.items) {
        if (!isInput(it)) return null;
        items.push({ q: it.q, k: it.k, p: it.p, x: it.x, y: it.y, at: it.at, seen: it.seen, vx: it.vx, vy: it.vy });
      }
      return { t: 'in', items };
    }
    case 'place':
      return isId(v.id) && num(v.x, -1e5, 1e5) && num(v.y, -1e5, 1e5) && isRotation(v.rotation)
        ? { t: 'place', id: v.id, x: v.x, y: v.y, rotation: v.rotation }
        : null;
    case 'bye':
      return { t: 'bye' };
    case 'hint':
      return typeof v.arrange === 'boolean' ? { t: 'hint', arrange: v.arrange } : null;
    case 'tilt':
      return num(v.x, -1, 1) && num(v.y, -1, 1) ? { t: 'tilt', x: v.x, y: v.y } : null;
    default:
      return null;
  }
}

export function parsePong(v: unknown): PongMsg | null {
  return isObj(v) && v.t === 'pong' && int(v.id, 0) && time(v.t0) && time(v.ts)
    ? { t: 'pong', id: v.id, t0: v.t0, ts: v.ts }
    : null;
}

/** Copy only the known fields, so nothing extra rides along. */
function pickDevice(d: Device): Device {
  return {
    id: d.id,
    x: d.x,
    y: d.y,
    width: d.width,
    height: d.height,
    rotation: d.rotation,
    pxPerMm: d.pxPerMm,
    bezel: d.bezel,
    joinedAt: d.joinedAt,
  };
}

/**
 * Parse raw text from the network. Size is checked before parsing, so a huge
 * message costs nothing.
 */
export function decodeJson(raw: string): unknown {
  if (raw.length > MAX_MESSAGE) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/**
 * Token bucket: allows `rate` messages a second on average, with bursts up to
 * `burst`. One per sender drops anyone sending too often.
 */
export class RateLimiter {
  private tokens: number;
  private last: number;
  constructor(
    private readonly rate: number,
    private readonly burst: number,
    now: number,
  ) {
    this.tokens = burst;
    this.last = now;
  }
  allow(now: number, cost = 1): boolean {
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.rate);
    this.last = now;
    if (this.tokens < cost) return false;
    this.tokens -= cost;
    return true;
  }
}
