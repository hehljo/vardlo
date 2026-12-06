// Gemeinsame Docker-/Compose-, OCI-Registry- und URL-Erkennungslogik:
// Wird sowohl von Proxmox-LXCs (`server/proxmox-apps.mjs`) als auch von direkten
// Endpunkten wie DiskStation, Linux, Raspberry Pi oder macOS (`server/host-apps.mjs`) genutzt.

import { spawn } from "node:child_process"
import { createHash } from "node:crypto"

export const APP_ID_RE = /^[A-Za-z0-9._:-]{1,120}$/
export const SAFE_PATH_RE = /^\/[A-Za-z0-9._/-]+$/
export const SAFE_COMPOSE_PROJECT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
export const SAFE_DOCKER_BIN_RE = /^(?:docker|\/[A-Za-z0-9._/-]+\/docker)$/
export const VERSION_STRING_RE = /^[vV]?\d+\.\d+(?:[._+-][A-Za-z0-9._-]+)*$/

export const INFRA_IMAGE_HINTS = [
  "postgres",
  "redis",
  "valkey",
  "mariadb",
  "mysql",
  "mongo",
  "memcached",
  "envoy",
  "vector",
  "pgbouncer",
  "logflare",
]

export const NON_HTTP_PORTS = new Set([
  22, 25, 53, 111, 135, 139, 445, 587, 993, 995, 1433, 2019, 3306, 3389, 5432, 5433, 5672, 6379, 9092, 11211, 27017,
])
export const NON_APP_PROCESS_RE = /^(?:sshd|master|systemd-resolve|rpcbind|docker-proxy|tailscaled|exim4|postfix|chronyd|ntpd)$/i

export const CACHE_TTL_OCI_MS = 15 * 60 * 1000
export const HTTP_TIMEOUT_MS = 4500

const OCI_ACCEPT = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ")

const ociCache = new Map()

const ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, "g")
export function stripAnsi(text) {
  return String(text || "").replace(ANSI_RE, "")
}

export function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`
}

export function isDisallowedHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "")
  if (!h || h === "localhost" || h.endsWith(".local")) return true
  if (h === "::1" || h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd")) return true
  if (/^127\./.test(h) || /^169\.254\./.test(h) || /^0\./.test(h)) return true
  return false
}

export function validateSafeHttpsUrl(rawUrl) {
  let u
  try {
    u = new URL(String(rawUrl || "").trim())
  } catch {
    throw new Error("Ungültige URL")
  }
  if (u.protocol !== "https:") throw new Error("Nur HTTPS-URLs erlaubt")
  if (isDisallowedHost(u.hostname)) throw new Error("Interne Hostnamen nicht erlaubt")
  return u
}

export async function fetchJsonWithTimeout(url, options = {}, timeoutMs = HTTP_TIMEOUT_MS) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) })
  const text = await res.text()
  let data = null
  try {
    data = JSON.parse(text)
  } catch {
    data = null
  }
  return { ok: res.ok, status: res.status, headers: res.headers, data, rawText: text }
}

export function validateComposeFiles(files) {
  if (!Array.isArray(files) || files.length === 0 || files.length > 8) {
    throw new Error("Ungültige Compose-Dateien")
  }
  const clean = []
  for (const item of files) {
    const p = String(item || "").trim()
    if (!SAFE_PATH_RE.test(p) || p.includes("..") || !/\.(ya?ml)$/i.test(p)) {
      throw new Error(`Unsicherer Compose-Pfad: ${p.slice(-60)}`)
    }
    clean.push(p)
  }
  return clean
}

export function validateComposeEnvFiles(files) {
  if (!Array.isArray(files) || files.length === 0) return []
  const clean = []
  for (const item of files.slice(0, 4)) {
    const p = String(item || "").trim()
    if (!SAFE_PATH_RE.test(p) || p.includes("..")) {
      throw new Error(`Unsicherer Env-Pfad: ${p.slice(-60)}`)
    }
    if (!clean.includes(p)) clean.push(p)
  }
  return clean
}

export function prettifyName(raw) {
  const s = String(raw || "").trim()
  if (!s) return "App"
  if (/^[a-z0-9_-]+$/.test(s)) {
    return s
      .split(/[-_]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ")
  }
  return s
}

export function formatVersionDisplay(ver) {
  const s = String(ver || "").trim()
  if (!s) return ""
  if (/^\d+\.\d+/.test(s)) return `v${s}`
  return s
}

export function splitSection(text, name) {
  const re = new RegExp(`###${name}\\n([\\s\\S]*?)(?=\\n###|$)`)
  const m = text.match(re)
  return m ? m[1].trim() : ""
}

export function parseImageRef(imageRef, repoDigests = []) {
  const raw = String(imageRef || "").trim()
  if (!raw) {
    return { raw: "", registry: "", repo: "", tag: "", pinnedByDigest: false, localOnly: true }
  }
  const atIdx = raw.indexOf("@")
  const pinnedByDigest = atIdx >= 0
  const withoutDigest = pinnedByDigest ? raw.slice(0, atIdx) : raw

  const firstSlash = withoutDigest.indexOf("/")
  let registry = "registry-1.docker.io"
  let rest = withoutDigest
  if (firstSlash > 0) {
    const head = withoutDigest.slice(0, firstSlash)
    if (head.includes(".") || head.includes(":") || head === "localhost") {
      registry = head === "docker.io" || head === "index.docker.io" ? "registry-1.docker.io" : head
      rest = withoutDigest.slice(firstSlash + 1)
    }
  }

  const lastColon = rest.lastIndexOf(":")
  const lastSlash = rest.lastIndexOf("/")
  const repoRaw = lastColon > lastSlash ? rest.slice(0, lastColon) : rest
  const tag = lastColon > lastSlash ? rest.slice(lastColon + 1) : "latest"

  const hasRepoDigests = Array.isArray(repoDigests) && repoDigests.length > 0
  if (firstSlash < 0 && !hasRepoDigests) {
    return { raw, registry: "", repo: repoRaw, tag, pinnedByDigest, localOnly: true }
  }

  const repo = registry === "registry-1.docker.io" && !repoRaw.includes("/")
    ? `library/${repoRaw}`
    : repoRaw

  return { raw, registry, repo, tag, pinnedByDigest, localOnly: false }
}

export function isVersionPinnedTag(tag) {
  const t = String(tag || "").trim()
  if (!t) return false
  return /^v?\d+\.\d+\.\d+(?:[-.+_][A-Za-z0-9._-]+)?$/i.test(t)
}

function parseVersionTokens(raw) {
  const s = String(raw || "").trim().replace(/^v/i, "")
  if (!s) return null
  const match = s.match(/^(\d+(?:\.\d+)*)(?:[-.+_]?([A-Za-z0-9._-]+))?$/)
  if (!match) return null
  const nums = match[1].split(".").map((n) => Number(n))
  const preRaw = match[2] || ""
  const isPre = /(?:alpha|beta|pre|rc|dev|b\.\d+|a\.\d+)/i.test(preRaw)
  const preParts = preRaw ? preRaw.split(/[._-]/).map((p) => (/^\d+$/.test(p) ? Number(p) : p.toLowerCase())) : []
  return { nums, isPre, preParts }
}

export function compareVersions(a, b) {
  const pa = parseVersionTokens(a)
  const pb = parseVersionTokens(b)
  if (!pa || !pb) {
    const sa = String(a || "").trim().replace(/^v/i, "")
    const sb = String(b || "").trim().replace(/^v/i, "")
    if (sa === sb) return 0
    return sa < sb ? -1 : 1
  }
  const len = Math.max(pa.nums.length, pb.nums.length)
  for (let i = 0; i < len; i += 1) {
    const na = pa.nums[i] ?? 0
    const nb = pb.nums[i] ?? 0
    if (na !== nb) return na < nb ? -1 : 1
  }
  if (pa.isPre !== pb.isPre) {
    return pa.isPre ? -1 : 1
  }
  const plen = Math.max(pa.preParts.length, pb.preParts.length)
  for (let i = 0; i < plen; i += 1) {
    const xa = pa.preParts[i]
    const xb = pb.preParts[i]
    if (xa === undefined) return -1
    if (xb === undefined) return 1
    if (xa === xb) continue
    if (typeof xa === "number" && typeof xb === "number") return xa < xb ? -1 : 1
    return String(xa) < String(xb) ? -1 : 1
  }
  return 0
}

export function extractDigestList(repoDigests, imageId) {
  const out = new Set()
  if (typeof imageId === "string" && imageId.startsWith("sha256:")) {
    out.add(imageId.toLowerCase())
  }
  for (const item of Array.isArray(repoDigests) ? repoDigests : []) {
    const idx = String(item || "").indexOf("@sha256:")
    if (idx >= 0) out.add(String(item).slice(idx + 1).toLowerCase())
  }
  return [...out]
}

export function clearOciCache() {
  ociCache.clear()
}

function parseBearerChallenge(wwwHeader, fallbackScope) {
  const realm = wwwHeader.match(/realm="([^"]+)"/i)?.[1] || ""
  if (!realm) return null
  const u = validateSafeHttpsUrl(realm)
  const service = wwwHeader.match(/service="([^"]+)"/i)?.[1] || ""
  const scope = wwwHeader.match(/scope="([^"]+)"/i)?.[1] || fallbackScope
  if (service) u.searchParams.set("service", service)
  if (scope) u.searchParams.set("scope", scope)
  return u.toString()
}

async function ociFetchManifest(registry, repo, reference, acceptHeader, tokenState) {
  const url = validateSafeHttpsUrl(`https://${registry}/v2/${repo}/manifests/${reference}`).toString()
  const headers = { Accept: acceptHeader }
  if (tokenState.token) headers.Authorization = `Bearer ${tokenState.token}`

  let res = await fetch(url, { headers, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) })
  if (res.status === 401) {
    const www = res.headers.get("www-authenticate") || ""
    const tokUrl = parseBearerChallenge(www, `repository:${repo}:pull`)
    if (tokUrl) {
      const tokRes = await fetchJsonWithTimeout(tokUrl, {}, HTTP_TIMEOUT_MS)
      const tok = tokRes.data?.token || tokRes.data?.access_token || ""
      if (tok) {
        tokenState.token = tok
        res = await fetch(url, {
          headers: { Accept: acceptHeader, Authorization: `Bearer ${tok}` },
          signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
        })
      }
    }
  }
  const rawBody = await res.text()
  let json = null
  try {
    json = JSON.parse(rawBody)
  } catch {
    json = null
  }
  const headerDigest = res.headers.get("docker-content-digest") || ""
  const computedDigest = rawBody ? `sha256:${createHash("sha256").update(rawBody).digest("hex")}` : ""
  return {
    ok: res.ok,
    status: res.status,
    digest: (headerDigest || computedDigest).toLowerCase(),
    json,
  }
}

export async function checkOciImageStatus(
  imageRef,
  { localDigests = [], repoDigests = [], composeProject = "", localVersion = "", arch = "amd64", force = false } = {}
) {
  const parsed = parseImageRef(imageRef, repoDigests)
  const isBareComposeBuild =
    Boolean(composeProject) &&
    !String(imageRef || "").includes("/") &&
    !String(imageRef || "").includes(":") &&
    String(imageRef || "").startsWith(`${composeProject}-`)

  if (parsed.localOnly || isBareComposeBuild) {
    return {
      ...parsed,
      localOnly: true,
      pinMode: "local",
      remoteDigest: "",
      remotePlatformDigest: "",
      availableVersion: localVersion || "",
      updateAvailable: false,
      digestChanged: false,
      checkError: "",
    }
  }
  if (parsed.pinnedByDigest) {
    return {
      ...parsed,
      pinMode: "digest",
      remoteDigest: "",
      remotePlatformDigest: "",
      availableVersion: localVersion || parsed.tag,
      updateAvailable: false,
      digestChanged: false,
      checkError: "",
    }
  }

  const versionPinned = isVersionPinnedTag(parsed.tag)
  const cacheKey = `${parsed.registry}/${parsed.repo}:${parsed.tag}@${arch}`
  let remote = !force ? ociCache.get(cacheKey) : null
  if (remote && Date.now() - remote.ts > CACHE_TTL_OCI_MS) remote = null

  if (!remote) {
    try {
      const tokenState = { token: "" }
      const top = await ociFetchManifest(parsed.registry, parsed.repo, parsed.tag, OCI_ACCEPT, tokenState)
      if (!top.ok || !top.json) {
        const bareDockerHubMissing = !String(imageRef || "").includes("/") && (top.status === 401 || top.status === 404)
        return {
          ...parsed,
          localOnly: bareDockerHubMissing,
          pinMode: bareDockerHubMissing ? "local" : (versionPinned ? "version-tag" : "floating"),
          remoteDigest: "",
          remotePlatformDigest: "",
          availableVersion: localVersion || "",
          updateAvailable: false,
          digestChanged: false,
          checkError: bareDockerHubMissing ? "" : `Registry HTTP ${top.status}`,
        }
      }

      const remoteDigest = top.digest
      let remotePlatformDigest = top.digest
      let configDigest = top.json?.config?.digest || ""
      const manifests = Array.isArray(top.json?.manifests) ? top.json.manifests : null

      if (manifests && manifests.length > 0) {
        const matchArch = arch === "arm64" || arch === "aarch64" ? "arm64" : "amd64"
        const picked =
          manifests.find((m) => m.platform?.os === "linux" && m.platform?.architecture === matchArch) ||
          manifests.find((m) => m.platform?.os === "linux") ||
          manifests[0]
        if (picked?.digest) {
          remotePlatformDigest = String(picked.digest).toLowerCase()
        }
      }

      remote = {
        ts: Date.now(),
        remoteDigest,
        remotePlatformDigest,
        manifests,
        configDigest,
        remoteVersion: "",
      }

      const localSet = new Set(localDigests.map((d) => String(d).toLowerCase()))
      const digestMatches =
        (remoteDigest && localSet.has(remoteDigest)) ||
        (remotePlatformDigest && localSet.has(remotePlatformDigest))

      if (!digestMatches || !localVersion) {
        if (!configDigest && remotePlatformDigest && remotePlatformDigest !== remoteDigest) {
          const plat = await ociFetchManifest(parsed.registry, parsed.repo, remotePlatformDigest, OCI_ACCEPT, tokenState)
          configDigest = plat.json?.config?.digest || ""
        }
        if (configDigest) {
          const blobUrl = validateSafeHttpsUrl(`https://${parsed.registry}/v2/${parsed.repo}/blobs/${configDigest}`).toString()
          const blobRes = await fetchJsonWithTimeout(
            blobUrl,
            tokenState.token ? { headers: { Authorization: `Bearer ${tokenState.token}` } } : {},
            HTTP_TIMEOUT_MS
          )
          const labels = blobRes.data?.config?.Labels || {}
          const v = labels["org.opencontainers.image.version"] || ""
          if (v) remote.remoteVersion = String(v).trim()
        }
      } else {
        remote.remoteVersion = localVersion
      }

      ociCache.set(cacheKey, remote)
    } catch (e) {
      return {
        ...parsed,
        pinMode: versionPinned ? "version-tag" : "floating",
        remoteDigest: "",
        remotePlatformDigest: "",
        availableVersion: localVersion || "",
        updateAvailable: false,
        digestChanged: false,
        checkError: String(e?.message || "Registry-Fehler").slice(-160),
      }
    }
  }

  const localSet = new Set(localDigests.map((d) => String(d).toLowerCase()))
  const digestMatches =
    (remote.remoteDigest && localSet.has(remote.remoteDigest)) ||
    (remote.remotePlatformDigest && localSet.has(remote.remotePlatformDigest))
  const digestChanged = localSet.size > 0 ? !digestMatches : false
  const updateAvailable = !versionPinned && digestChanged

  const shortLocal = localDigests[0] ? localDigests[0].replace(/^sha256:/, "").slice(0, 8) : ""
  const shortRemote = (remote.remoteDigest || remote.remotePlatformDigest || "").replace(/^sha256:/, "").slice(0, 8)

  const resolvedCurrentBase = localVersion || (digestChanged && shortLocal ? `${parsed.tag} (${shortLocal})` : parsed.tag)
  const resolvedAvailBase = remote.remoteVersion || (digestChanged && shortRemote ? `${parsed.tag} (${shortRemote})` : resolvedCurrentBase)
  const sameNonEmptyVer =
    updateAvailable &&
    resolvedCurrentBase &&
    resolvedAvailBase &&
    resolvedCurrentBase === resolvedAvailBase &&
    shortLocal &&
    shortRemote &&
    shortLocal !== shortRemote
  const resolvedCurrent = sameNonEmptyVer ? `${resolvedCurrentBase} (${shortLocal})` : resolvedCurrentBase
  const resolvedAvailable = sameNonEmptyVer ? `${resolvedAvailBase} (${shortRemote})` : resolvedAvailBase

  return {
    ...parsed,
    pinMode: versionPinned ? "version-tag" : "floating",
    remoteDigest: remote.remoteDigest,
    remotePlatformDigest: remote.remotePlatformDigest,
    currentVersion: resolvedCurrent,
    availableVersion: updateAvailable ? resolvedAvailable : resolvedCurrent,
    updateAvailable,
    digestChanged,
    checkError: "",
  }
}

export function buildNetProbeLines() {
  return [
    'echo "###NET"',
    'echo "---IPS"',
    "if command -v ip >/dev/null 2>&1; then",
    "  ip -4 -o addr show scope global 2>/dev/null | awk '{print $2 \"\\t\" $4}' || true",
    "elif command -v ifconfig >/dev/null 2>&1; then",
    "  ifconfig 2>/dev/null | awk '/^[a-zA-Z0-9._-]+:/{ifname=$1; sub(/:$/, \"\", ifname)} /inet [0-9]/{print ifname \"\\t\" $2}' || true",
    "fi",
    'echo "---SERVE"',
    "command -v tailscale >/dev/null 2>&1 && tailscale serve status 2>/dev/null || true",
    'echo "---LISTEN"',
    "command -v ss >/dev/null 2>&1 && ss -tlpn 2>/dev/null | awk 'NR>1 {print $4 \"\\t\" $6}' || true",
  ]
}

export function buildDockerProbeLines({ checkComposePerm = false } = {}) {
  const lines = [
    'echo "###DOCKER"',
    'export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"',
    "if command -v docker >/dev/null 2>&1; then",
    '  echo "HAS_DOCKER=1"',
    '  DOCKER_BIN="$(command -v docker 2>/dev/null || echo docker)"',
    '  printf "DOCKER_BIN=%s\\n" "$DOCKER_BIN"',
    '  echo "---COMPOSE"',
    "  docker compose ls --format json 2>/dev/null || true",
    '  echo "---CONTAINERS"',
    '  ids="$(docker ps -aq 2>/dev/null | tr "\\n" " ")"',
    '  if [ -n "$ids" ]; then',
    "    docker inspect $ids --format '{\"id\":\"{{.Id}}\",\"name\":\"{{.Name}}\",\"state\":\"{{.State.Status}}\",\"running\":{{.State.Running}},\"configImage\":\"{{.Config.Image}}\",\"imageId\":\"{{.Image}}\",\"ports\":{{json .NetworkSettings.Ports}},\"labels\":{{json .Config.Labels}}}' 2>/dev/null || true",
    '    echo "---IMAGES"',
    "    imgIds=\"$(docker inspect $ids --format '{{.Image}}' 2>/dev/null | sort -u | tr '\\n' ' ')\"",
    "    [ -n \"$imgIds\" ] && docker image inspect $imgIds --format '{\"id\":\"{{.Id}}\",\"repoDigests\":{{json .RepoDigests}},\"labels\":{{json .Config.Labels}}}' 2>/dev/null || true",
  ]

  if (checkComposePerm) {
    lines.push(
      '    echo "---FILEPERM"',
      '    echo "HAS_FILEPERM=1"',
      '    raw_cfgs="$(docker inspect $ids --format \'{{index .Config.Labels "com.docker.compose.project.config_files"}}\' 2>/dev/null | tr \',\' \'\\n\' | sort -u)"',
      '    mnt_pairs="$(docker inspect $ids --format \'{{range .Mounts}}{{if eq .Type "bind"}}{{.Destination}}|{{.Source}}{{"\\n"}}{{end}}{{end}}\' 2>/dev/null | sort -u)"',
      '    printf "%s\\n" "$raw_cfgs" | while IFS= read -r cfg; do',
      '      [ -n "$cfg" ] || continue',
      '      if [ -r "$cfg" ]; then',
      '        dir="${cfg%/*}"; envf=""; [ -r "$dir/stack.env" ] && envf="$dir/stack.env"',
      '        printf "OK\\t%s\\t%s\\t%s\\n" "$cfg" "$cfg" "$envf"',
      '      else',
      '        printf "%s\\n" "$mnt_pairs" | while IFS="|" read -r dst src; do',
      '          [ -n "$dst" ] && [ -n "$src" ] || continue',
      '          case "$cfg" in',
      '            "$dst"/*)',
      '              cand="${src}${cfg#"$dst"}"',
      '              if [ -r "$cand" ]; then',
      '                dir="${cand%/*}"; envf=""; [ -r "$dir/stack.env" ] && envf="$dir/stack.env"',
      '                printf "OK\\t%s\\t%s\\t%s\\n" "$cfg" "$cand" "$envf"',
      '                exit 0',
      '              fi',
      '              ;;',
      '          esac',
      '        done',
      '      fi',
      '    done'
    )
  }

  lines.push("  fi", "fi")
  return lines
}

export function parseInnerDocker(raw) {
  if (!raw || !raw.includes("HAS_DOCKER=1")) return null
  const binMatch = raw.match(/^DOCKER_BIN=(.+)$/m)
  const dockerBinRaw = (binMatch?.[1] || "docker").trim()
  const dockerBin = SAFE_DOCKER_BIN_RE.test(dockerBinRaw) ? dockerBinRaw : "docker"

  const composeMatch = raw.match(/---COMPOSE\n([\s\S]*?)(?=\n---CONTAINERS|$)/)
  const contMatch = raw.match(/---CONTAINERS\n([\s\S]*?)(?=\n---IMAGES|$)/)
  const imgMatch = raw.match(/---IMAGES\n([\s\S]*?)(?=\n---FILEPERM|$)/)
  const permMatch = raw.match(/---FILEPERM\n([\s\S]*)$/)

  let composeProjects = []
  const composeRaw = (composeMatch?.[1] || "").trim()
  if (composeRaw.startsWith("[")) {
    try {
      composeProjects = JSON.parse(composeRaw)
    } catch {
      composeProjects = []
    }
  }

  const containers = []
  for (const line of (contMatch?.[1] || "").split("\n")) {
    const s = line.trim()
    if (!s.startsWith("{")) continue
    try {
      const c = JSON.parse(s)
      containers.push({
        id: String(c.id || ""),
        name: String(c.name || "").replace(/^\//, ""),
        state: String(c.state || ""),
        running: Boolean(c.running),
        configImage: String(c.configImage || ""),
        imageId: String(c.imageId || ""),
        ports: c.ports && typeof c.ports === "object" ? c.ports : {},
        labels: c.labels && typeof c.labels === "object" ? c.labels : {},
      })
    } catch {
      // Ungültige Zeile überspringen
    }
  }

  const imagesById = {}
  for (const line of (imgMatch?.[1] || "").split("\n")) {
    const s = line.trim()
    if (!s.startsWith("{")) continue
    try {
      const im = JSON.parse(s)
      if (im.id) {
        imagesById[String(im.id)] = {
          id: String(im.id),
          repoDigests: Array.isArray(im.repoDigests) ? im.repoDigests : [],
          labels: im.labels && typeof im.labels === "object" ? im.labels : {},
        }
      }
    } catch {
      // Ungültige Zeile überspringen
    }
  }

  const permRaw = permMatch?.[1] || ""
  const filePermChecked = permRaw.includes("HAS_FILEPERM=1")
  const filePerm = new Map()
  if (filePermChecked) {
    for (const line of permRaw.split("\n")) {
      if (!line.startsWith("OK\t")) continue
      const [, rawPath, resolvedPath, envFile] = line.split("\t")
      if (rawPath && resolvedPath && !filePerm.has(rawPath)) {
        filePerm.set(rawPath, {
          readable: true,
          resolvedPath: resolvedPath.trim(),
          envFile: String(envFile || "").trim(),
        })
      }
    }
  }

  return { dockerBin, composeProjects, containers, imagesById, filePermChecked, filePerm }
}

export function parseInnerNet(raw, { fallbackLanIp = "" } = {}) {
  const out = { lanIps: [], tailscaleServe: [], listeners: [] }
  if (!raw) {
    if (fallbackLanIp && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(fallbackLanIp) && !/^127\.|^169\.254\.|^0\./.test(fallbackLanIp)) {
      out.lanIps.push(fallbackLanIp)
    }
    return out
  }

  const ipsRaw = raw.match(/---IPS\n([\s\S]*?)(?=\n---SERVE|$)/)?.[1] || ""
  const serveRaw = raw.match(/---SERVE\n([\s\S]*?)(?=\n---LISTEN|$)/)?.[1] || ""
  const listenRaw = raw.match(/---LISTEN\n([\s\S]*)$/)?.[1] || ""

  for (const line of ipsRaw.split("\n")) {
    const [iface, cidr] = line.trim().split(/\s+/)
    const ip = String(cidr || "").split("/")[0]
    if (!iface || !ip) continue
    if (/^(?:lo\d*|docker\d*|br-|veth|virbr|tailscale\d*|tun\d*|tap\d*|hassio|utun\d*|awdl\d*|llw\d*)/.test(iface)) continue
    if (/^127\.|^169\.254\.|^0\./.test(ip)) continue
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip) && !out.lanIps.includes(ip)) {
      out.lanIps.push(ip)
    }
  }

  if (
    out.lanIps.length === 0 &&
    fallbackLanIp &&
    /^[A-Za-z0-9._-]+$/.test(fallbackLanIp) &&
    !/^127\.|^169\.254\.|^0\.|^localhost$/i.test(fallbackLanIp)
  ) {
    out.lanIps.push(fallbackLanIp)
  }

  let currentServeBase = ""
  for (const line of serveRaw.split("\n")) {
    const trimmed = line.trim()
    const baseMatch = trimmed.match(/^(https?:\/\/[A-Za-z0-9._-]+(?::\d+)?)/i)
    if (baseMatch) {
      currentServeBase = baseMatch[1]
      continue
    }
    if (currentServeBase) {
      const targetMatch = trimmed.match(/\|--\s+(\S+)\s+proxy\s+https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)/i)
      if (targetMatch) {
        const path = targetMatch[1] === "/" ? "" : targetMatch[1]
        const targetPort = Number(targetMatch[2])
        if (targetPort > 0) {
          out.tailscaleServe.push({ url: `${currentServeBase}${path}`, targetPort })
        }
      }
    }
  }

  for (const line of listenRaw.split("\n")) {
    const [addrPart, procPart] = line.trim().split("\t")
    if (!addrPart) continue
    const lastColon = addrPart.lastIndexOf(":")
    if (lastColon < 0) continue
    const hostRaw = addrPart.slice(0, lastColon).replace(/^\[|\]$/g, "")
    const port = Number(addrPart.slice(lastColon + 1))
    if (!Number.isInteger(port) || port <= 0 || port > 65535) continue
    const proc = procPart?.match(/\("([^"]+)"/)?.[1] || ""
    const isLoopback = hostRaw === "127.0.0.1" || hostRaw === "::1"
    out.listeners.push({ host: hostRaw, port, proc, isLoopback })
  }

  return out
}

function formatHttpUrl(scheme, host, port) {
  const cleanHost = String(host || "").trim()
  if (!cleanHost) return ""
  const p = Number(port)
  const portSuffix = (scheme === "https" && p === 443) || (scheme === "http" && p === 80) ? "" : `:${p}`
  const candidate = `${scheme}://${cleanHost}${portSuffix}`
  try {
    const u = new URL(candidate)
    if (u.protocol !== "http:" && u.protocol !== "https:") return ""
    return u.toString().replace(/\/$/, "")
  } catch {
    return ""
  }
}

function isWildcardBind(hostIp) {
  return !hostIp || hostIp === "0.0.0.0" || hostIp === "::" || hostIp === "*"
}

function isLoopbackBind(hostIp) {
  return hostIp === "127.0.0.1" || hostIp === "::1" || hostIp === "localhost"
}

export function collectAppUrls(entries, net) {
  if (!net) return []
  const tsUrls = []
  const httpsUrls = []
  const httpUrls = []
  const primaryLanIp = net.lanIps?.[0] || ""
  const serveByPort = new Map()
  for (const s of net.tailscaleServe || []) {
    if (!serveByPort.has(s.targetPort)) serveByPort.set(s.targetPort, [])
    serveByPort.get(s.targetPort).push(s.url)
  }

  for (const e of entries) {
    if (!e.hostPort || NON_HTTP_PORTS.has(e.hostPort)) continue
    if (e.isLoopback) {
      for (const tsUrl of serveByPort.get(e.hostPort) || []) {
        if (!tsUrls.includes(tsUrl)) tsUrls.push(tsUrl)
      }
      continue
    }
    const targetHost = isWildcardBind(e.hostIp) ? primaryLanIp : e.hostIp
    if (!targetHost || targetHost.includes(":")) continue
    const url = formatHttpUrl(e.isTls ? "https" : "http", targetHost, e.hostPort)
    if (!url) continue
    if (e.isTls) {
      if (!httpsUrls.includes(url)) httpsUrls.push(url)
    } else if (!httpUrls.includes(url)) {
      httpUrls.push(url)
    }
  }

  return [...tsUrls, ...httpsUrls, ...httpUrls].slice(0, 8)
}

export function extractDockerAppUrls(containers, net, { onlyRunning = true } = {}) {
  const activeContainers = onlyRunning ? containers.filter((c) => c.running) : containers
  const entries = []
  for (const c of activeContainers) {
    for (const [containerSpec, bindings] of Object.entries(c.ports || {})) {
      if (!Array.isArray(bindings) || bindings.length === 0) continue
      const cPort = Number(String(containerSpec).split("/")[0])
      if (NON_HTTP_PORTS.has(cPort)) continue

      for (const b of bindings) {
        const hostIp = String(b?.HostIp || "").trim()
        const hostPort = Number(b?.HostPort || 0)
        if (hostIp === "::" && bindings.some((other) => other?.HostIp === "0.0.0.0" && Number(other?.HostPort) === hostPort)) {
          continue
        }
        entries.push({
          hostIp,
          hostPort,
          isLoopback: isLoopbackBind(hostIp),
          isTls: hostPort === 443 || hostPort === 8443 || hostPort === 9443 || cPort === 443,
        })
      }
    }
  }
  return collectAppUrls(entries, net)
}

export function extractHelperAppUrls(net) {
  if (!net) return []
  const entries = (net.listeners || [])
    .filter((l) => !(l.proc && NON_APP_PROCESS_RE.test(l.proc)))
    .map((l) => ({
      hostIp: l.host,
      hostPort: l.port,
      isLoopback: l.isLoopback,
      isTls: l.port === 443 || l.port === 8443 || l.port === 9443,
    }))
  return collectAppUrls(entries, net)
}

function isInternalBuilderContainer(c) {
  const name = String(c?.name || "")
  const img = String(c?.configImage || "")
  return /^buildx_buildkit/i.test(name) || /^moby\/buildkit(?:[:@]|$)/i.test(img)
}

function pickPrimaryComposeContainer(containers, projectName) {
  const projLower = String(projectName || "").toLowerCase()
  const isInfra = (c) => {
    const img = c.configImage.toLowerCase()
    const nm = c.name.toLowerCase()
    return INFRA_IMAGE_HINTS.some((h) => img.includes(`/${h}`) || img.startsWith(`${h}:`) || nm.endsWith(`-${h}`) || nm.endsWith(`_${h}`))
  }
  return (
    containers.find((c) => !isInfra(c) && c.name.toLowerCase().includes(`${projLower}_server`)) ||
    containers.find((c) => !isInfra(c) && c.name.toLowerCase().includes(`${projLower}-server`)) ||
    containers.find((c) => !isInfra(c) && (c.labels["org.opencontainers.image.version"] || c.name.toLowerCase().includes(projLower))) ||
    containers.find((c) => !isInfra(c)) ||
    containers[0]
  )
}

export function buildDockerAppWorkQueue(
  docker,
  net,
  { arch = "amd64", force = false, baseFields = {}, targetApps, targetQueue }
) {
  if (!docker || !Array.isArray(docker.containers) || docker.containers.length === 0) return

  const visibleContainers = docker.containers.filter((c) => !isInternalBuilderContainer(c))
  if (visibleContainers.length === 0) return

  const composeGroups = new Map()
  const standalone = []
  for (const c of visibleContainers) {
    const proj = String(c.labels["com.docker.compose.project"] || "").trim()
    if (proj) {
      if (!composeGroups.has(proj)) composeGroups.set(proj, [])
      composeGroups.get(proj).push(c)
    } else {
      standalone.push(c)
    }
  }

  const composeMap = new Map()
  for (const p of docker.composeProjects || []) {
    if (p?.Name) composeMap.set(String(p.Name), String(p.ConfigFiles || ""))
  }

  for (const [project, containers] of composeGroups.entries()) {
    const cfgRaw =
      containers.map((c) => c.labels["com.docker.compose.project.config_files"]).find(Boolean) ||
      composeMap.get(project) ||
      ""
    const rawUnique = [
      ...new Set(
        String(cfgRaw)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      ),
    ]

    let unreadableCompose = false
    const composeEnvFiles = []
    const resolvedCandidates = []
    for (const rawPath of rawUnique) {
      if (docker.filePermChecked && docker.filePerm instanceof Map) {
        const perm = docker.filePerm.get(rawPath)
        if (perm?.readable) {
          resolvedCandidates.push(perm.resolvedPath)
          if (perm.envFile && SAFE_PATH_RE.test(perm.envFile) && !composeEnvFiles.includes(perm.envFile)) {
            composeEnvFiles.push(perm.envFile)
          }
        } else {
          unreadableCompose = true
        }
      } else {
        resolvedCandidates.push(rawPath)
      }
    }

    const composeFiles = [
      ...new Set(
        resolvedCandidates.filter((p) => SAFE_PATH_RE.test(p) && !p.includes("..") && /\.(ya?ml)$/i.test(p))
      ),
    ]

    targetQueue.push(async () => {
      const primary = pickPrimaryComposeContainer(containers, project)
      const svcChecks = await Promise.all(
        containers.map(async (c) => {
          const imgObj = docker.imagesById[c.imageId] || {}
          const localDigests = extractDigestList(imgObj.repoDigests, c.imageId)
          const localVersion = String(
            c.labels["org.opencontainers.image.version"] ||
            imgObj.labels?.["org.opencontainers.image.version"] ||
            ""
          ).trim()
          const oci = await checkOciImageStatus(c.configImage, {
            localDigests,
            repoDigests: imgObj.repoDigests || [],
            composeProject: project,
            localVersion,
            arch,
            force,
          })
          return {
            name: String(c.labels["com.docker.compose.service"] || c.name),
            containerName: c.name,
            image: c.configImage,
            running: c.running,
            pinMode: oci.pinMode,
            currentVersion: oci.currentVersion || localVersion || oci.tag || "",
            availableVersion: oci.availableVersion || "",
            updateAvailable: oci.updateAvailable,
            checkError: oci.checkError,
            urls: extractDockerAppUrls([c], net, { onlyRunning: true }),
          }
        })
      )

      const primarySvc = svcChecks.find((s) => s.containerName === primary.name) || svcChecks[0]
      const updatedSvc = svcChecks.find((s) => s.updateAvailable) || null
      const anyRunning = containers.some((c) => c.running)
      const hasFloating = svcChecks.some((s) => s.pinMode === "floating")
      const allLocal = svcChecks.every((s) => s.pinMode === "local")
      const allPinned = !allLocal && !hasFloating

      let updateNote = ""
      if (composeFiles.length === 0) {
        updateNote = unreadableCompose ? "Compose-Datei auf dem Host nicht lesbar" : "Compose-Pfad nicht gefunden"
      } else if (allLocal) {
        updateNote = "Lokales Image ohne Registry-Upstream"
      } else if (allPinned) {
        updateNote = "Fixierte Versionen in Compose-Datei"
      }

      const checkErrors = svcChecks.map((s) => s.checkError).filter(Boolean)
      const rawTitleLabel = String(primary.labels["org.opencontainers.image.title"] || "").trim()
      const genericTitle = /^baseimage/i.test(rawTitleLabel)
      const useImageTitle =
        Boolean(rawTitleLabel) &&
        !genericTitle &&
        (containers.length === 1 || rawTitleLabel.toLowerCase().includes(project.toLowerCase()))
      const titleLabel = useImageTitle ? rawTitleLabel : project

      targetApps.push({
        id: `compose:${project}`,
        ...baseFields,
        name: prettifyName(titleLabel),
        sourceType: "docker-compose",
        running: anyRunning,
        composeProject: SAFE_COMPOSE_PROJECT_RE.test(project) ? project : "",
        composeFiles,
        composeEnvFiles,
        dockerBin: docker.dockerBin || "docker",
        urls: extractDockerAppUrls(containers, net, { onlyRunning: true }),
        currentVersion: formatVersionDisplay(primarySvc?.currentVersion || ""),
        availableVersion: formatVersionDisplay(
          updatedSvc
            ? (primarySvc?.updateAvailable ? primarySvc.availableVersion : updatedSvc.availableVersion)
            : (primarySvc?.availableVersion || primarySvc?.currentVersion || "")
        ),
        updateAvailable: Boolean(updatedSvc),
        updateSupported: composeFiles.length > 0 && hasFloating,
        updateNote,
        checkError: checkErrors[0] || "",
        services: svcChecks,
      })
    })
  }

  for (const c of standalone) {
    targetQueue.push(async () => {
      const imgObj = docker.imagesById[c.imageId] || {}
      const localDigests = extractDigestList(imgObj.repoDigests, c.imageId)
      const localVersion = String(
        c.labels["org.opencontainers.image.version"] ||
        imgObj.labels?.["org.opencontainers.image.version"] ||
        ""
      ).trim()
      const oci = await checkOciImageStatus(c.configImage, {
        localDigests,
        repoDigests: imgObj.repoDigests || [],
        localVersion,
        arch,
        force,
      })
      targetApps.push({
        id: `docker:${c.name}`,
        ...baseFields,
        name: prettifyName(c.labels["org.opencontainers.image.title"] || c.name),
        sourceType: "docker-container",
        running: c.running,
        urls: extractDockerAppUrls([c], net, { onlyRunning: true }),
        currentVersion: formatVersionDisplay(oci.currentVersion || localVersion || oci.tag || ""),
        availableVersion: formatVersionDisplay(oci.availableVersion || ""),
        updateAvailable: oci.updateAvailable,
        updateSupported: false,
        updateNote: "Einzelcontainer ohne Compose-Datei",
        checkError: oci.checkError || "",
      })
    })
  }
}

export function buildDockerComposeShellCommand(app) {
  const files = validateComposeFiles(app.composeFiles)
  const envFiles = validateComposeEnvFiles(app.composeEnvFiles || [])
  const proj = String(app?.composeProject || "").trim()
  if (proj && !SAFE_COMPOSE_PROJECT_RE.test(proj)) {
    throw new Error("Ungültiger Compose-Projektname")
  }
  const dBinRaw = String(app?.dockerBin || "docker").trim() || "docker"
  const dBin = SAFE_DOCKER_BIN_RE.test(dBinRaw) ? dBinRaw : "docker"

  const args = []
  if (proj) args.push(`-p ${shellQuote(proj)}`)
  for (const ef of envFiles) args.push(`--env-file ${shellQuote(ef)}`)
  for (const f of files) args.push(`-f ${shellQuote(f)}`)
  const argStr = args.join(" ")
  const composeCmd = `${dBin === "docker" ? "docker" : shellQuote(dBin)} compose ${argStr}`

  return {
    innerCommand: `export LC_ALL=C PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"; ${composeCmd} pull && ${composeCmd} up -d`,
    label: "docker compose pull && up -d",
  }
}

export function streamShellCommand(cmd, args, { onLog = null, timeoutMs = 300000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] })
    let tail = ""
    let killedByTimeout = false
    const timer = setTimeout(() => {
      killedByTimeout = true
      child.kill("SIGTERM")
    }, timeoutMs)

    const pushChunk = (buf) => {
      const cleaned = stripAnsi(buf.toString("utf8"))
      tail = (tail + cleaned).slice(-4000)
      for (const rawLine of cleaned.split(/\r?\n|\r/)) {
        const line = rawLine.trimEnd()
        if (!line.trim()) continue
        if (/^perl: warning:|^\s*(LANGUAGE|LC_ALL|LANG)\s*=|setlocale: LC_ALL:/i.test(line)) continue
        onLog?.({ typ: "log", line })
      }
    }

    child.stdout.on("data", pushChunk)
    child.stderr.on("data", pushChunk)
    child.on("error", (err) => {
      clearTimeout(timer)
      resolve({ code: 1, tail: String(err?.message || "Befehl fehlgeschlagen").slice(-200) })
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      if (killedByTimeout) {
        resolve({ code: 124, tail: "Zeitüberschreitung nach 5 Minuten" })
      } else {
        resolve({ code: code ?? 1, tail })
      }
    })
  })
}
