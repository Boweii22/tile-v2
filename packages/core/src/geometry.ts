/**
 * The table: one shared coordinate system in millimetres, y pointing down.
 *
 * A device's (x, y) is the centre of its screen on the table. width and height
 * are the screen's size in its own orientation (a portrait phone is narrower
 * than tall). rotation turns the device clockwise on the table about its centre.
 */
export type Rotation = 0 | 90 | 180 | 270;

export interface Vec {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Device {
  id: string;
  /** Screen centre on the table, mm. */
  x: number;
  y: number;
  /** Screen size in the device's own orientation, mm. */
  width: number;
  height: number;
  rotation: Rotation;
  /** CSS pixels per millimetre. */
  pxPerMm: number;
  /** Plastic edge around the screen, mm. */
  bezel: number;
  /** Shared time (ms) the device first joined. Decides who leads. */
  joinedAt: number;
}

export const ROTATIONS: readonly Rotation[] = [0, 90, 180, 270];

/** Exact sin/cos for right angles, so 90° does not leave 6e-17 crumbs. */
function sc(r: Rotation): [sin: number, cos: number] {
  switch (r) {
    case 0:
      return [0, 1];
    case 90:
      return [1, 0];
    case 180:
      return [0, -1];
    case 270:
      return [-1, 0];
  }
}

export function isRotation(v: unknown): v is Rotation {
  return v === 0 || v === 90 || v === 180 || v === 270;
}

/** Table mm → device mm, origin at the screen's top-left in the device's own axes. */
export function tableToDevice(d: Device, p: Vec): Vec {
  const [s, c] = sc(d.rotation);
  const dx = p.x - d.x;
  const dy = p.y - d.y;
  // Undo the device's clockwise turn: R(-θ).
  return { x: c * dx + s * dy + d.width / 2, y: -s * dx + c * dy + d.height / 2 };
}

/** Device mm (top-left origin, own axes) → table mm. */
export function deviceToTable(d: Device, q: Vec): Vec {
  const [s, c] = sc(d.rotation);
  const lx = q.x - d.width / 2;
  const ly = q.y - d.height / 2;
  return { x: d.x + c * lx - s * ly, y: d.y + s * lx + c * ly };
}

/** Table mm → CSS pixels on that device's screen. */
export function tableToScreen(d: Device, p: Vec): Vec {
  const q = tableToDevice(d, p);
  return { x: q.x * d.pxPerMm, y: q.y * d.pxPerMm };
}

/** CSS pixels on a device's screen → table mm. */
export function screenToTable(d: Device, px: Vec): Vec {
  return deviceToTable(d, { x: px.x / d.pxPerMm, y: px.y / d.pxPerMm });
}

/** Turn a velocity (or any direction) from device axes into table axes. */
export function deviceDirToTable(d: Device, v: Vec): Vec {
  const [s, c] = sc(d.rotation);
  return { x: c * v.x - s * v.y, y: s * v.x + c * v.y };
}

/**
 * The 2D affine matrix [a, b, c, d, e, f] (canvas setTransform order) that maps
 * table mm to CSS px on this device. Renderers multiply by devicePixelRatio.
 */
export function viewMatrix(d: Device): [number, number, number, number, number, number] {
  const [s, c] = sc(d.rotation);
  const k = d.pxPerMm;
  return [
    k * c,
    -k * s,
    k * s,
    k * c,
    k * (-c * d.x - s * d.y + d.width / 2),
    k * (s * d.x - c * d.y + d.height / 2),
  ];
}

/** Size of the device on the table after rotation, mm. */
export function footprintSize(d: Device): { w: number; h: number } {
  const turned = d.rotation === 90 || d.rotation === 270;
  return turned ? { w: d.height, h: d.width } : { w: d.width, h: d.height };
}

/** Axis-aligned table rectangle covered by the screen (plus an optional margin, e.g. the bezel). */
export function footprint(d: Device, margin = 0): Rect {
  const { w, h } = footprintSize(d);
  return { x: d.x - w / 2 - margin, y: d.y - h / 2 - margin, w: w + margin * 2, h: h + margin * 2 };
}

/** Is a table point on this device's glass, at least `inset` mm from the edge? */
export function onScreen(d: Device, p: Vec, inset = 0): boolean {
  const q = tableToDevice(d, p);
  return q.x >= inset && q.y >= inset && q.x <= d.width - inset && q.y <= d.height - inset;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/**
 * The closest point to p that lies on some screen, at least `inset` mm in from
 * its edge. Used so nothing comes to rest stranded in a gap.
 */
export function nearestOnScreen(devices: readonly Device[], p: Vec, inset = 0): Vec {
  let best: Vec = p;
  let bestD = Infinity;
  for (const d of devices) {
    const q = tableToDevice(d, p);
    const ix = Math.min(inset, d.width / 2);
    const iy = Math.min(inset, d.height / 2);
    const c = { x: clamp(q.x, ix, d.width - ix), y: clamp(q.y, iy, d.height - iy) };
    const dist = Math.hypot(c.x - q.x, c.y - q.y);
    if (dist < bestD) {
      bestD = dist;
      best = dist === 0 ? p : deviceToTable(d, c);
    }
  }
  return best;
}

/** Bounding box of every screen on the table. */
export function tableBounds(devices: readonly Device[], margin = 0): Rect {
  if (devices.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const d of devices) {
    const r = footprint(d, margin);
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w);
    y1 = Math.max(y1, r.y + r.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Where a newly joined device goes when nobody has placed it: to the right of
 * the rightmost screen, centres level, with both bezels plus a small gap between.
 */
export function placeBeside(existing: readonly Device[], d: Device, gapMm = 6): Vec {
  if (existing.length === 0) return { x: 0, y: 0 };
  const right = existing.reduce((a, b) => (footprint(a).x + footprint(a).w >= footprint(b).x + footprint(b).w ? a : b));
  const r = footprint(right);
  const own = footprintSize(d);
  return { x: r.x + r.w + right.bezel + gapMm + d.bezel + own.w / 2, y: right.y };
}

/**
 * A first guess at physical size from CSS pixels. Browsers do not report real
 * size, so this is only an estimate until the person matches a bank card.
 * Typical figures: phones ~390 CSS px across 64 mm (6.1), tablets ~820 px
 * across 158 mm (5.2), laptops ~1440 px across 300 mm (4.8), and big desktop
 * monitors ~2560 px across 600 mm (4.3).
 */
export function estimatePxPerMm(screenCssWidth: number, screenCssHeight: number, coarsePointer: boolean): number {
  const short = Math.min(screenCssWidth, screenCssHeight);
  const long = Math.max(screenCssWidth, screenCssHeight);
  if (coarsePointer && short < 600) return 6.0;
  if (coarsePointer) return 5.2;
  if (long >= 2200) return 4.3;
  return 4.8;
}

/** A guess at the plastic edge around a screen, mm. */
export function estimateBezel(widthMm: number, heightMm: number): number {
  const short = Math.min(widthMm, heightMm);
  if (short < 90) return 3; // phone
  if (short < 200) return 7; // tablet
  return 6; // laptop or monitor
}

/** ISO/IEC 7810 ID-1, the size of a bank card, mm. */
export const BANK_CARD = { width: 85.6, height: 53.98 } as const;
