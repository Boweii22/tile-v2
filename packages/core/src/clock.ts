/**
 * Shared clock. Every device estimates the relay's clock with ping round trips
 * (like NTP): offset = serverTime − (sent + received) / 2. Network delay is
 * rarely symmetric, but the sample with the shortest round trip has the least
 * room for asymmetry, so each burst trusts only that one.
 *
 * Corrections after the first are slewed (applied gradually) so shared time
 * never jumps and never runs backwards. Animations stay smooth while the clock
 * quietly converges.
 */
export interface ClockOptions {
  /** Pings per burst. */
  burst?: number;
  /** Gap between pings in a burst, ms. */
  spacing?: number;
  /** Time between bursts, ms. */
  interval?: number;
  /** A ping not answered within this many ms is forgotten. */
  timeout?: number;
  /** Largest correction speed, as a fraction of elapsed time (0.05 = 50 ms per second). */
  maxSlew?: number;
}

export interface Ping {
  id: number;
  t0: number;
}

interface Sample {
  rtt: number;
  offset: number;
}

export class SharedClock {
  private readonly o: Required<ClockOptions>;
  private offset = 0;
  private target = 0;
  private lastLocal = 0;
  private lastShared = -Infinity;
  private hasSync = false;

  private nextBurstAt = -Infinity;
  private burstLeft = 0;
  private nextPingAt = 0;
  private pingId = 0;
  private outstanding = new Map<number, number>();
  private samples: Sample[] = [];
  private burstEndsAt = Infinity;

  /** Shortest round trip seen in the latest burst, ms. */
  rtt = Infinity;
  /** Shortest round trip ever seen, ms. */
  bestRtt = Infinity;

  constructor(
    private readonly localNow: () => number,
    opts: ClockOptions = {},
  ) {
    this.o = { burst: 8, spacing: 60, interval: 30_000, timeout: 2_000, maxSlew: 0.05, ...opts };
    this.lastLocal = localNow();
  }

  get synced(): boolean {
    return this.hasSync;
  }

  /** The estimated error still being slewed away, ms (for diagnostics). */
  get pendingCorrection(): number {
    return this.target - this.offset;
  }

  /**
   * Call often (every frame). Returns a ping to send now, or null.
   */
  poll(): Ping | null {
    const now = this.localNow();
    if (this.burstLeft === 0 && now >= this.nextBurstAt) {
      this.burstLeft = this.o.burst;
      this.samples = [];
      this.nextPingAt = now;
      this.burstEndsAt = Infinity;
    }
    // Close a burst once every ping is answered or has timed out.
    if (this.burstLeft === 0 && this.samples.length > 0 && (this.outstanding.size === 0 || now >= this.burstEndsAt)) {
      this.finishBurst();
    }
    for (const [id, t0] of this.outstanding) if (now - t0 > this.o.timeout) this.outstanding.delete(id);
    if (this.burstLeft > 0 && now >= this.nextPingAt) {
      this.burstLeft--;
      this.nextPingAt = now + this.o.spacing;
      const ping = { id: ++this.pingId, t0: now };
      this.outstanding.set(ping.id, now);
      if (this.burstLeft === 0) {
        this.burstEndsAt = now + this.o.timeout;
        this.nextBurstAt = now + this.o.interval;
      }
      return ping;
    }
    // A burst that got nothing back at all: try again soon rather than in 30 s.
    if (this.burstLeft === 0 && this.samples.length === 0 && now >= this.burstEndsAt) {
      this.burstEndsAt = Infinity;
      this.nextBurstAt = now + (this.hasSync ? 2_000 : 250);
    }
    return null;
  }

  /** Feed a reply: the ping's id and t0, and the relay's clock when it answered. */
  onPong(id: number, t0: number, serverTime: number): void {
    if (this.outstanding.get(id) !== t0) return; // unknown, duplicate or expired
    this.outstanding.delete(id);
    const t2 = this.localNow();
    const rtt = t2 - t0;
    if (!(rtt >= 0) || !Number.isFinite(serverTime)) return;
    this.samples.push({ rtt, offset: serverTime - (t0 + t2) / 2 });
    // The very first answer is good enough to start; the burst refines it.
    if (!this.hasSync) {
      this.offset = this.target = serverTime - (t0 + t2) / 2;
      this.rtt = rtt;
      this.hasSync = true;
      this.lastLocal = t2;
    }
  }

  private finishBurst(): void {
    const best = this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
    this.samples = [];
    this.burstEndsAt = Infinity;
    this.rtt = best.rtt;
    // A burst taken during congestion is much less trustworthy than our best ever;
    // keep the old estimate unless it is getting stale (drift adds ~1 ms a minute).
    if (best.rtt > this.bestRtt * 3 + 20 && this.hasSync) return;
    this.bestRtt = Math.min(this.bestRtt, best.rtt);
    this.target = best.offset;
  }

  /** Shared time, ms. Monotonic. */
  now(): number {
    const local = this.localNow();
    const elapsed = Math.max(0, local - this.lastLocal);
    this.lastLocal = local;
    const gap = this.target - this.offset;
    const step = elapsed * this.o.maxSlew;
    this.offset += Math.max(-step, Math.min(step, gap));
    const t = Math.max(local + this.offset, this.lastShared);
    this.lastShared = t;
    return t;
  }
}
