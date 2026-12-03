// Optionales Proxmox-Modul: liest Cluster-Ressourcen (Nodes, LXCs, QEMUs, Storages)
// über einen gebündelten SSH-Aufruf mit `pvesh` aus und erlaubt optional das
// Starten, Herunterfahren und Neustarten von VMs/Containern.

import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"

const run = promisify(execFile)
const __dirname = dirname(fileURLToPath(import.meta.url))
const DEFAULT_CFG_PATH = join(__dirname, "..", ".data", "proxmox.json")

const HOST_RE = /^[A-Za-z0-9._:-]{1,128}$/
const USER_RE = /^[A-Za-z0-9._-]{1,64}$/
const NODE_RE = /^[A-Za-z0-9._-]{1,64}$/
const VMID_RE = /^\d{1,7}$/
const VALID_TYPES = new Set(["lxc", "qemu"])
const VALID_ACTIONS = new Set(["start", "shutdown", "reboot"])

const SCRIPT = [
  'echo "###VERSION"',
  "LC_ALL=C pveversion 2>/dev/null || true",
  'echo "###MEM"',
  "grep -E '^(MemTotal|MemAvailable|SwapTotal|SwapFree):' /proc/meminfo",
  'echo "###LOAD"',
  "cat /proc/loadavg",
  'echo "###CPUSTAT"',
  "head -1 /proc/stat",
  'echo "###NPROC"',
  "grep -c ^processor /proc/cpuinfo",
  'echo "###RESOURCES"',
  "LC_ALL=C pvesh get /cluster/resources --output-format json",
  'echo "###END"',
].join("\n")

function section(text, name) {
  const re = new RegExp(`###${name}\\n([\\s\\S]*?)(?=###|$)`)
  const m = text.match(re)
  return m ? m[1].trim() : ""
}

function cpuFromStat(line) {
  const v = line.trim().split(/\s+/).slice(1).map(Number)
  return {
    total: v.slice(0, 8).reduce((a, b) => a + (b || 0), 0),
    idle: (v[3] || 0) + (v[4] || 0),
    iowait: v[4] || 0,
  }
}

export function isProxmoxLockedOff() {
  return String(process.env.ENABLE_PROXMOX || "").toLowerCase() === "false"
}

export function validateProxmoxTarget(host, user) {
  const h = String(host || "").trim()
  const u = String(user || "root").trim() || "root"
  if (h && (!HOST_RE.test(h) || h.startsWith("-"))) {
    throw new Error("Ungültiger Proxmox-Hostname oder ungültige IP")
  }
  if (!USER_RE.test(u) || u.startsWith("-")) {
    throw new Error("Ungültiger Proxmox-SSH-Benutzername")
  }
  return { host: h, user: u }
}

export function validateGuestCommandInput({ node, type, vmid, action }) {
  const t = String(type || "").trim()
  const a = String(action || "").trim()
  const idStr = String(vmid ?? "").trim()
  const n = String(node || "pve").trim() || "pve"
  if (!VALID_TYPES.has(t)) throw new Error("Ungültiger Gast-Typ (erlaubt: lxc, qemu)")
  if (!VMID_RE.test(idStr) || Number(idStr) <= 0) throw new Error("Ungültige VMID")
  if (!VALID_ACTIONS.has(a)) throw new Error("Ungültige Aktion (erlaubt: start, shutdown, reboot)")
  if (!NODE_RE.test(n) || n.startsWith("-")) throw new Error("Ungültiger Node-Name")
  return { node: n, type: t, vmid: Number(idStr), action: a }
}

export async function getProxmoxConfig(cfgPath = DEFAULT_CFG_PATH) {
  const envHost = String(process.env.PROXMOX_HOST || "").trim()
  const envUser = String(process.env.PROXMOX_USER || "root").trim() || "root"
  const envActionsDisabled = String(process.env.PROXMOX_ALLOW_ACTIONS || "").toLowerCase() === "false"

  let stored = null
  try {
    stored = JSON.parse(await readFile(cfgPath, "utf8"))
  } catch {
    stored = null
  }

  const host = String(stored?.host ?? envHost).trim()
  const user = String(stored?.user ?? envUser).trim() || "root"
  const allowActions = envActionsDisabled ? false : stored?.allowActions !== false
  const enabled = isProxmoxLockedOff()
    ? false
    : typeof stored?.enabled === "boolean"
      ? stored.enabled
      : Boolean(host)

  return {
    enabled,
    lockedOff: isProxmoxLockedOff(),
    host,
    user,
    allowActions,
  }
}

export async function updateProxmoxConfig(patch, cfgPath = DEFAULT_CFG_PATH) {
  if (isProxmoxLockedOff()) {
    throw new Error("Proxmox-Modul ist über .env (ENABLE_PROXMOX=false) gesperrt")
  }
  const current = await getProxmoxConfig(cfgPath)
  const nextHost = patch?.host !== undefined ? String(patch.host).trim() : current.host
  const nextUser = patch?.user !== undefined ? String(patch.user).trim() || "root" : current.user
  const checked = validateProxmoxTarget(nextHost, nextUser)
  const nextEnabled = typeof patch?.enabled === "boolean" ? patch.enabled : current.enabled
  if (nextEnabled && !checked.host) {
    throw new Error("Bitte Proxmox-Host (Tailscale-IP oder Hostname) angeben")
  }
  const next = {
    enabled: nextEnabled,
    host: checked.host,
    user: checked.user,
    allowActions: typeof patch?.allowActions === "boolean" ? patch.allowActions : current.allowActions,
  }
  await mkdir(dirname(cfgPath), { recursive: true })
  const tmp = `${cfgPath}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify(next, null, 2), { mode: 0o600 })
  await rename(tmp, cfgPath)
  return { ...next, lockedOff: false }
}

export function parseProxmoxPayload(out, cfg = {}) {
  if (!out || !out.includes("###END")) {
    return {
      host: "proxmox",
      ts: Date.now(),
      reachable: false,
      enabled: true,
      error: "Unvollständige Antwort von Proxmox",
    }
  }

  const kb = (n) => Math.round(n / 1024)
  const mb = (bytes) => Math.round(Number(bytes || 0) / 1048576)

  const memMap = {}
  for (const line of section(out, "MEM").split("\n")) {
    const m = line.match(/^(\w+):\s+(\d+)/)
    if (m) memMap[m[1]] = Number(m[2])
  }

  const load = section(out, "LOAD").split(/\s+/).map(Number)
  const coresRaw = Number(section(out, "NPROC"))
  const cpuRaw = section(out, "CPUSTAT") ? cpuFromStat(section(out, "CPUSTAT")) : null
  const pveVersion = section(out, "VERSION").split("\n")[0] || ""

  const resRaw = section(out, "RESOURCES")
  const jsonStart = resRaw.indexOf("[")
  const resources = JSON.parse(jsonStart >= 0 ? resRaw.slice(jsonStart) : "[]")

  const nodes = []
  const storages = []
  const guests = []

  for (const r of resources) {
    if (!r || typeof r !== "object") continue
    if (r.type === "node") {
      nodes.push({
        node: String(r.node || "pve"),
        status: String(r.status || "unknown"),
        cpuPct: Math.round(Number(r.cpu || 0) * 100),
        cores: Number(r.maxcpu || coresRaw || 1),
        memUsedMb: mb(r.mem),
        memTotalMb: mb(r.maxmem),
        diskUsedMb: mb(r.disk),
        diskTotalMb: mb(r.maxdisk),
        uptimeSec: Number(r.uptime || 0),
      })
    } else if (r.type === "storage") {
      const totalMb = mb(r.maxdisk)
      const usedMb = mb(r.disk)
      storages.push({
        id: String(r.id || `${r.node}:${r.storage}`),
        storage: String(r.storage || ""),
        node: String(r.node || "pve"),
        plugin: String(r.plugintype || ""),
        shared: Boolean(r.shared),
        status: String(r.status || "unknown"),
        content: String(r.content || ""),
        usedMb,
        totalMb,
        pct: totalMb > 0 ? Math.round((usedMb / totalMb) * 100) : 0,
      })
    } else if (r.type === "lxc" || r.type === "qemu") {
      const maxmem = mb(r.maxmem)
      const mem = mb(r.mem)
      const maxdisk = mb(r.maxdisk)
      const disk = mb(r.disk)
      guests.push({
        id: String(r.id || `${r.type}/${r.vmid}`),
        vmid: Number(r.vmid),
        name: String(r.name || `VM ${r.vmid}`),
        type: r.type,
        node: String(r.node || "pve"),
        status: String(r.status || "unknown"),
        running: r.status === "running",
        template: Boolean(r.template),
        tags: String(r.tags || "").split(";").map((s) => s.trim()).filter(Boolean),
        cpuPct: Math.round(Number(r.cpu || 0) * 100),
        maxCpu: Number(r.maxcpu || 1),
        memUsedMb: mem,
        memTotalMb: maxmem,
        diskUsedMb: disk,
        diskTotalMb: maxdisk,
        uptimeSec: Number(r.uptime || 0),
      })
    }
  }

  guests.sort((a, b) => {
    if (a.running !== b.running) return a.running ? -1 : 1
    return a.vmid - b.vmid
  })
  storages.sort((a, b) => a.storage.localeCompare(b.storage))

  const primaryNode = nodes[0] || null
  const ramTotalMb = memMap.MemTotal ? kb(memMap.MemTotal) : (primaryNode?.memTotalMb ?? 0)
  const ramAvailMb = memMap.MemAvailable ? kb(memMap.MemAvailable) : Math.max(0, ramTotalMb - (primaryNode?.memUsedMb ?? 0))
  const ramUsedMb = memMap.MemTotal ? kb((memMap.MemTotal || 0) - (memMap.MemAvailable || 0)) : (primaryNode?.memUsedMb ?? 0)
  const swapTotalMb = kb(memMap.SwapTotal || 0)
  const swapUsedMb = kb((memMap.SwapTotal || 0) - (memMap.SwapFree || 0))

  const runningCount = guests.filter((g) => g.running).length

  return {
    host: "proxmox",
    enabled: true,
    allowActions: cfg.allowActions !== false,
    pveHost: cfg.host || "",
    pveVersion,
    ts: Date.now(),
    reachable: true,
    nodes,
    storages,
    guests,
    mem: {
      ramTotalMb,
      ramUsedMb,
      ramAvailMb,
      swapTotalMb,
      swapUsedMb,
    },
    cpu: {
      cores: primaryNode?.cores || coresRaw || 1,
      busyPct: primaryNode ? primaryNode.cpuPct : 0,
      load1: load[0] || 0,
      load5: load[1] || 0,
      load15: load[2] || 0,
      raw: cpuRaw,
    },
    summary: {
      total: guests.length,
      running: runningCount,
      stopped: guests.length - runningCount,
      lxc: guests.filter((g) => g.type === "lxc").length,
      qemu: guests.filter((g) => g.type === "qemu").length,
    },
    volumes: storages.map((s) => ({
      device: s.plugin || s.storage,
      mount: s.storage,
      usedMb: s.usedMb,
      totalMb: s.totalMb,
      pct: s.pct,
    })),
  }
}

export async function snapshotProxmox() {
  const cfg = await getProxmoxConfig()
  if (!cfg.enabled) {
    return { host: "proxmox", enabled: false, lockedOff: cfg.lockedOff, reachable: false, ts: Date.now() }
  }
  if (!cfg.host) {
    return {
      host: "proxmox",
      enabled: true,
      reachable: false,
      ts: Date.now(),
      error: "Proxmox-Host nicht konfiguriert",
    }
  }
  try {
    validateProxmoxTarget(cfg.host, cfg.user)
  } catch (e) {
    return { host: "proxmox", enabled: true, reachable: false, ts: Date.now(), error: e.message }
  }

  const t0 = Date.now()
  try {
    const r = await run(
      "ssh",
      [
        "-o", "BatchMode=yes",
        "-o", "ConnectTimeout=8",
        "-o", "StrictHostKeyChecking=accept-new",
        `${cfg.user}@${cfg.host}`,
        SCRIPT,
      ],
      { timeout: 20000, maxBuffer: 4 * 1024 * 1024 }
    )
    const parsed = parseProxmoxPayload(r.stdout, cfg)
    return { ...parsed, tookMs: Date.now() - t0 }
  } catch (e) {
    const errText = String(e.stderr || e.message || "unbekannt").trim()
    return {
      host: "proxmox",
      enabled: true,
      reachable: false,
      ts: Date.now(),
      error: /Connection refused/i.test(errText)
        ? "SSH abgelehnt — läuft SSH auf dem Proxmox-Host?"
        : /timed out/i.test(errText)
          ? "SSH-Zeitüberschreitung — Proxmox-Host antwortet nicht"
          : errText.slice(-200),
    }
  }
}

export async function controlProxmoxGuest(input) {
  const cfg = await getProxmoxConfig()
  if (!cfg.enabled) throw new Error("Proxmox-Modul ist deaktiviert")
  if (!cfg.allowActions) throw new Error("Steuerung von VMs/Containern ist in den Proxmox-Einstellungen gesperrt")
  if (!cfg.host) throw new Error("Proxmox-Host ist nicht konfiguriert")
  validateProxmoxTarget(cfg.host, cfg.user)
  const { type, vmid, action } = validateGuestCommandInput(input)
  const bin = type === "lxc" ? "pct" : "qm"
  try {
    const r = await run(
      "ssh",
      [
        "-o", "BatchMode=yes",
        "-o", "ConnectTimeout=8",
        "-o", "StrictHostKeyChecking=accept-new",
        `${cfg.user}@${cfg.host}`,
        `LC_ALL=C ${bin} ${action} ${vmid}`,
      ],
      { timeout: 35000, maxBuffer: 1024 * 1024 }
    )
    return { ok: true, type, vmid, action, output: (r.stdout || "").trim().slice(-200) }
  } catch (e) {
    const msg = String(e.stderr || e.message || "Befehl fehlgeschlagen").trim().slice(-200)
    throw new Error(msg)
  }
}
