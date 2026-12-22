import { describe, expect, it } from 'vitest';
import {
  deviceToTable,
  footprint,
  nearestOnScreen,
  onScreen,
  placeBeside,
  ROTATIONS,
  screenToTable,
  tableToDevice,
  tableToScreen,
  viewMatrix,
  type Device,
} from './geometry.ts';

const dev = (over: Partial<Device> = {}): Device => ({
  id: 'a',
  x: 100,
  y: 50,
  width: 70,
  height: 150,
  rotation: 0,
  pxPerMm: 5.6,
  bezel: 4,
  joinedAt: 0,
  ...over,
});

describe('geometry', () => {
  it('round-trips table ↔ device for every rotation', () => {
    for (const rotation of ROTATIONS) {
      const d = dev({ rotation });
      for (let i = 0; i < 50; i++) {
        const p = { x: Math.sin(i) * 300, y: Math.cos(i * 1.7) * 200 };
        const q = deviceToTable(d, tableToDevice(d, p));
        expect(q.x).toBeCloseTo(p.x, 9);
        expect(q.y).toBeCloseTo(p.y, 9);
        const s = screenToTable(d, tableToScreen(d, p));
        expect(s.x).toBeCloseTo(p.x, 9);
      }
    }
  });

  it('turns clockwise: a phone at 90° has its top edge on the right', () => {
    const d = dev({ x: 0, y: 0, width: 60, height: 120, rotation: 90 });
    // Device top-left and top-right corners.
    const tl = deviceToTable(d, { x: 0, y: 0 });
    const tr = deviceToTable(d, { x: 60, y: 0 });
    expect(tl).toEqual({ x: 60, y: -30 });
    expect(tr).toEqual({ x: 60, y: 30 });
    expect(footprint(d)).toEqual({ x: -60, y: -30, w: 120, h: 60 });
  });

  it('180° and 270° map the centre to the centre and corners to opposite corners', () => {
    const d = dev({ x: 10, y: 20, width: 40, height: 80, rotation: 180 });
    expect(deviceToTable(d, { x: 20, y: 40 })).toEqual({ x: 10, y: 20 });
    expect(deviceToTable(d, { x: 0, y: 0 })).toEqual({ x: 30, y: 60 });
    const e = dev({ x: 0, y: 0, width: 60, height: 120, rotation: 270 });
    expect(deviceToTable(e, { x: 0, y: 0 })).toEqual({ x: -60, y: 30 });
  });

  it('viewMatrix agrees with tableToScreen', () => {
    for (const rotation of ROTATIONS) {
      const d = dev({ rotation });
      const [a, b, c, dd, e, f] = viewMatrix(d);
      const p = { x: 123.4, y: -56.7 };
      const s = tableToScreen(d, p);
      expect(a * p.x + c * p.y + e).toBeCloseTo(s.x, 9);
      expect(b * p.x + dd * p.y + f).toBeCloseTo(s.y, 9);
    }
  });

  it('finds the nearest screen point from a gap, with an inset', () => {
    const a = dev({ id: 'a', x: 0, y: 0, width: 100, height: 100 });
    const b = dev({ id: 'b', x: 130, y: 0, width: 100, height: 100 });
    // Gap is x in (50, 80). A point at 60 is nearer a.
    expect(nearestOnScreen([a, b], { x: 60, y: 0 }, 10)).toEqual({ x: 40, y: 0 });
    expect(nearestOnScreen([a, b], { x: 75, y: 0 }, 10)).toEqual({ x: 90, y: 0 });
    // On a screen already: unchanged.
    expect(nearestOnScreen([a, b], { x: 10, y: 5 }, 10)).toEqual({ x: 10, y: 5 });
    expect(onScreen(a, { x: 49, y: 0 }, 0)).toBe(true);
    expect(onScreen(a, { x: 49, y: 0 }, 2)).toBe(false);
  });

  it('places a new device to the right of the rightmost one', () => {
    const a = dev({ id: 'a', x: 0, y: 0, width: 100, height: 60, bezel: 5 });
    const n = dev({ id: 'n', width: 70, height: 150, bezel: 4 });
    const p = placeBeside([a], n, 6);
    expect(p).toEqual({ x: 50 + 5 + 6 + 4 + 35, y: 0 });
  });
});
