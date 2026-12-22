import { describe, expect, it } from 'vitest';
import { electLeader, type Member } from './leader.ts';

const m = (id: string, joinedAt: number, over: Partial<Member> = {}): Member => ({
  id,
  joinedAt,
  visible: true,
  hasState: true,
  lastSeen: 1000,
  ...over,
});

describe('electLeader', () => {
  it('picks the longest-present device', () => {
    expect(electLeader([m('b', 20), m('a', 10), m('c', 30)], 1000, 'c')).toBe('a');
  });
  it('breaks a tie by id so every device agrees', () => {
    expect(electLeader([m('y', 10), m('x', 10)], 1000, 'y')).toBe('x');
  });
  it('skips a device that is asleep or hidden', () => {
    expect(electLeader([m('a', 10, { visible: false }), m('b', 20)], 1000, 'b')).toBe('b');
  });
  it('skips a device silent for 1.5 s, but never skips itself', () => {
    expect(electLeader([m('a', 10, { lastSeen: 0 }), m('b', 20)], 1600, 'b')).toBe('b');
    expect(electLeader([m('a', 10, { lastSeen: 200 }), m('b', 20)], 1600, 'b')).toBe('a');
    expect(electLeader([m('a', 10, { lastSeen: 0 })], 99_999, 'a')).toBe('a');
  });
  it('prefers devices that hold the world, so a returning device cannot lead with nothing', () => {
    expect(electLeader([m('old', 1, { hasState: false }), m('b', 20)], 1000, 'b')).toBe('b');
    expect(electLeader([m('old', 1, { hasState: false }), m('b', 20, { hasState: false })], 1000, 'b')).toBe('old');
  });
  it('returns null when nobody is available', () => {
    expect(electLeader([m('a', 1, { visible: false })], 1000, 'a')).toBeNull();
  });
});
