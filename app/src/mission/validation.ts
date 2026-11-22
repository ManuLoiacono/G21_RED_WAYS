import { DRAFT_SCHEMA, type Catalogs, type Health, type Parcel, type PlanResponse, type Outlook, type ProgressResponse, type Recommendations, type ReachableArea } from "./draft";
import { decodeArea } from "./area";

type Obj = Record<string, unknown>;
export const object = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const str = (x: unknown): x is string => typeof x === "string";
const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const nullableNum = (x: unknown) => x === null || num(x);
const strings = (x: unknown) => Array.isArray(x) && x.every(str);
const pair = (x: unknown) => Array.isArray(x) && x.length === 2 && x.every(num);
const list = (x: unknown, check: (item: Obj) => boolean) => Array.isArray(x) && x.every((v) => object(v) && check(v));
const reason = (x: unknown) => object(x) && str(x.code) && str(x.path) && str(x.message);
const assessment = (x: unknown) => x === null || ["viable_model", "conditional", "incompatible", "insufficient_evidence"].includes(x as string);
const parameters = (x: unknown) => object(x) && ["flat_speed_m_s", "max_ascent_deg", "max_descent_deg", "carrying_limit_kg", "max_sortie_s"].every((key) => num(x[key]));
const identity = (x: unknown) => object(x) && str(x.profile_id) && str(x.name);
const finiteJson = (x: unknown): boolean => typeof x === "number" ? Number.isFinite(x) :
  Array.isArray(x) ? x.every(finiteJson) : object(x) ? Object.values(x).every(finiteJson) : true;
const geographicState = (x: unknown) => x === "unavailable" || x === "available";
export const isGeographicAdapter = (a: unknown) => object(a) && finiteJson(a) && a.id === "gale-eqc-scene-v1" &&
  a.projection === "spherical_equirectangular" && num(a.radius_m) && a.radius_m === 3396190 &&
  a.central_meridian_deg === 0 && a.standard_parallel_deg === 0 &&
  a.latitude_convention === "source_latitude_direct_to_cesium_mars" && object(a.horizontal_shift_m) &&
  num(a.horizontal_shift_m.east) && num(a.horizontal_shift_m.north) && num(a.vertical_offset_m) && str(a.registration_status) && str(a.evidence);

export function isHealth(x: unknown): x is Health {
  return object(x) && x.schema_version === DRAFT_SCHEMA && str(x.contract_status) && str(x.scope) && geographicState(x.geographic_conversion) &&
    object(x.default_parcel) && str(x.default_parcel.id) && str(x.default_parcel.version) &&
    list(x.registered_parcels, (p) => str(p.id) && str(p.version) && typeof p.fixture === "boolean");
}
export function isParcel(x: unknown): x is Parcel {
  return object(x) && x.schema_version === DRAFT_SCHEMA && str(x.id) && str(x.version) && str(x.content_id) && typeof x.fixture === "boolean" &&
    x.coordinate_frame === "parcel_metric" && geographicState(x.geographic_conversion) && str(x.reference_description) &&
    (x.geographic_conversion === "available" ? isGeographicAdapter(x.geographic_adapter) && object(x.bounds_lonlat) && ["west", "south", "east", "north"].every((k) => object(x.bounds_lonlat) && num(x.bounds_lonlat[k])) : x.geographic_adapter === null) &&
    list(x.scenarios, (s) => str(s.id) && str(s.version) && typeof s.fixture === "boolean") &&
    object(x.planning_defaults) && str(x.planning_defaults.origin_poi_id) && str(x.planning_defaults.destination_poi_id) && str(x.planning_defaults.departure_utc) &&
    object(x.planning_defaults.scenario) && str(x.planning_defaults.scenario.id) && str(x.planning_defaults.scenario.version) && str(x.planning_defaults.scenario.as_of_utc) &&
    object(x.grid) && pair(x.grid.shape) && pair(x.grid.spacing_m) && pair(x.grid.origin_center_xy_m) && str(x.grid.row_direction) &&
    list(x.pois, (p) => str(p.id) && pair(p.xy_m) && str(p.classification));
}
export function isCatalogs(x: unknown): x is Catalogs {
  if (!object(x) || !object(x.catalog) || !object(x.mission_templates)) return false;
  const { catalog: c, mission_templates: m } = x;
  return str(c.version) && typeof c.fixture === "boolean" && str(c.evidence_kind) &&
    list(c.entries, (e) => ["human", "robot"].includes(e.kind as string) && identity(e.identity) && parameters(e.defaults) && object(e.defaults) && str(e.defaults.model_id)) &&
    str(m.version) && typeof m.fixture === "boolean" && str(m.evidence_kind) && str(m.assumption) && strings(m.editable_fields) &&
    list(m.templates, (t) => str(t.id) && str(t.name) && num(t.time_budget_s) && num(t.reserve_s) && list(t.tasks, (v) => str(v.id) && num(v.duration_s)));
}
const leg = (x: unknown) => object(x) && str(x.status) && (x.reason === null || str(x.reason)) &&
  Array.isArray(x.xy_m) && x.xy_m.every(pair) && Array.isArray(x.cells) && x.cells.every(pair) && x.cells.length === x.xy_m.length &&
  ["duration_s", "search_cost_s", "horizontal_distance_m", "ascent_m", "descent_m"].every((k) => nullableNum(x[k])) &&
  (x.status === "found" ? x.xy_m.length >= 1 && num(x.duration_s) : x.xy_m.length === 0 && x.duration_s === null);
const metricKeys = ["outbound_s", "tasks_s", "return_s", "elapsed_s", "reserve_s", "reserved_total_s", "time_budget_s", "mission_margin_s", "temporal_budget_limiting_margin_s", "daylight_departure_margin_s", "daylight_reserved_return_margin_s", "estimated_return_offset_s", "reserved_deadline_offset_s"];
const metrics = (x: unknown) => object(x) && metricKeys.every((k) => nullableNum(x[k])) &&
  ["tasks_s", "reserve_s", "time_budget_s"].every((k) => num(x[k])) &&
  (x.unavailable_totals_reason === null || str(x.unavailable_totals_reason)) &&
  list(x.participant_margins, (p) => str(p.participant_id) && str(p.kind) && num(p.max_sortie_s) && nullableNum(p.margin_s) && str(p.model_id));
const check = (c: Obj) => str(c.rule_id) && ["passed", "failed", "missing_evidence", "not_evaluated"].includes(c.status as string) && reason(c.reason) &&
  (c.participant_id === null || str(c.participant_id)) && ["actual_s", "limit_s", "margin_s"].every((k) => nullableNum(c[k])) && strings(c.evidence_ids);
const communication = (x: unknown) => object(x) && (x.status === "unevaluated" ||
  x.status === "evaluated" && ["visible_s", "occluded_s", "unknown_s", "max_without_confirmed_s"].every((k) => num(x[k]) && (x[k] as number) >= 0));
const environment = (e: unknown) => object(e) && strings(e.missing_required) && strings(e.missing_optional_variables) &&
  Array.isArray(e.decision_records) && e.decision_records.every(object) && object(e.clock_mapping) && object(e.snapshot);
const terrain = (v: unknown) => object(v) && typeof v.warning === "boolean" && (v.status === "unevaluated" ? str(v.reason) :
  ["evaluated", "partial"].includes(v.status as string) && num(v.pixel_m) && (v.pixel_m as number) > 0 && object(v.categories) &&
  ["looser", "intermediate", "firmer", "unknown"].every((band) => object(v.categories) && object(v.categories[band]) &&
    ["distance_m", "travel_s"].every((unit) => object(v.categories) && object(v.categories[band]) && num(v.categories[band][unit]) && (v.categories[band][unit] as number) >= 0)));

/** Validate all nested values read by the UI; null metrics stay unavailable. */
export function isDraftResponse(x: unknown): x is PlanResponse {
  if (!object(x) || !finiteJson(x)) return false;
  const e = x.environment;
  const locations = x.locations;
  return x.schema_version === DRAFT_SCHEMA && str(x.contract_status) && x.calculation_origin === "engine" &&
    object(x.request_echo) && str(x.request_echo.request_id) && Number.isInteger(x.request_echo.revision) && (x.request_echo.revision as number) >= 0 &&
    assessment(x.assessment) && str(x.search_status) && x.status === (x.assessment ?? x.search_status) &&
    object(x.input_provenance) && typeof x.input_provenance.fixture === "boolean" && str(x.input_provenance.movement_parameters_evidence) && str(x.input_provenance.geographic_conversion) &&
    (x.input_provenance.geographic_conversion === "available" ? isGeographicAdapter(x.geographic_adapter) : x.input_provenance.geographic_conversion === "unavailable" && x.geographic_adapter === null) &&
    list(x.alternatives, (a) => str(a.id) && str(a.criterion) && assessment(a.assessment) && str(a.search_status) && a.coordinate_frame === "parcel_metric" &&
      leg(a.outbound) && leg(a.return) && metrics(a.metrics) && list(a.checks, check) && (a.communication === undefined || communication(a.communication)) &&
      (a.terrain_context === undefined || terrain(a.terrain_context)) && (a.environment === undefined || environment(a.environment)) && (a.criteria === undefined || strings(a.criteria)) && (a.optimization === undefined || object(a.optimization) && ["total_positive_ascent_m", "without_confirmed_s", "physical_travel_s"].every((k) => object(a.optimization) && nullableNum(a.optimization[k])))) &&
    list(x.resolved_team, (p) => str(p.kind) && identity(p.identity) && parameters(p.parameters) && num(p.payload_kg)) &&
    environment(e) &&
    object(locations) && ["origin", "destination"].every((k) => object(locations[k]) && pair(locations[k].effective_xy_m) &&
      pair(locations[k].requested_xy_m) && pair(locations[k].cell) && (locations[k].cell as number[]).every((n) => Number.isInteger(n) && n >= 0) &&
      num(locations[k].effective_elevation_m) && str(locations[k].adapter_id) && geographicState(locations[k].geographic_conversion) && object(locations[k].requested)) &&
    strings(x.not_evaluated) && strings(x.assumptions) && object(x.versions) && Object.values(x.versions).every(str);
}

export function isRecommendations(x: unknown): x is Recommendations {
  return object(x) && finiteJson(x) && x.schema_version === "p2-recommendations-1" && object(x.request_echo) &&
    str(x.request_echo.request_id) && num(x.request_echo.revision) && num(x.attempted) && x.attempted <= 3 && x.cap === 3 &&
    list(x.proposals, (p) => str(p.id) && ["viable_model", "insufficient_evidence"].includes(p.assessment as string) && str(p.evidence_status) && num(p.total_payload_kg) &&
      object(p.delta) && Object.values(p.delta).every(nullableNum) &&
      list(p.team_summary, (m) => str(m.id) && str(m.name) && num(m.payload_kg)) && object(p.proposed_request) &&
      object(p.proposed_request.mission) && str(p.proposed_request.mission.departure_utc) && object(p.proposed_request.team) &&
      str(p.proposed_request.team.catalog_version) && ["humans", "robots"].every((g) => object(p.proposed_request) && object(p.proposed_request.team) &&
        list(p.proposed_request.team[g], (m) => str(m.profile_id) && num(m.payload_kg) && (m.mission_overrides === undefined || object(m.mission_overrides) && Object.values(m.mission_overrides).every(num))))) &&
    Array.isArray(x.proposals) && x.proposals.length <= 3;
}

export function isReachableArea(x: unknown): x is ReachableArea {
  if (!object(x) || !finiteJson(x) || x.schema_version !== "p2-reachable-area-1" || x.encoding !== "base64-u4-low-nibble-first-row-major" ||
      !str(x.id) || !str(x.parcel_content_id) || !object(x.request_echo) || !str(x.request_echo.request_id) || !num(x.request_echo.revision) ||
      !object(x.grid) || !pair(x.grid.shape) || !pair(x.grid.spacing_m) || !(x.grid.spacing_m as number[]).every((v) => v > 0) || !pair(x.grid.origin_center_xy_m) ||
      !["increasing_y", "decreasing_y"].includes(x.grid.row_direction as string) || !str(x.data) || !object(x.counts) || !str(x.search_status) || !num(x.evaluated_cells) ||
      !(x.geographic_adapter === null || isGeographicAdapter(x.geographic_adapter))) return false;
  try {
    const states = decodeArea(x as unknown as ReachableArea);
    const counts = new Array<number>(7).fill(0);
    for (const state of states) counts[state] += 1;
    return states.length === x.evaluated_cells && Object.keys(x.counts).length === 7 && counts.every((n, code) => object(x.counts) && x.counts[String(code)] === n);
  } catch { return false; }
}

export function isProgressResponse(x: unknown): x is ProgressResponse {
  const metricKeys = ["outbound_s", "return_s", "elapsed_s", "reserved_total_s", "mission_margin_s", "daylight_reserved_return_margin_s"];
  return object(x) && finiteJson(x) && x.schema_version === "p2-progress-1" && object(x.request_echo) && str(x.alternative_id) &&
    object(x.position) && pair(x.position.cell) && pair(x.position.xy_m) && num(x.elapsed_at_event_s) && object(x.planned) &&
    object(x.recommendation) && ["continue", "return_now"].includes(x.recommendation.option_id as string) && str(x.recommendation.reason) &&
    strings(x.not_evaluated) && str(x.scope) &&
    list(x.options, (o) => ["continue", "return_now"].includes(o.id as string) && assessment(o.assessment) && typeof o.completes_tasks === "boolean" &&
      object(o.metrics) && metricKeys.every((k) => object(o.metrics) && nullableNum(o.metrics[k])) && Array.isArray(o.checks) &&
      object(o.return) && Array.isArray(o.return.xy_m) && o.return.xy_m.every(pair)) &&
    Array.isArray(x.options) && x.options.length >= 1 && (x.options[0] as Obj).id === "continue";
}

export function isOutlook(x: unknown): x is Outlook {
  const q = (f: unknown) => object(f) && str(f.units) && ["p10", "p50", "p90"].every((k) => nullableNum(f[k]));
  return object(x) && finiteJson(x) && x.schema_version === "p1-outlook-1" && object(x.request_echo) && str(x.request_echo.request_id) &&
    object(x.clock) && str(x.clock.at_utc) && num(x.clock.sol) && num(x.clock.lmst_hours) && num(x.clock.sol_s) &&
    list(x.days, (d) => num(d.sol) && object(d.forecasts) && Object.values(d.forecasts).every(q) &&
      (d.sunrise_utc === null || str(d.sunrise_utc)) && (d.sunset_utc === null || str(d.sunset_utc))) &&
    object(x.observations) && Object.values(x.observations).every((o) => object(o) && num(o.value) && str(o.units)) && str(x.scope);
}
