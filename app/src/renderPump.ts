import * as Cesium from "cesium";

/**
 * Render on demand. The viewer runs in `requestRenderMode` (Cesium renders only after camera
 * moves, tile loads and data changes), so an idle scene costs almost nothing. Anything that
 * animates on its own (route chevrons, simulated tracking, POV camera) "holds" the pump with a
 * frame-rate cap while it needs continuous frames; user interaction "kicks" a short burst so
 * UI-driven scene changes (layer toggles, panels) always reach the screen.
 */
let active: ReturnType<typeof createRenderPump> | null = null;
/** Request a short burst of frames from code that changes the scene asynchronously. */
export function kickRender(ms = 1200) { active?.kick(ms); }
let waits = 0;
/**
 * Keeps frames coming while `work` is pending. Needed for Cesium's *MostDetailed height queries:
 * they only progress while the scene renders, so with on-demand rendering they would never settle.
 */
export async function whileRendering<T>(work: Promise<T>): Promise<T> {
  const key = `wait:${++waits}`;
  active?.hold(key, 60);
  try { return await work; } finally { active?.release(key); active?.kick(300); }
}

export function createRenderPump(viewer: Cesium.Viewer) {
  const holders = new Map<string, number>(); // key → max fps
  let kickUntil = 0;
  let frame = 0;
  let last = 0;

  const fps = () => Math.max(performance.now() < kickUntil ? 60 : 0, ...holders.values(), 0);
  function loop(now: number) {
    frame = 0;
    const rate = fps();
    if (!rate) return;
    if (now - last >= 1000 / rate - 2) { last = now; viewer.scene.requestRender(); }
    frame = requestAnimationFrame(loop);
  }
  const start = () => { if (!frame && fps()) frame = requestAnimationFrame(loop); };

  // Any interaction with the page may change what the scene shows: keep rendering briefly.
  for (const type of ["pointerdown", "pointerup", "wheel", "keydown", "keyup", "change", "input"]) {
    window.addEventListener(type, () => pump.kick(), { passive: true, capture: true });
  }
  window.addEventListener("resize", () => pump.kick(1500));

  const pump = {
    /** Continuous rendering up to `maxFps` until released. */
    hold(key: string, maxFps = 60) { holders.set(key, maxFps); start(); },
    release(key: string) { holders.delete(key); },
    /** A burst of frames (default 1.2 s), e.g. after a layer or data change. */
    kick(ms = 1200) { kickUntil = Math.max(kickUntil, performance.now() + ms); viewer.scene.requestRender(); start(); },
    isHeld: (key: string) => holders.has(key),
  };
  active = pump;
  return pump;
}
