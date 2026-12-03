// Abruf und Normalisierung von globalen Codex-Reset-Prognosen,
// Service-Status und Timeline über codex-reset.com (serverseitig gecacht).

import {
  PROJECT_META,
  createCachedTracker,
  fetchTrackerJson,
  numOrNull,
  safeExternalUrl as safeUrlWithOrigin,
  strOrNull,
} from "./external-reset-cache.mjs"

export const CODEX_RESET_SOURCE = PROJECT_META.externalSources.codexReset
const DEFAULT_BASE_URL = CODEX_RESET_SOURCE.replace(/\/+$/, "")

export function safeExternalUrl(raw, origin = DEFAULT_BASE_URL) {
  return safeUrlWithOrigin(raw, origin)
}

function mapRange(rangeObj) {
  if (!rangeObj || typeof rangeObj !== "object") return null
  const low = numOrNull(rangeObj.lower)
  const high = numOrNull(rangeObj.upper)
  if (low == null || high == null) return null
  return [Math.round(low * 100), Math.round(high * 100)]
}

export function parseCodexResetData({ forecast, statusHistory = null, timeline = null, fetchedAt = null } = {}) {
  if (!forecast || typeof forecast !== "object" || typeof forecast.probabilities !== "object" || !forecast.probabilities) {
    throw new Error("Ungültige Forecast-Antwort von codex-reset.com")
  }

  const probs = forecast.probabilities
  const h24 = numOrNull(probs.rounded_24h ?? probs.model_24h)
  const h48 = numOrNull(probs.rounded_48h ?? probs.model_48h)
  if (h24 == null || h48 == null) {
    throw new Error("Forecast-Wahrscheinlichkeiten fehlen")
  }

  const alertRaw = forecast.latest_alert && typeof forecast.latest_alert === "object" ? forecast.latest_alert : null
  const officialSig = forecast.official_signal && typeof forecast.official_signal === "object" ? forecast.official_signal : null
  const activeWatch = Boolean(officialSig) || (alertRaw?.kind === "watch" && alertRaw?.state === "active")
  const watchWin = (alertRaw?.kind === "watch" && alertRaw?.window) || officialSig?.window || forecast.teased_window || null

  const latestAlert = alertRaw
    ? {
        id: strOrNull(alertRaw.id) || "",
        kind: strOrNull(alertRaw.kind) || "reset",
        state: strOrNull(alertRaw.state) || "confirmed",
        source_at: strOrNull(alertRaw.source_at),
        summary: strOrNull(alertRaw.summary) || "",
        observation_message: strOrNull(alertRaw.observation_message),
        observed_at: strOrNull(alertRaw.observed_at),
        url: safeExternalUrl(alertRaw.url),
      }
    : null

  const curStatus = statusHistory?.current && typeof statusHistory.current === "object" ? statusHistory.current : null
  const serviceStatus = curStatus
    ? {
        indicator: strOrNull(curStatus.indicator) || "none",
        description: strOrNull(curStatus.description) || "",
        degraded: Boolean(curStatus.degraded),
        checked_at: strOrNull(curStatus.checked_at || statusHistory?.checked_at),
        active_incident:
          curStatus.active_incident && typeof curStatus.active_incident === "object"
            ? {
                name: strOrNull(curStatus.active_incident.name || curStatus.active_incident.title) || "Aktiver Vorfall",
                status: strOrNull(curStatus.active_incident.status),
                url: safeExternalUrl(curStatus.active_incident.shortlink || curStatus.active_incident.url),
              }
            : null,
        surfaces: Array.isArray(curStatus.surfaces)
          ? curStatus.surfaces
              .filter((s) => s && typeof s === "object")
              .map((s) => ({
                id: strOrNull(s.id) || strOrNull(s.label) || "surface",
                label: strOrNull(s.label) || strOrNull(s.id) || "Unbekannt",
                status: strOrNull(s.status) || "unknown",
              }))
          : [],
      }
    : null

  const rawEvents = Array.isArray(timeline?.events) ? timeline.events : []
  const events = rawEvents
    .filter((ev) => ev && typeof ev === "object")
    .slice(0, 8)
    .map((ev) => ({
      id: strOrNull(ev.id) || `${ev.date || ""}-${ev.type || ""}`,
      date: strOrNull(ev.date) || "",
      type: strOrNull(ev.type) || "reset",
      group: strOrNull(ev.group) || "reset",
      summary: strOrNull(ev.summary) || strOrNull(ev.text) || "",
      url: safeExternalUrl(ev.url),
      announced_at: strOrNull(ev.announced_at),
      observed_at: strOrNull(ev.observed_at),
      source_label: strOrNull(ev.source_label),
      confirmed: Boolean(ev.confirmed),
      banked_grant: Boolean(ev.banked_grant),
      banked_state: strOrNull(ev.banked_state),
    }))

  const tw = forecast.time_window && typeof forecast.time_window === "object" ? forecast.time_window : null
  const cad = forecast.cadence && typeof forecast.cadence === "object" ? forecast.cadence : null
  const wait = forecast.wait_comparison && typeof forecast.wait_comparison === "object" ? forecast.wait_comparison : null

  return {
    available: true,
    stale: false,
    source: CODEX_RESET_SOURCE,
    fetched_at: fetchedAt || new Date().toISOString(),
    updated_at: strOrNull(forecast.updated_at),
    last_reset_at: strOrNull(forecast.last_reset_at),
    age_days: numOrNull(forecast.age_days),
    probabilities: {
      h24,
      h48,
      range_24h: mapRange(probs.range_24h),
      range_48h: mapRange(probs.range_48h),
    },
    confidence: strOrNull(forecast.confidence) || "unknown",
    confidence_note: strOrNull(forecast.confidence_note),
    time_window: tw
      ? {
          label: strOrNull(tw.label) || "",
          timezone: strOrNull(tw.timezone) || "UTC",
        }
      : null,
    cadence: cad
      ? {
          recent_median_days: numOrNull(cad.recent_median_days),
          recent_sample: numOrNull(cad.recent_sample),
          weighted_mean_days: numOrNull(cad.weighted_mean_days),
          accelerating: Boolean(cad.accelerating),
        }
      : null,
    wait_comparison: wait
      ? {
          wait_days: numOrNull(wait.wait_days),
          median_days: numOrNull(wait.median_days),
          mean_days: numOrNull(wait.mean_days),
          longest_days: numOrNull(wait.longest_days),
          shorter_share: numOrNull(wait.shorter_share),
        }
      : null,
    signal: {
      state: strOrNull(forecast.context?.state) || "QUIET",
      active_watch: activeWatch,
      watch_target_at: activeWatch ? strOrNull(watchWin?.target_at || watchWin?.start_at) : null,
      watch_window_label: activeWatch ? strOrNull(watchWin?.label) : null,
      latest_alert: latestAlert,
      context_note: strOrNull(forecast.context_copy?.en),
    },
    service_status: serviceStatus,
    timeline: events,
  }
}

const tracker = createCachedTracker({
  defaultBaseUrl: DEFAULT_BASE_URL,
  sourceUrl: CODEX_RESET_SOURCE,
  async loadFn({ base, fetchImpl, timeoutMs }) {
    const [fcRes, stRes, tlRes] = await Promise.allSettled([
      fetchTrackerJson(`${base}/api/forecast`, fetchImpl, timeoutMs),
      fetchTrackerJson(`${base}/api/status-history`, fetchImpl, timeoutMs),
      fetchTrackerJson(`${base}/api/timeline`, fetchImpl, timeoutMs),
    ])

    if (fcRes.status !== "fulfilled") {
      throw fcRes.reason instanceof Error ? fcRes.reason : new Error(String(fcRes.reason))
    }

    return parseCodexResetData({
      forecast: fcRes.value,
      statusHistory: stRes.status === "fulfilled" ? stRes.value : null,
      timeline: tlRes.status === "fulfilled" ? tlRes.value : null,
      fetchedAt: new Date().toISOString(),
    })
  },
})

export function getCodexResetStatus(opts) {
  return tracker.getStatus(opts)
}

export function clearCodexResetCache() {
  tracker.clearCache()
}
