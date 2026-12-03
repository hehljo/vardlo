import { useEffect, useState } from "react"
import { api } from "@/lib/api"
import { BRAND } from "@/lib/brand"

const STORAGE_KEY = BRAND.storageKeys.cards
const LEGACY_STORAGE_KEY = BRAND.storageKeys.cardsLegacy

let memMap: Record<string, boolean> | null = null
let synced = false
const listeners = new Set<() => void>()

function readStore(): Record<string, boolean> {
  if (memMap) return memMap
  try {
    const rawStr = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY) || "{}"
    const raw = JSON.parse(rawStr)
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const clean: Record<string, boolean> = {}
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === "boolean") clean[k] = v
      }
      memMap = clean
      return memMap
    }
  } catch { /* Fallback auf leere Map */ }
  memMap = {}
  return memMap
}

function writeStore(next: Record<string, boolean>) {
  memMap = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch { /* Speicher voll / privat */ }
  for (const fn of listeners) fn()
}

export function hydrateCardStates(cards?: Record<string, boolean>) {
  if (!cards || typeof cards !== "object") return
  synced = true
  const cur = readStore()
  const merged = { ...cur, ...cards }
  writeStore(merged)
}

export function useCardOpen(id: string, defaultOpen = true): [boolean, () => void] {
  const [map, setMap] = useState<Record<string, boolean>>(() => readStore())

  useEffect(() => {
    const onUpdate = () => setMap({ ...readStore() })
    listeners.add(onUpdate)
    if (!synced) {
      synced = true
      api.layout()
        .then((ly) => {
          if (ly.cards) hydrateCardStates(ly.cards)
        })
        .catch(() => {
          synced = false
        })
    }
    return () => {
      listeners.delete(onUpdate)
    }
  }, [])

  const open = typeof map[id] === "boolean" ? map[id] : defaultOpen

  const toggle = () => {
    const cur = readStore()
    const curOpen = typeof cur[id] === "boolean" ? cur[id] : defaultOpen
    const nextOpen = !curOpen
    writeStore({ ...cur, [id]: nextOpen })
    void api.saveCardState(id, nextOpen).catch(() => {})
  }

  return [open, toggle]
}
