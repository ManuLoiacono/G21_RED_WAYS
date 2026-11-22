import { getLanguage, onLanguageChange, t } from "../i18n";
import { esc } from "../ui/format";
import type { Outlook, OutlookDay } from "../mission/draft";

/**
 * Mars weather, phone-app style: a compact pill in the top bar that opens a small panel.
 * Daily values are the service's decision-safe forecasts (p50, with p10–p90 as the range);
 * sunrise/sunset are geometric. The hour-by-hour temperature is an ESTIMATE drawn between the
 * forecast minimum (at sunrise) and maximum (assumed ~14:00 local), labelled as such.
 * No cloud data exists (REMS opacity is not usable), so icons only show the light.
 */
const PEAK_HOUR = 14;
const SLOTS = [6, 9, 12, 15, 18, 21];
const LAST_SOL_HOURS = 24;

type Light = "night" | "sunrise" | "day" | "sunset";

export function createWeather(actions: HTMLElement, before: Element | null) {
  const pill = document.createElement("button");
  pill.type = "button";
  pill.className = "wx-pill";
  pill.hidden = true;
  pill.setAttribute("aria-expanded", "false");
  pill.setAttribute("aria-controls", "weatherPanel");
  actions.insertBefore(pill, before);
  const panel = document.createElement("section");
  panel.id = "weatherPanel";
  panel.className = "wx-panel";
  panel.hidden = true;
  panel.setAttribute("role", "dialog");
  document.body.appendChild(panel);

  let outlook: Outlook | null = null;
  let mission: { start: number; end: number | null } | null = null;
  let simNow: number | null = null;
  let open = false;
  let lastPill = "";
  let lastPanel = "";

  const lang = () => getLanguage();
  const deg = (v: number | null | undefined) => v === null || v === undefined ? "—" : `${Math.round(v)}°`;
  const hhmm = (h: number) => { const m = Math.round(((h % 24) + 24) % 24 * 60) % 1440; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };

  /** Local mean solar time (LMST) at an instant, extrapolated from the service's clock anchor. */
  function local(ms: number) {
    const c = outlook!.clock;
    const hours = c.lmst_hours + ((ms - Date.parse(c.at_utc)) / 1000 / c.sol_s) * 24;
    const sol = c.sol + Math.floor(hours / 24);
    return { sol, hours: ((hours % 24) + 24) % 24 };
  }
  const day = (sol: number) => outlook?.days.find((d) => d.sol === sol) ?? null;
  const p50 = (d: OutlookDay | null, v: string) => d?.forecasts[v]?.p50 ?? null;
  function sunHours(d: OutlookDay | null) {
    if (!d?.sunrise_utc || !d.sunset_utc) return null;
    return { rise: local(Date.parse(d.sunrise_utc)).hours, set: local(Date.parse(d.sunset_utc)).hours };
  }
  /** Estimated temperature at a local hour (display only): minimum at sunrise, maximum at ~14:00. */
  function estimate(d: OutlookDay | null, hour: number): number | null {
    const min = p50(d, "daily_min_temp_c"), max = p50(d, "daily_max_temp_c"), sun = sunHours(d);
    if (min === null || max === null) return null;
    const rise = sun?.rise ?? 6;
    if (hour >= rise && hour < PEAK_HOUR) return min + (max - min) * (1 - Math.cos(Math.PI * (hour - rise) / (PEAK_HOUR - rise))) / 2;
    const span = rise + LAST_SOL_HOURS - PEAK_HOUR;
    const dt = hour >= PEAK_HOUR ? hour - PEAK_HOUR : hour + LAST_SOL_HOURS - PEAK_HOUR;
    return min + (max - min) * (1 + Math.cos(Math.PI * dt / span)) / 2;
  }
  function light(d: OutlookDay | null, hour: number): Light {
    const sun = sunHours(d);
    if (!sun) return hour >= 6 && hour < 18 ? "day" : "night";
    if (Math.abs(hour - sun.rise) <= 1) return "sunrise";
    if (Math.abs(hour - sun.set) <= 1) return "sunset";
    return hour > sun.rise && hour < sun.set ? "day" : "night";
  }
  const icon = (l: Light) => {
    const sun = `<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4"/>`;
    const path = l === "night" ? `<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>`
      : l === "day" ? sun
      : `<path d="M4 18h16M7 18a5 5 0 0 1 10 0M12 7v3M5.6 10.6l1.4 1.4M18.4 10.6 17 12"/><path d="${l === "sunrise" ? "M10 4.5 12 2.5l2 2" : "M10 2.5l2 2 2-2"}"/>`;
    return `<svg class="wx-ico wx-l-${l}" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
  };
  const now = () => simNow ?? mission?.start ?? (outlook ? Date.parse(outlook.clock.at_utc) : Date.now());

  function renderPill() {
    if (!outlook) { pill.hidden = true; return; }
    const at = local(now());
    const d = day(at.sol);
    const html = `${icon(light(d, at.hours))}<strong>${esc(deg(estimate(d, at.hours)))}</strong><span>${esc(t("weather.pill", { sol: at.sol, time: hhmm(at.hours) }))}</span><span class="wx-chev" aria-hidden="true">${open ? "▴" : "▾"}</span>`;
    pill.hidden = false;
    pill.classList.toggle("is-sim", simNow !== null);
    pill.setAttribute("aria-expanded", String(open));
    pill.setAttribute("aria-label", t("weather.open"));
    if (html !== lastPill) { pill.innerHTML = html; lastPill = html; }
  }

  function renderPanel() {
    panel.hidden = !open || !outlook;
    if (panel.hidden || !outlook) { lastPanel = ""; return; }
    // Hang the panel just below the pill (the top bar can wrap on narrow windows).
    if (!window.matchMedia("(max-width: 700px)").matches) panel.style.top = `${Math.round(pill.getBoundingClientRect().bottom + 8)}px`;
    else panel.style.top = "";
    const at = local(now());
    const d = day(at.sol);
    const sun = sunHours(d);
    const windowHours = mission ? { from: local(mission.start), to: mission.end === null ? null : local(mission.end) } : null;
    const inMission = (h: number) => !!windowHours && windowHours.from.sol === at.sol &&
      h + 1.5 >= windowHours.from.hours && h - 1.5 <= (windowHours.to?.sol === at.sol ? windowHours.to.hours : windowHours.from.hours);
    const temps = outlook.days.flatMap((x) => [p50(x, "daily_min_temp_c"), p50(x, "daily_max_temp_c")]).filter((v): v is number => v !== null);
    // Scale with margin so a narrow spread still reads as a low-to-high range, like a phone weather app.
    const lo = Math.min(...temps) - 10, hi = Math.max(...temps) + 10;
    const pct = (v: number) => `${(100 * (v - lo) / Math.max(hi - lo, 1)).toFixed(1)}%`;
    const upcoming = outlook.days.filter((x) => p50(x, "daily_min_temp_c") !== null && p50(x, "daily_max_temp_c") !== null);
    const obs = outlook.observations;
    const pressure = p50(d, "pressure_pa"), dose = p50(d, "dose_b_rtgcorr_ugy_day");
    const html = `
      <header class="wx-head">
        <div>
          <p class="wx-place">${esc(t("weather.place", { sol: at.sol, time: hhmm(at.hours) }))}${simNow !== null ? ` <span class="wx-sim">${esc(t("weather.simulated"))}</span>` : ""}</p>
          <div class="wx-now">${icon(light(d, at.hours))}<span class="wx-temp">${esc(deg(estimate(d, at.hours)))}</span></div>
          <p class="wx-sub">${esc(t("weather.range", { max: deg(p50(d, "daily_max_temp_c")), min: deg(p50(d, "daily_min_temp_c")) }))}${sun ? ` · ${esc(t("weather.sun", { rise: hhmm(sun.rise), set: hhmm(sun.set) }))}` : ""}</p>
        </div>
        <button type="button" class="wx-close" data-act="close" aria-label="${esc(t("weather.close"))}">×</button>
      </header>
      ${d && p50(d, "daily_min_temp_c") !== null ? `<div class="wx-hours" role="list">${SLOTS.map((h) => `<div role="listitem" class="${inMission(h) ? "is-mission" : ""}">
          <span>${esc(hhmm(h).slice(0, 2))}h</span>${icon(light(d, h))}<strong>${esc(deg(estimate(d, h)))}</strong></div>`).join("")}</div>
        <p class="wx-note">${esc(t("weather.hourlyNote"))}${mission ? ` ${esc(t("weather.missionNote"))}` : ""}</p>` : `<p class="wx-note">${esc(t("weather.noForecast"))}</p>`}
      ${upcoming.length ? `<p class="wx-label">${esc(t("weather.upcoming"))}</p><ul class="wx-days">${upcoming.map((x) => {
        const mn = p50(x, "daily_min_temp_c")!, mx = p50(x, "daily_max_temp_c")!;
        const f = x.forecasts.daily_max_temp_c;
        return `<li><span class="wx-day">${esc(x.sol === at.sol ? t("weather.today") : t("weather.solN", { sol: x.sol }))}</span>
          ${icon("day")}<span class="wx-min">${esc(deg(mn))}</span>
          <span class="wx-bar" title="${esc(t("weather.rangeHint", { lead: f?.lead_sols ?? "—" }))}"><i style="left:${pct(mn)};right:calc(100% - ${pct(mx)})"></i></span>
          <span class="wx-max">${esc(deg(mx))}</span></li>`;
      }).join("")}</ul>` : ""}
      <p class="wx-extra">${[
        pressure !== null ? t("weather.pressure", { v: Math.round(pressure).toLocaleString(lang()) }) : "",
        dose !== null ? t("weather.dose", { v: Math.round(dose).toLocaleString(lang()) }) : "",
      ].filter(Boolean).map(esc).join(" · ")}</p>
      ${obs.daily_min_temp_c && obs.daily_max_temp_c ? `<p class="wx-note">${esc(t("weather.observed", { min: deg(obs.daily_min_temp_c.value), max: deg(obs.daily_max_temp_c.value) }))}</p>` : ""}
      <p class="wx-note">${esc(t("weather.source"))}</p>`;
    if (html !== lastPanel) { panel.innerHTML = html; lastPanel = html; }
  }

  function render() { renderPill(); renderPanel(); }
  function setOpen(value: boolean) { open = value && !!outlook; render(); }

  pill.addEventListener("click", () => setOpen(!open));
  panel.addEventListener("click", (e) => { if ((e.target as HTMLElement).closest('[data-act="close"]')) setOpen(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && open) setOpen(false); });
  // Close when the user goes back to the map (outside the pill and the panel).
  document.addEventListener("pointerdown", (e) => {
    const target = e.target as Node;
    if (open && !panel.contains(target) && !pill.contains(target) && (target as HTMLElement).closest?.(".cesium-widget")) setOpen(false);
  });
  document.addEventListener("open-weather", () => setOpen(true));
  onLanguageChange(render);

  return {
    setOutlook(value: Outlook | null) { outlook = value; if (!value) open = false; render(); },
    /** Mission window (departure and reserved end, ms) to highlight in the hourly strip. */
    setMission(start: number | null, end: number | null = null) { mission = start === null ? null : { start, end }; render(); },
    /** Simulated clock (ms) while tracking runs; null returns to the departure time. */
    setNow(ms: number | null) { simNow = ms; renderPill(); if (open) renderPanel(); },
  };
}
