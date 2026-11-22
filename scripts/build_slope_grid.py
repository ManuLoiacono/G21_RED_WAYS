"""Export the engine's terrain slope gate for the trafficability layer (display only).

Reads the verified Gale analytical package with ``service.gale.load_gale`` (array identities
checked) and writes, next to it:

* ``slope_grid.bin``  uint8 per analytical cell, row-major in the package's row order:
  slope in quarter degrees, rounded UP (so a cell never looks flatter than the engine's gate);
  254 = 63.5 degrees or more; 255 = no analytical coverage or excluded.
* ``slope_grid.json`` grid geometry (metric cell centres, spacing, row direction, radius), the
  package identity and the encoding.

The engine blocks a cell when ``terrain_slope_deg`` exceeds a participant's limit; this file is
that same per-cell summary (block maximum of the 1 m slope), not a recomputation. Directed edge
grades are evaluated separately by the engine and are not part of this layer.

Usage (repository root):  python -m scripts.build_slope_grid
"""

import json
import math
from pathlib import Path

import numpy as np

from service.gale import load_gale

MANIFEST = Path("data/processed/gale/analytical/manifest.json")
NODATA = 255
MAX_CODE = 254
STEP_DEG = 0.25


def main(manifest=MANIFEST):
    parcel = load_gale(manifest)
    grid = parcel.grid
    slope = np.asarray(grid.terrain_slope_deg, dtype=float)
    blocked = ~np.asarray(grid.coverage, dtype=bool) | np.asarray(grid.excluded, dtype=bool) | ~np.isfinite(slope)
    codes = np.minimum(np.ceil(np.where(blocked, 0, slope) / STEP_DEG), MAX_CODE).astype(np.uint8)
    codes[blocked] = NODATA
    out = manifest.parent
    (out / "slope_grid.bin").write_bytes(codes.tobytes(order="C"))
    raw = json.loads(manifest.read_text(encoding="utf-8"))
    info = {
        "format": "redways-slope-grid-1",
        "parcel": {"id": parcel.id, "version": parcel.version, "content_id": parcel.content_id},
        "rows": int(codes.shape[0]), "cols": int(codes.shape[1]),
        "spacing_m": list(raw["grid"]["spacing_m"]), "origin_center_xy_m": list(raw["grid"]["origin_center_xy_m"]),
        "row_direction": raw["grid"]["row_direction"], "radius_m": parcel.geographic_adapter["radius_m"],
        "encoding": {"step_deg": STEP_DEG, "rounding": "ceil", "max_code": MAX_CODE, "nodata": NODATA},
        "source": "terrain_slope_deg of the analytical package (block maximum of the 1 m HiRISE slope), same gate the engine applies",
    }
    (out / "slope_grid.json").write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
    covered = int((codes != NODATA).sum())
    print(json.dumps({"cells": int(codes.size), "covered": covered,
                      "median_slope_deg": float(np.median(slope[~blocked])) if covered else math.nan}))


if __name__ == "__main__":
    main()
