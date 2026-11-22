import * as Cesium from "cesium";
import { kickRender } from "../renderPump";

/**
 * Drapes a north-up raster (one pixel per grid cell) over the 3D tiles, moved by the parcel's
 * DTM → scene shift. Shared by the analysis overlays (trafficability, line of sight, sun, contours).
 */
export interface GridFrame {
  /** Metric (DTM frame) centre of the north-west cell. */
  westCenterX: number;
  northCenterY: number;
  cellX: number;
  cellY: number;
  cols: number;
  rows: number;
  radius: number;
}
export type Shift = { east: number; north: number };

export function frameRectangle(f: GridFrame, shift: Shift): Cesium.Rectangle {
  const deg = (m: number) => Cesium.Math.toDegrees(m / f.radius);
  const west = f.westCenterX - f.cellX / 2, east = f.westCenterX + (f.cols - 0.5) * f.cellX;
  const north = f.northCenterY + f.cellY / 2, south = f.northCenterY - (f.rows - 0.5) * f.cellY;
  return Cesium.Rectangle.fromDegrees(deg(west + shift.east), deg(south + shift.north), deg(east + shift.east), deg(north + shift.north));
}

/**
 * Replaces the source's single draped rectangle with `canvas`. Callers paint into a NEW canvas each
 * time (Cesium caches textures per image object), so no copies are kept in memory.
 */
export function drape(source: Cesium.CustomDataSource, id: string, frame: GridFrame, shift: Shift, canvas: HTMLCanvasElement) {
  source.entities.removeAll();
  source.entities.add({
    id,
    rectangle: {
      coordinates: frameRectangle(frame, shift),
      material: new Cesium.ImageMaterialProperty({ image: canvas, transparent: true }),
      classificationType: Cesium.ClassificationType.CESIUM_3D_TILE,
    },
  });
  // Classification primitives become ready over a few frames.
  kickRender(2000);
}
