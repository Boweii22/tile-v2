import { describe, expect, it } from 'vitest';
import { decodeJson, isPlainJson, MAX_MESSAGE, parsePeerMsg, parsePong, RateLimiter } from './protocol.ts';

const device = { id: 'abc', x: 1, y: 2, width: 70, height: 150, rotation: 90, pxPerMm: 5.6, bezel: 4, joinedAt: 1000 };
const input = { q: 1, k: 'down', p: 0, x: 1, y: 2, at: 100, seen: 0, vx: 0, vy: 0 };

describe('message checks', () => {
  it('accepts well-formed messages and copies only known fields', () => {
    const m = parsePeerMsg({ t: 'dev', dev: { ...device, evil: '<img onerror>' }, vis: true, has: false, need: 100 });
    expect(m).toEqual({ t: 'dev', dev: device, vis: true, has: false, need: 100 });
    expect(parsePeerMsg({ t: 'in', items: [input] })).toEqual({ t: 'in', items: [input] });
    expect(parsePeerMsg({ t: 'snap', s: 5, delay: 120, rng: 42, acks: { abc: 3 }, w: { a: [1, 2], b: 'x' } })).not.toBeNull();
    expect(parsePeerMsg({ t: 'place', id: 'abc', x: 0, y: 0, rotation: 270 })).not.toBeNull();
    expect(parsePong({ t: 'pong', id: 1, t0: 2, ts: 3 })).toEqual({ t: 'pong', id: 1, t0: 2, ts: 3 });
  });

  it('rejects malformed messages', () => {
    const bad: unknown[] = [
      null,
      42,
      'dev',
      [],
      { t: 'nope' },
      { t: 'dev', dev: { ...device, rotation: 45 }, vis: true, has: true, need: 0 },
      { t: 'dev', dev: { ...device, x: NaN }, vis: true, has: true, need: 0 },
      { t: 'dev', dev: { ...device, id: '../../etc' }, vis: true, has: true, need: 0 },
      { t: 'dev', dev: { ...device, width: 1e9 }, vis: true, has: true, need: 0 },
      { t: 'dev', dev: device, vis: 'yes', has: true, need: 0 },
      { t: 'in', items: [] },
      { t: 'in', items: [{ ...input, k: 'explode' }] },
      { t: 'in', items: [{ ...input, q: 1.5 }] },
      { t: 'in', items: new Array(65).fill(input) },
      { t: 'snap', s: 5, delay: 120, rng: 42, acks: { 'bad id!': 3 }, w: {} },
      { t: 'snap', s: 5, delay: 120, rng: 42, acks: {}, w: { s: 'x'.repeat(3000) } },
      { t: 'place', id: 'abc', x: 0, y: 0, rotation: 30 },
      { t: 'pong', id: 1, t0: 2 },
    ];
    for (const b of bad) expect(parsePeerMsg(b) ?? parsePong(b)).toBeNull();
  });

  it('refuses prototype tricks and deep nesting in world state', () => {
    expect(isPlainJson(JSON.parse('{"__proto__": {"x": 1}}'))).toBe(false);
    expect(isPlainJson({ constructor: 1 })).toBe(false);
    let deep: unknown = 1;
    for (let i = 0; i < 20; i++) deep = [deep];
    expect(isPlainJson(deep)).toBe(false);
    expect(isPlainJson(new Array(5001).fill(0))).toBe(false);
    expect(isPlainJson({ a: [1, 2, { b: null, c: true, d: 'text' }] })).toBe(true);
    expect(isPlainJson(new Date())).toBe(false);
  });

  it('drops oversized and broken text before parsing', () => {
    expect(decodeJson('x'.repeat(MAX_MESSAGE + 1))).toBeUndefined();
    expect(decodeJson('{"t":')).toBeUndefined();
    expect(decodeJson('{"t":"bye"}')).toEqual({ t: 'bye' });
  });

  it('keeps text as text', () => {
    // There is no free-text field in v1 messages; ids are restricted to [A-Za-z0-9_-].
    expect(parsePeerMsg({ t: 'place', id: '<script>', x: 0, y: 0, rotation: 0 })).toBeNull();
  });

  it('rate-limits a sender who sends too often', () => {
    const r = new RateLimiter(10, 20, 0);
    let ok = 0;
    for (let i = 0; i < 100; i++) if (r.allow(0)) ok++;
    expect(ok).toBe(20);
    expect(r.allow(50)).toBe(false); // 0.5 tokens back
    expect(r.allow(200)).toBe(true); // 2 tokens back
  });
  it('accepts tilt only as two numbers within ±1 g', () => {
    expect(parsePeerMsg({ t: 'tilt', x: 0.3, y: -0.2 })).toEqual({ t: 'tilt', x: 0.3, y: -0.2 });
    expect(parsePeerMsg({ t: 'tilt', x: 2, y: 0 })).toBeNull();
    expect(parsePeerMsg({ t: 'tilt', x: '0.3', y: 0 })).toBeNull();
    expect(parsePeerMsg({ t: 'tilt', x: NaN, y: 0 })).toBeNull();
    expect(parsePeerMsg({ t: 'tilt', x: 0 })).toBeNull();
    expect(parsePeerMsg({ t: 'tilt', x: 0, y: 0, extra: '<b>' })).toEqual({ t: 'tilt', x: 0, y: 0 });
  });
});
