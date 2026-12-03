// Abruf und Normalisierung von Claude-Code-Resets und Limit-Änderungen
// über claude-resets.com (CC BY 4.0, serverseitig gecacht).

import {
  PROJECT_META,
  createCachedTracker,
  fetchTrackerJson,
  numOrNull,
  safeExternalUrl as safeUrlWithOrigin,
  strOrNull,
} from "./external-reset-cache.mjs"

export const CLAUDE_RESET_SOURCE = PROJECT_META.externalSources.claudeReset
const DEFAULT_BASE_URL = CLAUDE_RESET_SOURCE.replace(/\/+$/, "")

export function safeExternalUrl(raw, origin = DEFAULT_BASE_URL) {
  return safeUrlWithOrigin(raw, origin)
}

function parseIsoMs(iso) {
  if (typeof iso !== "string" || !iso.trim()) return null
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : null
}

export function parseClaudeResetData({ summary, catalog = null, fetchedAt = null, nowMs = Date.now() } = {}) {
  if (!summary || typeof summary !== "object" || !strOrNull(summary.lastResetAt) || numOrNull(summary.resetCount) == null) {
    throw new Error("Ungültige Summary-Antwort von claude-resets.com")
  }

  const lastResetAt = strOrNull(summary.lastResetAt)
  const lastMs = parseIsoMs(lastResetAt)
  const daysSince = lastMs != null ? Math.max(0, Math.round(((nowMs - lastMs) / 86_400_000) * 10) / 10) : null

  const bankedRaw = Array.isArray(summary.bankedResets) ? summary.bankedResets : []
  const bankedResets = bankedRaw
    .filter((b) => b && typeof b === "object")
    .map((b) => {
      const usableUntil = strOrNull(b.usableUntil)
      const untilMs = parseIsoMs(usableUntil)
      return {
        id: strOrNull(b.id) || strOrNull(b.date) || "banked",
        date: strOrNull(b.date) || "",
        scope: strOrNull(b.scope),
        usable_until: usableUntil,
        active: untilMs != null && untilMs > nowMs,
        url: safeExternalUrl(b.url),
      }
    })
    .sort((a, b) => (parseIsoMs(b.date) || 0) - (parseIsoMs(a.date) || 0))

  const rawEvents = Array.isArray(catalog?.providers?.claude?.events) ? catalog.providers.claude.events : []
  const timeline = rawEvents
    .filter((ev) => ev && typeof ev === "object")
    .slice()
    .sort((a, b) => (parseIsoMs(b.date) || 0) - (parseIsoMs(a.date) || 0))
    .slice(0, 8)
    .map((ev) => ({
      id: strOrNull(ev.id) || `${ev.date || ""}-${ev.kind || ""}`,
      date: strOrNull(ev.date) || "",
      kind: strOrNull(ev.kind) || "reset",
      reset_type: strOrNull(ev.resetType),
      usable_until: strOrNull(ev.usableUntil),
      scope: strOrNull(ev.scope),
      account: strOrNull(ev.account),
      note: strOrNull(ev.note) || "",
      url: safeExternalUrl(ev.url),
      verification: strOrNull(ev.verification) || "curated",
    }))

  const lastUsableUntil = strOrNull(summary.lastResetUsableUntil)
  const lastUntilMs = parseIsoMs(lastUsableUntil)

  return {
    available: true,
    stale: false,
    source: CLAUDE_RESET_SOURCE,
    fetched_at: fetchedAt || new Date(nowMs).toISOString(),
    last_reset_at: lastResetAt,
    last_reset_type: strOrNull(summary.lastResetType),
    last_reset_scope: strOrNull(summary.lastResetScope),
    last_reset_usable_until: lastUsableUntil,
    last_reset_active_banked: lastUntilMs != null && lastUntilMs > nowMs,
    last_reset_url: safeExternalUrl(summary.lastResetUrl),
    last_reset_all_users_at: strOrNull(summary.lastResetForAllUsersAt),
    last_reset_all_users_url: safeExternalUrl(summary.lastResetForAllUsersUrl),
    days_since_last_reset: daysSince,
    stats: {
      reset_count: numOrNull(summary.resetCount),
      banked_reset_count: numOrNull(summary.bankedResetCount),
      policy_change_count: numOrNull(summary.policyChangeCount),
      mean_gap_days: numOrNull(summary.meanGapDays),
      longest_gap_days: numOrNull(summary.longestGapDays),
    },
    banked_resets: bankedResets,
    detector_status: strOrNull(catalog?.meta?.detector?.status),
    timeline,
  }
}

const tracker = createCachedTracker({
  defaultBaseUrl: DEFAULT_BASE_URL,
  sourceUrl: CLAUDE_RESET_SOURCE,
  async loadFn({ base, fetchImpl, timeoutMs, now }) {
    const [sumRes, catRes] = await Promise.allSettled([
      fetchTrackerJson(`${base}/data/summary.json`, fetchImpl, timeoutMs),
      fetchTrackerJson(`${base}/api/resets`, fetchImpl, timeoutMs),
    ])

    if (sumRes.status !== "fulfilled") {
      throw sumRes.reason instanceof Error ? sumRes.reason : new Error(String(sumRes.reason))
    }

    return parseClaudeResetData({
      summary: sumRes.value,
      catalog: catRes.status === "fulfilled" ? catRes.value : null,
      fetchedAt: new Date(now).toISOString(),
      nowMs: now,
    })
  },
})

export function getClaudeResetStatus(opts) {
  return tracker.getStatus(opts)
}

export function clearClaudeResetCache() {
  tracker.clearCache()
}
