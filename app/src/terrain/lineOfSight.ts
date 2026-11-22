import * as Cesium from "cesium";
import { drape, type GridFrame, type Shift } from "./gridDrape";

/**
 * Line of sight from the departure point: cells with a geometric line of sight to it (antenna
 * 5 m, receiver 2 m, bare HiRISE DTM) versus hidden ones. Same states the service uses for the
 * visibility criterion, exported per POI by scripts/build_visibility_grid.py. Geometric only:
 * not radio coverage.
 */
const BASE = "/local-data/gale/analytical/";
const VISIBLE: [number, number, number, number] = [63, 240, 255, 95];
const HIDDEN: [number, number, number, number] = [40, 30, 90, 105];

interface VisibilityInfo {
  parcel: { id: string; version: string };
  rows: number; cols: number;
  spacing_m: [number, number]; origin_center_xy_m: [number, number];
  row_direction: string; radius_m: number;
  heights_m: { base_height_m: number; receiver_height_m: number };
  pois: { id: string }[];
}

export function addLineOfSightLayer(viewer: Cesium.Viewer) {
  const source = new Cesium.CustomDataSource("line-of-sight");
  source.show = false;
  void viewer.dataSources.add(source);
  let info: VisibilityInfo | null = null;
  let status: "loading" | "loaded" | "missing" = "loading";
  let poi: string | null = null;
  let shift: Shift = { east: 0, north: 0 };
  let painted = "";
  let visibleShare: number | null = null;
  const cache = new Map<string, Uint8Array>();
  let canvas = document.createElement("canvas");

  const ready = (async () => {
    try {
      const res = await fetch(`${BASE}visibility_grid.json`);
      if (!res.ok) { status = "missing"; return; }
      info = (await res.json()) as VisibilityInfo;
      status = "loaded";
    } catch { status = "missing"; }
  })();

  const frame = (): GridFrame => ({
    westCenterX: info!.origin_center_xy_m[0], northCenterY: info!.origin_center_xy_m[1],
    cellX: info!.spacing_m[0], cellY: info!.spacing_m[1], cols: info!.cols, rows: info!.rows, radius: info!.radius_m,
  });

  async function states(id: string) {
    if (cache.has(id)) return cache.get(id)!;
    const res = await fetch(`${BASE}visibility_${encodeURIComponent(id)}.bin`);
    if (!res.ok) return null;
    const data = new Uint8Array(await res.arrayBuffer());
    if (data.length !== info!.rows * info!.cols) return null;
    cache.set(id, data);
    return data;
  }

  async function paint() {
    await ready;
    if (!info || !poi || !info.pois.some((p) => p.id === poi)) { source.entities.removeAll(); painted = ""; visibleShare = null; return; }
    const key = `${poi}`;
    if (key === painted) return;
    const data = await states(poi);
    if (!data) { status = "missing"; return; }
    canvas = document.createElement("canvas");
    canvas.width = info.cols; canvas.height = info.rows;
    const g = canvas.getContext("2d")!;
    const image = g.createImageData(info.cols, info.rows);
    let visible = 0, known = 0;
    for (let i = 0; i < data.length; i++) {
      const s = data[i];
      if (s === 0) continue;
      known++;
      const color = s === 1 ? VISIBLE : HIDDEN;
      if (s === 1) visible++;
      image.data.set(color, i * 4);
    }
    g.putImageData(image, 0, 0);
    visibleShare = known ? visible / known : null;
    painted = key;
    drape(source, "line-of-sight", frame(), shift, canvas);
  }

  return {
    status: () => status,
    isVisible: () => source.show,
    async setVisible(on: boolean) { source.show = on; if (on) await paint(); },
    /** Departure POI the line of sight is computed from. */
    async setOrigin(id: string | null) { if (id === poi) return; poi = id; painted = ""; if (source.show) await paint(); },
    setShift(next: Shift | null | undefined) {
      const s = next ?? { east: 0, north: 0 };
      if (s.east === shift.east && s.north === shift.north) return;
      shift = s; if (painted && info) drape(source, "line-of-sight", frame(), shift, canvas);
    },
    visibleShare: () => visibleShare,
    heights: () => info?.heights_m ?? null,
    hasOrigin: () => !!info && !!poi && info.pois.some((p) => p.id === poi),
    parcel: () => info?.parcel ?? null,
  };
}
