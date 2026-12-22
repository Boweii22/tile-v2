/**
 * Who's in charge. The longest-present visible device leads. A device that has
 * gone quiet for `silenceMs` is skipped. Devices that already hold the world
 * state come first, so a returning device cannot take over with nothing.
 *
 * Every device runs this same pure function over the same member list, so
 * they all reach the same answer without a vote.
 */
export interface Member {
  id: string;
  joinedAt: number;
  visible: boolean;
  hasState: boolean;
  /** Local ms when last heard from. */
  lastSeen: number;
}

export const SILENCE_MS = 1500;

export function electLeader(members: readonly Member[], localNow: number, selfId: string, silenceMs = SILENCE_MS): string | null {
  const alive = members.filter((m) => m.visible && (m.id === selfId || localNow - m.lastSeen <= silenceMs));
  const ready = alive.filter((m) => m.hasState);
  const pool = ready.length > 0 ? ready : alive;
  let best: Member | null = null;
  for (const m of pool) {
    if (!best || m.joinedAt < best.joinedAt || (m.joinedAt === best.joinedAt && m.id < best.id)) best = m;
  }
  return best ? best.id : null;
}
