import { viewMatrix } from '@tile/core';
import type { Ctx, View } from '@tile/sdk';
import type { Renderer } from './renderer.ts';

export class Canvas2DRenderer implements Renderer {
  private readonly ctx: Ctx;
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D is not available');
    this.ctx = ctx;
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    const w = Math.max(1, Math.round(cssWidth * dpr));
    const h = Math.max(1, Math.round(cssHeight * dpr));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    this.cssW = cssWidth;
    this.cssH = cssHeight;
    this.dpr = dpr;
  }

  draw(view: View, paint: (ctx: Ctx) => void): void {
    const c = this.ctx;
    // The element's real size decides the scale, so the picture is right even
    // before a bank-card match or while the simulator is zoomed.
    const scale = this.cssW / view.device.width;
    const [a, b, cc, d, e, f] = viewMatrix({ ...view.device, pxPerMm: scale });
    const k = this.dpr;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1;
    c.fillStyle = '#06413f';
    c.fillRect(0, 0, this.canvas.width, this.canvas.height);
    c.setTransform(a * k, b * k, cc * k, d * k, e * k, f * k);
    paint(c);
    void this.cssH;
  }
}
