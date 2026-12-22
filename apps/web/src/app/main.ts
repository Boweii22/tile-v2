/**
 * The real app: one screen of a room. Start, join by link or short code,
 * share the pond, arrange the table, match a bank card, leave.
 */
import '../ui/base.css';
import './app.css';
import {
  BANK_CARD,
  BRAND,
  deviceToTable,
  estimateBezel,
  estimatePxPerMm,
  footprint,
  screenToTable,
  Session,
  tableBounds,
  type Device,
  type Rotation,
  type Vec,
} from '@tile/core';
import type { World } from '@tile/sdk';
import { t } from '../i18n/index.ts';
import { redeemCode, RelayTransport, type RelayProblem } from '../net/relay.ts';
import { ScreenView } from '../runtime/screen.ts';
import { canFullscreen, enterFullscreen, exitFullscreen, isFullscreen, needsHomeScreenTip, onFullscreenChange, toggleFullscreen } from './fullscreen.ts';
import { qrSvg } from './qr.ts';
import { newDeviceId, newSecret, roomLink, savedPlace, savedPxPerMm, savePlace, savePxPerMm, secretFromHash } from './room.ts';
import { startTilt, tiltLikely, type TiltResult } from './tilt.ts';
import { DEFAULT_WORLD, requestedWorld, secretForWorld, WORLDS, worldOf } from '../worlds.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
let world: World<unknown> = WORLDS[DEFAULT_WORLD]!.world;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const coarse = matchMedia('(pointer: coarse)');

// ---------- words ----------

document.title = BRAND.name;
const text: [string, Parameters<typeof t>[0]][] = [
  ['s-title', 'app.title'],
  ['s-lede', 'app.lede'],
  ['s-join', 'app.join'],
  ['s-code-label', 'app.codeLabel'],
  ['s-code-go', 'app.codeJoin'],
  ['s-privacy', 'app.privacy'],
  ['s-sim', 'app.simLink'],
  ['card-title', 'card.title'],
  ['card-body', 'card.body'],
  ['m-add', 'menu.add'],
  ['m-arrange', 'menu.arrange'],
  ['m-size', 'menu.size'],
  ['m-leave', 'menu.leave'],
  ['m-close', 'menu.close'],
  ['m-insecure', 'menu.insecure'],
  ['m-homescreen', 'menu.homeScreen'],
  ['m-tilt', 'menu.tilt'],
  ['tilt-title', 'tilt.title'],
  ['tilt-body', 'tilt.body'],
  ['tilt-use', 'tilt.use'],
  ['tilt-drag', 'tilt.drag'],
  ['map-title', 'map.title'],
  ['map-body', 'map.body'],
  ['map-done', 'map.done'],
  ['size-title', 'size.title'],
  ['size-body', 'size.body'],
  ['size-slider-label', 'size.slider'],
  ['size-done', 'size.done'],
  ['size-cancel', 'size.cancel'],
];
for (const [id, key] of text) $(id).textContent = t(key);
$('sea').setAttribute('aria-label', t('live.canvas'));
const canvasLabel = () => $('sea').setAttribute('aria-label', t(world.id === 'pour' ? 'live.canvas.pour' : 'live.canvas'));
$('sea').setAttribute('role', 'img');

let announceTimer = 0;
function announce(msg: string): void {
  const el = $('announce');
  el.textContent = msg;
  clearTimeout(announceTimer);
  announceTimer = window.setTimeout(() => (el.textContent = ''), 5000);
}

// ---------- start screen ----------

function showStart(): void {
  $('live').hidden = true;
  $('start').hidden = false;
  document.title = BRAND.name;
}

$('s-join').addEventListener('click', () => {
  enterFullscreen(); // inside the tap, which browsers require
  enterRoom(secretForWorld(newSecret(), requestedWorld()));
});

$('s-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>('s-code');
  const msg = $('s-code-msg');
  const code = input.value.trim();
  if (!code) return input.focus();
  msg.textContent = '';
  enterFullscreen(); // now, while this still counts as the tap
  try {
    const secret = await redeemCode(code);
    enterRoom(secret);
  } catch (p) {
    const problem = p as RelayProblem;
    msg.textContent = t(problem === 'slow-down' ? 'app.codeSlow' : problem === 'unreachable' ? 'app.codeUnreachable' : 'app.codeBad');
    input.focus();
  }
});

// ---------- the live room ----------

interface Live {
  secret: string;
  session: Session<unknown>;
  transport: RelayTransport;
  view: ScreenView<unknown>;
  ppm: number;
  stop(): void;
}

let live: Live | null = null;

function screenSize(ppm: number): { width: number; height: number } {
  const r = $('sea').getBoundingClientRect();
  const w = r.width || innerWidth;
  const h = r.height || innerHeight;
  return { width: w / ppm, height: h / ppm };
}

function enterRoom(secret: string): void {
  if (live) live.stop();
  world = worldOf(secret);
  canvasLabel();
  history.replaceState(null, '', `#r=${secret}`);
  $('start').hidden = true;
  $('live').hidden = false;

  const canvas = $<HTMLCanvasElement>('sea');
  const ppm = savedPxPerMm() ?? estimatePxPerMm(screen.width, screen.height, coarse.matches);
  const size = screenSize(ppm);
  const place = savedPlace(secret);
  const transport = new RelayTransport(newDeviceId(), secret);
  const session = new Session<unknown>({
    transport,
    localNow: () => performance.now(),
    logic: world,
    screen: { ...size, pxPerMm: ppm, bezel: estimateBezel(size.width, size.height), ...(place ?? {}) },
    autoPlace: true,
    seed: crypto.getRandomValues(new Uint32Array(1))[0]! | 0,
  });
  const view = new ScreenView(canvas, session, world, () => reduced.matches);
  let raf = 0;
  let stopped = false;

  // Touch: screen pixels → table millimetres.
  const toTable = (e: PointerEvent): Vec | null => {
    const d = session.device;
    if (!d) return null;
    const r = canvas.getBoundingClientRect();
    return screenToTable({ ...d, pxPerMm: r.width / d.width }, { x: e.clientX - r.left, y: e.clientY - r.top });
  };
  const onDown = (e: PointerEvent) => {
    const p = toTable(e);
    if (!p) return;
    canvas.setPointerCapture(e.pointerId);
    view.down(e.pointerId, p, e.timeStamp);
    if (e.clientY < 80) wakeBar();
  };
  const onMove = (e: PointerEvent) => {
    if (!view.has(e.pointerId)) return;
    const p = toTable(e);
    if (p) view.move(e.pointerId, p, e.timeStamp);
  };
  const onUp = (e: PointerEvent) => view.up(e.pointerId, e.timeStamp, e.type === 'pointercancel');
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);

  const resize = () => {
    const s = screenSize(live?.ppm ?? ppm);
    session.setScreen(s.width, s.height, live?.ppm ?? ppm);
  };
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);

  const onVisible = () => {
    session.setVisible(document.visibilityState === 'visible');
    if (document.visibilityState === 'visible') void keepAwake();
  };
  document.addEventListener('visibilitychange', onVisible);

  const offSession = session.on((e) => {
    if (e.type === 'joined') announce(t('announce.joined', { n: numberOf(e.id) }));
    if (e.type === 'left') announce(t('announce.left', { count: session.devices.length }));
    if (e.type === 'moved' && e.id === session.id && session.device) {
      savePlace(secret, { x: session.device.x, y: session.device.y, rotation: session.device.rotation });
    }
    if (e.type === 'hint') {
      if (e.arrange) hintUntil = performance.now() + 2500;
      else hintUntil = 0;
    }
  });
  transport.onState(() => updateStatus());

  const loop = (now: number) => {
    if (stopped) return;
    raf = requestAnimationFrame(loop);
    if (document.visibilityState !== 'visible') return;
    const r = canvas.getBoundingClientRect();
    view.render(r.width, r.height, Math.min(2, devicePixelRatio || 1), now);
    tickUi(now);
  };
  raf = requestAnimationFrame(loop);

  live = {
    secret,
    session,
    transport,
    view,
    ppm,
    stop() {
      stopped = true;
      cancelAnimationFrame(raf);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVisible);
      offSession();
      stopTilt();
      session.leave();
      void releaseAwake();
    },
  };
  closeSheets();
  wakeBar();
  void keepAwake();
  $('m-insecure').hidden = window.isSecureContext;
  showFullButton();
  $('m-homescreen').hidden = !needsHomeScreenTip();
  $('pill').focus({ preventScroll: true });
  offerTilt();
}

// ---------- tilt (worlds played by tipping the screen) ----------

let tiltOff: (() => void) | null = null;
let note = '';
let noteUntil = 0;

function say(msg: string): void {
  note = msg;
  noteUntil = performance.now() + 6000;
  announce(msg);
  updateStatus();
}

function tiltWanted(): boolean {
  return !!world.tilt && tiltLikely(coarse.matches);
}

/** Ask once, with the reason, before any permission prompt. */
function offerTilt(): void {
  $('m-tilt').hidden = !tiltWanted();
  if (!tiltWanted() || tiltOff) return;
  open('tilt');
  $('tilt-use').focus({ preventScroll: true });
}

function stopTilt(): void {
  tiltOff?.();
  tiltOff = null;
  live?.session.tilt(null);
}

$('tilt-use').addEventListener('click', async () => {
  closeSheets();
  const session = live?.session;
  if (!session) return;
  const { result, stop } = await startTilt((v) => session.tilt(v)); // inside the tap
  if (live?.session !== session) return stop();
  const msgs: Record<TiltResult, Parameters<typeof t>[0]> = {
    on: 'tilt.on',
    denied: 'tilt.denied',
    unavailable: 'tilt.unavailable',
    insecure: 'tilt.insecure',
  };
  if (result === 'on') {
    tiltOff = stop;
    $('m-tilt').hidden = true;
  }
  say(t(msgs[result]));
});
$('tilt-drag').addEventListener('click', () => {
  closeSheets();
  say(t('tilt.denied'));
});
$('m-tilt').addEventListener('click', () => {
  open('tilt');
  $('tilt-use').focus();
});

// Arrow keys drag the water left and right: the keyboard way to play.
const KEY_POINTER = 9001;
let keyDir = 0;
function keyDrag(dir: number, at: number): void {
  if (!live || !world.arrowDrag) return;
  const d = live.session.device;
  if (!d) return;
  const centre = deviceToTable(d, { x: d.width / 2, y: d.height / 2 });
  if (keyDir !== 0) live.view.up(KEY_POINTER, at);
  keyDir = dir;
  if (dir === 0) return;
  live.view.down(KEY_POINTER, centre, at);
  live.view.move(KEY_POINTER, deviceToTable(d, { x: d.width * (0.5 + dir * 0.35), y: d.height / 2 }), at + 16);
}
addEventListener('keydown', (e) => {
  if (!live || !world.arrowDrag || anySheetOpen() || e.repeat) return;
  if (e.target instanceof HTMLInputElement) return;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    keyDrag(e.key === 'ArrowLeft' ? -1 : 1, e.timeStamp);
  }
});
addEventListener('keyup', (e) => {
  if ((e.key === 'ArrowLeft' && keyDir === -1) || (e.key === 'ArrowRight' && keyDir === 1)) keyDrag(0, e.timeStamp);
});

function leave(): void {
  live?.stop();
  live = null;
  history.replaceState(null, '', location.pathname);
  exitFullscreen();
  showStart();
  $('s-join').focus();
}

// ---------- screen numbers ----------

function numberOf(id: string): number {
  return (live?.session.devices.findIndex((d) => d.id === id) ?? -1) + 1;
}

// ---------- the bar, which fades after 3 s ----------

let barTimer = 0;
function wakeBar(): void {
  $('bar').classList.remove('quiet');
  clearTimeout(barTimer);
  barTimer = window.setTimeout(() => {
    if (!anySheetOpen() && !$('status').textContent) $('bar').classList.add('quiet');
  }, 3000);
}
addEventListener('keydown', () => live && wakeBar());
addEventListener('pointermove', (e) => {
  if (live && e.pointerType === 'mouse' && e.clientY < 90) wakeBar();
});

// ---------- sheets ----------

const sheets = ['card', 'menu', 'map', 'size', 'tilt'] as const;
type Sheet = (typeof sheets)[number];
let cardDismissed = false;

function anySheetOpen(): boolean {
  return sheets.some((s) => s !== 'card' && !$(s).hidden);
}

function open(s: Sheet | null): void {
  for (const x of sheets) $(x).hidden = x !== s;
  $('pill').setAttribute('aria-expanded', String(s === 'menu'));
  if (s !== 'map' && arranging) stopArrange();
  wakeBar();
}

function closeSheets(): void {
  open(null);
}

$('pill').addEventListener('click', () => {
  if (!$('menu').hidden) return closeSheets();
  open('menu');
  $('m-add').focus();
});
$('m-close').addEventListener('click', () => {
  closeSheets();
  $('pill').focus();
});
$('m-add').addEventListener('click', () => {
  cardDismissed = false;
  open('card');
  void refreshCode(true);
});
$('m-arrange').addEventListener('click', () => startArrange());
$('m-size').addEventListener('click', () => startSize());
$('m-leave').addEventListener('click', () => leave());
// ---------- full screen ----------

function showFullButton(): void {
  const b = $('full');
  b.hidden = !canFullscreen();
  b.textContent = t(isFullscreen() ? 'menu.exitFullscreen' : 'menu.fullscreen');
}
$('full').addEventListener('click', () => {
  toggleFullscreen();
  wakeBar();
});
onFullscreenChange(() => {
  showFullButton();
  wakeBar();
});
addEventListener('keydown', (e) => {
  // F toggles full screen, unless someone is typing.
  if (!live || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
  if ((e.key === 'f' || e.key === 'F') && !(e.target instanceof HTMLInputElement)) {
    e.preventDefault();
    toggleFullscreen();
  }
});
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && live && anySheetOpen()) {
    closeSheets();
    $('pill').focus();
  }
});

// ---------- "Now add a second screen" ----------

let codeFor = '';
let codeAt = 0;

async function refreshCode(force = false): Promise<void> {
  if (!live) return;
  const now = performance.now();
  if (!force && codeFor === live.secret && now - codeAt < 4 * 60_000) return;
  if (live.transport.state !== 'open') return;
  codeFor = live.secret;
  codeAt = now;
  const link = roomLink(live.secret);
  const qr = $('qr');
  qr.textContent = '';
  qr.append(qrSvg(link, t('card.qr')));
  $('card-type').textContent = t('card.typeIt', { host: new URL(link).host });
  $('code').textContent = t('card.wait');
  const { code } = await live.transport.requestCode();
  $('code').textContent = `${code.slice(0, 3)} ${code.slice(3)}`;
}

// ---------- arrange map ----------

let arranging = false;
let hintUntil = 0;
let lastHint = 0;
let mapSel: string | null = null;
let mapScale: { k: number; ox: number; oy: number } | null = null;
let mapDragging = false;

function startArrange(): void {
  if (!live) return;
  arranging = true;
  mapSel = live.session.id;
  mapScale = null;
  open('map');
  live.session.hint(true);
  lastHint = performance.now();
  drawMap();
  ($('plan').querySelector('button.me') as HTMLElement | null)?.focus();
}

function stopArrange(): void {
  arranging = false;
  live?.session.hint(false);
  $('num').hidden = true;
}

$('map-done').addEventListener('click', () => {
  closeSheets();
  $('pill').focus();
});
$('map-turn').addEventListener('click', () => {
  const d = live?.session.devices.find((x) => x.id === mapSel);
  if (d) moveDevice(d, d.x, d.y, ((d.rotation + 90) % 360) as Rotation);
  mapScale = null;
  drawMap();
});

function moveDevice(d: Device, x: number, y: number, rotation: Rotation = d.rotation): void {
  live?.session.placeOther(d.id, x, y, rotation);
}

/** Pull a dragged screen edge-to-edge with a neighbour when it is close, so lining up is easy. */
function snap(d: Device, x: number, y: number, all: readonly Device[]): Vec {
  const me = footprint({ ...d, x, y });
  let bx = x;
  let by = y;
  let best = 12;
  for (const o of all) {
    if (o.id === d.id) continue;
    const f = footprint(o);
    const gap = d.bezel + o.bezel + 1;
    const cands: [number, number][] = [
      [f.x + f.w + gap - me.x, 0],
      [f.x - gap - (me.x + me.w), 0],
      [0, f.y + f.h + gap - me.y],
      [0, f.y - gap - (me.y + me.h)],
    ];
    for (const [dx, dy] of cands) {
      const dist = Math.abs(dx) + Math.abs(dy);
      const overlapY = me.y + dy < f.y + f.h && me.y + me.h + dy > f.y;
      const overlapX = me.x + dx < f.x + f.w && me.x + me.w + dx > f.x;
      if (dist < best && (dx !== 0 ? overlapY : overlapX)) {
        best = dist;
        bx = x + dx;
        by = y + dy;
        // Line up centres too when close.
        if (dx !== 0 && Math.abs(o.y - by) < 12) by = o.y;
        if (dy !== 0 && Math.abs(o.x - bx) < 12) bx = o.x;
      }
    }
  }
  return { x: bx, y: by };
}

function drawMap(): void {
  if (!live || $('map').hidden) return;
  const P = $('plan');
  const r = P.getBoundingClientRect();
  const devices = live.session.devices;
  if (!mapScale) {
    const b = tableBounds(devices, 10);
    const k = Math.min(r.width / Math.max(1, b.w), r.height / Math.max(1, b.h)) * 0.7;
    mapScale = { k, ox: r.width / 2 - (b.x + b.w / 2) * k, oy: r.height / 2 - (b.y + b.h / 2) * k };
  }
  const { k, ox, oy } = mapScale;
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.id;
  const existing = new Map([...P.querySelectorAll<HTMLButtonElement>('button')].map((b) => [b.dataset.id!, b]));
  devices.forEach((d, i) => {
    let b = existing.get(d.id);
    existing.delete(d.id);
    if (!b) {
      b = document.createElement('button');
      b.type = 'button';
      b.dataset.id = d.id;
      wireMapButton(b);
      P.append(b);
    }
    const fp = footprint(d);
    b.textContent = String(i + 1);
    b.className = `${d.id === live!.session.id ? 'me' : ''} ${d.id === mapSel ? 'sel' : ''}`;
    b.setAttribute('aria-label', t('map.item', { n: i + 1, me: d.id === live!.session.id ? t('map.me') : '' }));
    b.style.left = `${ox + fp.x * k}px`;
    b.style.top = `${oy + fp.y * k}px`;
    b.style.width = `${fp.w * k}px`;
    b.style.height = `${fp.h * k}px`;
  });
  for (const b of existing.values()) b.remove();
  if (focused && document.activeElement === document.body) (P.querySelector(`[data-id="${focused}"]`) as HTMLElement | null)?.focus();
  const n = numberOf(mapSel ?? '');
  $('map-turn').textContent = t('map.turn', { n: n || 1 });
}

function wireMapButton(b: HTMLButtonElement): void {
  let g: { x: number; y: number; X: number; Y: number } | null = null;
  const dev = () => live?.session.devices.find((d) => d.id === b.dataset.id);
  b.addEventListener('pointerdown', (e) => {
    const d = dev();
    if (!d) return;
    b.setPointerCapture(e.pointerId);
    mapSel = d.id;
    mapDragging = true;
    g = { x: e.clientX, y: e.clientY, X: d.x, Y: d.y };
    drawMap();
  });
  b.addEventListener('pointermove', (e) => {
    const d = dev();
    if (!g || !d || !mapScale || !live) return;
    const x = g.X + (e.clientX - g.x) / mapScale.k;
    const y = g.Y + (e.clientY - g.y) / mapScale.k;
    const p = snap(d, x, y, live.session.devices);
    moveDevice(d, p.x, p.y);
  });
  const end = () => {
    g = null;
    mapDragging = false;
  };
  b.addEventListener('pointerup', end);
  b.addEventListener('pointercancel', end);
  b.addEventListener('focus', () => {
    mapSel = b.dataset.id ?? null;
  });
  b.addEventListener('keydown', (e) => {
    const d = dev();
    if (!d) return;
    const step = e.shiftKey ? 50 : 10;
    const m = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (m) {
      e.preventDefault();
      moveDevice(d, d.x + m[0]!, d.y + m[1]!);
    } else if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      moveDevice(d, d.x, d.y, ((d.rotation + 90) % 360) as Rotation);
      mapScale = null;
    }
  });
}

// ---------- match a bank card ----------

let sizePx = 0;

function startSize(): void {
  if (!live) return;
  open('size');
  setOutline(BANK_CARD.width * live.ppm);
  $('size-range').focus();
}

function setOutline(widthPx: number): void {
  if (!live) return;
  sizePx = Math.max(BANK_CARD.width * 2, Math.min(BANK_CARD.width * 14, widthPx));
  const o = $('outline').style;
  const k = sizePx / BANK_CARD.width;
  o.width = `${sizePx}px`;
  o.height = `${BANK_CARD.height * k}px`;
  o.borderRadius = `${3.18 * k}px`;
  $<HTMLInputElement>('size-range').value = String(k);
}

$('size-range').addEventListener('input', (e) => setOutline(Number((e.target as HTMLInputElement).value) * BANK_CARD.width));
{
  let g: { x: number; w: number } | null = null;
  const h = $('handle');
  h.addEventListener('pointerdown', (e) => {
    h.setPointerCapture(e.pointerId);
    g = { x: e.clientX, w: sizePx };
  });
  // The outline is centred, so the corner moves half as far as the width grows.
  h.addEventListener('pointermove', (e) => g && setOutline(g.w + (e.clientX - g.x) * 2));
  h.addEventListener('pointerup', () => (g = null));
  h.addEventListener('pointercancel', () => (g = null));
}
$('size-cancel').addEventListener('click', () => closeSheets());
$('size-done').addEventListener('click', () => {
  if (!live) return;
  const ppm = sizePx / BANK_CARD.width;
  savePxPerMm(ppm);
  live.ppm = ppm;
  const s = screenSize(ppm);
  live.session.setScreen(s.width, s.height, ppm);
  closeSheets();
  $('pill').focus();
});

// ---------- per-frame interface ----------

let lastUi = 0;
function tickUi(now: number): void {
  if (!live) return;
  // Keep telling other screens the map is open, so they keep showing numbers.
  if (arranging && now - lastHint > 1000) {
    live.session.hint(true);
    lastHint = now;
  }
  if (now - lastUi < 200) return;
  lastUi = now;
  const n = live.session.devices.length;
  $('pill').textContent = n <= 1 ? t('live.screens.one') : t('live.screens.many', { n });
  const showNum = arranging || now < hintUntil;
  const num = $('num');
  num.hidden = !showNum;
  if (showNum) num.textContent = String(numberOf(live.session.id) || '');
  // The first screen asks for a second until one arrives.
  if (n <= 1 && !cardDismissed && !anySheetOpen()) {
    if ($('card').hidden) $('card').hidden = false;
    void refreshCode();
  } else if (n > 1 && !$('card').hidden && !anySheetOpen()) {
    $('card').hidden = true;
    cardDismissed = true;
  }
  if (arranging && !mapDragging) drawMap();
  else if (arranging) {
    // Keep the scale still while dragging, but follow the positions.
    drawMap();
  }
  updateStatus();
}

function updateStatus(): void {
  if (!live) return;
  const tr = live.transport;
  let msg = '';
  if (tr.problem === 'full') msg = t('problem.full');
  else if (tr.problem === 'replaced') msg = t('problem.replaced');
  else if (tr.state === 'retrying') msg = t(tr.problem === 'unreachable' ? 'problem.unreachable' : 'problem.retrying');
  else if (tr.state === 'open') {
    const silent = live.session.silent();
    if (silent.length === 1) msg = t('problem.silent', { n: numberOf(silent[0]!) });
    else if (silent.length > 1) msg = t('problem.silentMany', { count: silent.length });
  }
  if (!msg && performance.now() < noteUntil) msg = note;
  const el = $('status');
  if (el.textContent !== msg) {
    el.textContent = msg;
    if (msg) wakeBar();
  }
}

// ---------- staying awake ----------

let lock: WakeLockSentinel | null = null;
async function keepAwake(): Promise<void> {
  // Needs https; on plain http the screen may sleep (the menu says so).
  if (!live || !('wakeLock' in navigator) || !window.isSecureContext || lock) return;
  try {
    lock = await navigator.wakeLock.request('screen');
    lock.addEventListener('release', () => (lock = null));
  } catch {
    lock = null;
  }
}
async function releaseAwake(): Promise<void> {
  try {
    await lock?.release();
  } catch {
    /* already gone */
  }
  lock = null;
}

// ---------- for the browser tests ----------

declare global {
  interface Window {
    __tile?: {
      inRoom(): boolean;
      id(): string | null;
      count(): number;
      leader(): string | null;
      number(): number;
      /** [renderTime ms, x, y] of the fish over the last few seconds. */
      history(): [number, number, number][];
      device(): Device | null;
      code(): string;
      status(): string;
      /** Render delay, ms, and the shared clock's present time. */
      delay(): number;
      now(): number;
      world(): string;
      /** Feed this screen's tilt exactly as the sensor would (gravity across the glass, in g). */
      tilt(v: { x: number; y: number } | null): void;
      /** The newest shared state this screen has, as plain JSON. */
      latest(): unknown;
    };
  }
}
const hist: [number, number, number][] = [];
function record(): void {
  requestAnimationFrame(record);
  const f = live?.view.frame;
  const s = f?.state;
  if (!f || !s || !world.probe) return;
  const p = world.probe(s)[0];
  if (!p) return;
  hist.push([f.renderTime, p.x, p.y]);
  while (hist.length > 600) hist.shift();
}
requestAnimationFrame(record);
window.__tile = {
  inRoom: () => !!live,
  id: () => live?.session.id ?? null,
  count: () => live?.session.devices.length ?? 0,
  leader: () => live?.session.leader ?? null,
  number: () => (live ? numberOf(live.session.id) : 0),
  history: () => hist.slice(),
  device: () => live?.session.device ?? null,
  code: () => $('code').textContent ?? '',
  status: () => $('status').textContent ?? '',
  delay: () => live?.session.renderDelay ?? 0,
  now: () => live?.view.frame?.now ?? 0,
  world: () => world.id,
  tilt: (v) => live?.session.tilt(v),
  latest: () => JSON.parse(JSON.stringify(live?.view.frame?.latest ?? null)),
};

// ---------- go ----------

const fromLink = secretFromHash();
if (fromLink) enterRoom(fromLink);
else showStart();
addEventListener('hashchange', () => {
  const s = secretFromHash();
  if (s && s !== live?.secret) enterRoom(s);
});
