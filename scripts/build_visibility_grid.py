"""Export the engine's geometric line of sight from each POI, for the "line of sight" layer.

For every POI of the verified Gale package (any of them can be chosen as departure), runs the
service's own ``prepare_visibility`` (GDAL viewshed, default heights: antenna 5 m at the base,
receiver 2 m) and writes next to the package:

* ``visibility_<poi>.bin``  uint8 per analytical cell, same grid/order as ``slope_grid.bin``:
  0 = unknown, 1 = visible, 2 = occluded (the service's states, unchanged).
* ``visibility_grid.json``  grid geometry, package identity, heights, method and the POI list.

Geometric line of sight only: not radio coverage. Usage: python -m scripts.build_visibility_grid
"""

import json
from pathlib import Path

from service.gale import load_gale
from service.prepared import resolve_location
from service.visibility import METHOD, settings, prepare_visibility

MANIFEST = Path("data/processed/gale/analytical/manifest.json")


def main(manifest=MANIFEST):
    parcel = load_gale(manifest)
    raw = json.loads(manifest.read_text(encoding="utf-8"))
    out = manifest.parent
    heights = settings()
    exported = []
    for poi in raw["pois"]:
        cell = resolve_location(parcel, {"type": "poi", "poi_id": poi["id"]}, "origin").cell
        layer = prepare_visibility(parcel, cell)
        (out / f"visibility_{poi['id']}.bin").write_bytes(layer.states.tobytes(order="C"))
        counts = {name: int((layer.states == code).sum()) for name, code in (("unknown", 0), ("visible", 1), ("occluded", 2))}
        exported.append({"id": poi["id"], "cell": list(cell), "counts": counts})
        print(poi["id"], counts)
    info = {
        "format": "redways-visibility-grid-1",
        "parcel": {"id": parcel.id, "version": parcel.version, "content_id": parcel.content_id},
        "rows": parcel.grid.shape[0], "cols": parcel.grid.shape[1],
        "spacing_m": list(raw["grid"]["spacing_m"]), "origin_center_xy_m": list(raw["grid"]["origin_center_xy_m"]),
        "row_direction": raw["grid"]["row_direction"], "radius_m": parcel.geographic_adapter["radius_m"],
        "states": {"unknown": 0, "visible": 1, "occluded": 2},
        "heights_m": heights, "method": METHOD, "pois": exported,
        "scope": "Geometric line of sight from the POI (bare DTM, no radio model).",
    }
    (out / "visibility_grid.json").write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
