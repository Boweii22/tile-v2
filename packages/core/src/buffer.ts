/**
 * Snapshot buffer. Every screen draws the world at the same moment in the past
 * (shared now − render delay) by blending the two snapshots around that moment.
 * Because all screens sample the same shared instant, a fish crossing a seam
 * is in the same place on both sides.
 *
 * When snapshots stop arriving (lost messages, a leader that vanished), the
 * buffer runs the world's own step function forward from the newest snapshot.
 * The step is deterministic (seeded random in the state), so when the next
 * leader's snapshots arrive they continue the same motion and nothing jumps.
 */
export const STEP_MS = 1000 / 60;

export interface Snap<S> {
  /** Simulation time, shared ms. */
  t: number;
  state: S;
  rng: number;
  acks: Record<string, number>;
  /** Which device made it. After a split, the leader's version replaces any other. */
  src?: string;
}

export interface Sampled<S> {
  state: S;
  /** The snapshot the sample is based on (for its acks). */
  base: Snap<S>;
  /** True when the sample ran ahead of the newest snapshot. */
  extrapolated: boolean;
}

export type Advance<S> = (from: Snap<S>) => Snap<S>;
export type Blend<S> = (a: S, b: S, f: number) => S;

export class SnapshotBuffer<S> {
  private snaps: Snap<S>[] = [];
  private ex: { from: Snap<S>; prev: Snap<S>; cur: Snap<S> } | null = null;

  constructor(
    /** Steps a copy of a snapshot by one STEP_MS. Must not mutate its input. */
    private readonly advance: Advance<S>,
    private readonly blend: Blend<S> | undefined,
    private readonly keepMs = 3000,
    /** Never run further ahead than this; hold still instead. */
    private readonly maxAheadMs = 4000,
  ) {}

  get newest(): Snap<S> | undefined {
    return this.snaps[this.snaps.length - 1];
  }

  get size(): number {
    return this.snaps.length;
  }

  clear(): void {
    this.snaps = [];
    this.ex = null;
  }

  push(s: Snap<S>): void {
    // A different author for the same stretch of time means the room split and
    // rejoined: the newcomer is the leader now, so its version wins from here on.
    if (s.src !== undefined && this.snaps.some((x) => x.src !== undefined && x.src !== s.src && x.t >= s.t - 0.5)) {
      this.snaps = this.snaps.filter((x) => x.src === undefined || x.src === s.src || x.t < s.t - 0.5);
      this.ex = null;
    }
    const n = this.snaps.length;
    const last = this.snaps[n - 1];
    if (!last || s.t > last.t) {
      this.snaps.push(s);
    } else {
      // Out of order (jitter): insert in place, ignore exact duplicates.
      let i = n - 1;
      while (i >= 0 && this.snaps[i]!.t > s.t) i--;
      if (i >= 0 && Math.abs(this.snaps[i]!.t - s.t) < 0.5) return;
      this.snaps.splice(i + 1, 0, s);
    }
    const newest = this.snaps[this.snaps.length - 1]!;
    while (this.snaps.length > 2 && this.snaps[0]!.t < newest.t - this.keepMs) this.snaps.shift();
  }

  /** The world at shared time rt (ms). */
  sample(rt: number): Sampled<S> | null {
    const n = this.snaps.length;
    if (n === 0) return null;
    const first = this.snaps[0]!;
    const last = this.snaps[n - 1]!;
    if (rt <= first.t) return { state: first.state, base: first, extrapolated: false };
    if (rt <= last.t) {
      // Binary search for the bracket.
      let lo = 0;
      let hi = n - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (this.snaps[mid]!.t <= rt) lo = mid;
        else hi = mid;
      }
      const a = this.snaps[lo]!;
      const b = this.snaps[hi]!;
      const f = b.t > a.t ? (rt - a.t) / (b.t - a.t) : 1;
      return { state: this.mix(a.state, b.state, f), base: a, extrapolated: false };
    }
    return this.extrapolate(last, rt);
  }

  private mix(a: S, b: S, f: number): S {
    if (f <= 0) return a;
    if (f >= 1) return b;
    return this.blend ? this.blend(a, b, f) : f < 0.5 ? a : b;
  }

  private extrapolate(from: Snap<S>, rt: number): Sampled<S> {
    const target = Math.min(rt, from.t + this.maxAheadMs);
    // Reuse the run from last frame when it started at the same snapshot.
    if (!this.ex || this.ex.from !== from || this.ex.prev.t > target) this.ex = { from, prev: from, cur: from };
    const e = this.ex;
    let guard = 0;
    while (e.cur.t < target && guard++ < 600) {
      e.prev = e.cur;
      e.cur = this.advance(e.cur);
    }
    const span = e.cur.t - e.prev.t;
    const f = span > 0 ? (target - e.prev.t) / span : 1;
    return { state: this.mix(e.prev.state, e.cur.state, f), base: from, extrapolated: true };
  }
}
