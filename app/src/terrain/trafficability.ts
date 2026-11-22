import * as Cesium from "cesium";

/**
 * Trafficability layer (GO / SLOW-GO / NO-GO), military terrain-analysis style.
 *
 * Source: the engine's own per-cell terrain slope gate (block maximum of the 1 m HiRISE slope),
 * exported by scripts/build_slope_grid.py and served at /local-data/. Colours depend on the
 * selected team's slope limit L (the most restrictive member):
 *   NO-GO   slope > L         the engine does not enter the cell;
 *   SLOW-GO 0.6·L < slope ≤ L passable, but steep for this team (slower);
 *   GO      slope ≤ 0.6·L.
 * Display only: directed edge grades (uphill/downhill between cells) are evaluated separately by
 * the engine and are not drawn here. Drawn as a rectangle classified onto the 3D tiles, moved by
 * the parcel's registered DTM → scene shift, like the THEMIS layer.
 */

const BASE = "/local-data/gale/analytical/";
const SLOW_FRACTION = 0.6;
const COLORS = {
  go: [86, 214, 120, 70],
  slow: [255, 196, 64, 115],
  nogo: [240, 70, 60, 150],
} as const;

type Shift = { east: number; north: number };
export type Band = keyof typeof COLORS;
export interface SlopeGridInfo {
  format: string;
  parcel: { id: string; version: string; content_id: string };
  rows: number; cols: number;
  spacing_m: [number, number];
  origin_center_xy_m: [number, number];
  row_direction: "decreasing_y" | "increasing_y";
  radius_m: number;
  encoding: { step_deg: number; max_code: number; nodata: number };
}
export interface TrafficSummary { limit: number; go: number; slow: number; nogo: number }

export function bandFor(slopeDeg: number, limit: number): Band {
  return slopeDeg > limit ? "nogo" : slopeDeg > SLOW_FRACTION * limit ? "slow" : "go";
}

export function addTrafficabilityLayer(viewer: Cesium.Viewer) {
  const source = new Cesium.CustomDataSource("trafficability");
  source.show = false;
  void viewer.dataSources.add(source);
  let info: SlopeGridInfo | null = null;
  let codes: Uint8Array | null = null;
  let status: "loading" | "loaded" | "missing" = "loading";
  let limit = Infinity;
  let shift: Shift = { east: 0, north: 0 };
  let painted = "";
  let summary: TrafficSummary | null = null;
  const canvas = document.createElement("canvas");

  const ready = (async () => {
    try {
      const meta = await fetch(`${BASE}slope_grid.json`);
      const bin = await fetch(`${BASE}slope_grid.bin`);
      if (!meta.ok || !bin.ok) { status = "missing"; return; }
      info = (await meta.json()) as SlopeGridInfo;
      codes = new Uint8Array(await bin.arrayBuffer());
      status = codes.length === info.rows * info.cols ? "loaded" : "missing";
    } catch {
      status = "missing";
    }
  })();

  /** Recolour the texture for the current limit and count each band (covered cells only). */
  function paint() {
    if (!info || !codes || !Number.isFinite(limit)) return;
    const key = `${limit}`;
    if (key === painted) return;
    canvas.width = info.cols; canvas.height = info.rows;
    const g = canvas.getContext("2d")!;
    const image = g.createImageData(info.cols, info.rows);
    const { step_deg, nodata } = info.encoding;
    let go = 0, slow = 0, nogo = 0;
    // Row 0 of the file is the package's first row; with decreasing_y that is the northernmost one,
    // which is also the top row of the image.
    const flip = info.row_direction === "increasing_y";
    for (let r = 0; r < info.rows; r++) {
      const target = flip ? info.rows - 1 - r : r;
      for (let c = 0; c < info.cols; c++) {
        const code = codes[r * info.cols + c];
        if (code === nodata) continue;
        const band = bandFor(code * step_deg, limit);
        if (band === "go") go++; else if (band === "slow") slow++; else nogo++;
        const color = COLORS[band];
        const o = (target * info.cols + c) * 4;
        image.data[o] = color[0]; image.data[o + 1] = color[1]; image.data[o + 2] = color[2]; image.data[o + 3] = color[3];
      }
    }
    g.putImageData(image, 0, 0);
    const total = Math.max(go + slow + nogo, 1);
    summary = { limit, go: go / total, slow: slow / total, nogo: nogo / total };
    painted = key;
    draw();
  }

  function rectangle() {
    const [x0, y0] = info!.origin_center_xy_m;
    const [dx, dy] = info!.spacing_m;
    const R = info!.radius_m;
    const deg = (m: number) => Cesium.Math.toDegrees(m / R);
    const ys = info!.row_direction === "decreasing_y" ? [y0 - (info!.rows - 0.5) * dy, y0 + dy / 2] : [y0 - dy / 2, y0 + (info!.rows - 0.5) * dy];
    return Cesium.Rectangle.fromDegrees(deg(x0 - dx / 2 + shift.east), deg(ys[0] + shift.north),
      deg(x0 + (info!.cols - 0.5) * dx + shift.east), deg(ys[1] + shift.north));
  }

  function draw() {
    source.entities.removeAll();
    if (!info || !painted) return;
    source.entities.add({
      id: "trafficability",
      rectangle: {
        coordinates: rectangle(),
        // A fresh canvas copy so Cesium re-uploads the texture after a recolour.
        material: new Cesium.ImageMaterialProperty({ image: cloneCanvas(), transparent: true }),
        classificationType: Cesium.ClassificationType.CESIUM_3D_TILE,
      },
    });
  }
  function cloneCanvas() {
    const copy = document.createElement("canvas");
    copy.width = canvas.width; copy.height = canvas.height;
    copy.getContext("2d")!.drawImage(canvas, 0, 0);
    return copy;
  }

  return {
    ready,
    status: () => status,
    isVisible: () => source.show,
    async setVisible(on: boolean) { source.show = on; if (on) { await ready; paint(); } },
    /** Team slope limit (degrees); recolours only while visible. */
    setLimit(next: number) { if (next === limit) return; limit = next; if (source.show) paint(); },
    setShift(next: Shift | null | undefined) {
      const s = next ?? { east: 0, north: 0 };
      if (s.east === shift.east && s.north === shift.north) return;
      shift = s; draw();
    },
    /** Parcel identity of the exported grid, to detect a stale export. */
    parcel: () => info?.parcel ?? null,
    summary: () => summary,
  };
}
