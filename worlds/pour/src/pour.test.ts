import { SimRoom, type SimDeviceSpec } from '@tile/core';
import { describe, expect, it } from 'vitest';
import pour, { capacity, GRACE, totalWater, type PourState } from './index.ts';

// A phone and a laptop side by side with a 20 mm gap, then a tablet.
const phone: SimDeviceSpec = { width: 70, height: 150, x: 0, y: 0 };
const laptop: SimDeviceSpec = { width: 300, height: 190, x: 205, y: 0, joinAt: 300 };
const tablet: SimDeviceSpec = { width: 180, height: 250, x: 485, y: 0, joinAt: 600 };
const net = { delay: 40, jitter: 10, loss: 0.02 };

function leaderState(room: SimRoom<PourState>): PourState {
  for (const d of room.devices) if (d.alive && d.session.isLeader) return d.frame!.latest!;
  throw new Error('no leader');
}
const tank = (s: PourState, id: string) => s.tanks.find((t) => t.id === id)!;
const tilt = (room: SimRoom<PourState>, id: string, x: number) => room.devices.find((d) => d.id === id)!.session.tilt({ x, y: 0 });

/** Check after every frame that no water appeared or vanished. */
function watch(room: SimRoom<PourState>) {
  const seen = { frames: 0, worst: 0 };
  return {
    run(ms: number) {
      room.run(ms, (r) => {
        const s = leaderState(r);
        seen.frames++;
        seen.worst = Math.max(seen.worst, Math.abs(totalWater(s) - s.added));
      });
    },
    seen,
  };
}

describe('pour', () => {
  it('tipping the phone towards the laptop pours across the gap, and the laptop rises by the right amount', () => {
    const room = new SimRoom(pour, net, [phone, laptop]);
    room.run(2000);
    const s0 = leaderState(room);
    const phoneStart = tank(s0, 'd0').vol;
    const lapStart = tank(s0, 'd1').vol;
    expect(phoneStart).toBe(Math.round(0.42 * capacity(tank(s0, 'd0').g)));
    tilt(room, 'd0', Math.sin(0.5)); // about 29° towards the laptop
    const w = watch(room);
    w.run(8000);
    tilt(room, 'd0', 0);
    w.run(3000);
    const s = leaderState(room);
    expect(w.seen.worst).toBe(0);
    expect(s.drops.length).toBe(0);
    expect(tank(s, 'd0').vol).toBe(0);
    expect(tank(s, 'd1').vol).toBe(lapStart + phoneStart);
    // Level = water ÷ width: the laptop rises by phone water ÷ laptop width.
    expect(tank(s, 'd1').vol / 300 - lapStart / 300).toBeCloseTo(phoneStart / 300, 6);
    // The phone's fish went with the water.
    expect(s.fish.every((f) => f.tank === 'd1')).toBe(true);
  });

  it('pours only towards a screen beside the low side', () => {
    const room = new SimRoom(pour, net, [phone, laptop]);
    room.run(2000);
    const start = tank(leaderState(room), 'd0').vol;
    tilt(room, 'd0', -Math.sin(0.5)); // away from the laptop: nothing there
    room.run(4000);
    const s = leaderState(room);
    expect(tank(s, 'd0').vol).toBe(start);
    expect(tank(s, 'd0').lean).toBeLessThan(-0.8);
    expect(s.drops.length).toBe(0);
  });

  it('keeps every drop of water over 50 pours back and forth, with three screens', () => {
    const room = new SimRoom(pour, net, [phone, laptop, tablet]);
    room.run(2000);
    const w = watch(room);
    for (let i = 0; i < 50; i++) {
      const dir = i % 2 === 0 ? 1 : -1;
      const who = ['d0', 'd1', 'd2'][i % 3]!;
      tilt(room, who, dir * Math.sin(0.45));
      w.run(900);
      tilt(room, who, 0);
    }
    // Brim-full screens may trickle for a while after the last pour, but it ends.
    let waited = 0;
    while (leaderState(room).drops.length && waited < 30_000) {
      w.run(1000);
      waited += 1000;
    }
    const s = leaderState(room);
    expect(w.seen.worst).toBe(0);
    expect(s.drops.length).toBe(0);
    expect(totalWater(s)).toBe(s.added);
    expect(s.tanks.filter((t) => t.poured).length).toBeGreaterThanOrEqual(2);
  });

  it('colours mix by amount as they meet', () => {
    const room = new SimRoom(pour, net, [phone, laptop]);
    room.run(2000);
    const s0 = leaderState(room);
    const a = tank(s0, 'd0');
    const b = tank(s0, 'd1');
    const expect0 = a.col.map((c, i) => (c * a.vol + b.col[i]! * b.vol) / (a.vol + b.vol));
    tilt(room, 'd0', Math.sin(0.5));
    room.run(9000);
    const got = tank(leaderState(room), 'd1').col;
    for (let i = 0; i < 3; i++) expect(got[i]).toBeCloseTo(expect0[i]!, 6);
  });

  it('dragging the water pours too (the touch way to play)', () => {
    const room = new SimRoom(pour, net, [phone, laptop]);
    room.run(2000);
    const start = tank(leaderState(room), 'd0').vol;
    const s = room.devices[0]!.session;
    s.touch('down', 1, 10, 0);
    for (let i = 1; i <= 10; i++) {
      room.run(30);
      s.touch('move', 1, 10 + i * 5, 0);
    }
    room.run(3000);
    expect(tank(leaderState(room), 'd0').vol).toBeLessThan(start * 0.5);
    s.touch('up', 1, 60, 0);
    room.run(2000);
    expect(Math.abs(tank(leaderState(room), 'd0').lean)).toBeLessThan(0.1);
  });

  it('a screen that leaves pours its water out to the others, and one that comes back in time keeps it', () => {
    const room = new SimRoom(pour, net, [phone, laptop, tablet]);
    room.run(2500);
    const w = watch(room);
    // Short drop: back within the grace period, nothing moves.
    const before = tank(leaderState(room), 'd2').vol;
    room.relay.setOffline('d2', 2000);
    w.run(3500);
    expect(tank(leaderState(room), 'd2').vol).toBe(before);
    // Gone for good.
    room.kill('d2');
    w.run((GRACE + 4) * 1000);
    const s = leaderState(room);
    expect(s.tanks.find((t) => t.id === 'd2')).toBeUndefined();
    expect(s.drops.length).toBe(0);
    expect(w.seen.worst).toBe(0);
    expect(totalWater(s)).toBe(s.added);
    expect(s.fish.every((f) => f.tank === 'd0' || f.tank === 'd1')).toBe(true);
  });

  it('the leader leaving mid-pour loses nothing', () => {
    const room = new SimRoom(pour, net, [phone, laptop, tablet]);
    room.run(2000);
    tilt(room, 'd1', Math.sin(0.5)); // laptop pours into the tablet
    room.run(1200);
    const mid = leaderState(room);
    const total = mid.added;
    room.kill('d0'); // the phone was leading
    room.run(800);
    tilt(room, 'd1', 0);
    room.run((GRACE + 5) * 1000);
    const s = leaderState(room);
    expect(s.drops.length).toBe(0);
    expect(totalWater(s)).toBe(total);
    expect(s.added).toBe(total);
  });

  it('with one screen it still sloshes, and nothing pours anywhere', () => {
    const room = new SimRoom(pour, net, [phone]);
    room.run(2000);
    const start = tank(leaderState(room), 'd0').vol;
    tilt(room, 'd0', 0.7);
    room.run(3000);
    const s = leaderState(room);
    expect(tank(s, 'd0').vol).toBe(start);
    expect(Math.abs(tank(s, 'd0').lean)).toBeGreaterThan(0.5);
  });
});
