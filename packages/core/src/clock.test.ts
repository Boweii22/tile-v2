import { describe, expect, it } from 'vitest';
import { SharedClock } from './clock.ts';
import { Rng } from './rng.ts';
import { VirtualScheduler } from './time.ts';

/**
 * Drive a clock against a pretend server whose time is `serverOffset` ahead of
 * true time, with a delay function for each leg.
 */
function rig(opts: { localError: number; serverOffset: number; up: () => number; down: () => number; drift?: number }) {
  const s = new VirtualScheduler();
  const local = () => s.now() * (1 + (opts.drift ?? 0)) + opts.localError;
  const clock = new SharedClock(local);
  const truth = () => s.now() + opts.serverOffset;
  const tick = () => {
    const p = clock.poll();
    if (p) s.after(opts.up(), () => {
      const ts = truth();
      s.after(opts.down(), () => clock.onPong(p.id, p.t0, ts));
    });
  };
  const run = (ms: number, each?: () => void) => {
    for (let t = 0; t < ms; t += 5) {
      s.advance(5);
      tick();
      each?.();
    }
  };
  return { clock, truth, run, s };
}

describe('SharedClock', () => {
  it('recovers the server clock with symmetric delay', () => {
    const r = rig({ localError: 5000, serverOffset: 777, up: () => 40, down: () => 40 });
    r.run(2000);
    expect(r.clock.synced).toBe(true);
    expect(Math.abs(r.clock.now() - r.truth())).toBeLessThan(1);
  });

  it('trusts the shortest round trip when delays are bad and lopsided', () => {
    const rng = new Rng(3);
    // Mostly 30 ms each way, but often a leg takes up to 400 ms extra.
    const leg = () => 30 + (rng.next() < 0.6 ? rng.next() * 400 : rng.next() * 3);
    const r = rig({ localError: -12_345, serverOffset: 50_000, up: leg, down: leg });
    r.run(40_000);
    expect(Math.abs(r.clock.now() - r.truth())).toBeLessThan(5);
  });

  it('never jumps and never runs backwards while correcting', () => {
    const rng = new Rng(9);
    // The first sample is badly lopsided (500 ms one way), later ones are fine.
    let first = true;
    const up = () => (first ? ((first = false), 500) : 20 + rng.next() * 2);
    const r = rig({ localError: 0, serverOffset: 1000, up, down: () => 20 });
    let last = -Infinity;
    let lastTrue = 0;
    let worstRate = 0;
    let minRate = Infinity;
    r.run(1000);
    last = r.clock.now();
    lastTrue = r.s.now();
    r.run(60_000, () => {
      const t = r.clock.now();
      const dt = r.s.now() - lastTrue;
      if (dt > 0) {
        const rate = (t - last) / dt;
        worstRate = Math.max(worstRate, rate);
        minRate = Math.min(minRate, rate);
      }
      expect(t).toBeGreaterThanOrEqual(last);
      last = t;
      lastTrue = r.s.now();
    });
    // Time moves at 95–105 % speed while slewing: no jumps.
    expect(worstRate).toBeLessThanOrEqual(1.05 + 1e-9);
    expect(minRate).toBeGreaterThanOrEqual(0.95 - 1e-9);
    // And it got there.
    expect(Math.abs(r.clock.now() - r.truth())).toBeLessThan(3);
  });

  it('follows a drifting local clock across bursts', () => {
    const r = rig({ localError: 100, serverOffset: 0, up: () => 15, down: () => 15, drift: 200e-6 });
    r.run(5 * 60_000);
    // 200 ppm over 30 s between bursts is 6 ms; slewing keeps it within that.
    expect(Math.abs(r.clock.now() - r.truth())).toBeLessThan(8);
  });

  it('retries quickly when pings are lost', () => {
    let n = 0;
    const s = new VirtualScheduler();
    const clock = new SharedClock(() => s.now());
    for (let t = 0; t < 5000; t += 5) {
      s.advance(5);
      const p = clock.poll();
      if (p && ++n > 8) s.after(10, () => clock.onPong(p.id, p.t0, s.now()));
    }
    expect(clock.synced).toBe(true);
  });
});
