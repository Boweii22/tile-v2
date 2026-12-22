/**
 * One screen: a Session, a World and a Renderer glued together, plus touch
 * input converted to table millimetres. The real app has one of these; the
 * simulator has one per pretend device.
 */
import { footprint, nearestOnScreen, type Frame, type Session, type Vec } from '@tile/core';
import type { LocalTouch, View, World } from '@tile/sdk';
import { Canvas2DRenderer } from '../renderer/canvas2d.ts';
import type { Renderer } from '../renderer/renderer.ts';

interface Finger extends LocalTouch {
  t: number;
}

export class ScreenView<S> {
  readonly memo: Record<string, unknown> = {};
  private readonly renderer: Renderer;
  private fingers = new Map<number, Finger>();
  private lastFrameAt = 0;
  private slow = 0;
  /** Detail level, lowered automatically before frames are dropped. */
  detail = 1;
  /** The frame drawn last, for readouts. */
  frame: Frame<S> | null = null;

  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly session: Session<S>,
    readonly world: World<S>,
    private readonly reducedMotion: () => boolean,
  ) {
    this.renderer = new Canvas2DRenderer(canvas);
  }

  // ---------- input (table mm, ms timestamps) ----------

  down(pointer: number, p: Vec, t: number): void {
    const f: Finger = {
      pointer: `${this.session.id}:${pointer}`,
      x: p.x,
      y: p.y,
      startX: p.x,
      startY: p.y,
      vx: 0,
      vy: 0,
      t,
    };
    this.fingers.set(pointer, f);
    this.session.touch('down', pointer, p.x, p.y);
  }

  move(pointer: number, p: Vec, t: number): void {
    const f = this.fingers.get(pointer);
    if (!f) return;
    // Smoothed velocity, mm/s: enough history to make a flick feel like a flick.
    const dt = Math.max(8, t - f.t) / 1000;
    f.vx += ((p.x - f.x) / dt - f.vx) * 0.4;
    f.vy += ((p.y - f.y) / dt - f.vy) * 0.4;
    f.x = p.x;
    f.y = p.y;
    f.t = t;
    this.session.touch('move', pointer, p.x, p.y, f.vx, f.vy);
  }

  up(pointer: number, t: number, cancel = false): void {
    const f = this.fingers.get(pointer);
    if (!f) return;
    this.fingers.delete(pointer);
    // A finger that stopped before lifting should not fling.
    const still = t - f.t > 80;
    this.session.touch(cancel ? 'cancel' : 'up', pointer, f.x, f.y, still ? 0 : f.vx, still ? 0 : f.vy);
  }

  has(pointer: number): boolean {
    return this.fingers.has(pointer);
  }

  // ---------- drawing ----------

  /** Tick the session and draw. cssW/cssH are the canvas's CSS size. */
  render(cssW: number, cssH: number, dpr: number, nowMs: number): void {
    this.session.tick();
    const fr = this.session.frame();
    this.frame = fr;
    this.renderer.resize(cssW, cssH, dpr);
    const dt = this.lastFrameAt ? Math.min(0.1, (nowMs - this.lastFrameAt) / 1000) : 1 / 60;
    this.lastFrameAt = nowMs;
    this.adapt(dt);
    if (!fr || !fr.state) {
      this.paintWaiting();
      return;
    }
    const devices = fr.devices;
    const view: View = {
      device: fr.me,
      devices,
      rect: footprint(fr.me, 2),
      time: fr.renderTime / 1000,
      now: fr.now / 1000,
      dt,
      delay: (fr.now - fr.renderTime) / 1000,
      latest: fr.latest,
      touches: [...this.fingers.values()],
      pending: fr.pending,
      memo: this.memo,
      reducedMotion: this.reducedMotion(),
      detail: this.detail,
      px: fr.me.width / Math.max(1, cssW),
      nearestScreen: (p, inset) => nearestOnScreen(devices, p, inset),
    };
    const state = fr.state;
    this.renderer.draw(view, (ctx) => this.world.draw(ctx, state, view));
  }

  /** Lower detail before dropping frames; raise it again slowly. */
  private adapt(dt: number): void {
    if (dt > 1 / 45) this.slow = Math.min(60, this.slow + 1);
    else this.slow = Math.max(-240, this.slow - 1);
    if (this.slow > 20) {
      this.detail = Math.max(0.25, this.detail - 0.25);
      this.slow = 0;
    } else if (this.slow <= -240 && this.detail < 1) {
      this.detail = Math.min(1, this.detail + 0.25);
      this.slow = 0;
    }
  }

  private paintWaiting(): void {
    const c = this.canvas.getContext('2d');
    if (!c) return;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = '#06413f';
    c.fillRect(0, 0, this.canvas.width, this.canvas.height);
  }
}
