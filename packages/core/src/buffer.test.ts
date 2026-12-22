import { describe, expect, it } from 'vitest';
import { SnapshotBuffer, STEP_MS, type Snap } from './buffer.ts';

type S = { x: number };
const advance = (s: Snap<S>): Snap<S> => ({ ...s, t: s.t + STEP_MS, state: { x: s.state.x + 1 } });
const blend = (a: S, b: S, f: number): S => ({ x: a.x + (b.x - a.x) * f });
const snap = (t: number, x: number): Snap<S> => ({ t, state: { x }, rng: 0, acks: {} });

describe('SnapshotBuffer', () => {
  it('blends between the two snapshots around the render time', () => {
    const b = new SnapshotBuffer<S>(advance, blend);
    b.push(snap(0, 0));
    b.push(snap(100, 10));
    expect(b.sample(50)!.state.x).toBeCloseTo(5);
    expect(b.sample(-10)!.state.x).toBe(0);
  });

  it('puts late, out-of-order snapshots in their place and ignores duplicates', () => {
    const b = new SnapshotBuffer<S>(advance, blend);
    b.push(snap(0, 0));
    b.push(snap(100, 10));
    b.push(snap(50, 100));
    b.push(snap(50, 999));
    expect(b.size).toBe(3);
    expect(b.sample(50)!.state.x).toBe(100);
  });

  it('runs ahead with the world step when snapshots stop coming', () => {
    const b = new SnapshotBuffer<S>(advance, blend);
    b.push(snap(0, 0));
    const s = b.sample(STEP_MS * 10);
    expect(s!.extrapolated).toBe(true);
    expect(s!.state.x).toBeCloseTo(10);
    // Continues from its cache next frame, same answer as from scratch.
    expect(b.sample(STEP_MS * 12.5)!.state.x).toBeCloseTo(12.5);
  });

  it('after a split, the leader’s snapshots replace another device’s version of the same moments', () => {
    const b = new SnapshotBuffer<S>(advance, blend);
    b.push({ ...snap(0, 0), src: 'L' });
    // Cut off, this device led its own copy for a while.
    b.push({ ...snap(50, 500), src: 'me' });
    b.push({ ...snap(100, 600), src: 'me' });
    // The real leader's snapshots for the same moments arrive late.
    b.push({ ...snap(50, 5), src: 'L' });
    expect(b.sample(50)!.state.x).toBe(5);
    b.push({ ...snap(100, 10), src: 'L' });
    expect(b.sample(100)!.state.x).toBe(10);
    expect(b.sample(75)!.state.x).toBeCloseTo(7.5);
  });

  it('forgets snapshots older than its window', () => {
    const b = new SnapshotBuffer<S>(advance, blend, 1000);
    for (let t = 0; t <= 5000; t += 50) b.push(snap(t, t));
    expect(b.size).toBeLessThanOrEqual(22);
  });
});
