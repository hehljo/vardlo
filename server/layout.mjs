// Persistente Dashboard-Kachelanordnung in .data/layout.json.
// Synchronisiert Reihenfolge, Breite (halb/voll) und ausgeblendete Kacheln
// zwischen allen Endgeräten im Tailnet, ohne Hintergrund-Polling.

import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"

const __dirname = dirname(fileURLToPath(import.meta.url))
const DEFAULT_LAYOUT_PATH = join(__dirname, "..", ".data", "layout.json")

const VALID_CARD_ID_RE = /^[A-Za-z0-9._:/-]{1,80}$/

function isValidCardId(id) {
  return typeof id === "string" && VALID_CARD_ID_RE.test(id) && !id.includes("..") && !id.startsWith("/") && !id.startsWith(".")
}

export const VALID_TILE_IDS = ["vps", "ds", "proxmox", "ai", "wol"]
const HOST_TILE_RE = /^host:[a-z0-9][a-z0-9-]{0,31}$/

export function isValidTileId(id) {
  return typeof id === "string" && (VALID_TILE_IDS.includes(id) || HOST_TILE_RE.test(id))
}

export const DEFAULT_LAYOUT = {
  order: ["vps", "ds", "proxmox", "ai", "wol"],
  wide: ["proxmox", "ai", "wol"],
  hidden: [],
  cards: {},
}

export function normalizeLayout(raw, { strict = false } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    if (strict) throw new Error("Layout muss ein Objekt sein")
    return { ...DEFAULT_LAYOUT, order: [...DEFAULT_LAYOUT.order], wide: [...DEFAULT_LAYOUT.wide], hidden: [], cards: {} }
  }
  if (strict && raw.order !== undefined && !Array.isArray(raw.order)) {
    throw new Error("Feld 'order' muss eine Liste sein")
  }
  if (strict && raw.wide !== undefined && !Array.isArray(raw.wide)) {
    throw new Error("Feld 'wide' muss eine Liste sein")
  }
  if (strict && raw.hidden !== undefined && !Array.isArray(raw.hidden)) {
    throw new Error("Feld 'hidden' muss eine Liste sein")
  }
  if (strict && raw.cards !== undefined && (!raw.cards || typeof raw.cards !== "object" || Array.isArray(raw.cards))) {
    throw new Error("Feld 'cards' muss ein Objekt sein")
  }

  const order = []
  const seen = new Set()
  for (const id of Array.isArray(raw.order) ? raw.order : DEFAULT_LAYOUT.order) {
    if (isValidTileId(id) && !seen.has(id)) {
      seen.add(id)
      order.push(id)
    } else if (strict && typeof id === "string" && !isValidTileId(id)) {
      throw new Error(`Unbekannte Kachel-ID: ${id}`)
    }
  }
  for (const id of VALID_TILE_IDS) {
    if (!seen.has(id)) order.push(id)
  }

  const dedupValid = (arr, fallback) => {
    if (!Array.isArray(arr)) return [...fallback]
    const out = []
    const s = new Set()
    for (const id of arr) {
      if (isValidTileId(id) && !s.has(id)) {
        s.add(id)
        out.push(id)
      } else if (strict && typeof id === "string" && !isValidTileId(id)) {
        throw new Error(`Unbekannte Kachel-ID: ${id}`)
      }
    }
    return out
  }

  const cards = {}
  if (raw.cards && typeof raw.cards === "object" && !Array.isArray(raw.cards)) {
    for (const [k, v] of Object.entries(raw.cards)) {
      if (Object.keys(cards).length >= 200) break
      if (isValidCardId(k) && typeof v === "boolean") {
        cards[k] = v
      } else if (strict && !isValidCardId(k)) {
        throw new Error(`Ungültige Karten-ID: ${k}`)
      } else if (strict && typeof v !== "boolean") {
        throw new Error(`Ungültiger Karten-Status für ${k}`)
      }
    }
  }

  return {
    order,
    wide: dedupValid(raw.wide, DEFAULT_LAYOUT.wide),
    hidden: dedupValid(raw.hidden, DEFAULT_LAYOUT.hidden),
    cards,
  }
}

export async function getLayout(filePath = DEFAULT_LAYOUT_PATH) {
  try {
    const raw = JSON.parse(await readFile(filePath, "utf8"))
    return normalizeLayout(raw)
  } catch {
    return normalizeLayout(DEFAULT_LAYOUT)
  }
}

export async function saveLayout(raw, filePath = DEFAULT_LAYOUT_PATH) {
  const existing = await getLayout(filePath)
  const merged = raw && typeof raw === "object" && !Array.isArray(raw) && raw.cards === undefined
    ? { ...raw, cards: existing.cards }
    : raw
  const next = normalizeLayout(merged, { strict: true })
  await mkdir(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify(next, null, 2), { mode: 0o600 })
  await rename(tmp, filePath)
  return next
}

export async function setCardState(id, open, filePath = DEFAULT_LAYOUT_PATH) {
  const key = String(id || "").trim()
  if (!isValidCardId(key)) throw new Error("Ungültige Karten-ID")
  if (typeof open !== "boolean") throw new Error("Feld 'open' muss boolean sein")
  const current = await getLayout(filePath)
  const nextCards = { ...current.cards, [key]: open }
  return saveLayout({ ...current, cards: nextCards }, filePath)
}
