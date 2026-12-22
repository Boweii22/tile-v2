/**
 * Seeded random numbers (mulberry32). The generator state is a single 32-bit
 * integer that travels inside every snapshot, so any device that takes over as
 * leader, or extrapolates ahead, draws exactly the same numbers.
 */
export function nextRandom(state: number): [value: number, next: number] {
  const next = (state + 0x6d2b79f5) | 0;
  let t = next;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return [((t ^ (t >>> 14)) >>> 0) / 4294967296, next];
}

/** A small stateful wrapper for code that wants a function. */
export class Rng {
  constructor(public state: number) {}
  next(): number {
    const [v, s] = nextRandom(this.state);
    this.state = s;
    return v;
  }
}
