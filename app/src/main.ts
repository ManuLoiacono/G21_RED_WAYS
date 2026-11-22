import * as Cesium from "cesium";
import "cesium/Build/Cesium/Widgets/widgets.css";
import { getLanguage, onLanguageChange, setLanguage, t, translateStaticDom, type Language, type MessageKey } from "./i18n";
import { applyAtmosphere, applyPreset, marsShader, sunDirectionWC } from "./look";
import "./style.css";
import { createMissionPanel, type PlanResponseEvent } from "./mission/panel";
import { createResultsPanel } from "./mission/results";
import { ConfigError, describeStartupError, missingTokenError } from "./ui/errors";
import { hideLoading, showError, showLoading, showToast, updateLoading } from "./ui/status";
import { createSourcesPanel } from "./provenance/panel";
import { installKeyboardMove, installOrbit, installWheelZoom, keepCameraAboveGround } from "./camera";
import { loadHiriseLayer } from "./hirise";
import { createLayersPanel } from "./ui/layers";
import { addPanoramas, PANORAMAS, panoramaForEntity, type PanoramaLayer } from "./panoramas/panoramas";
import { createPanoramaViewer } from "./panoramas/viewer";
import { createCursorReadout } from "./ui/readout";
import { ElevationGrid } from "./terrain/elevationGrid";
import { addParcelOutline } from "./terrain/parcel";
import { addThermalLayer, LEGEND_STYLE } from "./thermal/themis";
import { addTrafficabilityLayer } from "./terrain/trafficability";
import { addLineOfSightLayer } from "./terrain/lineOfSight";
import { addReliefLayers } from "./terrain/reliefLayers";
import { createEnvironmentLayer } from "./environment/layer";
import { esc } from "./ui/format";
import { createMissionContext, setUpInputModeMenu, setUpSettingsMenu } from "./ui/hud";
import type { PlanResponse } from "./mission/draft";
import { createSceneRoutes } from "./mission/sceneRoutes";
import { createRouteProfile } from "./ui/routeProfile";
import { createTracking } from "./mission/tracking";
import { createScenePois } from "./mission/scenePois";
import { requestRecommendations, requestArea, requestOutlook } from "./mission/api";
import { createWeather } from "./weather/weather";
import { createRenderPump } from "./renderPump";
import { benchmark, installMotionQuality, isSlow, savePreset, savedPreset } from "./quality";
import type { Preset } from "./look";
import { calculationKey } from "./mission/request";
import type { PlanRequest, ReachableArea } from "./mission/draft";
import { createSceneArea } from "./mission/sceneArea";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
const CESIUM_MARS_ASSET_ID = 3644333; // Cesium Mars (3D Tiles) on Cesium ion
const GALE = { lon: 137.374, lat: -4.792 }; // near Curiosity's last position (sol 5073)
const SLOW_LOAD_MS = 20_000; // after this, warn that loading is slow

// Mars as the default body: every lat/lon conversion uses the Martian ellipsoid.
Cesium.Ellipsoid.default = Cesium.Ellipsoid.MARS;

// ---------------------------------------------------------------------------
// Viewer
// ---------------------------------------------------------------------------
let viewer!: Cesium.Viewer;
let sceneRoutes: ReturnType<typeof createSceneRoutes> | null = null;
let routeProfile: ReturnType<typeof createRouteProfile> | null = null;
let tracking: ReturnType<typeof createTracking> | null = null;
let pump: ReturnType<typeof createRenderPump> | null = null;
/** Route chevrons animate while a calculated route is on screen (capped at 30 fps). */
function syncRouteAnimation(visible: boolean) {
  if (visible && activeResponse) pump?.hold("route", 30); else pump?.release("route");
}
/** Departure of the current request and, while tracking runs, the simulated clock (UTC ms). */
let departureMs: number | null = null;
let simulatedMs: number | null = null;
let onSimulatedClock: ((ms: number | null) => void) | null = null;
let activeResponse: PlanResponse | null = null;
let activeAlternative: string | null = null;
let recommendationSequence = 0;
let sceneArea: ReturnType<typeof createSceneArea> | null = null;
let activeArea: ReachableArea | null = null;
let areaSequence = 0;
let areaWanted = false;
/** Loading message on screen (re-translated on a language switch); null once loaded. */
let loadingKey: MessageKey | null = null;

function createViewer(): Cesium.Viewer {
  const v = new Cesium.Viewer("cesiumContainer", {
    // Render on demand: an idle scene does not redraw (see renderPump.ts for what keeps animating).
    requestRenderMode: true,
    maximumRenderTimeChange: Infinity,
    baseLayer: false,
    baseLayerPicker: false,
    geocoder: false,
    timeline: false,
    animation: false,
    homeButton: false,
    sceneModePicker: false,
    navigationHelpButton: false,
    fullscreenButton: false,
    infoBox: false,
    selectionIndicator: false,
    globe: new Cesium.Globe(Cesium.Ellipsoid.MARS),
    skyBox: false,
    skyAtmosphere: new Cesium.SkyAtmosphere(Cesium.Ellipsoid.MARS),
  });
  // The terrain comes from the 3D tileset; the empty globe is hidden.
  v.scene.globe.show = false;
  return v;
}

function resetView() {
  viewer.camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(GALE.lon, GALE.lat, -2700, Cesium.Ellipsoid.MARS),
    orientation: { heading: Cesium.Math.toRadians(160), pitch: Cesium.Math.toRadians(-9), roll: 0 },
  });
}

/** Waits for the first tiles to load; warns if it is slow or if tiles fail. */
function waitForInitialTiles(tileset: Cesium.Cesium3DTileset): Promise<void> {
  let failed = 0;
  tileset.tileFailed.addEventListener(() => {
    failed += 1;
    if (failed === 5) showToast(t("load.tilesFailed"));
  });
  return new Promise((resolve) => {
    const slow = window.setTimeout(() => {
      loadingKey = "load.slow";
      updateLoading(t(loadingKey));
    }, SLOW_LOAD_MS);
    const done = () => {
      window.clearTimeout(slow);
      resolve();
    };
    // initialTilesLoaded is the expected event; allTilesLoaded is a fallback in case it does not fire.
    tileset.initialTilesLoaded.addEventListener(done);
    tileset.allTilesLoaded.addEventListener(done);
  });
}

/**
 * Static HUD text and the ES | EN switch, which highlights the language on screen.
 * Switching translates in place (no reload); each panel re-renders its own text.
 * Works even if the scene fails to start.
 */
function setUpLanguage() {
  const buttons = document.querySelectorAll<HTMLButtonElement>("#languageSwitch button[data-lang]");
  const markActive = () =>
    buttons.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lang === getLanguage())));
  buttons.forEach((b) => (b.onclick = () => setLanguage(b.dataset.lang as Language)));
  translateStaticDom();
  markActive();
  onLanguageChange(() => {
    markActive();
    if (loadingKey) updateLoading(t(loadingKey));
  });
}

async function main() {
  loadingKey = "load.terrain";
  showLoading(t(loadingKey));

  const token = import.meta.env.VITE_CESIUM_ION_TOKEN?.trim();
  if (!token) throw new ConfigError(missingTokenError);
  Cesium.Ion.defaultAccessToken = token;

  viewer = createViewer();
  pump = createRenderPump(viewer);
  // Do not use { enableCollision: true }: with this tileset it stalls tile loading (measured).
  // The camera stays above the terrain with installWheelZoom + keepCameraAboveGround.
  const tileset = await Cesium.Cesium3DTileset.fromIonAssetId(CESIUM_MARS_ASSET_ID);
  viewer.scene.primitives.add(tileset);
  const orbit = installOrbit(viewer);
  installWheelZoom(viewer, { orbit, inputMode: setUpInputModeMenu() });
  installKeyboardMove(viewer, orbit);
  keepCameraAboveGround(viewer);
  // For debugging from the browser console (available even if loading never finishes).
  Object.assign(window, { viewer, tileset, Cesium });
  const initialTiles = waitForInitialTiles(tileset);
  // DTM grid for the cursor readout (optional, built with the HiRISE mesh); loads in parallel.
  const elevationGrid = ElevationGrid.load();

  // Look: low sun from the west (azimuth 280°, elevation 8°). It is an aesthetic value,
  // not a computed solar position: the real daylight window comes from REMS/Horizons.
  const sun = sunDirectionWC(GALE.lon, GALE.lat, 280, 8);
  tileset.customShader = marsShader(sun);
  applyAtmosphere(viewer.scene);

  // 1 m HiRISE mesh inside the parcel (if it has been built; see app/src/hirise.ts).
  const hirise = await loadHiriseLayer(viewer, tileset).catch((err) => {
    console.warn("Could not load the HiRISE mesh; continuing with Cesium Mars.", err);
    return undefined;
  });
  if (hirise) hirise.tileset.customShader = marsShader(sun);
  const tilesets = hirise ? [tileset, hirise.tileset] : [tileset];
  Object.assign(window, { hirise });
  // Quality: the saved choice, otherwise "balanced" (a first-visit benchmark may lower it below).
  let preset: Preset = savedPreset() ?? "balanced";
  const markPreset = (p: Preset) => document.querySelectorAll<HTMLButtonElement>("#settingsMenu button[data-preset]")
    .forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.preset === p)));
  applyPreset(viewer, tilesets, preset, sun);
  markPreset(preset);
  installMotionQuality(viewer, () => preset);

  resetView();

  const parcelOutline = addParcelOutline(viewer, panel.getParcel());
  let parcelIdentity = "";
  panel.onChange(() => {
    const p = panel.getParcel();
    const identity = p ? `${p.id}/${p.version}` : "";
    if (identity !== parcelIdentity) { parcelIdentity = identity; parcelOutline.setParcel(p); }
  });

  // Loose-material warning (THEMIS night IR, qualitative), moved by the parcel's display shift
  // once the service reports it. Off by default.
  const thermal = addThermalLayer(viewer, panel.getParcel()?.geographic_adapter?.horizontal_shift_m);
  panel.onChange(() => thermal.setShift(panel.getParcel()?.geographic_adapter?.horizontal_shift_m));
  // Trafficability (GO / SLOW-GO / NO-GO) from the engine's slope gate, coloured by the team's limit.
  const traffic = addTrafficabilityLayer(viewer);
  panel.onChange(() => {
    traffic.setShift(panel.getParcel()?.geographic_adapter?.horizontal_shift_m);
    traffic.setLimit(panel.getSlopeLimit());
  });
  // Line of sight from the departure point, and relief (sun shading at the mission hour, contours).
  const lineOfSight = addLineOfSightLayer(viewer);
  const relief = addReliefLayers(viewer, elevationGrid);
  void relief.ready.then(() => layers.refresh());
  // The simulated clock ticks every frame: only refresh the layers list when the sun text changes.
  let sunKey = "";
  onSimulatedClock = (ms) => {
    relief.sun.setInstant(ms ?? departureMs);
    const sun = relief.sun.isVisible() ? relief.sun.position() : null;
    const key = sun ? `${Math.round(sun.elevationDeg)}:${Math.round(sun.azimuthDeg / 45) % 8}:${sun.elevationDeg > 0}` : "";
    if (key !== sunKey) { sunKey = key; layers.refresh(); }
  };
  panel.onChange((request) => {
    const shift = panel.getParcel()?.geographic_adapter?.horizontal_shift_m;
    lineOfSight.setShift(shift);
    void lineOfSight.setOrigin(request.origin.type === "poi" ? request.origin.poi_id : null).then(() => layers.refresh());
    relief.setShift(shift);
    departureMs = Date.parse(request.mission.departure_utc);
    if (simulatedMs === null) relief.sun.setInstant(departureMs);
  });
  // Environment of the chosen sol: REMS report for the departure date (historical, observed).
  const environment = createEnvironmentLayer(viewer);
  panel.onChange((request) => environment.setDeparture(request.mission.departure_utc));

  // Top bar: mission context (center) and the "Layers" panel (left).
  let missionVisible = true;
  const panoViewer = createPanoramaViewer(document.getElementById("panoDialog") as HTMLDialogElement);
  let panoLayer: PanoramaLayer | null = null;
  const layers = createLayersPanel(document.getElementById("layersPanel")!, [
    {
      id: "visual_terrain",
      section: "terrain",
      dataClass: "optica",
      name: "layers.visualTerrain",
      origin: "Cesium Mars · ion",
      sourceId: "visual_terrain",
      status: () => "streaming",
      lockedKey: "layers.locked",
    },
    {
      id: "hirise",
      section: "terrain",
      dataClass: "topografica",
      name: "layers.hirise",
      origin: "MRO · HiRISE",
      sourceId: "hirise_mesh",
      status: () => (hirise ? "loaded" : "missing"),
      visibility: hirise && {
        get: () => hirise.tileset.show,
        set: (on) => hirise.setVisible(on),
      },
    },
    {
      id: "rems",
      section: "observations",
      summary: () => environment.summary(),
      dataClass: "atmosferica",
      name: "layers.rems",
      origin: "MSL · REMS",
      sourceId: "rems",
      status: () => environment.status(),
      visibility: { get: () => environment.isVisible(), set: (on) => environment.setVisible(on) },
      legend: () => environment.legend(),
    },
    {
      id: "trafficability",
      section: "analysis",
      dataClass: "topografica",
      name: "layers.traffic",
      origin: "MRO · HiRISE DTM",
      sourceId: "hirise_dtm",
      pendingKey: "layers.traffic.missing",
      status: () => traffic.status() === "missing" ? "pending" : "loaded",
      visibility: { get: () => traffic.isVisible(), set: (on) => { void traffic.setVisible(on).then(() => layers.refresh()); } },
      summary: () => {
        const s = traffic.summary();
        return s && traffic.isVisible() ? t("layers.traffic.summary", { limit: s.limit, go: Math.round(s.go * 100), slow: Math.round(s.slow * 100), nogo: Math.round(s.nogo * 100) }) : "";
      },
      legend: () => {
        const grid = traffic.parcel(), current = panel.getParcel();
        const stale = grid && current && (grid.id !== current.id || grid.version !== current.version);
        return `<ul class="ly-traffic">
            <li><span class="ly-sw" style="background:rgba(86,214,120,.75)"></span>${esc(t("layers.traffic.go"))}</li>
            <li><span class="ly-sw" style="background:rgba(255,196,64,.85)"></span>${esc(t("layers.traffic.slow"))}</li>
            <li><span class="ly-sw" style="background:rgba(240,70,60,.9)"></span>${esc(t("layers.traffic.nogo"))}</li></ul>
          <p class="ly-note">${esc(t("layers.traffic.note"))}</p>
          ${stale ? `<p class="ly-note ly-warn">${esc(t("layers.traffic.stale"))}</p>` : ""}`;
      },
    },
    {
      id: "line-of-sight",
      section: "analysis",
      dataClass: "topografica",
      name: "layers.los",
      origin: "MRO · HiRISE DTM",
      sourceId: "hirise_dtm",
      pendingKey: "layers.los.missing",
      status: () => lineOfSight.status() === "missing" ? "pending" : "loaded",
      visibility: { get: () => lineOfSight.isVisible(), set: (on) => { void lineOfSight.setVisible(on).then(() => layers.refresh()); } },
      summary: () => {
        if (!lineOfSight.isVisible()) return "";
        if (!lineOfSight.hasOrigin()) return t("layers.los.noOrigin");
        const share = lineOfSight.visibleShare();
        return share === null ? "" : t("layers.los.summary", { pct: Math.round(share * 100) });
      },
      legend: () => {
        const h = lineOfSight.heights();
        return `<ul class="ly-traffic">
            <li><span class="ly-sw" style="background:rgba(63,240,255,.6)"></span>${esc(t("layers.los.visible"))}</li>
            <li><span class="ly-sw" style="background:rgba(40,30,90,.7)"></span>${esc(t("layers.los.hidden"))}</li></ul>
          <p class="ly-note">${esc(t("layers.los.note", { base: h?.base_height_m ?? 5, receiver: h?.receiver_height_m ?? 2 }))}</p>`;
      },
    },
    {
      id: "sun-shading",
      section: "terrain",
      dataClass: "topografica",
      name: "layers.sun",
      origin: "MRO · HiRISE DTM",
      sourceId: "hirise_dtm",
      pendingKey: "layers.relief.missing",
      status: () => relief.available() ? "loaded" : "pending",
      visibility: { get: () => relief.sun.isVisible(), set: (on) => { relief.sun.setVisible(on); layers.refresh(); } },
      summary: () => {
        const sun = relief.sun.position();
        if (!sun || !relief.sun.isVisible()) return "";
        if (sun.elevationDeg <= 0) return t("layers.sun.night");
        const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
        return t("layers.sun.summary", { el: Math.round(sun.elevationDeg), dir: dirs[Math.round(sun.azimuthDeg / 45) % 8] });
      },
      legend: () => `<p class="ly-note">${esc(t("layers.sun.note"))}</p>`,
    },
    {
      id: "contours",
      section: "terrain",
      dataClass: "topografica",
      name: "layers.contours",
      origin: "MRO · HiRISE DTM",
      sourceId: "hirise_dtm",
      pendingKey: "layers.relief.missing",
      status: () => relief.available() ? "loaded" : "pending",
      visibility: { get: () => relief.contours.isVisible(), set: (on) => { relief.contours.setVisible(on); layers.refresh(); } },
      legend: () => `<p class="ly-note">${esc(t("layers.contours.note", { every: relief.contours.intervalM, index: relief.contours.indexM }))}</p>`,
    },
    {
      id: "themis",
      section: "analysis",
      dataClass: "termica",
      name: "layers.themis",
      origin: "Mars Odyssey · THEMIS",
      sourceId: "themis_nir",
      status: () => "loaded",
      visibility: { get: () => thermal.isVisible(), set: (on) => thermal.setVisible(on) },
      legend: () =>
        `<div class="ly-ramp"><span style="${LEGEND_STYLE}"></span></div>
         <div class="ly-ramp-labels"><span>${esc(t("layers.themis.looser"))}</span><span>${esc(t("layers.themis.firmer"))}</span></div>
         <p class="ly-note">${esc(t("layers.themis.note"))}</p>`,
    },
    {
      id: "parcel",
      section: "terrain",
      pendingKey: "layers.parcel.pending",
      dataClass: "mission",
      name: "layers.parcel",
      origin: "HiRISE · analytical bounds",
      status: () => panel.getParcel()?.geographic_adapter ? "loaded" : "pending",
      visibility: {
        get: () => parcelOutline.isVisible(),
        set: (on) => parcelOutline.setVisible(on),
      },
    },
    {
      id: "panoramas",
      section: "observations",
      pendingKey: "layers.panoramas.pending",
      dataClass: "optica",
      name: "layers.panoramas",
      origin: "MSL · Mastcam · Navcam",
      sourceId: "rover_panoramas",
      action: { label: "layers.panoramas.view", run: () => panoViewer.open(PANORAMAS[0]) },
      status: () => (panoLayer ? "streaming" : "pending"),
      visibility: { get: () => panoLayer?.isVisible() ?? true, set: (on) => panoLayer?.setVisible(on) },
    },
    {
      id: "mission",
      section: "analysis",
      pendingKey: "layers.mission.pending",
      dataClass: "mission",
      name: "layers.mission",
      origin: "RedWays",
      sourceId: "navigation_draft",
      status: () => activeResponse?.geographic_adapter ? "loaded" : "pending",
      visibility: {
        get: () => missionVisible,
        set: (on) => {
          missionVisible = on;
          syncRouteAnimation(on);
          sceneRoutes?.setVisible(on);
        },
      },
    },
    {
      id: "reachable-area", section: "analysis", dataClass: "mission", name: "nx.area", origin: "RedWays",
      status: () => activeArea?.geographic_adapter ? "loaded" : "pending",
      visibility: { get: () => sceneArea?.isVisible() ?? false, set: (on) => {
        areaWanted = on; areaSequence += 1; sceneArea?.setVisible(on);
        if (activeArea) updateAreaState(activeArea, on);
      } },
      legend: () => `<p class="ly-note">${esc(t("nx.areaLayerLegend"))}</p>`,
    },
  ]);
  environment.onUpdate(() => { layers.refresh(); pump?.kick(); });
  // The Layers panel opens and closes from its own header / collapsed pill (no HUD button).
  document.addEventListener("reachable-area-change", () => layers.refresh());
  document.addEventListener("plan-response", () => {
    layers.refresh();
    layers.setOpen(false);
    if (window.matchMedia("(max-width: 900px)").matches) panel.setCollapsed(true);
  });

  await initialTiles;
  loadingKey = null;
  hideLoading();
  // First visit only: once the terrain has settled, measure a few frames and fall back to "light"
  // on slow machines. Skipped in hidden tabs (timings there are meaningless).
  if (!savedPreset() && preset !== "light") {
    const measure = () => {
      if (document.hidden || savedPreset() || preset === "light") return;
      if (isSlow(benchmark(viewer))) { preset = "light"; applyPreset(viewer, tilesets, preset, sun); markPreset(preset); pump?.kick(); }
    };
    const once = tileset.allTilesLoaded.addEventListener(() => { once(); window.setTimeout(measure, 2000); });
  }
  sceneRoutes = createSceneRoutes(viewer);
  sceneArea = createSceneArea(viewer);
  if (activeArea && areaWanted) sceneArea.show(activeArea, panel.getParcel());
  sceneRoutes.setVisible(missionVisible);
  // Elevation profile of the calculated route (bottom dock), sampled from the local HiRISE grid.
  routeProfile = createRouteProfile(viewer, await elevationGrid);
  // Simulated tracking (marker on the route + delay event reevaluated by the engine) lives in the profile dock.
  tracking = createTracking(viewer, routeProfile.slot, await elevationGrid,
    { getParcel: () => panel.getParcel(), setProfileProgress: (d) => routeProfile?.setProgress(d),
      onLegs: (outboundId, returnId) => routeProfile?.setLegs(outboundId, returnId),
      onClock: (ms) => { weather.setNow(ms); simulatedMs = ms; onSimulatedClock?.(ms); } });
  if (activeResponse) void showSceneResponse(activeResponse);
  Object.assign(window, { missionRoutes: sceneRoutes });
  // Mission edits move markers and points on the scene: draw them.
  panel.onChange(() => { layers.refresh(); pump?.kick(); });

  // Registered points are shown while the mission wizard is on its Mission step.
  const scenePois = createScenePois(viewer);
  let pointsVisible = false;
  const refreshPoints = () => void scenePois.update(pointsVisible, panel.getParcel(), panel.getRequest());
  panel.onPointsPreview((visible) => { pointsVisible = visible; refreshPoints(); });
  // While the full-screen wizard covers the scene, stop redrawing it: keeps wizard scrolling smooth.
  panel.onCoverScene((covered) => { viewer.useDefaultRenderLoop = !covered; });
  panel.onChange(() => { if (pointsVisible) refreshPoints(); });

  // Cursor readout: position, DTM elevation and slope (highlighted above the profile's maximum).
  const readout = createCursorReadout(viewer, await elevationGrid, (lon, lat) =>
    thermal.isVisible() ? thermal.sample(lon, lat) : null,
  );
  panel.onChange(() => readout.setSlopeLimit(panel.getSlopeLimit()));

  panoLayer = addPanoramas(viewer); // points appear on their own; does not delay the mission points
  // Panorama markers and mission points arrive asynchronously: keep drawing while they load.
  pump?.kick(6000);
  layers.refresh();

  viewer.screenSpaceEventHandler.setInputAction((click: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
    const entity = pickEntity(click.position);
    if (!entity) return;
    const pano = panoramaForEntity(entity.id);
    if (pano) panoViewer.open(pano);
    else if (entity.id.startsWith("route:")) sources.open("navigation_draft");
    else if (entity.id.startsWith("rems:")) sources.open("rems");
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
  showPointerOverClickables((id) => panoLayer?.setHover(id.startsWith("pano:") ? id : null));

  setUpSettingsMenu((chosen) => { preset = chosen; savePreset(chosen); applyPreset(viewer, tilesets, chosen, sun); pump?.kick(); });
  document.getElementById("resetView")!.onclick = resetView;
  (document.getElementById("resetView") as HTMLButtonElement).disabled = false;
  (document.getElementById("settingsBtn") as HTMLButtonElement).disabled = false;
}

/** Entity under a screen position, with a few pixels of tolerance so small points are easy to hit. */
function pickEntity(position: Cesium.Cartesian2): Cesium.Entity | undefined {
  const picked = viewer.scene.pick(position, 9, 9);
  const entity = Cesium.defined(picked) ? picked.id : undefined;
  return entity instanceof Cesium.Entity ? entity : undefined;
}

/**
 * Hand cursor over what a click acts on (panoramas, routes, REMS marker), and `onHover` with the
 * entity id under the pointer ("" for none). Picks once per frame at most.
 */
function showPointerOverClickables(onHover: (entityId: string) => void) {
  const canvas = viewer.scene.canvas;
  const handler = new Cesium.ScreenSpaceEventHandler(canvas);
  let pending: Cesium.Cartesian2 | null = null;
  handler.setInputAction((move: Cesium.ScreenSpaceEventHandler.MotionEvent) => {
    if (!pending) {
      requestAnimationFrame(() => {
        const id = pending ? pickEntity(pending)?.id ?? "" : "";
        canvas.style.cursor = /^(pano:|route:|rems:)/.test(id) ? "pointer" : "";
        onHover(id);
        pending = null;
      });
    }
    pending = Cesium.Cartesian2.clone(move.endPosition);
  }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
}

/**
 * Keeps --hud-bottom (bottom edge of the top bar) and --layers-bottom (bottom edge of the left
 * column's "Layers" panel, or the bar if it is closed) in sync, so panels stack at any width.
 */
function trackHudHeight() {
  const hud = document.getElementById("hud")!;
  const layers = document.getElementById("layersPanel")!;
  const root = document.documentElement.style;
  const update = () => {
    const hudBottom = Math.ceil(hud.getBoundingClientRect().bottom) + 8;
    const layersBottom = layers.hidden ? hudBottom : Math.ceil(layers.getBoundingClientRect().bottom) + 8;
    root.setProperty("--hud-bottom", `${hudBottom}px`);
    root.setProperty("--layers-bottom", `${Math.max(hudBottom, layersBottom)}px`);
  };
  const observer = new ResizeObserver(update);
  observer.observe(hud);
  observer.observe(layers);
  update();
}

setUpLanguage();
trackHudHeight();
for (const id of ["resetView", "settingsBtn"]) {
  (document.getElementById(id) as HTMLButtonElement).disabled = true;
}
// Planning works independently of ion/terrain availability.
const sources = createSourcesPanel(document.getElementById("sourcesDialog") as HTMLDialogElement);
document.getElementById("openSources")!.onclick = () => sources.open();
const panel = createMissionPanel(document.getElementById("missionPanel")!);
const results = createResultsPanel(document.getElementById("resultsPanel")!);
function updateAreaState(value: ReachableArea | string, visible: boolean) {
  results.areaState(value, visible);
  document.dispatchEvent(new CustomEvent("reachable-area-change"));
}
const context = createMissionContext(document.getElementById("hudContext")!);
panel.onChange((request) => context.update(request));
// Mars weather pill (top bar): refreshed when what it depends on changes, even before calculating.
const weather = createWeather(document.querySelector(".hud-actions")!, document.getElementById("openSources"));
let outlookKey = "";
let outlookTimer = 0;
let outlookSequence = 0;
panel.onChange((request) => {
  const key = JSON.stringify([request.parcel, request.scenario, request.origin, request.mission.departure_utc]);
  if (key === outlookKey) return;
  outlookKey = key;
  window.clearTimeout(outlookTimer);
  outlookTimer = window.setTimeout(async () => {
    const mine = ++outlookSequence;
    if (!panel.getParcel()?.geographic_adapter) { weather.setOutlook(null); return; }
    const result = await requestOutlook(request);
    if (mine === outlookSequence) weather.setOutlook(result.ok ? result.data : null);
  }, 400);
});
panel.onError((message) => results.failed(message));
panel.onStale(() => { recommendationSequence += 1; areaSequence += 1; areaWanted = false; activeArea = null; sceneArea?.clear(); activeResponse = null; activeAlternative = null; results.clear(); sceneRoutes?.clear(); routeProfile?.clear(); tracking?.clear(); syncRouteAnimation(false); });
async function showSceneResponse(response: PlanResponse) {
  const alternative = activeAlternative;
  try {
    await sceneRoutes?.show(response, panel.getParcel(), alternative);
    // The scene may wait for terrain heights; skip if the result went stale or another card was picked meanwhile.
    if (activeResponse !== response || activeAlternative !== alternative) return;
    routeProfile?.show(response, panel.getParcel(), alternative); tracking?.load(response, alternative);
    syncRouteAnimation(sceneRoutes?.isVisible() ?? false);
  }
  catch (error) { console.error(error); showToast(t("nav.sceneMismatch")); }
}
document.addEventListener("plan-response", (event) => {
  activeResponse = (event as CustomEvent<PlanResponseEvent>).detail.response;
  results.show(activeResponse);
  const start = Date.parse(activeResponse.request_echo.mission.departure_utc);
  const reserved = activeResponse.alternatives[0]?.metrics.reserved_total_s;
  weather.setMission(start, reserved === null || reserved === undefined ? null : start + reserved * 1000);
});
results.onSelect((id) => { activeAlternative = id; if (activeResponse) void showSceneResponse(activeResponse); });
document.addEventListener("compare-calculated-routes", () => panel.compare());
document.addEventListener("toggle-reachable-area", async () => {
  areaWanted = !areaWanted;
  const sequence = ++areaSequence;
  if (!areaWanted) { sceneArea?.setVisible(false); updateAreaState("", false); return; }
  if (activeArea) { sceneArea?.show(activeArea, panel.getParcel()); updateAreaState(activeArea, true); return; }
  const original = activeResponse;
  if (!original) { areaWanted = false; return; }
  updateAreaState("busy", true);
  const result = await requestArea(original.request_echo);
  const current = panel.getRequest();
  if (!areaWanted || sequence !== areaSequence || activeResponse !== original || !current || calculationKey(current) !== calculationKey(original.request_echo)) return;
  if (!result.ok) { areaWanted = false; updateAreaState(result.error, false); return; }
  if (calculationKey(result.data.request_echo) !== calculationKey(original.request_echo) || result.data.request_echo.request_id !== original.request_echo.request_id || result.data.request_echo.revision !== original.request_echo.revision) { areaWanted = false; updateAreaState(t("mp.status.discarded"), false); return; }
  activeArea = result.data;
  try { sceneArea?.show(activeArea, panel.getParcel()); updateAreaState(activeArea, true); }
  catch (error) { console.error(error); activeArea = null; areaWanted = false; sceneArea?.clear(); updateAreaState(t("nav.sceneMismatch"), false); }
});
document.addEventListener("request-calculated-recommendations", async () => {
  const original = activeResponse;
  if (!original) return;
  const sequence = ++recommendationSequence;
  results.recommendationState("busy");
  const result = await requestRecommendations(original.request_echo);
  const current = panel.getRequest();
  if (sequence !== recommendationSequence || activeResponse !== original || !current || calculationKey(current) !== calculationKey(original.request_echo)) return;
  if (!result.ok) { results.recommendationState(result.error); return; }
  if (calculationKey(result.data.request_echo) !== calculationKey(original.request_echo) || result.data.request_echo.request_id !== original.request_echo.request_id || result.data.request_echo.revision !== original.request_echo.revision) return;
  results.recommendationState(result.data);
});
document.addEventListener("apply-calculated-proposal", (event) => {
  if (activeResponse) panel.applyRecommendation((event as CustomEvent<PlanRequest>).detail);
});
document.addEventListener("focus-calculated-route", () => { void sceneRoutes?.focus(); });
main().catch((err) => {
  console.error(err);
  loadingKey = null;
  showError(describeStartupError(err, CESIUM_MARS_ASSET_ID));
  // The error screen is re-written in the new language too.
  onLanguageChange(() => showError(describeStartupError(err, CESIUM_MARS_ASSET_ID)));
});
