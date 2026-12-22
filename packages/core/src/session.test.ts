import { describe, expect, it } from 'vitest';
import { SimRoom } from './harness.ts';
import type { WorldLogic } from './logic.ts';
import type { Vec } from './geometry.ts';

/** A dot that wanders using the seeded random, and counts taps. */
type Dot = { x: number; y: number; a: number; taps: number; seenTaps: string[] };
const dot: WorldLogic<Dot> = {
  setup: () => ({ x: 0, y: 0, a: 0, taps: 0, seenTaps: [] }),
  step(s, dt, t) {
    s.a += (t.random() - 0.5) * 0.2;
    s.x += Math.cos(s.a) * 50 * dt;
    s.y += Math.sin(s.a) * 50 * dt;
  },
  onTouch(e, s) {
    if (e.kind === 'down') {
      s.taps++;
      s.a += 1; // a tap turns the dot, so diverged copies really differ
      s.seenTaps.push(e.pointer);
    }
  },
  blend: (a, b, f) => ({ ...b, x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }),
  probe: (s) => [{ x: s.x, y: s.y }],
};

const phone = { width: 70, height: 150, x: 0, y: 0 };
const laptop = { width: 300, height: 190, x: 200, y: 0 };

describe('Session in a simulated room', () => {
  it('elects the oldest device and shares one world', () => {
    const room = new SimRoom(dot, { delay: 60, jitter: 10, loss: 0 }, [
      { ...phone, clockError: 4000 },
      { ...laptop, clockError: -900, joinAt: 500 },
    ]);
    room.run(4000);
    const [a, b] = room.devices;
    expect(a!.frame?.leader).toBe('d0');
    expect(b!.frame?.leader).toBe('d0');
    expect(a!.session.isLeader).toBe(true);
    expect(b!.frame?.state).not.toBeNull();
    expect(room.disagreement(dot.probe!)).toBeLessThan(2);
  });

  it('applies every tap exactly once, even with 5% of messages lost', () => {
    const room = new SimRoom(dot, { delay: 200, jitter: 30, loss: 0.05 }, [phone, { ...laptop, joinAt: 200 }]);
    room.run(3000);
    const tapper = room.devices[1]!;
    for (let i = 0; i < 40; i++) {
      tapper.session.touch('down', i, 10, 10);
      tapper.session.touch('up', i, 10, 10);
      room.run(100);
    }
    room.run(3000);
    const s = room.devices[0]!.frame!.state!;
    expect(s.taps).toBe(40);
    expect(new Set(s.seenTaps).size).toBe(40);
  });

  it('hands over without a jump when the leader vanishes', () => {
    const room = new SimRoom(dot, { delay: 80, jitter: 10, loss: 0 }, [
      phone,
      { ...laptop, joinAt: 300 },
      { ...phone, x: 400, joinAt: 600 },
    ]);
    room.run(4000);
    const last = new Map<string, { x: number; y: number }>();
    let worst = 0;
    room.kill('d0');
    room.run(6000, (r) => {
      for (const [id, [p]] of r.probes(dot.probe!)) {
        const q = last.get(id);
        if (q && p) worst = Math.max(worst, Math.hypot(p.x - q.x, p.y - q.y));
        if (p) last.set(id, p);
      }
    });
    expect(room.devices[1]!.frame?.leader).toBe('d1');
    expect(room.devices[2]!.frame?.leader).toBe('d1');
    // 50 mm/s at 60 fps is 0.83 mm a frame; allow for the delay slewing.
    expect(worst).toBeLessThan(1.5);
    expect(room.disagreement(dot.probe!)).toBeLessThan(2);
  });

  it('lets a sleeping leader come back without stealing the room with stale state', () => {
    const room = new SimRoom(dot, { delay: 50, jitter: 5, loss: 0 }, [phone, { ...laptop, joinAt: 300 }]);
    room.run(3000);
    room.setVisible('d0', false);
    room.run(4000);
    expect(room.devices[1]!.frame?.leader).toBe('d1');
    room.setVisible('d0', true);
    room.run(4000);
    expect(room.disagreement(dot.probe!)).toBeLessThan(2);
  });

  it('drops garbage from a misbehaving device', () => {
    const room = new SimRoom(dot, { delay: 20, jitter: 0, loss: 0 }, [phone]);
    room.run(1000);
    const rogue = room.relay.connect('rogue');
    for (let i = 0; i < 50; i++) rogue.send({ t: 'dev', dev: { id: 'someone-else' } } as never);
    for (let i = 0; i < 1000; i++) rogue.send({ t: 'bye' } as never);
    room.run(500);
    expect(room.devices[0]!.session.dropped).toBeGreaterThan(50);
    expect(room.devices[0]!.session.isLeader).toBe(true);
  });
});

describe('after a split', () => {
  it('a screen that was cut off rejoins the leader’s world without flipping between two versions', () => {
    const room = new SimRoom(dot, { delay: 40, jitter: 5, loss: 0 }, [phone, { ...laptop, joinAt: 300 }]);
    room.run(3000);
    // The follower loses the network long enough to start leading its own copy.
    room.relay.setOffline('d1', 3000);
    room.run(2000);
    room.devices[0]!.session.touch('down', 1, 0, 0); // the leader's side changes meanwhile
    room.run(1000);
    expect(room.devices[1]!.session.isLeader).toBe(true);
    room.run(1500); // back online: hears the real leader again
    expect(room.devices[1]!.frame?.leader).toBe('d0');
    // From here on the two screens must agree, every frame.
    let worst = 0;
    room.run(4000, (r) => (worst = Math.max(worst, r.disagreement(dot.probe!))));
    expect(worst).toBeLessThan(2);
  });
});

describe('tilt', () => {
  it('reaches the leader, and goes stale when a screen stops sending it', () => {
    const seen: (Vec | null)[] = [];
    const logic: WorldLogic<{ n: number }> = {
      setup: () => ({ n: 0 }),
      step: (_s, _dt, table) => void seen.push(table.tilt('d1')),
      onTouch: () => {},
    };
    const room = new SimRoom(logic, { delay: 40, jitter: 5, loss: 0 }, [phone, { ...laptop, joinAt: 300 }]);
    room.run(2000);
    room.devices[1]!.session.tilt({ x: 0.4, y: -0.1 });
    room.run(500);
    expect(room.devices[0]!.session.isLeader).toBe(true);
    expect(seen.at(-1)).toEqual({ x: 0.4, y: -0.1 });
    room.setVisible('d1', false); // locked: stops sending
    room.run(2000);
    expect(seen.at(-1)).toBeNull();
  });
});
