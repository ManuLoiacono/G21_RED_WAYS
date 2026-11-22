import * as Cesium from "cesium";
import type { ElevationGrid, GridInfo } from "./elevationGrid";
import { drape, type GridFrame, type Shift } from "./gridDrape";
import { sunPosition, type SunPosition } from "./marsSun";

/**
 * Relief overlays from the HiRISE 1 m DTM grid (display only):
 *
 * - Sun shading at the mission hour: each cell is darkened by how much it faces away from the
 *   sun at the shown instant (departure or simulated clock). Sun position: Mars24 geometry, the
 *   same as the engine's daylight. This is slope-facing (self) shading, NOT cast shadows; the
 *   engine does not evaluate terrain shadow.
 * - Contour lines every 5 m (index lines every 25 m), from DTM elevations.
 */
const SHADE_STEP = 2; // shade on a 2 m grid (enough for a texture, 4× fewer cells)
const CONTOUR_M = 5;
const INDEX_EVERY = 5;
const SUN_TOLERANCE_DEG = 0.75; // recompute shading only when the sun moved this much
const SUN_MIN_INTERVAL_MS = 500;
/** Shade opacity for a relative light in [0, 1] (lookup instead of a power per cell). */
const LUT_SIZE = 1024;
const SHADE_LUT = Uint8Array.from({ length: LUT_SIZE + 1 }, (_, i) => Math.round(210 * (1 - i / LUT_SIZE) ** 1.4)); // and at most twice per second (the simulated clock ticks every frame)

export function addReliefLayers(viewer: Cesium.Viewer, source: ElevationGrid | undefined | Promise<ElevationGrid | undefined>) {
  const sunSource = new Cesium.CustomDataSource("sun-shading");
  const contourSource = new Cesium.CustomDataSource("contours");
  sunSource.show = contourSource.show = false;
  void viewer.dataSources.add(sunSource);
  void viewer.dataSources.add(contourSource);
  // The 17 MB elevation grid may still be loading: the layers become available when it arrives.
  let grid: ElevationGrid | undefined;
  let info: GridInfo | undefined;
  let shift: Shift | null = null;
  let instant: number | null = null;
  let sun: SunPosition | null = null;
  let painted: SunPosition | null = null;
  let contoursDrawn = false;
  let lastSunPaint = 0;
  let sunTimer = 0;
  /** Throttled repaint: at most every SUN_MIN_INTERVAL_MS, with a trailing paint for the last instant. */
  function requestSunPaint() {
    const wait = lastSunPaint + SUN_MIN_INTERVAL_MS - performance.now();
    if (wait <= 0) { window.clearTimeout(sunTimer); sunTimer = 0; paintSun(); return; }
    if (!sunTimer) sunTimer = window.setTimeout(() => { sunTimer = 0; paintSun(); }, wait);
  }
  // A fresh canvas per paint: the previous one is released with its draped entity (no copies kept).
  let sunCanvas = document.createElement("canvas");
  let contourCanvas = document.createElement("canvas");
  let centre: { lon: number; lat: number } | null = null;
  const currentShift = () => shift ?? info?.scene_shift_m ?? { east: 0, north: 0 };

  const ready = Promise.resolve(source).then((loaded) => {
    grid = loaded; info = loaded?.info;
    if (info) centre = {
      lon: ((info.x0_m + (info.cols / 2) * info.cell_m) / info.radius_m) * 180 / Math.PI,
      lat: ((info.y0_m - (info.rows / 2) * info.cell_m) / info.radius_m) * 180 / Math.PI,
    };
    if (sunSource.show) { painted = null; paintSun(); }
    if (contourSource.show) paintContours();
  });
  const z = (r: number, c: number) => {
    const v = grid!.data[r * info!.cols + c];
    return v === info!.nodata ? NaN : info!.z_min_m + v * info!.scale_m;
  };
  const frame = (step: number, cols: number, rows: number): GridFrame => ({
    // Coarse cell c is centred on fine cell c·step, so the north-west centre is the grid's own.
    westCenterX: info!.x0_m, northCenterY: info!.y0_m,
    cellX: info!.cell_m * step, cellY: info!.cell_m * step, cols, rows, radius: info!.radius_m,
  });

  // Unit normals on the coarser shading grid, computed once (east, north, up).
  let normals: Float32Array | null = null;
  let sCols = 0, sRows = 0;
  function ensureNormals() {
    if (normals || !info) return;
    sCols = Math.floor(info.cols / SHADE_STEP); sRows = Math.floor(info.rows / SHADE_STEP);
    normals = new Float32Array(sCols * sRows * 3).fill(NaN);
    const d = info.cell_m * SHADE_STEP;
    for (let r = 1; r < sRows - 1; r++) {
      for (let c = 1; c < sCols - 1; c++) {
        const R = r * SHADE_STEP, C = c * SHADE_STEP;
        const dzdx = (z(R, C + SHADE_STEP) - z(R, C - SHADE_STEP)) / (2 * d);
        const dzdy = (z(R - SHADE_STEP, C) - z(R + SHADE_STEP, C)) / (2 * d); // north is up (row − 1)
        const n = Math.hypot(dzdx, dzdy, 1);
        const o = (r * sCols + c) * 3;
        normals[o] = -dzdx / n; normals[o + 1] = -dzdy / n; normals[o + 2] = 1 / n;
      }
    }
  }

  function paintSun() {
    if (!info || !centre || instant === null || !sunSource.show) return;
    sun = sunPosition(instant, centre.lon, centre.lat);
    if (painted && Math.abs(painted.elevationDeg - sun.elevationDeg) < SUN_TOLERANCE_DEG &&
        Math.abs(((painted.azimuthDeg - sun.azimuthDeg + 540) % 360) - 180) < SUN_TOLERANCE_DEG) return;
    ensureNormals();
    sunCanvas = document.createElement("canvas");
    const el = sun.elevationDeg * Math.PI / 180, az = sun.azimuthDeg * Math.PI / 180;
    const sx = Math.sin(az) * Math.cos(el), sy = Math.cos(az) * Math.cos(el), sz = Math.sin(el);
    sunCanvas.width = sCols; sunCanvas.height = sRows;
    const g = sunCanvas.getContext("2d")!;
    const image = g.createImageData(sCols, sRows);
    const night = sun.elevationDeg <= 0;
    const n = normals!, px = image.data, scale = LUT_SIZE / Math.max(sz, 0.15);
    for (let i = 0, j = 0, o = 0; i < sCols * sRows; i++, j += 3, o += 4) {
      const nx = n[j];
      if (nx !== nx) continue; // NaN: no elevation
      // Light on the surface relative to flat ground (0 = facing away or night, ≥1 = fully lit).
      const light = night ? 0 : nx * sx + n[j + 1] * sy + n[j + 2] * sz;
      const k = light <= 0 ? 0 : light * scale >= LUT_SIZE ? LUT_SIZE : (light * scale) | 0;
      px[o] = 12; px[o + 1] = 14; px[o + 2] = 40; px[o + 3] = SHADE_LUT[k];
    }
    g.putImageData(image, 0, 0);
    painted = sun;
    lastSunPaint = performance.now();
    drape(sunSource, "sun-shading", frame(SHADE_STEP, sCols, sRows), currentShift(), sunCanvas);
  }

  function paintContours() {
    if (!info || contoursDrawn || !contourSource.show) return;
    contourCanvas = document.createElement("canvas");
    contourCanvas.width = info.cols; contourCanvas.height = info.rows;
    const g = contourCanvas.getContext("2d")!;
    const image = g.createImageData(info.cols, info.rows);
    const band = (v: number) => Math.floor(v / CONTOUR_M);
    for (let r = 0; r < info.rows - 1; r++) {
      for (let c = 0; c < info.cols - 1; c++) {
        const here = z(r, c), right = z(r, c + 1), down = z(r + 1, c);
        if (Number.isNaN(here) || Number.isNaN(right) || Number.isNaN(down)) continue;
        const b = band(here);
        const crossed = b !== band(right) ? Math.max(b, band(right)) : b !== band(down) ? Math.max(b, band(down)) : null;
        if (crossed === null) continue;
        const index = crossed % INDEX_EVERY === 0;
        const o = (r * info.cols + c) * 4;
        image.data[o] = 255; image.data[o + 1] = index ? 236 : 245; image.data[o + 2] = index ? 170 : 230;
        image.data[o + 3] = index ? 235 : 150;
      }
    }
    g.putImageData(image, 0, 0);
    contoursDrawn = true;
    drape(contourSource, "contours", frame(1, info.cols, info.rows), currentShift(), contourCanvas);
  }

  return {
    ready,
    available: () => !!info,
    sun: {
      isVisible: () => sunSource.show,
      setVisible(on: boolean) { sunSource.show = on; if (on) { painted = null; paintSun(); } },
      /** Instant shown (UTC ms): departure, or the simulated clock while tracking. */
      setInstant(ms: number | null) { instant = ms; if (sunSource.show) requestSunPaint(); },
      position: () => sun ?? (info && centre && instant !== null ? sunPosition(instant, centre.lon, centre.lat) : null),
    },
    contours: {
      isVisible: () => contourSource.show,
      setVisible(on: boolean) { contourSource.show = on; if (on) paintContours(); },
      intervalM: CONTOUR_M,
      indexM: CONTOUR_M * INDEX_EVERY,
    },
    setShift(next: Shift | null | undefined) {
      if (!next) return;
      const old = currentShift();
      shift = next;
      if (next.east === old.east && next.north === old.north) return;
      if (painted) { painted = null; paintSun(); }
      if (contoursDrawn && info) drape(contourSource, "contours", frame(1, info.cols, info.rows), next, contourCanvas);
    },
  };
}
