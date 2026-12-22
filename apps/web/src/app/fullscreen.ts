/**
 * Full screen, everywhere it exists. Chrome, Edge, Firefox and Android use the
 * standard API; older iPad Safari only has the webkit-prefixed one; iPhone
 * Safari has none for web pages, so there the closest is a Home Screen app
 * (the manifest asks for "fullscreen" display).
 */
type Fs = {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type FsEl = { webkitRequestFullscreen?: () => Promise<void> | void };

const doc = document as Document & Fs;

export function canFullscreen(): boolean {
  return !!(document.fullscreenEnabled || doc.webkitFullscreenEnabled);
}

export function isFullscreen(): boolean {
  return !!(document.fullscreenElement || doc.webkitFullscreenElement);
}

/** Must be called straight from a tap or key press. Fails quietly. */
export function enterFullscreen(): void {
  if (!canFullscreen() || isFullscreen()) return;
  const el = document.documentElement as HTMLElement & FsEl;
  try {
    const r = el.requestFullscreen ? el.requestFullscreen({ navigationUI: 'hide' }) : el.webkitRequestFullscreen?.();
    void Promise.resolve(r).catch(() => {});
  } catch {
    /* refused: stay as we are */
  }
}

export function exitFullscreen(): void {
  if (!isFullscreen()) return;
  try {
    const r = document.exitFullscreen ? document.exitFullscreen() : doc.webkitExitFullscreen?.();
    void Promise.resolve(r).catch(() => {});
  } catch {
    /* ignore */
  }
}

export function toggleFullscreen(): void {
  if (isFullscreen()) exitFullscreen();
  else enterFullscreen();
}

export function onFullscreenChange(cb: () => void): void {
  document.addEventListener('fullscreenchange', cb);
  document.addEventListener('webkitfullscreenchange', cb);
}

/** iPhone (and iPod): no full screen for pages, but Home Screen apps fill the screen. */
export function needsHomeScreenTip(): boolean {
  const ios = /iPhone|iPod/.test(navigator.userAgent);
  const standalone = (navigator as Navigator & { standalone?: boolean }).standalone === true || matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches;
  return ios && !standalone && !canFullscreen();
}
