/** Time is injected everywhere so the whole system can run on a virtual clock in tests. */
export interface Scheduler {
  /** Milliseconds, monotonic. */
  now(): number;
  /** Run fn after ms. */
  after(ms: number, fn: () => void): void;
}

/** Real-time scheduler for browsers and Node. */
export const realScheduler: Scheduler = {
  now: () => performance.now(),
  after: (ms, fn) => void setTimeout(fn, ms),
};

/**
 * A virtual scheduler for deterministic tests: time only moves when advance() is called.
 * Timers fire in time order, ties in insertion order.
 */
export class VirtualScheduler implements Scheduler {
  private t = 0;
  private seq = 0;
  private queue: { at: number; seq: number; fn: () => void }[] = [];

  now(): number {
    return this.t;
  }

  after(ms: number, fn: () => void): void {
    this.queue.push({ at: this.t + Math.max(0, ms), seq: this.seq++, fn });
  }

  /** Move time forward, firing timers that come due on the way. */
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      let best = -1;
      for (let i = 0; i < this.queue.length; i++) {
        const q = this.queue[i]!;
        if (q.at > end) continue;
        const b = best < 0 ? undefined : this.queue[best]!;
        if (!b || q.at < b.at || (q.at === b.at && q.seq < b.seq)) best = i;
      }
      if (best < 0) break;
      const [job] = this.queue.splice(best, 1);
      this.t = Math.max(this.t, job!.at);
      job!.fn();
    }
    this.t = end;
  }
}
