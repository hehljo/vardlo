// Gemeinsame Hilfsfunktionen für externe Reset-Tracker (URL-Schutz, JSON-Fetch, In-Memory-Cache).

import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = dirname(fileURLToPath(import.meta.url))
export const PROJECT_META = JSON.parse(readFileSync(join(__dirname, "..", "project_meta.json"), "utf8"))

export const TRACKER_USER_AGENT = `${PROJECT_META.repoSlug}/1.0 (+${PROJECT_META.repoUrl})`
export const DEFAULT_CACHE_TTL_MS = 120_000
export const MIN_FORCE_INTERVAL_MS = 10_000
export const DEFAULT_TIMEOUT_MS = 4500

export function numOrNull(val) {
  return typeof val === "number" && Number.isFinite(val) ? val : null
}

export function strOrNull(val) {
  return typeof val === "string" && val.trim() ? val.trim() : null
}

export function safeExternalUrl(raw, origin) {
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const resolved = trimmed.startsWith("/") && origin ? new URL(trimmed, origin) : new URL(trimmed)
    if (resolved.protocol !== "https:" && resolved.protocol !== "http:") return null
    return resolved.toString()
  } catch {
    return null
  }
}

export async function fetchTrackerJson(url, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const res = await fetchImpl(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": TRACKER_USER_AGENT,
    },
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} von ${url}`)
  }
  return res.json()
}

export function createCachedTracker({ defaultBaseUrl, sourceUrl, loadFn }) {
  const cacheByBase = new Map()
  const inflightByBase = new Map()

  async function getStatus({
    force = false,
    baseUrl = defaultBaseUrl,
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    cacheTtlMs = DEFAULT_CACHE_TTL_MS,
    nowMs,
  } = {}) {
    const base = String(baseUrl || defaultBaseUrl).replace(/\/+$/, "")
    const now = typeof nowMs === "number" ? nowMs : Date.now()
    const entry = cacheByBase.get(base)

    if (entry) {
      const age = now - entry.ts
      if (!force && age < cacheTtlMs) {
        return entry.data
      }
      if (force && cacheTtlMs > 0 && age < MIN_FORCE_INTERVAL_MS) {
        return entry.data
      }
    }

    if (inflightByBase.has(base)) {
      return inflightByBase.get(base)
    }

    const task = (async () => {
      try {
        const parsed = await loadFn({ base, fetchImpl, timeoutMs, now })
        cacheByBase.set(base, { ts: now, data: parsed })
        return parsed
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (entry?.data) {
          return {
            ...entry.data,
            stale: true,
            error: msg.slice(0, 200),
          }
        }
        return {
          available: false,
          stale: false,
          source: sourceUrl,
          fetched_at: new Date(now).toISOString(),
          error: msg.slice(0, 200),
        }
      } finally {
        inflightByBase.delete(base)
      }
    })()

    inflightByBase.set(base, task)
    return task
  }

  function clearCache() {
    cacheByBase.clear()
    inflightByBase.clear()
  }

  return { getStatus, clearCache }
}
