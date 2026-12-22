/**
 * The part of a world that the network layer needs. Drawing lives in the SDK,
 * so this package never touches the DOM.
 */
import type { Device, Vec } from './geometry.ts';

export interface TouchEvent {
  kind: 'down' | 'move' | 'up' | 'cancel';
  /** Unique across the room: "deviceId:pointer". */
  pointer: string;
  device: string;
  /** Table mm. */
  x: number;
  y: number;
  /** When it happened, shared seconds. */
  time: number;
  /** Render time of the frame the person saw when touching, shared seconds. */
  seen: number;
  /** mm per second. */
  vx: number;
  vy: number;
}

export interface Table<S = unknown> {
  /** Every screen on the table, oldest first. */
  readonly devices: readonly Device[];
  /** Simulation time, shared seconds. */
  readonly time: number;
  /** Seeded random number in [0, 1). The same on every device. */
  random(): number;
  /** The closest point on any screen, at least `inset` mm in from its edge. */
  nearestScreen(p: Vec, inset?: number): Vec;
  /**
   * What the world looked like at an earlier shared time (seconds), as far as
   * this device knows. Use it to hit-test a touch against what the person saw.
   */
  stateAt(time: number): S | null;
  /**
   * Which way gravity pulls across a screen, in its own axes (x right, y down),
   * as fractions of g; null when that screen is not sending tilt (no sensor,
   * permission refused, asleep, or silent for over a second).
   */
  tilt(deviceId: string): Vec | null;
}

export interface WorldLogic<S> {
  /** Create the shared state. Runs once, on the first leader. */
  setup(table: Table<S>): S;
  /** Advance by dt seconds (a fixed step). Runs only on the leader. Mutate state in place. */
  step(state: S, dt: number, table: Table<S>): void;
  /** React to a touch. Runs only on the leader. Mutate state in place. */
  onTouch(event: TouchEvent, state: S, table: Table<S>): void;
  /** Mix two states, f from 0 (a) to 1 (b). Return a new object; never mutate a or b. */
  blend?(a: S, b: S, f: number): S;
  /** Points to compare across screens in tests and the simulator (e.g. the fish's head). */
  probe?(state: S): Vec[];
}
