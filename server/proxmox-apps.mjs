// Dynamische App-Erkennung & Update-Steuerung für Proxmox-LXCs:
// Erkennt Docker-/Compose-Stacks sowie Proxmox-Helper-Scripts (`community-scripts`),
// prüft installierte vs. verfügbare Versionen dynamisch über OCI-Registries bzw.
// GitHub/Community-Scripts-Metadaten und führt Updates kontrolliert über `pct exec` aus.

import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { getProxmoxConfig, proxmoxSshArgs } from "./proxmox.mjs"
import {
  APP_ID_RE,
  SAFE_PATH_RE,
  VERSION_STRING_RE,
  buildDockerAppWorkQueue,
  buildDockerComposeShellCommand,
  buildDockerProbeLines,
  buildNetProbeLines,
  checkOciImageStatus,
  clearOciCache,
  compareVersions,
  extractHelperAppUrls,
  fetchJsonWithTimeout,
  formatVersionDisplay,
  isDisallowedHost,
  isVersionPinnedTag,
  parseImageRef,
  parseInnerDocker,
  parseInnerNet,
  prettifyName,
  shellQuote,
  splitSection,
  streamShellCommand,
  validateComposeFiles,
} from "./docker-apps.mjs"

export {
  checkOciImageStatus,
  compareVersions,
  isVersionPinnedTag,
  parseImageRef,
  shellQuote,
  validateComposeFiles,
}

const run = promisify(execFile)

const VMID_RE = /^\d{1,7}$/
const SAFE_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i
const SAFE_GH_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/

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

const CACHE_TTL_APPS_MS = 5 * 60 * 1000
const CACHE_TTL_HELPER_META_MS = 30 * 60 * 1000
const CACHE_TTL_GH_MS = 15 * 60 * 1000
const HTTP_TIMEOUT_MS = 4500

const helperMetaCache = new Map()
const ghReleaseCache = new Map()
const appsCache = new Map()
const activeUpdates = new Set()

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
  try {
    const parsed = new URL(u)
    if (parsed.protocol !== "https:" || isDisallowedHost(parsed.hostname)) return fallback
  } catch {
    return fallback
  }
  return u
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
    "  (",
    '    out="$PROBE_TMP/$vid.txt"',
    "    {",
    '      echo "###GUEST_START $vid"',
    "      timeout 12 pct exec \"$vid\" -- sh -s <<'__VARDLO_PROBE__'",
    "export LC_ALL=C",
    'echo "###OS"',
    "grep -E '^(ID|PRETTY_NAME|VERSION_ID)=' /etc/os-release 2>/dev/null || true",
    ...buildNetProbeLines(),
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
    ...buildDockerProbeLines(),
    "__VARDLO_PROBE__",
    '      echo "###GUEST_END $vid"',
    '    } > "$out"',
    "  ) &",
    "done",
    "wait",
    'for f in "$PROBE_TMP"/*.txt; do [ -f "$f" ] && cat "$f"; done',
    'echo "###END"',
  ].filter(Boolean).join("\n")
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

export async function buildProxmoxAppsModel(parsedGuests, { cfg = null, force = false } = {}) {
  const apps = []
  const workQueue = []

  for (const guest of parsedGuests) {
    // 1. Docker / Compose Apps
    if (guest.docker && guest.docker.containers.length > 0) {
      buildDockerAppWorkQueue(guest.docker, guest.net, {
        arch: guest.arch,
        force,
        baseFields: {
          vmid: guest.vmid,
          guestName: guest.name,
          guestRunning: guest.running,
        },
        targetApps: apps,
        targetQueue: workQueue,
      })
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
  clearOciCache()
  ghReleaseCache.clear()
}

export function buildAppUpdateCommand(app) {
  const vmid = Number(app?.vmid)
  if (!Number.isInteger(vmid) || vmid <= 0) throw new Error("Ungültige VMID")

  if (app.sourceType === "docker-compose") {
    const { innerCommand, label } = buildDockerComposeShellCommand(app)
    return {
      command: `LC_ALL=C pct exec ${vmid} -- sh -c ${shellQuote(innerCommand)}`,
      label,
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

    const exitRes = await streamShellCommand("ssh", [...sshTarget, command], { onLog })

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
