/**
 * Tilt from the device's orientation sensor, as gravity across the screen in
 * its own axes (x right, y down, fractions of g). Asked for only after a tap,
 * with a reason shown first; everything here fails quietly to "drag instead".
 */
export type TiltResult = 'on' | 'denied' | 'unavailable' | 'insecure';

type OrientationCtor = typeof DeviceOrientationEvent & { requestPermission?: () => Promise<'granted' | 'denied'> };

/** Worth offering at all: a touch device whose browser knows the sensor. */
export function tiltLikely(coarse: boolean): boolean {
  return coarse && typeof DeviceOrientationEvent !== 'undefined';
}

/** The screen's turn relative to the device's natural orientation, degrees. */
function screenAngle(): number {
  const a = screen.orientation?.angle ?? (window as Window & { orientation?: number }).orientation ?? 0;
  return ((Math.round(a / 90) * 90) % 360 + 360) % 360;
}

/**
 * Gravity across the glass. beta is front-back tilt, gamma left-right, in
 * degrees; a right edge lower than the left gives positive x.
 */
export function gravityOnScreen(beta: number, gamma: number, angle: number): { x: number; y: number } {
  const rad = Math.PI / 180;
  // In the device's natural portrait axes.
  const x = Math.sin(gamma * rad) * Math.cos(beta * rad);
  const y = Math.sin(beta * rad);
  // Into the screen's current axes.
  switch (angle) {
    case 90:
      return { x: y, y: -x };
    case 180:
      return { x: -x, y: -y };
    case 270:
      return { x: -y, y: x };
    default:
      return { x, y };
  }
}

/**
 * Call straight from a tap. Resolves 'on' once the first reading arrives,
 * then keeps calling onTilt until stop() is called.
 */
export async function startTilt(onTilt: (v: { x: number; y: number }) => void): Promise<{ result: TiltResult; stop: () => void }> {
  const none = { stop: () => {} };
  if (typeof DeviceOrientationEvent === 'undefined') return { result: 'unavailable', ...none };
  if (!window.isSecureContext) return { result: 'insecure', ...none };
  const Ctor = DeviceOrientationEvent as OrientationCtor;
  if (typeof Ctor.requestPermission === 'function') {
    try {
      if ((await Ctor.requestPermission()) !== 'granted') return { result: 'denied', ...none };
    } catch {
      return { result: 'denied', ...none };
    }
  }
  let got = false;
  const on = (e: DeviceOrientationEvent) => {
    if (e.beta === null || e.gamma === null) return;
    got = true;
    onTilt(gravityOnScreen(e.beta, e.gamma, screenAngle()));
  };
  addEventListener('deviceorientation', on);
  const stop = () => removeEventListener('deviceorientation', on);
  // Laptops often have the event but no sensor: wait briefly for a real reading.
  for (let i = 0; i < 15 && !got; i++) await new Promise((r) => setTimeout(r, 100));
  if (!got) {
    stop();
    return { result: 'unavailable', ...none };
  }
  return { result: 'on', stop };
}
