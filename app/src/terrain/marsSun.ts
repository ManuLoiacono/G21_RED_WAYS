/**
 * Sun position over Mars at an instant (display only), ported from service/solar.py
 * (Mars24 2025 method, TT−UTC = 69.184 s, the same geometry the engine uses for daylight).
 * Returns elevation and azimuth (from north, clockwise) for a planetocentric position.
 */
const TT_MINUS_UTC_S = 69.184;
const rad = (d: number) => (d * Math.PI) / 180;
const sin = (d: number) => Math.sin(rad(d));
const cos = (d: number) => Math.cos(rad(d));
const PBS: [number, number, number][] = [
  [0.0071, 2.2353, 49.409], [0.0057, 2.7543, 168.173], [0.0039, 1.1177, 191.837],
  [0.0037, 15.7866, 21.736], [0.0021, 2.1354, 15.704], [0.002, 2.4694, 95.528], [0.0018, 32.8493, 49.095],
];

export interface SunPosition { elevationDeg: number; azimuthDeg: number; lmstHours: number }

export function sunPosition(ms: number, lonEastDeg: number, latDeg: number): SunPosition {
  // Days since J2000 in Terrestrial Time.
  const d = ms / 86_400_000 + 2440587.5 - 2451545.0 + TT_MINUS_UTC_S / 86400;
  const m = 19.3871 + 0.52402073 * d;
  const pbs = PBS.reduce((sum, [a, tau, phi]) => sum + a * cos((0.985626 * d) / tau + phi), 0);
  const center = (10.691 + 3e-7 * d) * sin(m) + 0.623 * sin(2 * m) + 0.05 * sin(3 * m) + 0.005 * sin(4 * m) + 0.0005 * sin(5 * m) + pbs;
  const ls = (((270.3871 + 0.524038496 * d + center) % 360) + 360) % 360;
  const eot = 2.861 * sin(2 * ls) - 0.071 * sin(4 * ls) + 0.002 * sin(6 * ls) - center;
  const decl = Math.asin(0.42565 * sin(ls)) + rad(0.25 * sin(ls));
  const msd = (d - 4.5) / 1.0274912517 + 44796 - 0.0009626;
  const lmstHours = ((((msd + lonEastDeg / 360) % 1) + 1) % 1) * 24;
  const hour = rad((lmstHours - 12) * 15 + eot);
  const phi = rad(latDeg);
  const elevation = Math.asin(Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(hour));
  const azimuth = Math.atan2(Math.sin(hour), Math.cos(hour) * Math.sin(phi) - Math.tan(decl) * Math.cos(phi)) + Math.PI;
  return { elevationDeg: (elevation * 180) / Math.PI, azimuthDeg: ((((azimuth * 180) / Math.PI) % 360) + 360) % 360, lmstHours };
}
