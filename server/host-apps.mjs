// Dynamische App-Erkennung & Update-Steuerung für alle Endpunkte (VPS lokal, DiskStation,
// Linux, Raspberry Pi, macOS): Erkennt laufende/gestoppte Docker-Container & Compose-Stacks
// ohne Hardcoding, löst Bind-Mount-Compose-Pfade (z. B. Portainer) sowie URLs auf,
// prüft Versionen gegen OCI-Registries und streamt Compose-Updates lokal oder per SSH.

import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { DEFAULT_ENDPOINTS_PATH, getEndpoint, sshBaseArgs } from "./endpoints.mjs"
import {
  APP_ID_RE,
  buildDockerAppWorkQueue,
  buildDockerComposeShellCommand,
  buildDockerProbeLines,
  buildNetProbeLines,
  clearOciCache,
  parseInnerDocker,
  parseInnerNet,
  splitSection,
  streamShellCommand,
} from "./docker-apps.mjs"

const run = promisify(execFile)

const HOST_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/
const RESERVED_APP_HOSTS = new Set(["proxmox"])
const CACHE_TTL_APPS_MS = 5 * 60 * 1000

const hostAppsCache = new Map()
const activeUpdates = new Set()

function normalizeArch(rawArch) {
  const s = String(rawArch || "").trim().toLowerCase()
  if (s === "x86_64" || s === "amd64") return "amd64"
  if (s === "aarch64" || s === "arm64") return "arm64"
  return s || "amd64"
}

export function validateHostAppActionInput({ hostId, appId }) {
  const hId = String(hostId || "").trim().toLowerCase()
  const aId = String(appId || "").trim()
  if (!HOST_ID_RE.test(hId) || RESERVED_APP_HOSTS.has(hId)) {
    throw new Error("Ungültige Endpunkt-ID")
  }
  if (!APP_ID_RE.test(aId) || aId.startsWith("-")) {
    throw new Error("Ungültige App-ID")
  }
  return { hostId: hId, appId: aId }
}

export function buildHostAppsProbeScript() {
  return [
    "export LC_ALL=C",
    'echo "###START"',
    'echo "###ARCH"',
    "uname -m 2>/dev/null || echo amd64",
    ...buildNetProbeLines(),
    ...buildDockerProbeLines({ checkComposePerm: true }),
    'echo "###END"',
  ].join("\n")
}

export function parseHostAppsProbe(stdout, { fallbackLanIp = "" } = {}) {
  const text = String(stdout || "")
  const startIdx = text.indexOf("###START")
  if (startIdx < 0 || !text.includes("###END")) {
    throw new Error("Unvollständige App-Antwort vom Host")
  }
  const body = text.slice(startIdx)
  const arch = normalizeArch(splitSection(body, "ARCH"))
  const net = parseInnerNet(splitSection(body, "NET"), { fallbackLanIp })
  const docker = parseInnerDocker(splitSection(body, "DOCKER"))
  return {
    arch,
    net,
    docker,
    hasDocker: Boolean(docker),
  }
}

export async function buildHostAppsModel({ hostId, hostName, parsed, force = false }) {
  if (!parsed?.docker || !Array.isArray(parsed.docker.containers) || parsed.docker.containers.length === 0) {
    return []
  }

  const apps = []
  const workQueue = []

  buildDockerAppWorkQueue(parsed.docker, parsed.net, {
    arch: parsed.arch || "amd64",
    force,
    baseFields: {
      hostId,
      hostName,
    },
    targetApps: apps,
    targetQueue: workQueue,
  })

  await Promise.all(workQueue.map((fn) => fn()))
  apps.sort((a, b) => {
    if (a.running !== b.running) return a.running ? -1 : 1
    if (a.updateAvailable !== b.updateAvailable) return a.updateAvailable ? -1 : 1
    if (a.updateSupported !== b.updateSupported) return a.updateSupported ? -1 : 1
    return a.name.localeCompare(b.name, "de")
  })
  return apps
}

export async function discoverHostApps(hostId, { force = false, endpointsPath = DEFAULT_ENDPOINTS_PATH } = {}) {
  const cleanId = String(hostId || "").trim().toLowerCase()
  if (!HOST_ID_RE.test(cleanId) || RESERVED_APP_HOSTS.has(cleanId)) {
    throw new Error("Ungültige Endpunkt-ID")
  }

  const ep = await getEndpoint(cleanId, endpointsPath)
  if (!ep) {
    return { hostId: cleanId, hostName: cleanId, kind: "", enabled: false, reachable: false, hasDocker: false, apps: [], ts: Date.now(), error: "Endpunkt nicht gefunden" }
  }
  if (!ep.enabled || ep.lockedOff) {
    return { hostId: ep.id, hostName: ep.name, kind: ep.kind, enabled: false, lockedOff: Boolean(ep.lockedOff), reachable: false, hasDocker: false, apps: [], ts: Date.now() }
  }
  if (ep.kind === "windows") {
    return { hostId: ep.id, hostName: ep.name, kind: ep.kind, enabled: true, reachable: true, hasDocker: false, apps: [], ts: Date.now() }
  }

  if (!force && endpointsPath === DEFAULT_ENDPOINTS_PATH) {
    const hit = hostAppsCache.get(ep.id)
    if (hit && Date.now() - hit.ts < CACHE_TTL_APPS_MS) {
      return hit.value
    }
  }

  const script = buildHostAppsProbeScript()
  try {
    let stdout = ""
    if (ep.transport === "local") {
      const r = await run("sh", ["-c", script], { timeout: 25000, maxBuffer: 8 * 1024 * 1024 })
      stdout = r.stdout
    } else {
      if (!ep.host) {
        return { hostId: ep.id, hostName: ep.name, kind: ep.kind, enabled: true, reachable: false, hasDocker: false, apps: [], ts: Date.now(), error: "Host nicht konfiguriert" }
      }
      const r = await run("ssh", [...sshBaseArgs(ep, 6), script], { timeout: 30000, maxBuffer: 8 * 1024 * 1024 })
      stdout = r.stdout
    }

    const parsed = parseHostAppsProbe(stdout, {
      fallbackLanIp: ep.transport === "ssh" ? ep.host : "",
    })
    const apps = await buildHostAppsModel({
      hostId: ep.id,
      hostName: ep.name,
      parsed,
      force,
    })

    const result = {
      hostId: ep.id,
      hostName: ep.name,
      kind: ep.kind,
      enabled: true,
      reachable: true,
      hasDocker: parsed.hasDocker,
      ts: Date.now(),
      apps,
    }
    if (endpointsPath === DEFAULT_ENDPOINTS_PATH) {
      hostAppsCache.set(ep.id, { ts: Date.now(), value: result })
    }
    return result
  } catch (e) {
    const msg = String(e?.stderr || e?.message || "App-Erkennung fehlgeschlagen").trim().slice(-200)
    return {
      hostId: ep.id,
      hostName: ep.name,
      kind: ep.kind,
      enabled: true,
      reachable: false,
      hasDocker: false,
      apps: [],
      ts: Date.now(),
      error: msg,
    }
  }
}

export function invalidateHostAppsCache(hostId = null) {
  if (hostId) {
    hostAppsCache.delete(String(hostId).trim().toLowerCase())
  } else {
    hostAppsCache.clear()
    clearOciCache()
  }
}

export function buildHostAppUpdateCommand(app) {
  if (app?.sourceType === "docker-compose") {
    return buildDockerComposeShellCommand(app)
  }
  throw new Error("App-Typ unterstützt kein automatisches Update")
}

export async function runHostAppUpdate({ hostId, appId }, onLog = null, { endpointsPath = DEFAULT_ENDPOINTS_PATH } = {}) {
  const checked = validateHostAppActionInput({ hostId, appId })
  const ep = await getEndpoint(checked.hostId, endpointsPath)
  if (!ep) throw new Error("Endpunkt nicht gefunden")
  if (!ep.enabled || ep.lockedOff) throw new Error(`${ep.name} ist deaktiviert`)
  if (!ep.allowActions) throw new Error("Steuerung ist in den Endpunkt-Einstellungen gesperrt")

  const lockKey = `${checked.hostId}:${checked.appId}`
  if (activeUpdates.has(lockKey)) {
    throw new Error("Für diese App läuft bereits ein Update")
  }

  activeUpdates.add(lockKey)
  try {
    const probe = await discoverHostApps(checked.hostId, { force: true })
    if (!probe.reachable) {
      throw new Error(probe.error || `${ep.name} nicht erreichbar`)
    }
    const targetApp = probe.apps.find((a) => a.id === checked.appId)
    if (!targetApp) {
      throw new Error("App wurde auf diesem Host nicht gefunden")
    }
    if (!targetApp.updateSupported) {
      throw new Error(targetApp.updateNote || "Automatisches Update wird für diese App nicht unterstützt")
    }

    const { innerCommand, label } = buildHostAppUpdateCommand(targetApp)
    onLog?.({ typ: "info", line: `Starte ${targetApp.name} (${label})…` })

    const exitRes =
      ep.transport === "local"
        ? await streamShellCommand("sh", ["-c", innerCommand], { onLog })
        : await streamShellCommand("ssh", [...sshBaseArgs(ep, 6), innerCommand], { onLog })

    if (exitRes.code !== 0) {
      const reason = exitRes.tail.trim().split("\n").slice(-3).join(" · ").slice(-200) || `Exit-Code ${exitRes.code}`
      return { ok: false, app: targetApp, hostName: ep.name, reason, output: exitRes.tail }
    }

    invalidateHostAppsCache(checked.hostId)
    clearOciCache()
    const refreshed = await discoverHostApps(checked.hostId, { force: true }).catch(() => null)
    const updatedApp = refreshed?.apps?.find((a) => a.id === checked.appId) || targetApp

    return {
      ok: true,
      app: updatedApp,
      hostName: ep.name,
      previousVersion: targetApp.currentVersion,
      output: exitRes.tail,
    }
  } finally {
    activeUpdates.delete(lockKey)
  }
}
