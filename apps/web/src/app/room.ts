/**
 * Rooms are named by a random secret of 128 bits, carried after # in the link
 * so it is never sent to any server in the page request.
 */

/** 16 random bytes as base64url: 22 characters, 128 bits. */
export function newSecret(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A device id for this page load. A reload is a new device that takes the old one's place on the table. */
export function newDeviceId(): string {
  const b = crypto.getRandomValues(new Uint8Array(9));
  return Array.from(b, (x) => x.toString(36).padStart(2, '0')).join('').slice(0, 14);
}

const SECRET_RE = /^[A-Za-z0-9_-]{22,64}$/;

export function secretFromHash(hash = location.hash): string | null {
  const m = /[#&]r=([A-Za-z0-9_-]+)/.exec(hash);
  return m && SECRET_RE.test(m[1]!) ? m[1]! : null;
}

declare const __LAN_HOST__: string | null;

/**
 * The link other screens should open. In development the page is often opened
 * as localhost, which a phone cannot reach, so use this computer's Wi-Fi address.
 */
export function roomLink(secret: string): string {
  const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1' || location.hostname === '[::1]';
  const lan = typeof __LAN_HOST__ === 'string' ? __LAN_HOST__ : null;
  const origin = local && lan ? `${location.protocol}//${lan}${location.port ? `:${location.port}` : ''}` : location.origin;
  return `${origin}${location.pathname}#r=${secret}`;
}

interface Saved {
  x: number;
  y: number;
  rotation: 0 | 90 | 180 | 270;
}

/** Where this screen sat in this room, so a reload puts it back. Kept per tab, never sent anywhere. */
const key = (secret: string) => `tile:place:${secret.slice(0, 10)}`;

export function savedPlace(secret: string): Saved | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(key(secret)) ?? 'null') as Saved | null;
    if (v && Number.isFinite(v.x) && Number.isFinite(v.y) && [0, 90, 180, 270].includes(v.rotation)) return v;
  } catch {
    /* storage blocked or corrupt: start fresh */
  }
  return null;
}

export function savePlace(secret: string, p: Saved): void {
  try {
    sessionStorage.setItem(key(secret), JSON.stringify(p));
  } catch {
    /* private mode may refuse; the position is still kept in memory */
  }
}

/** The bank-card match result for this device, if any. */
export function savedPxPerMm(): number | null {
  try {
    const v = Number(localStorage.getItem('tile:pxPerMm'));
    return Number.isFinite(v) && v > 1 && v < 30 ? v : null;
  } catch {
    return null;
  }
}

export function savePxPerMm(v: number): void {
  try {
    localStorage.setItem('tile:pxPerMm', String(v));
  } catch {
    /* ignore */
  }
}
