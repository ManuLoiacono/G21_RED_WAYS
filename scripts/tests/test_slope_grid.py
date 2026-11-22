"""The exported slope grid matches the engine's slope gate cell by cell."""
import json
from pathlib import Path
import tempfile
import shutil
import unittest

import numpy as np

MANIFEST = Path("data/processed/gale/analytical/manifest.json")


class SlopeGridTests(unittest.TestCase):
    def test_codes_bound_the_engine_slope_and_keep_the_gate(self):
        if not MANIFEST.with_name("terrain.npz").exists():
            self.skipTest("Verified real archive unavailable.")
        from scripts.build_slope_grid import main
        from service.gale import load_gale
        with tempfile.TemporaryDirectory() as tmp:
            copy = Path(tmp) / "manifest.json"
            shutil.copy(MANIFEST, copy)
            shutil.copy(MANIFEST.with_name("terrain.npz"), Path(tmp) / "terrain.npz")
            main(copy)
            info = json.loads((Path(tmp) / "slope_grid.json").read_text())
            codes = np.frombuffer((Path(tmp) / "slope_grid.bin").read_bytes(), dtype=np.uint8).reshape(info["rows"], info["cols"])
        grid = load_gale(MANIFEST).grid
        slope = np.asarray(grid.terrain_slope_deg)
        valid = (codes != 255) & (codes < 254)
        step = info["encoding"]["step_deg"]
        # Rounded up: the exported value is never flatter than the engine's, and at most one step steeper.
        self.assertTrue(np.all(codes[valid] * step >= slope[valid] - 1e-9))
        self.assertTrue(np.all(codes[valid] * step - slope[valid] < step + 1e-9))
        # For the catalog limits, "above the limit" is identical to the engine's gate.
        for limit in (8, 13, 14, 15, 17):
            self.assertTrue(np.array_equal(codes[valid] * step > limit, slope[valid] > limit), limit)


if __name__ == "__main__":
    unittest.main()
