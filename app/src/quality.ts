import * as Cesium from "cesium";
import type { Preset } from "./look";

/**
 * Adaptive quality, without losing the look when the scene is still:
 * - While the camera moves, shadows (≈ 6–8 ms of a ~18 ms frame) are switched off, and back on
 *   when it stops. A still scene looks exactly like the chosen preset.
 * - First visit: a short benchmark picks "light" on slow machines; any choice made in the ⚙ menu
 *   is remembered and wins over the benchmark.
 */
const KEY = "redways.preset";
const SLOW_FRAME_MS = 28;

export function savedPreset(): Preset | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "balanced" || v === "presentation" ? v : null;
  } catch { return null; }
}
export function savePreset(p: Preset) { try { localStorage.setItem(KEY, p); } catch { /* per-session only */ } }

export function installMotionQuality(viewer: Cesium.Viewer, current: () => Preset) {
  let moving = false;
  viewer.camera.moveStart.addEventListener(() => {
    if (current() === "light") return;
    moving = true;
    viewer.shadows = false;
  });
  viewer.camera.moveEnd.addEventListener(() => {
    if (!moving) return;
    moving = false;
    viewer.shadows = current() !== "light";
    viewer.scene.requestRender();
  });
}

/** Median frame time (ms, GPU included) over a few frames; used once on the first visit. */
export function benchmark(viewer: Cesium.Viewer, frames = 15, warmup = 8): number {
  const gl = (viewer.scene as unknown as { context: { _gl: WebGLRenderingContext } }).context._gl;
  const times: number[] = [];
  // Warm-up frames absorb shader compilation and texture uploads.
  for (let i = 0; i < frames + warmup; i++) {
    const t0 = performance.now();
    viewer.scene.requestRender();
    viewer.render();
    gl.finish();
    if (i >= warmup) times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  return times[Math.floor(times.length / 2)];
}

export const isSlow = (ms: number) => ms > SLOW_FRAME_MS;
