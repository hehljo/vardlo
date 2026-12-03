// Messung des lokalen Hosts (VPS). Dieselben Quellen und dieselben
// Fallen wie vps-status.sh — die Erkenntnisse von dort gelten hier
// genauso, weil es dieselben Kernel-Schnittstellen sind.
//
// Bewusst KEIN Aufruf von vps-status.sh: das Skript rendert Text fuer ein
// Terminal, und dessen Ausgabe wieder zu zerlegen waere ein Parser auf
// einem Layout, das sich bei jeder Aenderung verschiebt. Gemeinsam ist
// die Quelle (/proc, cgroup), nicht das Format.

import { readFile, readdir } from "node:fs/promises"
import { execFile } from "node:child_process"
import { promisify } from "node:util"

const run = promisify(execFile)

// Gruppen-Erkennung — identisch zu MCP_RE / DEV_RE im Skript.
const MCP_RE =
  /(chrome-devtools-mcp|notebooklm-mcp|playwright-mcp|context7-mcp|@upstash\/context7|mcp-server|npm exec .*mcp)/
const DEV_RE =
  /(node_modules\/\.bin\/vite|next-server|nodemon|webpack|tsx\/dist|--test-coverage|npm run dev)/
const AGENT_RE = /^(claude|codex)$/

// Was nie gestoppt werden darf. Die Sperre gehoert an die AUSFUEHRUNG,
// nicht an die Anzeige — sonst haengt sie an der Oberflaeche und ein
// direkter API-Aufruf umgeht sie.
export const PROTECT_CT = /(supabase.*_db|supabase-db|.*postgres.*|.*_kong_|supabase-kong)/
export const PROTECT_CMD = /(dockerd|containerd|systemd|sshd|tailscaled|nginx: master)/

const kb = (n) => Math.round(n / 1024)

async function readOr(path, fallback = "") {
  try {
    return await readFile(path, "utf8")
  } catch {
    return fallback
  }
}

// PPID aus /proc/<pid>/status, NICHT aus stat.
//
// In stat ist das zweite Feld der Prozessname in Klammern und darf
// Leerzeichen enthalten: bei "npm exec notebooklm" steht dort
// "(npm exec notebo)" — drei Felder statt einem. Feld 4 ist dann der
// Namensrest, nicht die PPID. Belegt am 29.08.2026 am Terminal-Skript,
// wo dieselbe Zeile an drei Stellen stand und die Elternkette an jedem
// npm-Wrapper still abbrach.
function ppidFrom(status) {
  const m = status.match(/^PPid:\s+(\d+)/m)
  return m ? Number(m[1]) : 0
}

export async function readMeminfo() {
  const t = await readOr("/proc/meminfo")
  const g = (k) => {
    const m = t.match(new RegExp(`^${k}:\\s+(\\d+)`, "m"))
    return m ? Number(m[1]) : 0
  }
  const memTotal = g("MemTotal"),
    memAvail = g("MemAvailable")
  const swapTotal = g("SwapTotal"),
    swapFree = g("SwapFree")
  return {
    ramTotalMb: kb(memTotal),
    ramUsedMb: kb(memTotal - memAvail),
    ramAvailMb: kb(memAvail),
    swapTotalMb: kb(swapTotal),
    swapUsedMb: kb(swapTotal - swapFree),
  }
}

// Echte CPU-Auslastung ueber ein Messfenster — NICHT aus loadavg
// abgeleitet. Die Load zaehlt auch Prozesse, die auf Platte warten, und
// ist ein Mittel ueber Minuten: nach dem Beenden eines Dauerlaeufers
// zeigt sie noch lange hohe Werte, obwohl die CPU frei ist.
export async function readCpu(windowMs = 700) {
  const sample = async () => {
    const line = (await readOr("/proc/stat")).split("\n")[0].split(/\s+/).slice(1).map(Number)
    const total = line.slice(0, 8).reduce((a, b) => a + b, 0)
    const iowait = line[4] || 0
    return { total, idle: (line[3] || 0) + iowait, iowait }
  }
  const a = await sample()
  await new Promise((r) => setTimeout(r, windowMs))
  const b = await sample()
  const dt = b.total - a.total,
    di = b.idle - a.idle,
    dw = b.iowait - a.iowait
  const cores = (await readOr("/proc/cpuinfo")).split("\n").filter((l) => l.startsWith("processor")).length || 1
  const load = (await readOr("/proc/loadavg")).split(/\s+/).slice(0, 3).map(Number)
  return {
    cores,
    busyPct: dt > 0 ? Math.max(0, Math.min(100, Math.round(((dt - di) / dt) * 100))) : 0,
    load1: load[0] || 0,
    load5: load[1] || 0,
    load15: load[2] || 0,
    // IO-Wait getrennt ausweisen: auf einem NAS ist das der eigentliche
    // Engpass, und eine Load von 25 bei 70% Wartezeit bedeutet etwas
    // voellig anderes als 25 bei voller Rechenlast.
    ioWaitPct: dt > 0 ? Math.max(0, Math.min(100, Math.round((dw / dt) * 100))) : 0,
  }
}

// Container-PIDs vorab: sie stehen auch in /proc und wuerden sonst
// zweimal zaehlen — einmal ueber die cgroup, einmal als Einzelprozess.
async function containerPids() {
  const inCt = new Set()
  for (const base of ["/sys/fs/cgroup/system.slice", "/sys/fs/cgroup/docker"]) {
    let entries = []
    try {
      entries = await readdir(base)
    } catch {
      continue
    }
    for (const e of entries) {
      if (!e.startsWith("docker-") && base.endsWith("system.slice")) continue
      const procs = await readOr(`${base}/${e}/cgroup.procs`)
      for (const p of procs.split("\n")) if (p.trim()) inCt.add(Number(p.trim()))
    }
  }
  return inCt
}

export async function readDocker() {
  let out
  try {
    ;({ stdout: out } = await run("docker", ["ps", "--format", "{{.ID}}\t{{.Names}}"], { timeout: 10000 }))
  } catch {
    return [] // Docker nicht da oder nicht erreichbar — kein Fehler, nur leer.
  }
  const rows = []
  const slice = await readdir("/sys/fs/cgroup/system.slice").catch(() => [])
  for (const line of out.trim().split("\n")) {
    if (!line) continue
    const [id, name] = line.split("\t")
    // `docker ps` liefert die KURZE ID (12 Zeichen), der cgroup-Pfad die
    // LANGE (64). Direktes Verketten schlaegt deshalb immer fehl und die
    // gesamte Docker-Gruppe bleibt leer — 2,3 GB Swap unsichtbar, waehrend
    // dieselben Container unter "uebrige" mitliefen.
    const dir = slice.find((d) => d.startsWith(`docker-${id}`))
    if (!dir) continue
    const base = `/sys/fs/cgroup/system.slice/${dir}`
    const swap = Number((await readOr(`${base}/memory.swap.current`, "0")).trim()) || 0
    const rss = Number((await readOr(`${base}/memory.current`, "0")).trim()) || 0
    rows.push({
      kind: "docker",
      id,
      name,
      rssMb: Math.round(rss / 1048576),
      swapMb: Math.round(swap / 1048576),
      protected: PROTECT_CT.test(name),
    })
  }
  return rows
}

// pid -> ppid für ALLE Prozesse, ungefiltert. Wird gebraucht, um
// Elternketten zu verfolgen, die durch schlanke Zwischenprozesse laufen.
export async function readAllParents() {
  const map = new Map()
  const dirs = (await readdir("/proc").catch(() => [])).filter((d) => /^\d+$/.test(d))
  for (const d of dirs) {
    const st = await readOr(`/proc/${d}/status`)
    if (st) map.set(Number(d), ppidFrom(st))
  }
  return map
}

export async function readProcesses() {
  const inCt = await containerPids()
  const dirs = (await readdir("/proc").catch(() => [])).filter((d) => /^\d+$/.test(d))
  const rows = []

  for (const d of dirs) {
    const pid = Number(d)
    if (inCt.has(pid)) continue
    const status = await readOr(`/proc/${d}/status`)
    if (!status) continue
    const name = (status.match(/^Name:\s+(.+)/m) || [, ""])[1]
    const rss = Number((status.match(/^VmRSS:\s+(\d+)/m) || [, 0])[1])
    const swap = Number((status.match(/^VmSwap:\s+(\d+)/m) || [, 0])[1])
    if (rss + swap < 8192) continue

    const cmd = (await readOr(`/proc/${d}/cmdline`)).replace(/\0/g, " ").trim() || name
    const cwd = await run("readlink", [`/proc/${d}/cwd`], { timeout: 2000 })
      .then((r) => r.stdout.trim())
      .catch(() => "")

    let group = "other"
    let label = name
    if (AGENT_RE.test(name)) {
      group = "agent"
      label = name === "claude" ? "Claude" : "Codex"
    } else if (MCP_RE.test(cmd)) {
      group = "mcp"
      label = (cmd.match(MCP_RE) || [""])[0].replace(/.*\//, "").split(" ")[0] || "mcp"
    } else if (DEV_RE.test(cmd)) {
      group = "dev"
      label = cmd.split(" ")[0].replace(/.*\//, "")
    }

    let ageH = 0
    try {
      const st = await import("node:fs/promises").then((m) => m.stat(`/proc/${d}`))
      ageH = Math.round((Date.now() - st.mtimeMs) / 3600000)
    } catch {}

    rows.push({
      kind: "proc",
      pid,
      ppid: ppidFrom(status),
      name,
      group,
      label,
      project: cwd.split("/").pop() || "",
      cmd: cmd.slice(0, 120),
      rssMb: kb(rss),
      swapMb: kb(swap),
      ageH,
      protected: PROTECT_CMD.test(cmd),
    })
  }
  return rows
}

// tmux-Index. Auf diesem Host laufen ZWEI tmux-Server (root und ubuntu);
// `tmux ls` als root meldet nur den eigenen. Die Sockets sind die
// verlaessliche Quelle.
export async function readTmux() {
  const sessions = new Map() // name -> {owner, sock, attached, panePids[]}
  let socks = []
  try {
    const dirs = await readdir("/tmp")
    socks = dirs.filter((d) => d.startsWith("tmux-")).map((d) => `/tmp/${d}/default`)
  } catch {
    return []
  }
  for (const sock of socks) {
    const owner = await run("stat", ["-c", "%U", sock], { timeout: 3000 })
      .then((r) => r.stdout.trim())
      .catch(() => null)
    if (!owner) continue
    const panes = await run("sudo", ["-u", owner, "tmux", "-S", sock, "list-panes", "-a", "-F", "#{session_name}\t#{pane_pid}"], { timeout: 8000 })
      .then((r) => r.stdout)
      .catch(() => "")
    const ls = await run("sudo", ["-u", owner, "tmux", "-S", sock, "ls"], { timeout: 8000 })
      .then((r) => r.stdout)
      .catch(() => "")
    const attached = new Set(
      ls.split("\n").filter((l) => l.includes("(attached)")).map((l) => l.split(":")[0])
    )
    for (const line of panes.split("\n")) {
      if (!line.trim()) continue
      const [sname, ppid] = line.split("\t")
      if (!sessions.has(sname))
        sessions.set(sname, { name: sname, owner, sock, attached: attached.has(sname), panePids: [] })
      sessions.get(sname).panePids.push(Number(ppid))
    }
  }
  return [...sessions.values()]
}

export async function readVolumes() {
  try {
    const { stdout } = await run("df", ["-PB1", "-l"], { timeout: 5000 })
    const byDevice = new Map()
    for (const line of stdout.split("\n").slice(1)) {
      if (!line.trim()) continue
      const p = line.trim().split(/\s+/)
      if (p.length < 6) continue
      const [device, totalRaw, usedRaw, , , ...mountParts] = p
      const mount = mountParts.join(" ")
      if (!device.startsWith("/dev/") || /^\/dev\/loop/.test(device)) continue
      if (mount === "/boot" || mount === "/boot/efi" || mount.startsWith("/var/lib/docker/")) continue
      const total = Number(totalRaw)
      const used = Number(usedRaw)
      if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(used)) continue
      const prev = byDevice.get(device)
      if (!prev || mount.length < prev.mount.length) {
        byDevice.set(device, {
          device,
          mount,
          totalMb: Math.round(total / 1048576),
          usedMb: Math.round(used / 1048576),
          pct: Math.round((used / total) * 100),
        })
      }
    }
    return [...byDevice.values()].sort((a, b) => a.mount.localeCompare(b.mount))
  } catch {
    return []
  }
}

// Alles zusammen, inklusive der Gegenrechnung.
export async function snapshot() {
  const [mem, cpu, docker, procs, tmux, volumes] = await Promise.all([
    readMeminfo(),
    readCpu(),
    readDocker(),
    readProcesses(),
    readTmux(),
    readVolumes(),
  ])

  // Vollständige Elterntabelle ÜBER ALLE Prozesse — auch die kleinen,
  // die aus procs herausgefiltert wurden. Sie sind die Zwischenglieder
  // der Kette.
  const allParents = await readAllParents()

  const groups = {}
  const add = (g, rss, swap) => {
    groups[g] ??= { swapMb: 0, rssMb: 0, count: 0 }
    groups[g].swapMb += swap
    groups[g].rssMb += rss
    groups[g].count++
  }
  for (const p of procs) add(p.group, p.rssMb, p.swapMb)
  for (const c of docker) add("docker", c.rssMb, c.swapMb)

  const known = Object.values(groups).reduce((a, g) => a + g.swapMb, 0)
  const rest = mem.swapUsedMb - known

  // Der Rest-Posten ist die eigentliche Pruefung, kein Schoenheitsfehler.
  // Bleibt er gross, fehlt eine Gruppe; wird er negativ, zaehlt etwas
  // doppelt. Beides gehoert ausgewiesen statt geglaettet — sonst meldet
  // die Oberflaeche eine Aufteilung, die nicht stimmt, und niemand kann
  // es merken.
  return {
    host: "vps",
    ts: Date.now(),
    mem,
    cpu,
    groups,
    unassignedMb: rest,
    unassignedPct: mem.swapUsedMb > 0 ? Math.round((rest / mem.swapUsedMb) * 100) : 0,
    docker,
    volumes,
    processes: procs,
    // Speicher je tmux-Session = Summe aller Prozesse darunter. Ohne die
    // Zahl wählt man blind: eine Session kann 20 MB oder 800 MB halten,
    // und genau das entscheidet, ob sich das Schliessen lohnt. Auf der
    // Kachel stand vorher "geschätzt 0 MB".
    tmux: tmux.map((t) => {
      let rssMb = 0, swapMb = 0, count = 0
      const panes = new Set(t.panePids)
      for (const p of procs) {
        let q = p.ppid, d = 0
        // 12 Ebenen: die Kette bash->sudo->sudo->bash->claude braucht
        // schon vier, mit npx-Wrappern wird sie länger. Zu kurz gewählt
        // meldet einen Prozess fälschlich als sessionlos.
        //
        // Und die Kette MUSS über allParents laufen, nicht über die
        // gefilterte Prozessliste: dort stehen nur Prozesse über 8 MB,
        // die Zwischenglieder (sudo, bash) fallen heraus und die Kette
        // bricht am ersten schlanken Glied ab. Gemessen: elf von zwölf
        // Sessions meldeten dadurch 0 MB.
        while (q > 1 && d < 12) {
          if (panes.has(q)) { rssMb += p.rssMb; swapMb += p.swapMb; count++; break }
          q = allParents.get(q) ?? 0
          d++
        }
      }
      return { name: t.name, owner: t.owner, attached: t.attached, panes: t.panePids.length, rssMb, swapMb, count }
    }),
  }
}
