/**
 * Renderers draw one screen's view of the table. Worlds only ever see a
 * Canvas-2D-shaped context already transformed to table millimetres, so a
 * WebGPU or WebGL renderer can be added later without touching any world.
 */
import type { Ctx, View } from '@tile/sdk';

export interface Renderer {
  /** Match the drawing buffer to the element's CSS size. */
  resize(cssWidth: number, cssHeight: number, dpr: number): void;
  /** Draw a frame: paint() receives a context in table mm, clipped to this screen. */
  draw(view: View, paint: (ctx: Ctx) => void): void;
}
