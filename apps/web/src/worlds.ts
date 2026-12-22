/**
 * Every world the app can run. A room's world is written at the end of its
 * secret ("<22 random characters>-pour"), so a QR link and a short code both
 * bring a new screen into the same world. No suffix means the pond.
 */
import type { World } from '@tile/sdk';
import pond from '@tile/world-pond';
import pour from '@tile/world-pour';

export interface WorldEntry {
  world: World<unknown>;
  /** Not offered in the picker yet (open it with ?world=<id>). */
  hidden: boolean;
  /** What it needs, for the picker label. */
  needs: string;
}

export const WORLDS: Record<string, WorldEntry> = {
  pond: { world: pond as World<unknown>, hidden: false, needs: '' },
  pour: { world: pour as World<unknown>, hidden: true, needs: 'Needs 2 screens and tilt' },
};

export const DEFAULT_WORLD = 'pond';
const RANDOM_LEN = 22;

export function worldIdOf(secret: string): string {
  const m = /^-([a-z]{2,12})$/.exec(secret.slice(RANDOM_LEN));
  return m && WORLDS[m[1]!] ? m[1]! : DEFAULT_WORLD;
}

export function worldOf(secret: string): World<unknown> {
  return WORLDS[worldIdOf(secret)]!.world;
}

/** A room secret for a world: the 128-bit random part, plus the world's name unless it's the pond. */
export function secretForWorld(random: string, id: string): string {
  return WORLDS[id] && id !== DEFAULT_WORLD ? `${random}-${id}` : random;
}

/** The world asked for in the page address (?world=pour), if it exists. */
export function requestedWorld(search = location.search): string {
  const id = new URLSearchParams(search).get('world') ?? '';
  return WORLDS[id] ? id : DEFAULT_WORLD;
}
