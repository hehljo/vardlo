// Dynamische App-Erkennung & Update-Steuerung für Proxmox-LXCs:
// Erkennt Docker-/Compose-Stacks sowie Proxmox-Helper-Scripts (`community-scripts`),
// prüft installierte vs. verfügbare Versionen dynamisch über OCI-Registries bzw.
// GitHub/Community-Scripts-Metadaten und führt Updates kontrolliert über `pct exec` aus.

import { execFile, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { promisify } from "node:util"
import { getProxmoxConfig, proxmoxSshArgs } from "./proxmox.mjs"

const run = promisify(execFile)

const VMID_RE = /^\d{1,7}$/
const APP_ID_RE = /^[A-Za-z0-9._:-]{1,120}$/
const SAFE_PATH_RE = /^\/[A-Za-z0-9._/-]+$/
const SAFE_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i
const SAFE_GH_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/
const VERSION_STRING_RE = /^[vV]?\d+\.\d+(?:[._+-][A-Za-z0-9._-]+)*$/

const OS_SLUGS = new Set([
  "debian",
  "ubuntu",
  "alpine",
  "rockylinux",
  "almalinux",
  "fedora",
  "archlinux",
  "devuan",
])

const INFRA_IMAGE_HINTS = [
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

const NON_HTTP_PORTS = new Set([
  22, 25, 53, 111, 135, 139, 445, 587, 993, 995, 1433, 2019, 3306, 3389, 5432, 5433, 5672, 6379, 9092, 11211, 27017,
])
const NON_APP_PROCESS_RE = /^(?:sshd|master|systemd-resolve|rpcbind|docker-proxy|tailscaled|exim4|postfix|chronyd|ntpd)$/i

const OCI_ACCEPT = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ")

const CACHE_TTL_APPS_MS = 5 * 60 * 1000
const CACHE_TTL_OCI_MS = 15 * 60 * 1000
const CACHE_TTL_HELPER_META_MS = 30 * 60 * 1000
const CACHE_TTL_GH_MS = 15 * 60 * 1000
const HTTP_TIMEOUT_MS = 4500

const ociCache = new Map()
const helperMetaCache = new Map()
const ghReleaseCache = new Map()
const appsCache = new Map()
const activeUpdates = new Set()

const ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, "g")
function stripAnsi(text) {
  return String(text || "").replace(ANSI_RE, "")
}

export function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`
}

function isDisallowedHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "")
  if (!h || h === "localhost" || h.endsWith(".local")) return true
  if (h === "::1" || h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd")) return true
  if (/^127\./.test(h) || /^169\.254\./.test(h) || /^0\./.test(h)) return true
  return false
}

function validateSafeHttpsUrl(rawUrl) {
  let u
  try {
    u = new URL(String(rawUrl || "").trim())
  } catch {
    throw new Error("Ungültige URL")
  }
  if (u.protocol !== "https:" || isDisallowedHost(u.hostname)) {
    throw new Error("Nicht erlaubte Ziel-URL")
  }
  return u
}

export function normalizeCommunityBaseUrl(rawUrl) {
  const fallback = "https://raw.githubusercontent.com/community-scripts/ProxmoxVE/main"
  let u = String(rawUrl || "").trim().replace(/\/+$/, "")
  if (!u) return fallback
  if (u.includes("//git.community-scripts.org/")) {
    const tail = u.split("//git.community-scripts.org/")[1] || ""
    u = `https://raw.githubusercontent.com/${tail}`
      .replace(/\/raw\/branch\//, "/")
      .replace(/\/raw\/tag\//, "/")
      .replace(/\/raw\/commit\//, "/")
  }
  if (!u.startsWith("https://raw.githubusercontent.com/community-scripts/")) {
    return fallback
  }
  return u
}

export function validateComposeFiles(files) {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error("Keine Compose-Konfigurationsdatei gefunden")
  }
  const clean = []
  for (const raw of files) {
    const p = String(raw || "").trim()
    if (!SAFE_PATH_RE.test(p) || p.includes("..") || !/\.(ya?ml)$/i.test(p)) {
      throw new Error("Ungültiger Compose-Dateipfad")
    }
    clean.push(p)
  }
  return clean
}

export function validateProxmoxAppActionInput({ vmid, appId }) {
  const idStr = String(vmid ?? "").trim()
  const aId = String(appId || "").trim()
  if (!VMID_RE.test(idStr) || Number(idStr) <= 0) {
    throw new Error("Ungültige VMID")
  }
  if (!APP_ID_RE.test(aId) || aId.startsWith("-")) {
    throw new Error("Ungültige App-ID")
  }
  return { vmid: Number(idStr), appId: aId }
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

export function parseHelperScriptMeta(scriptText, slug, fallbackName = "") {
  const txt = String(scriptText || "")
  const appMatch = txt.match(/^\s*APP=["']([^"'\n]+)["']/m)
  const ghHeaderMatch = txt.match(/^#\s*.*Github:\s*https:\/\/github\.com\/([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)/im)
  const ghFuncMatch = txt.match(/(?:fetch_and_deploy_gh_release|check_for_gh_release)\s+["']?[^"'\s]+["']?\s+["']([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)["']/m)
  const ghCandidate = ghHeaderMatch?.[1] || ghFuncMatch?.[1] || ""
  const githubRepo = SAFE_GH_REPO_RE.test(ghCandidate) ? ghCandidate : ""
  const uiOnly = /can only be updated via the user interface/i.test(txt)
  const selfUpdateMatch = txt.match(/(\/[A-Za-z0-9._/-]+)\s+--update\b/)
  const selfUpdateBin = selfUpdateMatch?.[1] && SAFE_PATH_RE.test(selfUpdateMatch[1]) ? selfUpdateMatch[1] : ""

  return {
    slug: String(slug || ""),
    appName: appMatch?.[1]?.trim() || fallbackName || slug,
    githubRepo,
    uiOnly,
    selfUpdateBin,
  }
}

function prettifyName(raw) {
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

function extractDigestList(repoDigests, imageId) {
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

export function buildProxmoxAppsProbeScript(onlyVmid = null) {
  const filterVmid = onlyVmid ? String(Number(onlyVmid)) : ""
  return [
    "export LC_ALL=C",
    'echo "###START"',
    'echo "###PCTLIST"',
    "pct list 2>/dev/null || true",
    'echo "###CONFS"',
    "for f in /etc/pve/lxc/*.conf; do",
    '  [ -f "$f" ] || continue',
    '  vid="${f##*/}"; vid="${vid%.conf}"',
    filterVmid ? `  [ "$vid" = "${filterVmid}" ] || continue` : "",
    '  hn="$(grep -m1 "^hostname:" "$f" 2>/dev/null | sed "s/^hostname:[[:space:]]*//")"',
    '  tg="$(grep -m1 "^tags:" "$f" 2>/dev/null | sed "s/^tags:[[:space:]]*//")"',
    '  os="$(grep -m1 "^ostype:" "$f" 2>/dev/null | sed "s/^ostype:[[:space:]]*//")"',
    '  ar="$(grep -m1 "^arch:" "$f" 2>/dev/null | sed "s/^arch:[[:space:]]*//")"',
    '  cs="$(grep -oE "community-scripts\\.org/scripts/[a-zA-Z0-9._-]+" "$f" 2>/dev/null | head -n1 | sed "s|.*/||")"',
    '  ct="$(grep -m1 "<h2" "$f" 2>/dev/null | sed -E "s/<[^>]+>//g; s/^#[[:space:]]*//; s/[[:space:]]+LXC$//; s/%3A/:/g")"',
    '  printf "CONF\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n" "$vid" "$ar" "$hn" "$tg" "$os" "$cs" "$ct"',
    "done",
    'PROBE_TMP="$(mktemp -d /tmp/vardlo_pve_XXXXXX)"',
    'trap \'rm -rf "$PROBE_TMP"\' EXIT',
    'for vid in $(pct list 2>/dev/null | awk \'NR>1 && $2=="running" {print $1}\'); do',
    filterVmid ? `  [ "$vid" = "${filterVmid}" ] || continue` : "",
    '  (',
    '    out="$PROBE_TMP/$vid.txt"',
    '    {',
    '      echo "###GUEST_START $vid"',
    "      timeout 12 pct exec \"$vid\" -- sh -s <<'__VARDLO_PROBE__'",
    "export LC_ALL=C",
    'echo "###OS"',
    "grep -E '^(ID|PRETTY_NAME|VERSION_ID)=' /etc/os-release 2>/dev/null || true",
    'echo "###NET"',
    'echo "---IPS"',
    "ip -4 -o addr show scope global 2>/dev/null | awk '{print $2 \"\\t\" $4}' || true",
    'echo "---SERVE"',
    "command -v tailscale >/dev/null 2>&1 && tailscale serve status 2>/dev/null || true",
    'echo "---LISTEN"',
    "ss -tlpn 2>/dev/null | awk 'NR>1 {print $4 \"\\t\" $6}' || true",
    'echo "###HELPER"',
    "if [ -f /usr/bin/update ]; then",
    '  echo "HAS_UPDATE=1"',
    "  grep -E '^(export[[:space:]]+)?(SCRIPT_SLUG|UPDATE_SCRIPT_NAME|COMMUNITY_SCRIPTS_URL|COMMUNITY_SCRIPTS_CORE_URL)=' /usr/bin/update 2>/dev/null | head -n 10 || true",
    "  grep -oE 'https://[^\"'\"'\"' )]+/ct/[A-Za-z0-9._-]+\\.sh' /usr/bin/update 2>/dev/null | head -n 1 | sed 's/^/LEGACY_URL=/' || true",
    "  if grep -qE '(SCRIPT_SLUG|UPDATE_SCRIPT_NAME)=\"?(debian|ubuntu|alpine|rockylinux|almalinux|fedora|archlinux|devuan)\"?' /usr/bin/update 2>/dev/null; then",
    "    UPG=0",
    "    if command -v apt-get >/dev/null 2>&1; then",
    '      UPG="$(apt-get -s upgrade 2>/dev/null | grep -c "^Inst " || true)"',
    "    elif command -v apk >/dev/null 2>&1; then",
    '      UPG="$(apk version -l "<" 2>/dev/null | wc -l || true)"',
    "    fi",
    '    echo "UPGRADABLE=${UPG:-0}"',
    "  fi",
    "  for vf in /var/cache/app-versions/*_version.txt /opt/*_version.txt /opt/*/VERSION /opt/*/version.txt; do",
    '    [ -f "$vf" ] || continue',
    '    val="$(head -n 1 "$vf" 2>/dev/null | tr -d "\\r" | cut -c1-64)"',
    '    [ -n "$val" ] && printf "VERFILE\\t%s\\t%s\\n" "$vf" "$val"',
    "  done",
    "  for df in /root/.*; do",
    '    [ -f "$df" ] || continue',
    '    bn="${df##*/}"',
    '    case "$bn" in .|..|.bashrc|.profile|.bash_profile|.bash_history|.bash_logout|.hushlogin|.wget-hsts|.lesshst|.viminfo|.selected_editor|.motd_shown|.install-*.log) continue ;; esac',
    '    sz="$(wc -c < "$df" 2>/dev/null || echo 999)"',
    '    [ "${sz:-999}" -gt 0 ] && [ "${sz:-999}" -le 64 ] || continue',
    '    val="$(head -n 1 "$df" 2>/dev/null | tr -d "\\r")"',
    "    if printf '%s' \"$val\" | grep -qE '^[vV]?[0-9]+\\.[0-9]+([.+-][A-Za-z0-9._-]+)?$'; then",
    '      printf "VERFILE\\t%s\\t%s\\n" "$df" "$val"',
    "    fi",
    "  done",
    "fi",
    'echo "###DOCKER"',
    "if command -v docker >/dev/null 2>&1; then",
    '  echo "HAS_DOCKER=1"',
    '  echo "---COMPOSE"',
    "  docker compose ls --format json 2>/dev/null || true",
    '  echo "---CONTAINERS"',
    '  ids="$(docker ps -aq 2>/dev/null | tr "\\n" " ")"',
    '  if [ -n "$ids" ]; then',
    "    docker inspect $ids --format '{\"id\":\"{{.Id}}\",\"name\":\"{{.Name}}\",\"state\":\"{{.State.Status}}\",\"running\":{{.State.Running}},\"configImage\":\"{{.Config.Image}}\",\"imageId\":\"{{.Image}}\",\"ports\":{{json .NetworkSettings.Ports}},\"labels\":{{json .Config.Labels}}}' 2>/dev/null || true",
    '    echo "---IMAGES"',
    "    imgIds=\"$(docker inspect $ids --format '{{.Image}}' 2>/dev/null | sort -u | tr '\\n' ' ')\"",
    "    [ -n \"$imgIds\" ] && docker image inspect $imgIds --format '{\"id\":\"{{.Id}}\",\"repoDigests\":{{json .RepoDigests}},\"labels\":{{json .Config.Labels}}}' 2>/dev/null || true",
    "  fi",
    "fi",
    "__VARDLO_PROBE__",
    '      echo "###GUEST_END $vid"',
    '    } > "$out"',
    '  ) &',
    "done",
    "wait",
    'for f in "$PROBE_TMP"/*.txt; do [ -f "$f" ] && cat "$f"; done',
    'echo "###END"',
  ].filter(Boolean).join("\n")
}

function splitSection(text, name) {
  const re = new RegExp(`###${name}\\n([\\s\\S]*?)(?=\\n###|$)`)
  const m = text.match(re)
  return m ? m[1].trim() : ""
}

function parseInnerHelper(raw) {
  if (!raw || !raw.includes("HAS_UPDATE=1")) return null
  const out = {
    hasUpdateScript: true,
    slug: "",
    scriptName: "",
    baseUrl: "",
    coreUrl: "",
    legacyUrl: "",
    upgradableCount: null,
    versionFiles: [],
  }
  for (const line of raw.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed) continue
    if (trimmed.startsWith("UPGRADABLE=")) {
      out.upgradableCount = Math.max(0, Number(trimmed.slice(11)) || 0)
      continue
    }
    if (trimmed.startsWith("VERFILE\t")) {
      const [, path, value] = trimmed.split("\t")
      if (path && value && VERSION_STRING_RE.test(value.trim())) {
        out.versionFiles.push({ path: path.trim(), value: value.trim() })
      }
      continue
    }
    const clean = trimmed.replace(/^export\s+/, "")
    const eq = clean.indexOf("=")
    if (eq < 0) continue
    const k = clean.slice(0, eq).trim()
    const v = clean.slice(eq + 1).trim().replace(/^["']|["']$/g, "")
    if (k === "SCRIPT_SLUG") out.slug = v
    else if (k === "UPDATE_SCRIPT_NAME") out.scriptName = v
    else if (k === "COMMUNITY_SCRIPTS_URL") out.baseUrl = v
    else if (k === "COMMUNITY_SCRIPTS_CORE_URL") out.coreUrl = v
    else if (k === "LEGACY_URL") out.legacyUrl = v
  }
  if (!out.scriptName && out.legacyUrl) {
    const m = out.legacyUrl.match(/\/ct\/([A-Za-z0-9._-]+)\.sh/)
    if (m) out.scriptName = m[1]
  }
  if (!out.slug) out.slug = out.scriptName
  return out
}

function parseInnerDocker(raw) {
  if (!raw || !raw.includes("HAS_DOCKER=1")) return null
  const composeMatch = raw.match(/---COMPOSE\n([\s\S]*?)(?=\n---CONTAINERS|$)/)
  const contMatch = raw.match(/---CONTAINERS\n([\s\S]*?)(?=\n---IMAGES|$)/)
  const imgMatch = raw.match(/---IMAGES\n([\s\S]*)$/)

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

  return { composeProjects, containers, imagesById }
}

function parseInnerNet(raw) {
  const out = { lanIps: [], tailscaleServe: [], listeners: [] }
  if (!raw) return out

  const ipsRaw = raw.match(/---IPS\n([\s\S]*?)(?=\n---SERVE|$)/)?.[1] || ""
  const serveRaw = raw.match(/---SERVE\n([\s\S]*?)(?=\n---LISTEN|$)/)?.[1] || ""
  const listenRaw = raw.match(/---LISTEN\n([\s\S]*)$/)?.[1] || ""

  for (const line of ipsRaw.split("\n")) {
    const [iface, cidr] = line.trim().split(/\s+/)
    const ip = String(cidr || "").split("/")[0]
    if (!iface || !ip) continue
    if (/^(?:lo|docker\d*|br-|veth|virbr|tailscale\d*|tun\d*|tap\d*)/.test(iface)) continue
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip) && !out.lanIps.includes(ip)) {
      out.lanIps.push(ip)
    }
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
    const hostRaw = addrPart.slice(0, lastColon).replace(/^\[|\]$/g, "").split("%")[0]
    const port = Number(addrPart.slice(lastColon + 1))
    if (!Number.isInteger(port) || port <= 0 || port > 65535) continue
    const proc = procPart?.match(/\("([^"]+)"/)?.[1] || ""
    const isLoopback = hostRaw === "127.0.0.1" || hostRaw === "::1"
    out.listeners.push({ host: hostRaw, port, proc, isLoopback })
  }

  return out
}

function parseInnerOs(raw) {
  const out = { id: "", prettyName: "", versionId: "", upgradableCount: 0 }
  for (const line of String(raw || "").split("\n")) {
    const t = line.trim()
    if (t.startsWith("ID=")) out.id = t.slice(3).replace(/^["']|["']$/g, "")
    else if (t.startsWith("PRETTY_NAME=")) out.prettyName = t.slice(12).replace(/^["']|["']$/g, "")
    else if (t.startsWith("VERSION_ID=")) out.versionId = t.slice(11).replace(/^["']|["']$/g, "")
    else if (t.startsWith("UPGRADABLE=")) out.upgradableCount = Math.max(0, Number(t.slice(11)) || 0)
  }
  return out
}

export function parseProxmoxAppsProbe(stdout) {
  const text = String(stdout || "")
  const startIdx = text.indexOf("###START")
  if (startIdx < 0 || !text.includes("###END")) {
    throw new Error("Unvollständige App-Antwort von Proxmox")
  }
  const body = text.slice(startIdx)

  const pctStatus = new Map()
  for (const line of splitSection(body, "PCTLIST").split("\n")) {
    const parts = line.trim().split(/\s+/)
    if (parts.length >= 2 && VMID_RE.test(parts[0])) {
      pctStatus.set(Number(parts[0]), {
        vmid: Number(parts[0]),
        status: parts[1],
        running: parts[1] === "running",
        name: parts.length >= 3 ? parts[parts.length - 1] : `CT ${parts[0]}`,
      })
    }
  }

  const guests = new Map()
  for (const line of splitSection(body, "CONFS").split("\n")) {
    if (!line.startsWith("CONF\t")) continue
    const [, vidStr, arch, hostname, tagsRaw, ostype, helperSlugFromConf, helperTitleFromConf] = line.split("\t")
    if (!VMID_RE.test(vidStr || "")) continue
    const vmid = Number(vidStr)
    const p = pctStatus.get(vmid)
    guests.set(vmid, {
      vmid,
      arch: (arch || "amd64").trim(),
      name: (hostname || p?.name || `CT ${vmid}`).trim(),
      running: p ? p.running : false,
      status: p ? p.status : "unknown",
      tags: String(tagsRaw || "").split(";").map((s) => s.trim()).filter(Boolean),
      ostype: (ostype || "").trim(),
      helperSlugFromConf: (helperSlugFromConf || "").trim(),
      helperTitleFromConf: (helperTitleFromConf || "").trim(),
      os: null,
      helper: null,
      docker: null,
    })
  }

  const guestRe = /###GUEST_START (\d+)\n([\s\S]*?)\n###GUEST_END \1/g
  let m
  while ((m = guestRe.exec(body)) !== null) {
    const vmid = Number(m[1])
    const chunk = m[2]
    const g = guests.get(vmid) || {
      vmid,
      arch: "amd64",
      name: pctStatus.get(vmid)?.name || `CT ${vmid}`,
      running: true,
      status: "running",
      tags: [],
      ostype: "",
      helperSlugFromConf: "",
      helperTitleFromConf: "",
    }
    g.os = parseInnerOs(splitSection(chunk, "OS"))
    g.net = parseInnerNet(splitSection(chunk, "NET"))
    g.helper = parseInnerHelper(splitSection(chunk, "HELPER"))
    if (g.helper?.upgradableCount != null) g.os.upgradableCount = g.helper.upgradableCount
    g.docker = parseInnerDocker(splitSection(chunk, "DOCKER"))
    guests.set(vmid, g)
  }

  return [...guests.values()].sort((a, b) => a.vmid - b.vmid)
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = HTTP_TIMEOUT_MS) {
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

      let remoteDigest = top.digest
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

      // Config-Blob nur abrufen, wenn sich der Digest unterscheidet oder lokal keine Version bekannt ist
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

  const resolvedCurrent = localVersion || (digestChanged && shortLocal ? `${parsed.tag} (${shortLocal})` : parsed.tag)
  const resolvedAvailable = remote.remoteVersion || (digestChanged && shortRemote ? `${parsed.tag} (${shortRemote})` : resolvedCurrent)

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

async function fetchHelperMeta(slug, scriptName, baseUrl, fallbackTitle, force = false) {
  const cleanSlug = SAFE_SLUG_RE.test(slug) ? slug : ""
  const cleanName = SAFE_SLUG_RE.test(scriptName) ? scriptName : cleanSlug
  if (!cleanSlug && !cleanName) return null

  const normBase = normalizeCommunityBaseUrl(baseUrl)
  const cacheKey = `${normBase}:${cleanSlug}:${cleanName}`
  const cached = !force ? helperMetaCache.get(cacheKey) : null
  if (cached && Date.now() - cached.ts < CACHE_TTL_HELPER_META_MS) return cached.value

  const infoUrl = `https://community-scripts.org/api/update-info?slug=${encodeURIComponent(cleanSlug || cleanName)}`
  const ctUrl = `${normBase}/ct/${encodeURIComponent(cleanName || cleanSlug)}.sh`

  const [infoRes, ctRes] = await Promise.all([
    fetchJsonWithTimeout(infoUrl, { headers: { Accept: "application/json" } }, HTTP_TIMEOUT_MS).catch(() => null),
    fetch(ctUrl, { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) }).then(async (r) => (r.ok ? await r.text() : "")).catch(() => ""),
  ])

  const info = infoRes?.ok && infoRes.data ? infoRes.data : {}
  const parsed = parseHelperScriptMeta(ctRes, cleanSlug || cleanName, info.name || fallbackTitle)

  // Falls ct/<slug>.sh kein Repo nennt, optional install/<slug>-install.sh auf *_gh_release prüfen
  if (!parsed.githubRepo && cleanName) {
    const instUrl = `${normBase}/install/${encodeURIComponent(cleanName)}-install.sh`
    const instTxt = await fetch(instUrl, { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) })
      .then(async (r) => (r.ok ? await r.text() : ""))
      .catch(() => "")
    if (instTxt) {
      const instParsed = parseHelperScriptMeta(instTxt, cleanSlug || cleanName, parsed.appName)
      if (instParsed.githubRepo) parsed.githubRepo = instParsed.githubRepo
    }
  }

  const value = {
    ...parsed,
    appName: info.name || parsed.appName || fallbackTitle || cleanSlug,
    state: String(info.state || "active"),
    stateMessage: String(info.message || ""),
    websiteUpdateable: info.updateable !== false,
  }
  helperMetaCache.set(cacheKey, { ts: Date.now(), value })
  return value
}

async function fetchGithubLatestRelease(repo, force = false) {
  if (!SAFE_GH_REPO_RE.test(repo)) return { version: "", error: "" }
  const cached = !force ? ghReleaseCache.get(repo) : null
  if (cached && Date.now() - cached.ts < CACHE_TTL_GH_MS) return cached.value

  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "Vardlo-Proxmox-AppCheck/1.0",
  }
  try {
    let res = await fetchJsonWithTimeout(`https://api.github.com/repos/${repo}/releases/latest`, { headers })
    let tag = ""
    if (res.ok && res.data?.tag_name) {
      tag = String(res.data.tag_name).trim()
    } else if (res.status === 404) {
      res = await fetchJsonWithTimeout(`https://api.github.com/repos/${repo}/tags?per_page=1`, { headers })
      if (res.ok && Array.isArray(res.data) && res.data[0]?.name) {
        tag = String(res.data[0].name).trim()
      }
    }
    const value = tag
      ? { version: tag, error: "" }
      : { version: "", error: res.status === 403 ? "GitHub-Rate-Limit" : "" }
    ghReleaseCache.set(repo, { ts: Date.now(), value })
    return value
  } catch (e) {
    return { version: "", error: String(e?.message || "GitHub-Abruf fehlgeschlagen").slice(-120) }
  }
}

async function readHelperSelfVersion(cfg, vmid, binPath) {
  if (!SAFE_PATH_RE.test(binPath)) return ""
  const sshTarget = proxmoxSshArgs(cfg)
  try {
    const r = await run(
      "ssh",
      [...sshTarget, `LC_ALL=C timeout 3 pct exec ${Number(vmid)} -- ${shellQuote(binPath)} --version 2>/dev/null || true`],
      { timeout: 10000, maxBuffer: 64 * 1024 }
    )
    const m = String(r.stdout || "").match(/[vV]?\d+\.\d+(?:\.\d+)*(?:-[A-Za-z0-9._-]+)?/)
    return m ? m[0] : ""
  } catch {
    return ""
  }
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

function collectAppUrls(entries, net) {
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

  return [...tsUrls, ...httpsUrls, ...httpUrls].slice(0, 3)
}

function extractDockerAppUrls(containers, net) {
  const entries = []
  for (const c of containers) {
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

function extractHelperAppUrls(net) {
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

function formatVersionDisplay(ver) {
  const s = String(ver || "").trim()
  if (!s) return ""
  if (/^\d+\.\d+/.test(s)) return `v${s}`
  return s
}

export async function buildProxmoxAppsModel(parsedGuests, { cfg = null, force = false } = {}) {
  const apps = []
  const workQueue = []

  for (const guest of parsedGuests) {
    // 1. Docker / Compose Apps (nur bei laufenden LXCs sichtbar)
    if (guest.docker && guest.docker.containers.length > 0) {
      const composeGroups = new Map()
      const standalone = []

      for (const c of guest.docker.containers) {
        const proj = String(c.labels["com.docker.compose.project"] || "").trim()
        if (proj) {
          if (!composeGroups.has(proj)) composeGroups.set(proj, [])
          composeGroups.get(proj).push(c)
        } else {
          standalone.push(c)
        }
      }

      const composeMap = new Map()
      for (const p of guest.docker.composeProjects || []) {
        if (p?.Name) composeMap.set(String(p.Name), String(p.ConfigFiles || ""))
      }

      for (const [project, containers] of composeGroups.entries()) {
        const cfgRaw =
          containers.map((c) => c.labels["com.docker.compose.project.config_files"]).find(Boolean) ||
          composeMap.get(project) ||
          ""
        const composeFiles = String(cfgRaw)
          .split(",")
          .map((s) => s.trim())
          .filter((p) => SAFE_PATH_RE.test(p) && /\.(ya?ml)$/i.test(p))

        workQueue.push(async () => {
          const primary = pickPrimaryComposeContainer(containers, project)
          const svcChecks = await Promise.all(
            containers.map(async (c) => {
              const imgObj = guest.docker.imagesById[c.imageId] || {}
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
                arch: guest.arch,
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
          if (composeFiles.length === 0) updateNote = "Compose-Pfad nicht gefunden"
          else if (allLocal) updateNote = "Lokales Image ohne Registry-Upstream"
          else if (allPinned) updateNote = "Fixierte Versionen in Compose-Datei"

          const checkErrors = svcChecks.map((s) => s.checkError).filter(Boolean)
          const rawTitleLabel = String(primary.labels["org.opencontainers.image.title"] || "").trim()
          const useImageTitle =
            Boolean(rawTitleLabel) &&
            (containers.length === 1 || rawTitleLabel.toLowerCase().includes(project.toLowerCase()))
          const titleLabel = useImageTitle ? rawTitleLabel : project

          apps.push({
            id: `compose:${project}`,
            vmid: guest.vmid,
            guestName: guest.name,
            guestRunning: guest.running,
            name: prettifyName(titleLabel),
            sourceType: "docker-compose",
            running: anyRunning,
            composeFiles,
            urls: extractDockerAppUrls(containers, guest.net),
            currentVersion: formatVersionDisplay(primarySvc?.currentVersion || ""),
            availableVersion: formatVersionDisplay(
              updatedSvc
                ? (primarySvc?.updateAvailable ? primarySvc.availableVersion : updatedSvc.availableVersion)
                : (primarySvc?.availableVersion || primarySvc?.currentVersion || "")
            ),
            updateAvailable: Boolean(updatedSvc) && composeFiles.length > 0,
            updateSupported: composeFiles.length > 0 && hasFloating,
            updateNote,
            checkError: checkErrors[0] || "",
            services: svcChecks,
          })
        })
      }

      for (const c of standalone) {
        workQueue.push(async () => {
          const imgObj = guest.docker.imagesById[c.imageId] || {}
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
            arch: guest.arch,
            force,
          })
          apps.push({
            id: `docker:${c.name}`,
            vmid: guest.vmid,
            guestName: guest.name,
            guestRunning: guest.running,
            name: prettifyName(c.labels["org.opencontainers.image.title"] || c.name),
            sourceType: "docker-container",
            running: c.running,
            urls: extractDockerAppUrls([c], guest.net),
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

    // 2. Proxmox Helper Scripts (`community-scripts`)
    const helperSlug = guest.helper?.slug || guest.helperSlugFromConf || ""
    if (helperSlug || guest.helper?.hasUpdateScript) {
      const effectiveSlug = helperSlug || guest.helper?.scriptName || guest.name.toLowerCase()
      const scriptName = guest.helper?.scriptName || effectiveSlug
      const isBaseOs = OS_SLUGS.has(effectiveSlug.toLowerCase())

      if (isBaseOs) {
        const upgCount = guest.os?.upgradableCount ?? 0
        const osLabel = guest.helperTitleFromConf || guest.os?.prettyName || prettifyName(effectiveSlug)
        const osVer = guest.os?.versionId ? `${guest.os.id || ""} ${guest.os.versionId}`.trim() : (guest.os?.prettyName || "")
        apps.push({
          id: `helper-os:${effectiveSlug}`,
          vmid: guest.vmid,
          guestName: guest.name,
          guestRunning: guest.running,
          name: osLabel,
          sourceType: "helper-os",
          slug: effectiveSlug,
          running: guest.running,
          currentVersion: osVer || (guest.running ? "—" : ""),
          availableVersion: guest.running ? (upgCount > 0 ? `+${upgCount} Pakete` : osVer || "Aktuell") : "",
          updateAvailable: guest.running && upgCount > 0,
          updateSupported: guest.running,
          updateNote: guest.running ? "" : "Container ist gestoppt",
          checkError: "",
        })
      } else {
        workQueue.push(async () => {
          const meta = await fetchHelperMeta(
            effectiveSlug,
            scriptName,
            guest.helper?.baseUrl || "",
            guest.helperTitleFromConf || guest.name,
            force
          )

          let installedVer = ""
          let versionFilePath = ""
          const verFiles = guest.helper?.versionFiles || []
          if (verFiles.length > 0) {
            const preferred =
              verFiles.find((f) => f.path.toLowerCase().includes(effectiveSlug.toLowerCase())) ||
              verFiles.find((f) => f.path.includes("/var/cache/app-versions/")) ||
              verFiles[0]
            installedVer = preferred.value
            versionFilePath = preferred.path
          }

          if (guest.running && meta?.selfUpdateBin && cfg) {
            const liveBinVer = await readHelperSelfVersion(cfg, guest.vmid, meta.selfUpdateBin)
            if (liveBinVer) installedVer = liveBinVer
          }

          let availableVer = ""
          let ghError = ""
          if (meta?.githubRepo) {
            const rel = await fetchGithubLatestRelease(meta.githubRepo, force)
            availableVer = rel.version
            ghError = rel.error
          }

          const hasBothVersions = Boolean(installedVer && availableVer)
          const updateAvailable = hasBothVersions ? compareVersions(installedVer, availableVer) < 0 : false

          let sourceType = "helper-script"
          let updateSupported = guest.running && Boolean(guest.helper?.hasUpdateScript)
          let updateNote = ""

          if (!guest.running) {
            updateSupported = false
            updateNote = "Container ist gestoppt"
          } else if (meta?.state === "deleted") {
            updateSupported = false
            updateNote = meta.stateMessage || "Helper-Script wurde upstream entfernt"
          } else if (meta?.uiOnly && meta?.selfUpdateBin) {
            sourceType = "helper-self-update"
            updateSupported = true
          } else if (meta?.uiOnly && !meta?.selfUpdateBin) {
            updateSupported = false
            updateNote = "Update nur über die App-Oberfläche möglich"
          }

          apps.push({
            id: `helper:${effectiveSlug}`,
            vmid: guest.vmid,
            guestName: guest.name,
            guestRunning: guest.running,
            name: meta?.appName || guest.helperTitleFromConf || prettifyName(effectiveSlug),
            sourceType,
            slug: effectiveSlug,
            scriptName,
            selfUpdateBin: meta?.selfUpdateBin || "",
            versionFilePath,
            osId: guest.os?.id || "",
            running: guest.running,
            urls: guest.running ? extractHelperAppUrls(guest.net) : [],
            currentVersion: formatVersionDisplay(installedVer),
            availableVersion: formatVersionDisplay(availableVer),
            updateAvailable,
            updateSupported,
            updateNote,
            checkError: ghError,
          })
        })
      }
    }
  }

  await Promise.all(workQueue.map((fn) => fn()))
  apps.sort((a, b) => {
    if (a.vmid !== b.vmid) return a.vmid - b.vmid
    if (a.updateAvailable !== b.updateAvailable) return a.updateAvailable ? -1 : 1
    return a.name.localeCompare(b.name)
  })
  return apps
}

export async function discoverProxmoxApps({ force = false, onlyVmid = null } = {}) {
  const cfg = await getProxmoxConfig()
  if (!cfg.enabled) {
    return { enabled: false, lockedOff: cfg.lockedOff, reachable: false, apps: [], ts: Date.now() }
  }
  if (!cfg.host) {
    return { enabled: true, reachable: false, apps: [], ts: Date.now(), error: "Proxmox-Host nicht konfiguriert" }
  }

  const cacheKey = onlyVmid ? `vmid:${onlyVmid}` : "all"
  if (!force) {
    const hit = appsCache.get(cacheKey)
    if (hit && Date.now() - hit.ts < CACHE_TTL_APPS_MS) {
      return hit.value
    }
  }

  let sshTarget
  try {
    sshTarget = proxmoxSshArgs(cfg)
  } catch (e) {
    return { enabled: true, reachable: false, apps: [], ts: Date.now(), error: e.message }
  }

  try {
    const r = await run("ssh", [...sshTarget, buildProxmoxAppsProbeScript(onlyVmid)], {
      timeout: 30000,
      maxBuffer: 8 * 1024 * 1024,
    })
    const parsedGuests = parseProxmoxAppsProbe(r.stdout)
    const apps = await buildProxmoxAppsModel(parsedGuests, { cfg, force })
    const result = {
      enabled: true,
      reachable: true,
      ts: Date.now(),
      apps,
    }
    appsCache.set(cacheKey, { ts: Date.now(), value: result })
    return result
  } catch (e) {
    const msg = String(e?.stderr || e?.message || "App-Erkennung fehlgeschlagen").trim().slice(-200)
    return { enabled: true, reachable: false, apps: [], ts: Date.now(), error: msg }
  }
}

export function invalidateProxmoxAppsCache() {
  appsCache.clear()
  ociCache.clear()
  ghReleaseCache.clear()
}

export function buildAppUpdateCommand(app) {
  const vmid = Number(app?.vmid)
  if (!Number.isInteger(vmid) || vmid <= 0) throw new Error("Ungültige VMID")

  if (app.sourceType === "docker-compose") {
    const files = validateComposeFiles(app.composeFiles)
    const fArgs = files.map((f) => `-f ${shellQuote(f)}`).join(" ")
    const inner = `export LC_ALL=C; docker compose ${fArgs} pull && docker compose ${fArgs} up -d`
    return {
      command: `LC_ALL=C pct exec ${vmid} -- sh -c ${shellQuote(inner)}`,
      label: `docker compose pull && up -d`,
    }
  }

  if (app.sourceType === "helper-self-update") {
    const bin = String(app.selfUpdateBin || "").trim()
    if (!SAFE_PATH_RE.test(bin)) throw new Error("Ungültiger Updater-Pfad")
    const vf = String(app.versionFilePath || "").trim()
    const syncVer =
      vf && SAFE_PATH_RE.test(vf)
        ? `; v=$(${shellQuote(bin)} --version 2>/dev/null | grep -oE '[0-9]+\\.[0-9]+(\\.[0-9]+)*' | head -n1); [ -n "$v" ] && printf '%s\\n' "$v" > ${shellQuote(vf)}`
        : ""
    const inner = `export LC_ALL=C; ${shellQuote(bin)} --update${syncVer}`
    return {
      command: `LC_ALL=C pct exec ${vmid} -- sh -c ${shellQuote(inner)}`,
      label: `${bin} --update`,
    }
  }

  if (app.sourceType === "helper-script") {
    const inner = "export LC_ALL=C PHS_SILENT=1 UNATTENDED=1 MODE=default var_external_installer=yes TERM=dumb; bash /usr/bin/update"
    return {
      command: `LC_ALL=C pct exec ${vmid} -- sh -c ${shellQuote(inner)}`,
      label: "Proxmox Helper Script (/usr/bin/update)",
    }
  }

  if (app.sourceType === "helper-os") {
    const isAlpine = String(app.osId || "").toLowerCase() === "alpine"
    const inner = isAlpine
      ? "export LC_ALL=C; apk update && apk upgrade"
      : "export LC_ALL=C DEBIAN_FRONTEND=noninteractive; apt-get update && apt-get upgrade -y"
    return {
      command: `LC_ALL=C pct exec ${vmid} -- sh -c ${shellQuote(inner)}`,
      label: isAlpine ? "apk upgrade" : "apt-get upgrade",
    }
  }

  throw new Error("App-Typ unterstützt kein automatisches Update")
}

export async function runProxmoxAppUpdate({ vmid, appId }, onLog = null) {
  const cfg = await getProxmoxConfig()
  if (!cfg.enabled) throw new Error("Proxmox-Modul ist deaktiviert")
  if (!cfg.allowActions) throw new Error("Steuerung von VMs/Containern ist in den Proxmox-Einstellungen gesperrt")
  if (!cfg.host) throw new Error("Proxmox-Host ist nicht konfiguriert")

  const checked = validateProxmoxAppActionInput({ vmid, appId })
  const lockKey = `${checked.vmid}:${checked.appId}`
  if (activeUpdates.has(lockKey)) {
    throw new Error("Für diese App läuft bereits ein Update")
  }

  activeUpdates.add(lockKey)
  try {
    const probe = await discoverProxmoxApps({ force: true, onlyVmid: checked.vmid })
    if (!probe.reachable) {
      throw new Error(probe.error || "Proxmox-Container nicht erreichbar")
    }
    const targetApp = probe.apps.find((a) => a.vmid === checked.vmid && a.id === checked.appId)
    if (!targetApp) {
      throw new Error("App wurde auf diesem Container nicht gefunden")
    }
    if (!targetApp.guestRunning) {
      throw new Error("Container ist gestoppt — bitte zuerst starten")
    }
    if (!targetApp.updateSupported) {
      throw new Error(targetApp.updateNote || "Automatisches Update wird für diese App nicht unterstützt")
    }

    const sshTarget = proxmoxSshArgs(cfg)
    const { command, label } = buildAppUpdateCommand(targetApp)
    onLog?.({ typ: "info", line: `Starte ${targetApp.name} (${label})…` })

    const exitRes = await new Promise((resolve) => {
      const child = spawn("ssh", [...sshTarget, command], { stdio: ["ignore", "pipe", "pipe"] })
      let tail = ""
      let killedByTimeout = false
      const timer = setTimeout(() => {
        killedByTimeout = true
        child.kill("SIGTERM")
      }, 300000)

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
        resolve({ code: 1, tail: String(err?.message || "SSH-Fehler").slice(-200) })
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

    if (exitRes.code !== 0) {
      const reason = exitRes.tail.trim().split("\n").slice(-3).join(" · ").slice(-200) || `Exit-Code ${exitRes.code}`
      return { ok: false, app: targetApp, reason, output: exitRes.tail }
    }

    if (/can only be updated via the user interface/i.test(exitRes.tail)) {
      return {
        ok: false,
        app: targetApp,
        reason: "Dieses Helper-Script verlangt ein Update über die App-Oberfläche",
        output: exitRes.tail,
      }
    }

    invalidateProxmoxAppsCache()
    const refreshed = await discoverProxmoxApps({ force: true, onlyVmid: checked.vmid }).catch(() => null)
    const updatedApp = refreshed?.apps?.find((a) => a.vmid === checked.vmid && a.id === checked.appId) || targetApp

    return {
      ok: true,
      app: updatedApp,
      previousVersion: targetApp.currentVersion,
      output: exitRes.tail,
    }
  } finally {
    activeUpdates.delete(lockKey)
  }
}
