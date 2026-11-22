"""Mars weather outlook for the UI: decision-safe forecasts for the upcoming sols (p1-outlook-1).

For the departure sol and the following sols, the unchanged scenario selection
(`select_scenario`) is run at the plan's decision cutoff with a reference instant inside
each sol. Each sol therefore gets exactly what a mission on that sol could know:
the latest eligible forecast issued by the cutoff (never verification values or later
data) and its geometric daylight interval. Nothing is recomputed or interpolated here;
hour-by-hour curves are a client-side, clearly labelled estimate.
"""

import math

from .exchange import decode_request
from .prepared import resolve_location
from .scenarios import select_scenario
from .solar import SOL_S, iso, sol_instant, sol_lmst
from .validation import PlanningInputError, canonical, identity, loads_strict

OUTLOOK_SCHEMA_VERSION = "p1-outlook-1"
MAX_SOLS = 11  # departure sol + 10, the longest forecast lead


def _quantiles(record):
    q = record.quantiles or {}
    return {k: q.get(k) for k in ("p10", "p50", "p90")}


def outlook(planner, payload):
    request = decode_request(payload)
    value = loads_strict(request.canonical_json)
    parcel = planner.registry.parcel(value["parcel"]["id"], value["parcel"]["version"])
    scenario = planner.registry.scenario(value["scenario"]["id"], value["scenario"]["version"], parcel)
    if not parcel.geographic_adapter:
        raise PlanningInputError("outlook_unavailable", "parcel", "The weather outlook needs a real geographic parcel.")
    start = resolve_location(parcel, value["origin"], "origin")
    radius = parcel.geographic_adapter["radius_m"]
    lon, lat = (math.degrees(v / radius) for v in start.effective_xy_m)
    location = (lon, lat, f"analytical-origin:{identity(start.effective_xy_m)}")
    cutoff, departure = value["scenario"]["as_of_utc"], value["mission"]["departure_utc"]
    # Forecast target sols use the existing RAD/REMS sol partition (source longitude).
    first_sol, _ = sol_lmst(departure)
    local_sol, local_hours = sol_lmst(departure, lon)
    days, observations = [], {}
    for k in range(MAX_SOLS):
        sol = first_sol + k
        instant = departure if k == 0 else sol_instant(sol, 12.0)
        try:
            selected = select_scenario(scenario, cutoff, instant, evaluation_location=location)
        except PlanningInputError:
            break  # Outside the prepared clock/daylight coverage: stop, never extrapolate.
        forecasts = {}
        for item in selected.decision_records:
            record = item.record
            if record.kind == "forecast" and record.target_sol == sol and record.quantiles:
                forecasts[record.variable] = {"units": record.units, "lead_sols": record.lead_sols, "issued_at_utc": record.issued_at_utc,
                                              "model_id": record.model_id, **_quantiles(record)}
            elif k == 0 and record.kind == "observation" and isinstance(record.value, (int, float)):
                observations[record.variable] = {"value": record.value, "units": record.units,
                                                 "observation_end_utc": record.observation_end_utc, "source_id": record.source_id}
        daylight = selected.daylight
        days.append({"sol": sol, "forecasts": forecasts,
                     "sunrise_utc": iso(daylight.start_s) if daylight else None,
                     "sunset_utc": iso(daylight.end_s) if daylight else None})
    from json import loads
    return loads(canonical({
        "schema_version": OUTLOOK_SCHEMA_VERSION,
        "request_echo": {"request_id": value["request_id"], "revision": value["revision"]},
        "decision_cutoff_utc": cutoff,
        "location": {"lon_east_deg": lon, "lat_deg": lat},
        "clock": {"at_utc": departure, "sol": local_sol, "lmst_hours": local_hours, "sol_s": SOL_S},
        "days": days,
        "observations": observations,
        "scope": ("Decision-safe context at the cutoff: latest eligible forecasts per sol (p10/p50/p90) and geometric daylight. "
                  "Reference-rover conditions, not a cellwise weather field; no cloud data. Hourly curves are a client estimate."),
    }))
