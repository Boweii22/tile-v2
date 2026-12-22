/**
 * A Session is one device's view of the room. It is DOM-free and driven by
 * tick(), so the same code runs in the browser, in the simulator and in tests.
 *
 * Roles:
 * - Every device keeps a clock in step with the relay, announces itself, and
 *   draws the world at (shared now − render delay) from a snapshot buffer.
 * - The leader (oldest visible device) also runs the world at a fixed step,
 *   applies everyone's touches, and sends snapshots about 20 times a second.
 *
 * Touches are sent until the leader confirms them (acks ride in snapshots),
 * so a lost message only delays a touch, never loses it.
 */
import { SnapshotBuffer, STEP_MS, type Snap } from './buffer.ts';
import { SharedClock, type ClockOptions } from './clock.ts';
import { nearestOnScreen, placeBeside, type Device, type Rotation, type Vec } from './geometry.ts';
import { electLeader, SILENCE_MS, type Member } from './leader.ts';
import type { Table, TouchEvent, WorldLogic } from './logic.ts';
import { isId, parsePeerMsg, parsePong, RateLimiter, type InputItem, type PeerMsg, type PointerKind } from './protocol.ts';
import { nextRandom } from './rng.ts';
import { RELAY, type Transport } from './transport.ts';

/** Snapshots go out every this many steps (60 Hz / 3 = 20 Hz). */
const SNAP_EVERY = 3;
const SNAP_MS = STEP_MS * SNAP_EVERY;
const HEARTBEAT_MS = 500;
const RESEND_MS = 100;
/** Tilt is sent at most this often, ms, and repeated this often while still. */
const TILT_MS = 66;
const TILT_REPEAT_MS = 500;
/** A screen's tilt counts as off when not heard for this long, ms. */
export const TILT_STALE_MS = 1200;
/** Render delay never goes below this, ms. */
export const BASE_DELAY = 100;
/** How fast the render delay may change: 0.1 = time runs at 90–110 % speed while it adjusts. */
const DELAY_SLEW = 0.1;

export interface ScreenSpec {
  width: number;
  height: number;
  pxPerMm: number;
  bezel: number;
  x?: number;
  y?: number;
  rotation?: Rotation;
}

export interface SessionOptions<S> {
  transport: Transport;
  /** Local monotonic clock, ms. */
  localNow: () => number;
  logic: WorldLogic<S>;
  screen: ScreenSpec;
  /** Put this device beside the others when it joins (unless a position was given). */
  autoPlace?: boolean;
  /** Seed for a brand-new world. */
  seed?: number;
  clock?: ClockOptions;
}

export interface Frame<S> {
  /** Present shared time, ms. */
  now: number;
  /** The moment being drawn, shared ms. */
  renderTime: number;
  /** World at renderTime, or null before the first snapshot. */
  state: S | null;
  /** The newest state known to this device (ahead of renderTime). */
  latest: S | null;
  /** This device's touches the drawn state does not include yet. */
  pending: TouchEvent[];
  devices: readonly Device[];
  me: Device;
  leader: string | null;
}

interface MemberInfo {
  dev: Device;
  vis: boolean;
  has: boolean;
  need: number;
  lastSeen: number;
}

interface LeadState<S> {
  state: S;
  rng: number;
  t: number;
  acks: Record<string, number>;
  sinceSnap: number;
}

export type SessionEvent =
  | { type: 'joined'; id: string }
  | { type: 'left'; id: string }
  | { type: 'leader'; id: string | null }
  | { type: 'moved'; id: string }
  | { type: 'hint'; id: string; arrange: boolean };

export class Session<S> {
  readonly id: string;
  readonly clock: SharedClock;
  private readonly t: Transport;
  private readonly logic: WorldLogic<S>;
  private readonly localNow: () => number;
  private readonly seed: number;
  private readonly autoPlace: boolean;

  private me: Device | null = null;
  private screen: ScreenSpec;
  private joinLocal = 0;
  private placed: boolean;
  private visible = true;

  private members = new Map<string, MemberInfo>();
  private peerIds = new Set<string>();
  private peersKnown = false;
  private gone = new Map<string, number>();
  private limiters = new Map<string, RateLimiter>();

  leader: string | null = null;
  private lead: LeadState<S> | null = null;
  private readonly buffer: SnapshotBuffer<S>;

  private inbox = new Map<string, InputItem[]>();
  private outbox: InputItem[] = [];
  private mine: InputItem[] = [];
  private nextSeq = 1;
  private lastInSent = -Infinity;
  private inputsDirty = false;

  private delay = BASE_DELAY;
  private delayTarget = BASE_DELAY;
  private lastSlew = 0;
  private late: { at: number; v: number }[] = [];
  private lastRender = 0;
  private quietUntil = 0;

  private tilts = new Map<string, { x: number; y: number; at: number }>();
  private myTilt: { x: number; y: number } | null = null;
  private tiltSent: { x: number; y: number; at: number } | null = null;

  private lastDevSent = -Infinity;
  private devDirty = true;
  private listeners = new Set<(e: SessionEvent) => void>();
  private devicesCache: Device[] = [];

  /** Messages dropped by validation or rate limits. */
  dropped = 0;
  /** Local ms of the last snapshot from the leader. */
  lastSnapLocal = -Infinity;

  constructor(o: SessionOptions<S>) {
    this.t = o.transport;
    this.id = o.transport.id;
    this.logic = o.logic;
    this.localNow = o.localNow;
    this.screen = { ...o.screen };
    this.seed = o.seed ?? 0x5eed;
    this.autoPlace = o.autoPlace ?? true;
    this.placed = o.screen.x !== undefined;
    this.clock = new SharedClock(o.localNow, o.clock);
    this.buffer = new SnapshotBuffer<S>((s) => this.advance(s), o.logic.blend?.bind(o.logic));
    this.t.onMessage((from, data) => this.receive(from, data));
    this.t.onPeers((ids) => this.peers(ids));
  }

  // ---------- public ----------

  on(fn: (e: SessionEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get device(): Device | null {
    return this.me;
  }

  get devices(): readonly Device[] {
    return this.devicesCache;
  }

  get isLeader(): boolean {
    return this.leader === this.id && this.lead !== null;
  }

  get renderDelay(): number {
    return this.delay;
  }

  /** Place this device on the table (arrange map, swipe to join, simulator). */
  setPosition(x: number, y: number, rotation: Rotation = this.me?.rotation ?? 0): void {
    this.screen.x = x;
    this.screen.y = y;
    this.screen.rotation = rotation;
    this.placed = true;
    if (this.me) {
      this.me = { ...this.me, x, y, rotation };
      this.devDirty = true;
      this.refreshDevices();
      this.emit({ type: 'moved', id: this.id });
    }
  }

  /** Ask another device to move (it owns its own position). */
  placeOther(id: string, x: number, y: number, rotation: Rotation): void {
    if (id === this.id) return this.setPosition(x, y, rotation);
    this.t.send({ t: 'place', id, x, y, rotation }, id);
  }

  /** Change physical size after a bank-card match or a resize. */
  setScreen(width: number, height: number, pxPerMm: number): void {
    this.screen = { ...this.screen, width, height, pxPerMm };
    if (this.me) {
      this.me = { ...this.me, width, height, pxPerMm };
      this.devDirty = true;
      this.refreshDevices();
    }
  }

  /** The page went to sleep or a background tab, or came back. */
  setVisible(v: boolean): void {
    if (v === this.visible) return;
    this.visible = v;
    this.devDirty = true;
    if (!v) {
      this.sendDev(this.localNow());
      this.lead = null; // a sleeping device must not keep leading
    }
  }

  /**
   * Record a touch on this device. x, y are table mm; vx, vy mm/s.
   */
  touch(kind: PointerKind, pointer: number, x: number, y: number, vx = 0, vy = 0): void {
    if (!this.me || !this.clock.synced) return;
    const item: InputItem = {
      q: this.nextSeq++,
      k: kind,
      p: pointer,
      x,
      y,
      at: this.clock.now(),
      seen: this.lastRender,
      vx,
      vy,
    };
    // Only the newest position of a dragging finger matters: replace an
    // unconfirmed move of the same pointer rather than queueing every one.
    const last = this.outbox[this.outbox.length - 1];
    if (kind === 'move' && last && last.k === 'move' && last.p === pointer) this.outbox.pop();
    this.outbox.push(item);
    this.mine.push(item);
    this.store(this.id, item);
    // Downs and ups go at once; moves ride the next tick, at most once a frame,
    // so a fast finger cannot flood the room (or trip its rate limits).
    if (kind === 'move') this.inputsDirty = true;
    else this.flushInputs(this.localNow(), true);
  }

  /**
   * This screen's tilt: gravity across the glass in its own axes, fractions of
   * g (x right, y down). Pass null when tilt is off. Sent at most ~15 times a second.
   */
  tilt(v: { x: number; y: number } | null): void {
    if (!v) {
      this.myTilt = null;
      this.tilts.delete(this.id);
      return;
    }
    const x = Math.max(-1, Math.min(1, v.x));
    const y = Math.max(-1, Math.min(1, v.y));
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    this.myTilt = { x, y };
    this.tilts.set(this.id, { x, y, at: this.localNow() });
  }

  /** Tell every screen the arrange map is open (or closed) here. */
  hint(arrange: boolean): void {
    this.t.send({ t: 'hint', arrange });
  }

  /** Devices still in the room that have not been heard from for 1.5 s. */
  silent(): string[] {
    const local = this.localNow();
    const out: string[] = [];
    for (const [id, m] of this.members) if (m.vis && local - m.lastSeen > SILENCE_MS) out.push(id);
    return out;
  }

  /** Leave the room politely. */
  leave(): void {
    this.t.send({ t: 'bye' });
    this.t.close();
  }

  /** Call every frame. Handles clock, heartbeat, leadership, simulation and resends. */
  tick(): void {
    const local = this.localNow();
    const ping = this.clock.poll();
    if (ping) this.t.send({ t: 'ping', id: ping.id, t0: ping.t0 }, RELAY);
    if (!this.clock.synced) return;
    const now = this.clock.now();

    if (!this.me) this.join(now, local);
    this.maybeAutoPlace(local);

    for (const [id, at] of this.gone) if (local - at > 10_000) this.gone.delete(id);
    if ((this.devDirty && local - this.lastDevSent > 33) || local - this.lastDevSent > HEARTBEAT_MS) this.sendDev(local);

    this.elect(now, local);
    if (this.leader === this.id && this.visible) this.runLeader(now);
    this.flushInputs(local, this.inputsDirty);
    this.sendTilt(local);
    this.slewDelay(local);
  }

  /** What to draw right now. Call after tick(). */
  frame(): Frame<S> | null {
    if (!this.me || !this.clock.synced) return null;
    const now = this.clock.now();
    const rt = now - this.delay;
    this.lastRender = rt;
    const s = this.buffer.sample(rt);
    const ack = s?.base.acks[this.id] ?? 0;
    const pending: TouchEvent[] = [];
    for (const it of this.mine) if (it.q > ack) pending.push(this.toEvent(this.id, it));
    return {
      now,
      renderTime: rt,
      state: s?.state ?? null,
      latest: this.buffer.newest?.state ?? null,
      pending,
      devices: this.devicesCache,
      me: this.me,
      leader: this.leader,
    };
  }

  // ---------- joining and membership ----------

  private join(now: number, local: number): void {
    const s = this.screen;
    this.me = {
      id: this.id,
      x: s.x ?? 0,
      y: s.y ?? 0,
      width: s.width,
      height: s.height,
      rotation: s.rotation ?? 0,
      pxPerMm: s.pxPerMm,
      bezel: s.bezel,
      joinedAt: now,
    };
    this.joinLocal = local;
    this.lastSlew = local;
    this.devDirty = true;
    this.refreshDevices();
  }

  private maybeAutoPlace(local: number): void {
    if (this.placed || !this.autoPlace || !this.me) return;
    const heardAll = this.peersKnown && [...this.peerIds].every((id) => this.members.has(id));
    if (!heardAll && local - this.joinLocal < 1500) return;
    const others = this.devicesCache.filter((d) => d.id !== this.id);
    const p = placeBeside(others, this.me);
    this.setPosition(p.x, p.y, this.me.rotation);
  }

  private peers(ids: string[]): void {
    const next = new Set(ids.filter((id) => isId(id) && id !== this.id));
    for (const id of this.members.keys()) {
      if (!next.has(id)) {
        this.members.delete(id);
        this.inbox.delete(id);
        this.tilts.delete(id);
        this.gone.set(id, this.localNow());
        this.emit({ type: 'left', id });
      }
    }
    for (const id of next) this.gone.delete(id);
    this.peerIds = next;
    this.peersKnown = true;
    this.refreshDevices();
  }

  private refreshDevices(): void {
    const list: Device[] = this.me ? [this.me] : [];
    for (const m of this.members.values()) list.push(m.dev);
    list.sort((a, b) => a.joinedAt - b.joinedAt || (a.id < b.id ? -1 : 1));
    this.devicesCache = list;
  }

  private sendDev(local: number): void {
    if (!this.me) return;
    this.lastDevSent = local;
    this.devDirty = false;
    this.t.send({ t: 'dev', dev: this.me, vis: this.visible, has: this.hasState(), need: this.need() });
  }

  private hasState(): boolean {
    if (this.lead) return true;
    const n = this.buffer.newest;
    // A few seconds of grace: during a handover nobody is sending, but the
    // newest snapshot is still the right place to continue from.
    return !!n && this.localNow() - this.lastSnapLocal < 5000;
  }

  // ---------- receiving ----------

  private receive(from: string, data: unknown): void {
    const local = this.localNow();
    if (from === RELAY) {
      const p = parsePong(data);
      if (p) this.clock.onPong(p.id, p.t0, p.ts);
      return;
    }
    if (!isId(from) || from === this.id || this.gone.has(from)) return void this.dropped++;
    let lim = this.limiters.get(from);
    if (!lim) this.limiters.set(from, (lim = new RateLimiter(200, 400, local)));
    if (!lim.allow(local)) return void this.dropped++;
    const m = parsePeerMsg(data);
    if (!m) return void this.dropped++;
    this.handle(from, m, local);
  }

  private handle(from: string, m: PeerMsg, local: number): void {
    const known = this.members.get(from);
    if (known) known.lastSeen = local;
    switch (m.t) {
      case 'dev': {
        if (m.dev.id !== from) return void this.dropped++;
        if (this.members.size >= 24 && !known) return void this.dropped++;
        const moved = known && (known.dev.x !== m.dev.x || known.dev.y !== m.dev.y || known.dev.rotation !== m.dev.rotation);
        this.members.set(from, { dev: m.dev, vis: m.vis, has: m.has, need: m.need, lastSeen: local });
        this.refreshDevices();
        if (!known) this.emit({ type: 'joined', id: from });
        else if (moved) this.emit({ type: 'moved', id: from });
        return;
      }
      case 'snap': {
        if (from !== this.leader) return; // only the leader's word counts
        const snap: Snap<S> = { t: m.s, state: m.w as S, rng: m.rng, acks: m.acks, src: from };
        this.buffer.push(snap);
        // After a silence, messages that piled up arrive in a burst. Their
        // lateness says nothing about the network now, so skip it for a second.
        if (local - this.lastSnapLocal > SILENCE_MS) this.quietUntil = local + 1000;
        this.lastSnapLocal = local;
        this.delayTarget = m.delay;
        const now = this.clock.now();
        if (local >= this.quietUntil) this.late.push({ at: local, v: now - m.s });
        this.pruneAcked(m.acks);
        return;
      }
      case 'in':
        for (const it of m.items) this.store(from, it);
        return;
      case 'place':
        if (m.id === this.id) this.setPosition(m.x, m.y, m.rotation);
        return;
      case 'hint':
        this.emit({ type: 'hint', id: from, arrange: m.arrange });
        return;
      case 'tilt':
        if (known) this.tilts.set(from, { x: m.x, y: m.y, at: local });
        return;
      case 'bye':
        this.members.delete(from);
        this.inbox.delete(from);
        this.tilts.delete(from);
        this.gone.set(from, local);
        this.refreshDevices();
        this.emit({ type: 'left', id: from });
        return;
    }
  }

  private store(from: string, it: InputItem): void {
    let box = this.inbox.get(from);
    if (!box) this.inbox.set(from, (box = []));
    if (box.some((b) => b.q === it.q)) return;
    if (box.length > 512) box.shift();
    box.push(it);
  }

  private pruneAcked(acks: Record<string, number>): void {
    const mineAck = acks[this.id] ?? 0;
    this.outbox = this.outbox.filter((it) => it.q > mineAck);
    for (const [id, box] of this.inbox) {
      const a = acks[id] ?? 0;
      this.inbox.set(
        id,
        box.filter((it) => it.q > a),
      );
    }
    // Keep my recent touches a little longer: the drawn state lags the newest.
    const cutoff = this.clock.now() - 3000;
    this.mine = this.mine.filter((it) => it.q > mineAck || it.at > cutoff);
  }

  private sendTilt(local: number): void {
    const v = this.myTilt;
    if (!v || !this.visible) return;
    this.tilts.set(this.id, { ...v, at: local });
    const last = this.tiltSent;
    const since = last ? local - last.at : Infinity;
    const changed = !last || Math.abs(last.x - v.x) > 0.01 || Math.abs(last.y - v.y) > 0.01;
    if (since < TILT_MS || (!changed && since < TILT_REPEAT_MS)) return;
    this.tiltSent = { ...v, at: local };
    if (this.members.size) this.t.send({ t: 'tilt', x: v.x, y: v.y });
  }

  private flushInputs(local: number, now: boolean): void {
    if (this.outbox.length === 0 || this.members.size === 0) return;
    if (!now && local - this.lastInSent < RESEND_MS) return;
    this.lastInSent = local;
    this.inputsDirty = false;
    this.t.send({ t: 'in', items: this.outbox.slice(-64) });
  }

  // ---------- leadership ----------

  private elect(now: number, local: number): void {
    if (!this.me) return;
    const list: Member[] = [
      { id: this.id, joinedAt: this.me.joinedAt, visible: this.visible, hasState: this.hasState(), lastSeen: local },
    ];
    for (const [id, m] of this.members) {
      list.push({ id, joinedAt: m.dev.joinedAt, visible: m.vis, hasState: m.has, lastSeen: m.lastSeen });
    }
    let next = electLeader(list, local, this.id);
    // A fresh device must not invent a new world while others may hold one:
    // wait until it has heard from everyone the relay listed, or a short while.
    if (next === this.id && !this.hasState()) {
      const heardAll = this.peersKnown && [...this.peerIds].every((id) => this.members.has(id));
      const anyoneHas = [...this.members.values()].some((m) => m.has);
      if (anyoneHas || (!heardAll && local - this.joinLocal < 2000)) next = null;
    }
    if (next !== this.leader) {
      this.leader = next;
      if (next !== this.id) this.lead = null;
      this.emit({ type: 'leader', id: next });
    }
    void now;
  }

  private table(get: () => { state: S | null; rng: number; t: number }, setRng: (r: number) => void): Table<S> {
    const devices = this.devicesCache;
    const buffer = this.buffer;
    const tilts = this.tilts;
    const localNow = this.localNow;
    return {
      devices,
      get time() {
        return get().t / 1000;
      },
      random() {
        const [v, n] = nextRandom(get().rng);
        setRng(n);
        return v;
      },
      nearestScreen(p: Vec, inset = 0) {
        return nearestOnScreen(devices, p, inset);
      },
      stateAt(time: number) {
        return buffer.sample(time * 1000)?.state ?? null;
      },
      tilt(id: string) {
        const v = tilts.get(id);
        return v && localNow() - v.at < TILT_STALE_MS ? { x: v.x, y: v.y } : null;
      },
    };
  }

  private leadTable(): Table<S> {
    return this.table(
      () => this.lead!,
      (r) => (this.lead!.rng = r),
    );
  }

  private runLeader(now: number): void {
    if (!this.lead) this.takeOver(now);
    const L = this.lead!;
    const table = this.leadTable();

    // Apply touches in order, each exactly once.
    for (const [dev, box] of this.inbox) {
      const done = L.acks[dev] ?? 0;
      const todo = box.filter((it) => it.q > done).sort((a, b) => a.q - b.q);
      for (const it of todo) {
        this.logic.onTouch(this.toEvent(dev, it), L.state, table);
        L.acks[dev] = it.q;
      }
    }
    if (this.inbox.size) this.pruneAcked(L.acks);

    let steps = 0;
    // Up to 4 s of catch-up per frame: enough to continue seamlessly after a
    // leader vanished, without freezing the page.
    while (L.t + STEP_MS <= now && steps < 240) {
      this.logic.step(L.state, STEP_MS / 1000, table);
      L.t += STEP_MS;
      steps++;
      const snap: Snap<S> = { t: L.t, state: structuredClone(L.state), rng: L.rng, acks: { ...L.acks }, src: this.id };
      this.buffer.push(snap);
      if (++L.sinceSnap >= SNAP_EVERY) {
        L.sinceSnap = 0;
        this.broadcast(snap);
      }
    }
    // Far behind (the whole room slept): skip ahead instead of fast-forwarding.
    if (now - L.t > 4000) L.t = now - STEP_MS;
    this.lastSnapLocal = this.localNow();
    this.delayTarget = this.roomDelay();
  }

  /** Become leader: continue from the newest known state, or make a new world. */
  private takeOver(now: number): void {
    const n = this.buffer.newest;
    if (n) {
      this.lead = { state: structuredClone(n.state), rng: n.rng, t: n.t, acks: { ...n.acks }, sinceSnap: 0 };
      // Catch up from where the last leader stopped, exactly as followers extrapolated.
      if (now - n.t > 4000) this.lead.t = now - STEP_MS;
      return;
    }
    this.lead = { state: null as unknown as S, rng: this.seed | 0, t: now, acks: {}, sinceSnap: 0 };
    this.lead.state = this.logic.setup(this.leadTable());
    this.buffer.push({ t: now, state: structuredClone(this.lead.state), rng: this.lead.rng, acks: {}, src: this.id });
  }

  private broadcast(snap: Snap<S>): void {
    if (this.members.size === 0) return;
    this.t.send({ t: 'snap', s: snap.t, delay: this.delay, rng: snap.rng, acks: snap.acks, w: snap.state });
  }

  /** One fixed step forward from a snapshot, without touching it. Used for extrapolation. */
  private advance(from: Snap<S>): Snap<S> {
    const cur = { state: structuredClone(from.state), rng: from.rng, t: from.t };
    const table = this.table(
      () => cur,
      (r) => (cur.rng = r),
    );
    this.logic.step(cur.state, STEP_MS / 1000, table);
    return { t: from.t + STEP_MS, state: cur.state, rng: cur.rng, acks: from.acks };
  }

  // ---------- render delay ----------

  /** Delay this device needs so snapshots arrive before they are drawn. */
  private need(): number {
    const local = this.localNow();
    this.late = this.late.filter((s) => local - s.at < 3000);
    if (this.late.length < 5) return BASE_DELAY;
    const v = this.late.map((s) => s.v).sort((a, b) => a - b);
    const p95 = v[Math.min(v.length - 1, Math.floor(v.length * 0.95))]!;
    return Math.min(1000, Math.max(BASE_DELAY, p95 + SNAP_MS + 15));
  }

  /** The leader picks one delay for the whole room, so every screen draws the same moment. */
  private roomDelay(): number {
    const local = this.localNow();
    let d = BASE_DELAY;
    for (const m of this.members.values()) if (m.vis && local - m.lastSeen < SILENCE_MS) d = Math.max(d, m.need);
    return d;
  }

  private slewDelay(local: number): void {
    const dt = Math.max(0, local - this.lastSlew);
    this.lastSlew = local;
    const gap = this.delayTarget - this.delay;
    const step = dt * DELAY_SLEW;
    this.delay += Math.max(-step, Math.min(step, gap));
  }

  // ---------- helpers ----------

  private toEvent(dev: string, it: InputItem): TouchEvent {
    return {
      kind: it.k,
      pointer: `${dev}:${it.p}`,
      device: dev,
      x: it.x,
      y: it.y,
      time: it.at / 1000,
      seen: it.seen / 1000,
      vx: it.vx,
      vy: it.vy,
    };
  }

  private emit(e: SessionEvent): void {
    for (const fn of this.listeners) fn(e);
  }
}
