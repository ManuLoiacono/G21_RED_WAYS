# scripts/ — Preparación de datos (persona 3)

Scripts reproducibles (rasterio/numpy) que generan el paquete de la parcela desde la URL del COG:
ventana del DTM, máscara, pendiente a 1 m y resumen por bloque, manifiesto, puntos de interés,
REMS + posición de Curiosity por sol, capa THEMIS (P1), visibilidad geométrica (P1).
Ver tareas P3-01 a P3-11 en `docs/TAREAS.md`.

## `build_hirise_tiles.py` — malla 3D de la parcela (visual)

Convierte la ventana de la parcela del DTM HiRISE (1 m) y la ortoimagen RED (0,25 m) en 3D Tiles 1.1
(glb con textura) para la app. Salida: `data/processed/gale/tiles_hirise/` + `metadata.json` con la procedencia, y la grilla de elevación del DTM (`elevation.bin`, uint16 a 1 cm, + `elevation.json`) para la lectura bajo el cursor de la app.

```bash
python3 -m venv .venv && .venv/bin/pip install numpy rasterio pillow
.venv/bin/python scripts/build_hirise_tiles.py            # parcela por defecto, ~3 × 3 km (137,360–137,410 E; −4,850 a −4,800)
.venv/bin/python scripts/build_hirise_tiles.py --bbox W S E N --shift ESTE NORTE --offset METROS
.venv/bin/python scripts/build_hirise_tiles.py --grid-only  # solo la grilla de elevación (elevation.bin/.json), ~6 s
```

**Alineación (medida el 14/11/2026 en la parcela):** el DTM y Cesium Mars no están registrados igual.
Cesium Mars coincide con el DTM movido −25 m al este, +35 m al norte y +56,2 m en altura (144 puntos,
dispersión residual 0,9 m). Las posiciones de Curiosity (`MSL_waypoints`) también están corridas respecto
del DTM: unos (−43, +33) m, y `elev_geoid` ≈ DTM − 17,9 m (563 puntos, dispersión 2,2 m).
Para dibujar sobre la escena algo que esté en coordenadas del DTM (por ejemplo, las rutas del motor),
hay que aplicarle el mismo desplazamiento.

## Analytical Gale package

From the repository root on Windows (Python 3.11):

```powershell
& 'C:\Users\Usuario\anaconda3\python.exe' -m venv .venv
& '.\.venv\Scripts\python.exe' -m pip install -r scripts/analytical-requirements.txt
& '.\.venv\Scripts\python.exe' -m scripts.prepare_gale
& '.\.venv\Scripts\python.exe' -m unittest scripts.tests.test_prepare_gale -q
```

`data/processed/gale/analytical/manifest.json` records the exact native window, source CRS,
2-native-pixel search resolution (2.023493589 m), row direction, cell centres, masks, source-array
SHA-256 identities and processing policies. The ~2.96 km square search domain uses whole blocks
strictly inside the reviewed bounds and a one-native-pixel derivative halo. No whole-Gale graph.
`terrain.npz` is generated and ignored by Git. It includes unchanged native float32 elevations
with their original nodata sentinel, plus conservative analytical arrays. Search elevations are
block means; native central-difference slopes are aggregated by maximum. A missing sample in
any 3x3 derivative stencil blocks the whole affected search cell. No zero filling occurs.

No scientific exclusion layer was delivered: its explicit mask is all false, independently of
coverage and the engine's team/grade restrictions. Unknown small rocks and material hazards are
not assessed. The locations are hypothetical engineering choices; the manifest records their
selection and rejected preliminary locations. No terrain values or constraints were altered to
connect them. Changing source arrays or policies changes the content identity; the service never
chooses a newest file. `--factor 4` is available only as an explicit, separately identified
preparation; the delivered benchmark uses factor 2 and did not hit a resource bound.

The geographic/display metadata adopts P1's existing source-latitude convention and provisional
(-25 east, +35 north, +56.2 up) registration. Raw historical registration samples were not present;
the reported 0.9 m height spread is prior evidence, not a new numerical or horizontal accuracy
claim. Panorama +71.2 m never enters this package's elevations or movement costs.

## `build_themis_parcel.py` — material suelto (THEMIS nocturno, P1)

Recorta el mosaico THEMIS de infrarrojo nocturno MC-23 Aeolis (Mars Odyssey, 100 m/px, CC0) a la parcela, leyendo solo esa ventana por HTTP. Escribe `app/src/thermal/themis_nir_parcel.json` (~4 KB, versionado): 30 × 30 valores de 8 bits, la caja en coordenadas del DTM y los percentiles 2 y 98 usados para mostrarlo.

```bash
.venv/bin/python scripts/build_themis_parcel.py   # --bbox W S E N para otra zona
```

Limitaciones: es **cualitativo** (brillo, no inercia térmica); cada píxel promedia 100 × 100 m; el registro de THEMIS contra el DTM no está medido. La app lo usa solo como advertencia, relativa a la parcela.

## `build_rems_backup.py` — respaldo de REMS y posiciones de Curiosity

La capa «Ambiente del sol elegido» lee en vivo, desde el navegador, los reportes diarios de REMS y `MSL_waypoints.json`. Si alguno falla, usa este respaldo (D4). Guarda solo los campos que usa la app, en filas compactas: `app/src/environment/rems_backup.json` (~440 KB, ~93 KB comprimido). La app lo carga solo si hace falta.

```bash
python3 scripts/build_rems_backup.py   # solo biblioteca estándar
```

Los faltantes se guardan como `--` y la app los muestra como «—», nunca como cero. No se guardan `wind_speed`, `abs_humidity` ni `atmo_opacity` (siempre vacíos o «Sunny»).
# Offline environmental preparation

See [environment runtime setup](../docs/ENVIRONMENT_RUNTIME.md) for the isolated
engine/preparation interpreter. Run `python -m scripts.prepare_environment` to rebuild
the bounded JSON source inventory from the committed ML exports. This does not train
models or download data. Real startup verifies this package and the analytical terrain;
synthetic mode remains the explicit no-argument development mode.

## Trafficability layer grid (`build_slope_grid.py`)

`python -m scripts.build_slope_grid` exports the engine's per-cell slope gate (`terrain_slope_deg` of the verified analytical package) to `data/processed/gale/analytical/slope_grid.bin` + `slope_grid.json` (uint8 quarter degrees, rounded up; 255 = no coverage/excluded). The app's "Team trafficability" layer reads it from `/local-data/` and colours GO / SLOW-GO / NO-GO by the selected team's slope limit. Both files are generated locally (gitignored); rerun after a new package version. Test: `scripts/tests/test_slope_grid.py`.

## Line-of-sight layer grids (`build_visibility_grid.py`)

`python -m scripts.build_visibility_grid` runs the service's own `prepare_visibility` (GDAL viewshed, antenna 5 m, receiver 2 m) from every POI and writes `visibility_<poi>.bin` + `visibility_grid.json` next to the analytical package (0 unknown, 1 visible, 2 occluded; same grid as `slope_grid.bin`). The app's "Line of sight from departure" layer shows the file of the selected departure POI. Geometric only, not radio coverage. Generated locally (gitignored); takes a few seconds. Test: `scripts/tests/test_visibility_grid.py`.

The "Sun at the mission hour" and "Contour lines" layers need no export: they use the HiRISE elevation grid from `build_hirise_tiles.py` (sun position: Mars24 port in `app/src/terrain/marsSun.ts`, checked against the service's sunrise/sunset).
