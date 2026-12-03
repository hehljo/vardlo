// Universelle Endpunkt-Registry für Vardlo (.data/endpoints.json).
// Verwaltet sowohl die Standard-Module (`vps` lokal, `ds` DiskStation) als auch
// beliebig viele weitere Linux-, Raspberry-Pi-, macOS- und Windows-Endpunkte über Tailscale-SSH.

import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"

const run = promisify(execFile)
const __dirname = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_ENDPOINTS_PATH = join(__dirname, "..", ".data", "endpoints.json")

const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/
const HOST_RE = /^[A-Za-z0-9._:-]{1,128}$/
const USER_RE = /^[A-Za-z0-9._-]{1,64}$/
const RESERVED_CUSTOM_IDS = new Set(["vps", "ds", "proxmox", "ai", "wol", "all", "new", "add"])
const VALID_CUSTOM_KINDS = new Set(["linux", "raspberry", "macos", "windows"])
const VALID_ALL_KINDS = new Set(["vps", "diskstation", "linux", "raspberry", "macos", "windows"])

export function isVpsLockedOff() {
  return String(process.env.ENABLE_VPS || "").toLowerCase() === "false"
}

export function isDsLockedOff() {
  return String(process.env.ENABLE_DS || "").toLowerCase() === "false"
}

export function isEndpointLockedOff(id) {
  if (id === "vps") return isVpsLockedOff()
  if (id === "ds") return isDsLockedOff()
  return false
}

export function tileIdForEndpoint(epOrId) {
  const id = typeof epOrId === "string" ? epOrId : epOrId?.id
  if (id === "vps" || id === "ds") return id
  return `host:${id}`
}

export function slugifyEndpointId(raw) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[ä]/g, "ae")
    .replace(/[ö]/g, "oe")
    .replace(/[ü]/g, "ue")
    .replace(/[ß]/g, "ss")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
  return s
}

export function validateRootDir(raw, fallback = "/") {
  const dir = String(raw ?? fallback).trim() || fallback
  const isWinDrive = /^[A-Za-z]:[\\/]/.test(dir)
  if ((!dir.startsWith("/") && !isWinDrive) || dir.includes("..") || /['"$`\\;|&]/.test(dir.replace(/^[A-Za-z]:\\/, "")) || dir.length > 128) {
    throw new Error("Ungültiger Startpfad (muss absolut mit / beginnen)")
  }
  return dir
}

export function validateEndpointTarget({ kind, host, user, port, transport }) {
  const t = transport || (kind === "vps" ? "local" : "ssh")
  const u = String(user || "root").trim()
  const p = Number(port ?? 22)
  if (!Number.isInteger(p) || p < 1 || p > 65535) {
    throw new Error("Ungültiger SSH-Port (1–65535)")
  }
  if (t === "local") {
    return { transport: "local", host: "127.0.0.1", user: u || "root", port: 22 }
  }
  const h = String(host || "").trim()
  if (h && (!HOST_RE.test(h) || h.startsWith("-"))) {
    throw new Error("Ungültiger Hostname oder ungültige IP-Adresse")
  }
  if (!USER_RE.test(u) || u.startsWith("-")) {
    throw new Error("Ungültiger SSH-Benutzername")
  }
  return { transport: "ssh", host: h, user: u, port: p }
}

function defaultBuiltinEndpoints() {
  const dsHost = String(process.env.DS_HOST || "").trim()
  const dsUser = String(process.env.DS_USER || "nas-user").trim() || "nas-user"
  return [
    {
      id: "vps",
      name: "VPS",
      kind: "vps",
      transport: "local",
      host: "127.0.0.1",
      user: "root",
      port: 22,
      rootDir: "/",
      enabled: !isVpsLockedOff(),
      allowActions: true,
      builtin: true,
    },
    {
      id: "ds",
      name: "DiskStation",
      kind: "diskstation",
      transport: "ssh",
      host: dsHost,
      user: dsUser,
      port: 22,
      rootDir: "/volume1",
      enabled: isDsLockedOff() ? false : Boolean(dsHost),
      allowActions: true,
      builtin: true,
    },
  ]
}

function normalizeEndpointRecord(raw) {
  if (!raw || typeof raw !== "object") return null
  const id = String(raw.id || "").trim().toLowerCase()
  if (!ID_RE.test(id)) return null
  const builtin = id === "vps" || id === "ds"
  const kind = id === "vps"
    ? "vps"
    : id === "ds"
      ? "diskstation"
      : VALID_ALL_KINDS.has(raw.kind) && raw.kind !== "vps" && raw.kind !== "diskstation"
        ? raw.kind
        : "linux"
  const defaults = builtin ? defaultBuiltinEndpoints().find((d) => d.id === id) : null
  const name = String(raw.name || defaults?.name || id).trim().slice(0, 48) || id
  const transport = kind === "vps" ? "local" : "ssh"
  const host = transport === "local" ? "127.0.0.1" : String(raw.host ?? defaults?.host ?? "").trim()
  const user = String(raw.user ?? defaults?.user ?? (kind === "raspberry" ? "pi" : "root")).trim() || "root"
  const port = Number.isInteger(Number(raw.port)) && Number(raw.port) >= 1 && Number(raw.port) <= 65535
    ? Number(raw.port)
    : 22
  let rootDir = defaults?.rootDir || "/"
  try {
    rootDir = validateRootDir(raw.rootDir ?? rootDir, rootDir)
  } catch {
    rootDir = defaults?.rootDir || "/"
  }
  const lockedOff = isEndpointLockedOff(id)
  const enabled = lockedOff
    ? false
    : typeof raw.enabled === "boolean"
      ? raw.enabled
      : Boolean(transport === "local" || host)
  return {
    id,
    name,
    kind,
    transport,
    host,
    user,
    port,
    rootDir,
    enabled,
    allowActions: raw.allowActions !== false,
    builtin,
    lockedOff,
  }
}

async function readStoredList(filePath = DEFAULT_ENDPOINTS_PATH) {
  try {
    const parsed = JSON.parse(await readFile(filePath, "utf8"))
    return Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

async function writeStoredList(items, filePath = DEFAULT_ENDPOINTS_PATH) {
  await mkdir(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.tmp`
  // Ohne runtime-only Feld `lockedOff` persistieren.
  const serializable = items.map(({ lockedOff: _lockedOff, ...rest }) => rest)
  await writeFile(tmp, JSON.stringify(serializable, null, 2), { mode: 0o600 })
  await rename(tmp, filePath)
}

export async function listEndpoints(filePath = DEFAULT_ENDPOINTS_PATH) {
  const defaults = defaultBuiltinEndpoints()
  const raw = await readStoredList(filePath)
  if (!raw) {
    return defaults.map((d) => normalizeEndpointRecord(d))
  }
  const byId = new Map()
  for (const item of raw) {
    const norm = normalizeEndpointRecord(item)
    if (norm && !byId.has(norm.id)) byId.set(norm.id, norm)
  }
  // Built-in-Module (`vps`, `ds`) immer bereitstellen, auch in älteren Dateien.
  const out = []
  for (const d of defaults) {
    out.push(byId.get(d.id) || normalizeEndpointRecord(d))
    byId.delete(d.id)
  }
  for (const rest of byId.values()) {
    out.push(rest)
  }
  return out
}

export async function getEndpoint(id, filePath = DEFAULT_ENDPOINTS_PATH) {
  const key = String(id || "").trim().toLowerCase()
  if (!ID_RE.test(key)) return null
  const all = await listEndpoints(filePath)
  return all.find((e) => e.id === key) || null
}

export async function createEndpoint(input, filePath = DEFAULT_ENDPOINTS_PATH) {
  const name = String(input?.name || "").trim()
  if (!name || name.length > 48 || /[\r\n\t]/.test(name)) {
    throw new Error("Bitte einen gültigen Anzeigenamen angeben (1–48 Zeichen)")
  }
  const rawId = input?.id ? String(input.id).trim().toLowerCase() : slugifyEndpointId(name)
  if (!ID_RE.test(rawId) || RESERVED_CUSTOM_IDS.has(rawId)) {
    throw new Error("Ungültige oder reservierte Endpunkt-ID")
  }
  const kind = String(input?.kind || "linux").trim()
  if (!VALID_CUSTOM_KINDS.has(kind)) {
    throw new Error("Ungültiger Endpunkt-Typ (erlaubt: linux, raspberry, macos, windows)")
  }
  const list = await listEndpoints(filePath)
  if (list.some((e) => e.id === rawId)) {
    throw new Error(`Endpunkt '${rawId}' existiert bereits`)
  }
  const target = validateEndpointTarget({
    kind,
    transport: "ssh",
    host: input?.host,
    user: input?.user || "root",
    port: input?.port ?? 22,
  })
  if (!target.host) {
    throw new Error("Bitte Hostname oder Tailscale-IP angeben")
  }
  const rootDir = validateRootDir(input?.rootDir, "/")
  const next = normalizeEndpointRecord({
    id: rawId,
    name,
    kind,
    transport: "ssh",
    host: target.host,
    user: target.user,
    port: target.port,
    rootDir,
    enabled: input?.enabled !== false,
    allowActions: input?.allowActions !== false,
    builtin: false,
  })
  const updated = [...list, next]
  await writeStoredList(updated, filePath)
  return next
}

export async function updateEndpoint(id, patch, filePath = DEFAULT_ENDPOINTS_PATH) {
  const key = String(id || "").trim().toLowerCase()
  if (!ID_RE.test(key)) throw new Error("Ungültige Endpunkt-ID")
  if (isEndpointLockedOff(key)) {
    throw new Error(`Modul '${key}' ist über .env gesperrt`)
  }
  const list = await listEndpoints(filePath)
  const idx = list.findIndex((e) => e.id === key)
  if (idx < 0) throw new Error("Endpunkt nicht gefunden")
  const cur = list[idx]

  const nextName = patch?.name !== undefined ? String(patch.name).trim() : cur.name
  if (!nextName || nextName.length > 48 || /[\r\n\t]/.test(nextName)) {
    throw new Error("Ungültiger Anzeigename (1–48 Zeichen)")
  }

  let nextKind = cur.kind
  if (!cur.builtin && patch?.kind !== undefined) {
    const k = String(patch.kind).trim()
    if (!VALID_CUSTOM_KINDS.has(k)) throw new Error("Ungültiger Endpunkt-Typ")
    nextKind = k
  }

  const nextTarget = validateEndpointTarget({
    kind: nextKind,
    transport: cur.transport,
    host: patch?.host !== undefined ? patch.host : cur.host,
    user: patch?.user !== undefined ? patch.user : cur.user,
    port: patch?.port !== undefined ? patch.port : cur.port,
  })
  const nextEnabled = typeof patch?.enabled === "boolean" ? patch.enabled : cur.enabled
  if (nextEnabled && nextTarget.transport === "ssh" && !nextTarget.host) {
    throw new Error("Bitte Hostname oder Tailscale-IP angeben")
  }
  const nextRootDir = patch?.rootDir !== undefined ? validateRootDir(patch.rootDir, cur.rootDir) : cur.rootDir

  const next = normalizeEndpointRecord({
    ...cur,
    name: nextName,
    kind: nextKind,
    host: nextTarget.host,
    user: nextTarget.user,
    port: nextTarget.port,
    rootDir: nextRootDir,
    enabled: nextEnabled,
    allowActions: typeof patch?.allowActions === "boolean" ? patch.allowActions : cur.allowActions,
  })
  const updated = [...list]
  updated[idx] = next
  await writeStoredList(updated, filePath)
  return next
}

export async function deleteEndpoint(id, filePath = DEFAULT_ENDPOINTS_PATH) {
  const key = String(id || "").trim().toLowerCase()
  if (!ID_RE.test(key)) throw new Error("Ungültige Endpunkt-ID")
  if (key === "vps" || key === "ds") {
    throw new Error("Standard-Module (VPS / DiskStation) können deaktiviert, aber nicht gelöscht werden")
  }
  const list = await listEndpoints(filePath)
  const next = list.filter((e) => e.id !== key)
  if (next.length === list.length) throw new Error("Endpunkt nicht gefunden")
  await writeStoredList(next, filePath)
  return { ok: true, id: key }
}

export function sshBaseArgs(ep, connectTimeoutSec = 4) {
  const args = [
    "-o", "BatchMode=yes",
    "-o", `ConnectTimeout=${connectTimeoutSec}`,
    "-o", "StrictHostKeyChecking=accept-new",
  ]
  if (ep?.port && Number(ep.port) !== 22) {
    args.push("-p", String(ep.port))
  }
  args.push(`${ep.user}@${ep.host}`)
  return args
}

export function parseTailscalePeers(jsonText) {
  let data
  try {
    data = JSON.parse(jsonText)
  } catch {
    return []
  }
  const peers = data?.Peer && typeof data.Peer === "object" ? Object.values(data.Peer) : []
  const out = []
  for (const p of peers) {
    const ips = Array.isArray(p?.TailscaleIPs) ? p.TailscaleIPs : []
    const ipv4 = ips.find((ip) => typeof ip === "string" && ip.startsWith("100.")) || ""
    const hostName = String(p?.HostName || "").trim()
    const dnsName = String(p?.DNSName || "").replace(/\.$/, "").trim()
    const os = String(p?.OS || "").trim()
    if (!ipv4 && !hostName) continue
    out.push({
      id: slugifyEndpointId(hostName || ipv4),
      hostName: hostName || ipv4,
      dnsName,
      ip: ipv4,
      os,
      online: Boolean(p?.Online),
      tailscaleSsh: Array.isArray(p?.sshHostKeys) && p.sshHostKeys.length > 0,
    })
  }
  return out.sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1
    const aLinux = a.os.toLowerCase() === "linux" ? 0 : 1
    const bLinux = b.os.toLowerCase() === "linux" ? 0 : 1
    if (aLinux !== bLinux) return aLinux - bLinux
    return a.hostName.localeCompare(b.hostName, "de")
  })
}

export async function listTailscalePeers() {
  try {
    const { stdout } = await run("tailscale", ["status", "--json"], { timeout: 3000, maxBuffer: 2 * 1024 * 1024 })
    return { available: true, peers: parseTailscalePeers(stdout) }
  } catch {
    return { available: false, peers: [] }
  }
}
