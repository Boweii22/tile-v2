/**
 * Milestone 1's bar: the fish crosses seams cleanly with 150 ms of fake delay.
 * "Cleanly" is measured: at every frame, every screen's drawn fish must agree
 * to within a few mm, and no screen may see it jump between frames.
 */
import { onScreen, SimRoom, type NetConditions, type SimDeviceSpec } from '@tile/core';
import { describe, expect, it } from 'vitest';
import pond, { type PondState } from './index.ts';

// A phone, a tablet turned on its side, and a laptop, in a row with real gaps.
const table: SimDeviceSpec[] = [
  { width: 70, height: 150, x: 0, y: 0, bezel: 4, clockError: 800, driftPpm: 40 },
  { width: 180, height: 250, x: 176, y: 0, rotation: 90, bezel: 6, clockError: -1500, driftPpm: -60, joinAt: 400 },
  { width: 300, height: 190, x: 468, y: 10, bezel: 5, clockError: 300, joinAt: 800 },
];
const probe = pond.probe!;

interface Report {
  p99: number;
  max: number;
  jump: number;
  crossings: number;
  frames: number;
}

function measure(room: SimRoom<PondState>, ms: number, during?: (t: number) => void): Report {
  const errors: number[] = [];
  const last = new Map<string, { x: number; y: number }>();
  let jump = 0;
  let where: string | null = null;
  let crossings = 0;
  const start = room.scheduler.now();
  room.run(ms, (r) => {
    during?.(r.scheduler.now() - start);
    const probes = r.probes(probe);
    if (probes.size < 2) return;
    errors.push(r.disagreement(probe));
    for (const [id, [p]] of probes) {
      const q = last.get(id);
      if (q && p) jump = Math.max(jump, Math.hypot(p.x - q.x, p.y - q.y));
      if (p) last.set(id, p);
    }
    // Count seam crossings: the fish's head going from one screen to another.
    const head = [...probes.values()][0]![0]!;
    const on = r.devices.find((d) => d.alive && d.frame && onScreen(d.frame.me, head))?.id ?? null;
    if (on && where && on !== where) crossings++;
    if (on) where = on;
  });
  errors.sort((a, b) => a - b);
  return {
    p99: errors[Math.floor(errors.length * 0.99)] ?? Infinity,
    max: errors[errors.length - 1] ?? Infinity,
    jump,
    crossings,
    frames: errors.length,
  };
}

function settle(cond: NetConditions): SimRoom<PondState> {
  const room = new SimRoom(pond, cond, table);
  room.run(8000); // clocks converge, render delay settles
  return room;
}

describe('pond across three screens', () => {
  it('crosses seams cleanly with 150 ms delay', () => {
    const room = settle({ delay: 150, jitter: 20, loss: 0 });
    const r = measure(room, 60_000);
    console.log('150 ms:', r);
    expect(r.crossings).toBeGreaterThanOrEqual(4);
    expect(r.p99).toBeLessThan(5);
    expect(r.max).toBeLessThan(8);
    // Fastest swim is 52 mm/s: 0.87 mm a frame, plus render-delay slewing.
    expect(r.jump).toBeLessThan(1.5);
  });

  it('holds up with 200 ms delay and 5% of messages lost', () => {
    const room = settle({ delay: 200, jitter: 30, loss: 0.05 });
    const r = measure(room, 40_000);
    console.log('200 ms + 5% loss:', r);
    expect(r.p99).toBeLessThan(5);
    expect(r.jump).toBeLessThan(1.5);
  });

  it('recovers after a screen is offline for 2 seconds', () => {
    const room = settle({ delay: 100, jitter: 10, loss: 0 });
    room.relay.setOffline('d2', 2000);
    room.run(2000);
    room.run(2000); // back: catch up
    const r = measure(room, 20_000);
    console.log('after 2 s offline:', r);
    expect(r.p99).toBeLessThan(5);
    expect(r.jump).toBeLessThan(1.5);
  });

  it('keeps swimming without a jump when the leader disappears mid-swim', () => {
    const room = settle({ delay: 150, jitter: 20, loss: 0 });
    const r = measure(room, 20_000, (t) => {
      if (Math.abs(t - 5000) < 1) room.kill('d0');
    });
    console.log('leader vanished:', r);
    expect(room.devices[1]!.frame?.leader).toBe('d1');
    expect(r.jump).toBeLessThan(1.5);
    expect(r.p99).toBeLessThan(5);
  });

  it('applies taps from every screen, and the fish goes to eat', () => {
    const room = settle({ delay: 150, jitter: 20, loss: 0 });
    const laptop = room.devices[2]!;
    laptop.session.touch('down', 1, 450, 0);
    laptop.session.touch('up', 1, 450, 0);
    room.run(600);
    const s = room.devices[0]!.frame!.latest!;
    expect(s.ripples.some((r) => r.k === 1 && Math.abs(r.x - 450) < 0.01)).toBe(true);
    room.run(30_000);
    expect(room.devices[0]!.frame!.latest!.food.length).toBe(0);
  });

  it('flicks a lily pad off one screen and it lands on another, never in a gap', () => {
    const room = settle({ delay: 150, jitter: 20, loss: 0 });
    const phone = room.devices[0]!;
    const s0 = phone.frame!.state!;
    const pad = s0.pads[0]!;
    const sess = phone.session;
    sess.touch('down', 7, pad.x, pad.y);
    room.run(50);
    sess.touch('move', 7, pad.x + 10, pad.y, 600, 0);
    room.run(50);
    // Fling right at 600 mm/s: it would stop 150 mm away, past the phone's edge.
    sess.touch('up', 7, pad.x + 20, pad.y, 600, 0);
    room.run(5000);
    const s = room.devices[1]!.frame!.state!;
    const p = s.pads[0]!;
    expect(p.owner).toBeNull();
    expect(p.glide).toBeNull();
    const devices = room.devices[1]!.frame!.devices;
    const host = devices.find((d) => onScreen(d, p, p.r * 0.7 - 0.01));
    expect(host?.id).toBe('d1'); // it travelled onto the tablet
  });
});
