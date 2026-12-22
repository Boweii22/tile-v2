/**
 * Everything a world author needs. A world draws in table millimetres and
 * never sees pixels, devices' rotations or the network.
 */
import type { Device, Rect, Table, TouchEvent, Vec, WorldLogic } from '@tile/core';

export type { Device, Rect, Table, TouchEvent, Vec } from '@tile/core';

/** A finger currently down on this screen, in table mm. Updated every frame. */
export interface LocalTouch {
  pointer: string;
  x: number;
  y: number;
  /** Where it went down. */
  startX: number;
  startY: number;
  vx: number;
  vy: number;
}

export interface View {
  /** The screen being drawn. */
  device: Device;
  /** Every screen on the table. */
  devices: readonly Device[];
  /** Table rectangle this screen can see (covers the rotated screen), mm. */
  rect: Rect;
  /** The moment being drawn, shared seconds (a little in the past). */
  time: number;
  /** The present, shared seconds. Use for things this person just did. */
  now: number;
  /** Seconds since the last frame on this screen. */
  dt: number;
  /** The render delay in seconds (now − time). */
  delay: number;
  /** The newest state this screen has received (ahead of the drawn one). */
  latest: unknown;
  /** Fingers down on this screen right now. */
  touches: readonly LocalTouch[];
  /** This screen's touches that the drawn state does not include yet. */
  pending: readonly TouchEvent[];
  /** Scratch space that lasts between frames on this screen only. */
  memo: Record<string, unknown>;
  /** The person asked for less motion. */
  reducedMotion: boolean;
  /** Detail level, 1 = full; lower it to keep the frame rate. */
  detail: number;
  /** Size of one CSS pixel in mm, for hairlines. */
  px: number;
  /** Closest point on any screen. */
  nearestScreen(p: Vec, inset?: number): Vec;
}

/** The drawing surface. Canvas 2D today; other renderers provide the same calls. */
export type Ctx = CanvasRenderingContext2D;

export interface World<S> extends WorldLogic<S> {
  id: string;
  title: string;
  /** Played by tipping screens: the app offers tilt (with a tap and a reason) and falls back to dragging. */
  tilt?: boolean;
  /** Left and right arrow keys drag sideways on this screen (a keyboard way to play). */
  arrowDrag?: boolean;
  /** Draw on one screen. ctx is already moved, rotated and scaled to table mm. */
  draw(ctx: Ctx, state: S, view: View): void;
}

/** Declare a world. Only types; it returns its argument. */
export function defineWorld<S>(world: World<S>): World<S> {
  return world;
}

// ---------- small helpers worlds keep needing ----------

export const TAU = Math.PI * 2;
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const lerp = (a: number, b: number, f: number) => a + (b - a) * f;

/** Shortest-way blend between two angles in radians. */
export function lerpAngle(a: number, b: number, f: number): number {
  const d = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + d * f;
}

/**
 * A thrown object's path: it leaves at velocity (vx, vy), slows with friction,
 * and settles exactly on (rx, ry), which may differ from where friction alone
 * would stop it (for example, pulled onto the nearest screen). Pure function of
 * time, so every screen can place it at any moment without messages.
 */
export interface Glide {
  x0: number;
  y0: number;
  vx: number;
  vy: number;
  rx: number;
  ry: number;
  /** Release time, shared seconds. */
  t0: number;
}

export const GLIDE_FRICTION = 4;
const SETTLE = 5;

/** Where friction alone would stop it. */
export function glideRest(x0: number, y0: number, vx: number, vy: number): Vec {
  return { x: x0 + vx / GLIDE_FRICTION, y: y0 + vy / GLIDE_FRICTION };
}

export function glideAt(g: Glide, t: number): Vec {
  const tau = Math.max(0, t - g.t0);
  const k = 1 - Math.exp(-GLIDE_FRICTION * tau);
  const rest = glideRest(g.x0, g.y0, g.vx, g.vy);
  // Critically damped correction: zero speed at release, fully applied at rest.
  const s = 1 - (1 + SETTLE * tau) * Math.exp(-SETTLE * tau);
  return {
    x: g.x0 + (g.vx / GLIDE_FRICTION) * k + (g.rx - rest.x) * s,
    y: g.y0 + (g.vy / GLIDE_FRICTION) * k + (g.ry - rest.y) * s,
  };
}

/** Has a glide come to rest (within 0.05 mm)? */
export function glideDone(g: Glide, t: number): boolean {
  return t - g.t0 > 3;
}

/**
 * Remove a visible jump when what we show switches source (say, from the
 * finger to the shared state): the old offset fades out over ~0.15 s.
 */
export function smooth(memo: Record<string, unknown>, key: string, target: Vec, now: number, reset: boolean): Vec {
  const k = `smooth:${key}`;
  const m = memo[k] as { x: number; y: number; dx: number; dy: number; t: number } | undefined;
  if (reset && m) {
    m.dx = m.x - target.x;
    m.dy = m.y - target.y;
    m.t = now;
  }
  const cur = m ?? { x: target.x, y: target.y, dx: 0, dy: 0, t: now };
  const fade = Math.exp(-(now - cur.t) / 0.15);
  cur.x = target.x + cur.dx * fade;
  cur.y = target.y + cur.dy * fade;
  memo[k] = cur;
  return { x: cur.x, y: cur.y };
}
