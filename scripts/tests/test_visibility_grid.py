"""The exported line-of-sight grids are the service's own visibility states for each POI."""
import json
from pathlib import Path
import shutil
import tempfile
import unittest

import numpy as np

MANIFEST = Path("data/processed/gale/analytical/manifest.json")


class VisibilityGridTests(unittest.TestCase):
    def test_export_matches_prepare_visibility(self):
        if not MANIFEST.with_name("terrain.npz").exists():
            self.skipTest("Verified real archive unavailable.")
        from scripts.build_visibility_grid import main
        from service.gale import load_gale
        from service.prepared import resolve_location
        from service.visibility import prepare_visibility
        with tempfile.TemporaryDirectory() as tmp:
            copy = Path(tmp) / "manifest.json"
            shutil.copy(MANIFEST, copy)
            shutil.copy(MANIFEST.with_name("terrain.npz"), Path(tmp) / "terrain.npz")
            main(copy)
            info = json.loads((Path(tmp) / "visibility_grid.json").read_text())
            parcel = load_gale(MANIFEST)
            self.assertEqual({p["id"] for p in info["pois"]}, {p["id"] for p in json.loads(MANIFEST.read_text())["pois"]})
            base = resolve_location(parcel, {"type": "poi", "poi_id": "base"}, "origin").cell
            exported = np.frombuffer((Path(tmp) / "visibility_base.bin").read_bytes(), dtype=np.uint8).reshape(info["rows"], info["cols"])
            self.assertTrue(np.array_equal(exported, prepare_visibility(parcel, base).states))
            self.assertEqual(exported[base], 1)


if __name__ == "__main__":
    unittest.main()
