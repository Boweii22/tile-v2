/**
 * A pretend relay with adjustable delay, jitter, lost messages and outages.
 * The simulator page and the tests use it so the real Session code can be
 * exercised on one computer. Messages are serialised to JSON and back, as on
 * a real wire, so the receiver's checks run on what it would really get.
 */
import type { PeerMsg, PingMsg } from './protocol.ts';
import type { Scheduler } from './time.ts';
import { RELAY, type Transport } from './transport.ts';

export interface NetConditions {
  /** One-way delay device → relay → device, ms. Each leg is half. */
  delay: number;
  /** Extra random delay per leg, 0..jitter ms. */
  jitter: number;
  /** Chance each message is lost on each leg, 0..1. */
  loss: number;
}

type Handler = (from: string, data: unknown) => void;
type PeersHandler = (ids: string[]) => void;

interface Conn {
  id: string;
  onMsg: Handler[];
  onPeers: PeersHandler[];
  offlineUntil: number;
  open: boolean;
}

export class SimRelay {
  private conns = new Map<string, Conn>();
  /** Messages delivered and lost, for the simulator's readout. */
  stats = { sent: 0, lost: 0 };

  constructor(
    private readonly clock: Scheduler,
    public conditions: NetConditions = { delay: 0, jitter: 0, loss: 0 },
    /** The relay's own clock is the room's shared time; it differs from every device's. */
    private readonly relayOffset = 123_456,
    private readonly random: () => number = Math.random,
  ) {}

  /** The room's true shared time (for measuring the simulation). */
  sharedNow(): number {
    return this.clock.now() + this.relayOffset;
  }

  connect(id: string): Transport {
    const c: Conn = { id, onMsg: [], onPeers: [], offlineUntil: 0, open: true };
    this.conns.set(id, c);
    this.announcePeers();
    const relay = this;
    return {
      id,
      send(msg: PeerMsg | PingMsg, to?: string) {
        if (c.open) relay.fromDevice(c, msg, to);
      },
      onMessage(cb) {
        c.onMsg.push(cb);
      },
      onPeers(cb) {
        c.onPeers.push(cb);
      },
      close() {
        c.open = false;
        relay.conns.delete(id);
        relay.announcePeers();
      },
    };
  }

  /** Cut one device off for ms (both directions), as if its Wi-Fi dropped. */
  setOffline(id: string, ms: number): void {
    const c = this.conns.get(id);
    if (c) c.offlineUntil = this.clock.now() + ms;
  }

  isOffline(id: string): boolean {
    const c = this.conns.get(id);
    return !!c && this.clock.now() < c.offlineUntil;
  }

  private leg(): number | null {
    const { delay, jitter, loss } = this.conditions;
    if (this.random() < loss) return null;
    return delay / 2 + this.random() * jitter;
  }

  private fromDevice(c: Conn, msg: PeerMsg | PingMsg, to?: string): void {
    const wire = JSON.stringify(msg);
    this.stats.sent++;
    if (this.clock.now() < c.offlineUntil) return void this.stats.lost++;
    const up = this.leg();
    if (up === null) return void this.stats.lost++;
    this.clock.after(up, () => {
      if (msg.t === 'ping') {
        // The relay answers pings itself, stamping its own clock.
        const pong = JSON.stringify({ t: 'pong', id: msg.id, t0: msg.t0, ts: this.sharedNow() });
        this.toDevice(c.id, RELAY, pong);
        return;
      }
      for (const other of this.conns.values()) {
        if (other.id === c.id) continue;
        if (to !== undefined && to !== other.id) continue;
        this.toDevice(other.id, c.id, wire);
      }
    });
  }

  private toDevice(id: string, from: string, wire: string): void {
    const down = this.leg();
    if (down === null) return void this.stats.lost++;
    this.clock.after(down, () => {
      const c = this.conns.get(id);
      if (!c || !c.open || this.clock.now() < c.offlineUntil) return;
      const data: unknown = JSON.parse(wire);
      for (const h of c.onMsg) h(from, data);
    });
  }

  private announcePeers(): void {
    // Membership changes travel one leg, without loss (TCP keeps them).
    const ids = [...this.conns.keys()];
    for (const c of this.conns.values()) {
      const others = ids.filter((i) => i !== c.id);
      this.clock.after(this.conditions.delay / 2, () => {
        if (!c.open) return;
        for (const h of c.onPeers) h(others);
      });
    }
  }
}
