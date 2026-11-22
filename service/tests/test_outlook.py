"""Weather outlook: decision-safe forecasts per sol, no verification values."""
import json
from pathlib import Path
import unittest

from service.example import example_requests
from service.outlook import outlook
from service.planning import PreparedPlanner
from service.prepared import fixture_registry
from service.validation import PlanningInputError, utc

MANIFEST = Path("data/processed/gale/analytical/manifest.json")


class OutlookTests(unittest.TestCase):
    def test_real_outlook_is_decision_safe_and_ordered(self):
        if not MANIFEST.with_name("terrain.npz").exists():
            self.skipTest("Verified real archive unavailable.")
        from service.gale import gale_registry
        planner = PreparedPlanner(gale_registry(MANIFEST))
        request = json.loads(Path("service/examples/gale-replay.request.json").read_text())
        result = outlook(planner, request)
        self.assertEqual(result["schema_version"], "p1-outlook-1")
        self.assertNotIn("observed", json.dumps(result))
        sols = [day["sol"] for day in result["days"]]
        self.assertEqual(sols, list(range(sols[0], sols[0] + len(sols))))
        self.assertEqual(result["days"][0]["forecasts"]["daily_max_temp_c"]["lead_sols"], 1)
        cutoff = utc(request["scenario"]["as_of_utc"], "cutoff")
        for day in result["days"]:
            self.assertLess(utc(day["sunrise_utc"], "sunrise"), utc(day["sunset_utc"], "sunset"))
            for forecast in day["forecasts"].values():
                self.assertLessEqual(utc(forecast["issued_at_utc"], "issued"), cutoff)
                self.assertLessEqual(forecast["p10"], forecast["p50"])
                self.assertLessEqual(forecast["p50"], forecast["p90"])
        self.assertIn("daily_min_temp_c", result["observations"])

    def test_synthetic_parcel_has_no_outlook(self):
        planner = PreparedPlanner(fixture_registry())
        with self.assertRaises(PlanningInputError) as caught:
            outlook(planner, example_requests()["baseline"])
        self.assertEqual(caught.exception.code, "outlook_unavailable")


if __name__ == "__main__":
    unittest.main()
