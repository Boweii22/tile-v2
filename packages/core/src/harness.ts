/**
 * Run a whole room on one virtual clock: several real Sessions talking through
 * the simulated relay. Used by tests (and available to world authors' tests).
 */
import type { Rotation, Vec } from './geometry.ts';
import type { WorldLogic } from './logic.ts';
import { Session, type Frame } from './session.ts';
import { SimRelay, type NetConditions } from './simnet.ts';
import { Rng } from './rng.ts';
import { VirtualScheduler } from './time.ts';

export interface SimDeviceSpec {
  width: number;
  height: number;
  x: number;
  y: number;
  rotation?: Rotation;
  pxPerMm?: number;
  bezel?: number;
  /** This device's clock is off by this many ms. */
  clockError?: number;
  /** And runs fast or slow by this many parts per million. */
  driftPpm?: number;
  /** Join this many ms after the start. */
  joinAt?: number;
}

export interface SimDevice<S> {
  id: string;
  session: Session<S>;
  spec: SimDeviceSpec;
  frame: Frame<S> | null;
  alive: boolean;
  visible: boolean;
}

export class SimRoom<S> {
  readonly scheduler = new VirtualScheduler();
  readonly relay: SimRelay;
  readonly devices: SimDevice<S>[] = [];
  private pending: { at: number; spec: SimDeviceSpec; id: string }[] = [];
  frameMs = 1000 / 60;

  constructor(
    private readonly logic: WorldLogic<S>,
    conditions: NetConditions,
    specs: SimDeviceSpec[],
    seed = 7,
  ) {
    const rng = new Rng(seed);
    this.relay = new SimRelay(this.scheduler, conditions, 987_654, () => rng.next());
    specs.forEach((spec, i) => this.pending.push({ at: spec.joinAt ?? 0, spec, id: `d${i}` }));
  }

  private spawn(id: string, spec: SimDeviceSpec): SimDevice<S> {
    const err = spec.clockError ?? 0;
    const drift = (spec.driftPpm ?? 0) * 1e-6;
    const sched = this.scheduler;
    const session = new Session<S>({
      transport: this.relay.connect(id),
      localNow: () => sched.now() * (1 + drift) + err,
      logic: this.logic,
      screen: {
        width: spec.width,
        height: spec.height,
        pxPerMm: spec.pxPerMm ?? 4,
        bezel: spec.bezel ?? 4,
        x: spec.x,
        y: spec.y,
        rotation: spec.rotation ?? 0,
      },
      autoPlace: false,
    });
    const d: SimDevice<S> = { id, session, spec, frame: null, alive: true, visible: true };
    this.devices.push(d);
    return d;
  }

  /** Add a device now. */
  add(spec: SimDeviceSpec): SimDevice<S> {
    return this.spawn(`d${this.devices.length + this.pending.length}`, spec);
  }

  /** Take a device away without a goodbye (battery died, walked off). */
  kill(id: string): void {
    const d = this.devices.find((x) => x.id === id);
    if (!d) return;
    d.alive = false;
    d.session.leave();
  }

  /** Put a device to sleep (screen off, background tab) or wake it. */
  setVisible(id: string, v: boolean): void {
    const d = this.devices.find((x) => x.id === id);
    if (!d) return;
    d.visible = v;
    d.session.setVisible(v);
    if (!v) d.frame = null;
  }

  /** Advance by ms, ticking every live device once per frame. */
  run(ms: number, onFrame?: (room: SimRoom<S>) => void): void {
    const end = this.scheduler.now() + ms;
    while (this.scheduler.now() < end - 1e-9) {
      this.scheduler.advance(this.frameMs);
      const t = this.scheduler.now();
      for (const p of this.pending.filter((q) => q.at <= t)) this.spawn(p.id, p.spec);
      this.pending = this.pending.filter((q) => q.at > t);
      for (const d of this.devices) {
        if (!d.alive || !d.visible) continue;
        d.session.tick();
        d.frame = d.session.frame();
      }
      onFrame?.(this);
    }
  }

  /** Every live, visible device's probe points this frame. */
  probes(probe: (s: S) => Vec[]): Map<string, Vec[]> {
    const out = new Map<string, Vec[]>();
    for (const d of this.devices) {
      if (!d.alive || !d.visible || !d.frame?.state) continue;
      out.set(d.id, probe(d.frame.state));
    }
    return out;
  }

  /** The largest distance between any two screens' view of the same point, mm. */
  disagreement(probe: (s: S) => Vec[]): number {
    const all = [...this.probes(probe).values()];
    let worst = 0;
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        const a = all[i]!;
        const b = all[j]!;
        for (let k = 0; k < Math.min(a.length, b.length); k++) {
          worst = Math.max(worst, Math.hypot(a[k]!.x - b[k]!.x, a[k]!.y - b[k]!.y));
        }
      }
    }
    return worst;
  }
}
