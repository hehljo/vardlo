// Alles, was etwas VERAENDERT: Prozesse beenden, Container stoppen,
// tmux-Sessions schliessen — lokal und auf der DiskStation.
//
// Zwei Grundsaetze, beide teuer gelernt:
//
// 1. Ein Rueckgabewert ist keine Wirkung. `kill` meldet Erfolg, sobald das
//    Signal zugestellt ist — nicht, wenn der Prozess weg ist. Am
//    25.08.2026 meldete ein Aufraeumlauf "18 beendet, 0 fehlgeschlagen",
//    waehrend der Swap bei 74% stehenblieb: die Prozesse hingen unter
//    `sudo -i` in einer eigenen Session und bekamen das Signal nie.
//    Deshalb wird hier IMMER nachgezaehlt, was noch lebt.
//
// 2. Die Sperre gehoert an die Ausfuehrung, nicht an die Anzeige. Eine
//    Oberflaeche, die geschuetzte Eintraege nur ausgraut, schuetzt nichts:
//    ein direkter API-Aufruf umgeht sie. Jede Aktion prueft deshalb selbst.

import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { readFile } from "node:fs/promises"
import { PROTECT_CT, PROTECT_CMD } from "./collect.mjs"
import { getEndpoint, sshBaseArgs } from "./endpoints.mjs"

const run = promisify(execFile)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Synology-eigene Dienste und die Datenbanken der DS. Wer mdssd killt,
// repariert nichts — DSM startet ihn neu — und wer Seerr-DB stoppt,
// zerlegt die Buchhaltung des *arr-Stacks.
const DS_PROTECT_PROC = /^(syno|mdssd|scemd|nginx|dockerd|containerd|sshd|systemd|qemu)/i
const DS_PROTECT_CT = /(Seerr-DB|portainer|postgres)/i
const REMOTE_PROTECT_PROC = /^(systemd|sshd|tailscaled|dockerd|containerd|agetty|dbus|init|wpa_supplicant|dhcpcd|NetworkManager|avahi-daemon)/i
const REMOTE_PROTECT_CT = /(postgres|redis|traefik|caddy|portainer)/i

async function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function cmdlineOf(pid) {
  try {
    return (await readFile(`/proc/${pid}/cmdline`, "utf8")).replace(/\0/g, " ").trim()
  } catch {
    return ""
  }
}

// Die eigene Elternkette. Wird das Dashboard aus einer Agenten-Session
// heraus betrieben, steht diese Session sonst in der eigenen Kill-Liste
// und beendet den Server mitten in der Aktion.
async function selfChain() {
  const chain = new Set()
  let pid = process.pid
  for (let i = 0; i < 20 && pid > 1; i++) {
    chain.add(pid)
    try {
      const st = await readFile(`/proc/${pid}/status`, "utf8")
      pid = Number((st.match(/^PPid:\s+(\d+)/m) || [, 0])[1])
    } catch {
      break
    }
  }
  return chain
}

// TERM, Schonfrist, dann KILL — und danach nachsehen.
export async function endProcess(pid) {
  pid = Number(pid)
  if (!Number.isInteger(pid) || pid <= 1) return { ok: false, reason: "ungueltige PID" }

  const chain = await selfChain()
  if (chain.has(pid)) return { ok: false, reason: "das ist das Dashboard selbst" }

  const cmd = await cmdlineOf(pid)
  if (!cmd) return { ok: true, reason: "schon weg", already: true }
  if (PROTECT_CMD.test(cmd)) return { ok: false, reason: "geschuetzter Systemdienst" }

  try {
    process.kill(pid, "SIGTERM")
  } catch {
    return { ok: true, reason: "schon weg", already: true }
  }
  for (let i = 0; i < 5; i++) {
    await sleep(1000)
    if (!(await alive(pid))) return { ok: true, reason: "beendet (TERM)" }
  }
  try {
    process.kill(pid, "SIGKILL")
  } catch {}
  await sleep(1000)
  return (await alive(pid))
    ? { ok: false, reason: "ueberlebt auch SIGKILL" }
    : { ok: true, reason: "beendet (KILL)" }
}

// Container stoppen — NIE loeschen. `docker stop` haelt an, Image und
// Volumes bleiben; `docker start` holt ihn samt Daten zurueck. Loeschen
// gehoert nicht in ein Werkzeug, das man nebenbei bedient.
export async function stopContainer(id) {
  if (!/^[a-f0-9]{6,64}$/i.test(id)) return { ok: false, reason: "ungueltige ID" }
  let name = ""
  try {
    const { stdout } = await run("docker", ["inspect", "--format", "{{.Name}}", id], { timeout: 10000 })
    name = stdout.trim().replace(/^\//, "")
  } catch {
    return { ok: false, reason: "Container nicht gefunden" }
  }
  if (PROTECT_CT.test(name)) return { ok: false, reason: `${name} ist geschuetzt (Datenbank/Gateway)` }

  try {
    await run("docker", ["stop", id], { timeout: 45000 })
  } catch (e) {
    return { ok: false, reason: (e.stderr || e.message || "").slice(0, 120) }
  }
  // Nachsehen statt glauben.
  const { stdout } = await run("docker", ["inspect", "--format", "{{.State.Running}}", id], { timeout: 10000 })
  return stdout.trim() === "false"
    ? { ok: true, reason: `${name} gestoppt` }
    : { ok: false, reason: `${name} laeuft noch` }
}

export async function startContainer(id) {
  if (!/^[a-f0-9]{6,64}$/i.test(id)) return { ok: false, reason: "ungueltige ID" }
  try {
    await run("docker", ["start", id], { timeout: 45000 })
    const { stdout } = await run("docker", ["inspect", "--format", "{{.State.Running}}", id], { timeout: 10000 })
    return stdout.trim() === "true" ? { ok: true, reason: "gestartet" } : { ok: false, reason: "startet nicht" }
  } catch (e) {
    return { ok: false, reason: (e.stderr || e.message || "").slice(0, 120) }
  }
}

// tmux-Session schliessen.
//
// `tmux kill-session` schickt SIGHUP an die Pane-Shell. Liegt zwischen
// Pane und Prozess ein `sudo -i`, hat der eine EIGENE Session-ID und
// bekommt das Signal nie — er ueberlebt, wird von init adoptiert und
// taucht als "verwaist" wieder auf. Deshalb erst die Nachkommen selbst
// einsammeln, tiefste zuerst.
export async function killTmux(name, owner, sock) {
  if (!/^[\w.-]{1,64}$/.test(name)) return { ok: false, reason: "ungueltiger Sessionname" }

  const chain = await selfChain()
  const panes = await run("sudo", ["-u", owner, "tmux", "-S", sock, "list-panes", "-a", "-F", "#{session_name}\t#{pane_pid}"], { timeout: 10000 })
    .then((r) => r.stdout)
    .catch(() => "")

  const roots = panes
    .split("\n")
    .filter((l) => l.split("\t")[0] === name)
    .map((l) => Number(l.split("\t")[1]))
    .filter(Boolean)

  // Nachkommen ueber die ganze Prozessliste auflösen, tiefste zuerst.
  const { stdout: ps } = await run("ps", ["-eo", "pid,ppid", "--no-headers"], { timeout: 10000 })
  const parent = new Map()
  for (const l of ps.trim().split("\n")) {
    const [p, pp] = l.trim().split(/\s+/).map(Number)
    parent.set(p, pp)
  }
  // Die Pane-Prozesse SELBST gehoeren dazu, nicht nur ihre Nachkommen.
  // Ohne sie meldete der Lauf "0 Prozesse", obwohl eine Session mit einem
  // laufenden Kommando geschlossen wurde — die Zahl war zu niedrig, und
  // eine zu niedrige Zahl sieht aus wie "da war nichts".
  const kids = roots.map((r) => ({ pid: r, depth: 0 }))
  for (const [p] of parent) {
    let q = parent.get(p),
      d = 1
    for (let i = 0; i < 12 && q > 1; i++, d++) {
      if (roots.includes(q)) {
        kids.push({ pid: p, depth: d })
        break
      }
      q = parent.get(q)
    }
  }
  kids.sort((a, b) => b.depth - a.depth)

  if (kids.some((k) => chain.has(k.pid)) || roots.some((r) => chain.has(r)))
    return { ok: false, reason: "von dieser Session laeuft das Dashboard" }

  for (const k of kids) {
    try {
      process.kill(k.pid, "SIGTERM")
    } catch {}
  }
  await run("sudo", ["-u", owner, "tmux", "-S", sock, "kill-session", "-t", name], { timeout: 15000 }).catch(() => {})

  for (let i = 0; i < 6; i++) {
    await sleep(1000)
    if (!(await Promise.all(kids.map((k) => alive(k.pid)))).some(Boolean)) break
  }
  for (const k of kids) {
    if (await alive(k.pid)) {
      try {
        process.kill(k.pid, "SIGKILL")
      } catch {}
    }
  }
  await sleep(1000)

  const left = (await Promise.all(kids.map((k) => alive(k.pid)))).filter(Boolean).length
  return left === 0
    ? { ok: true, reason: `${name} geschlossen (${kids.length} Prozesse)` }
    : { ok: false, reason: `${left} Prozess(e) ueberlebt` }
}

async function sshExec(ep, cmdline, timeout = 30000) {
  if (!ep?.host) throw new Error("Endpunkt-Host nicht konfiguriert")
  return run("ssh", [...sshBaseArgs(ep, 8), cmdline], { timeout })
}

// ── DiskStation & generische SSH-Endpunkte ────────────────────────────
// Ohne sudo. Was root gehoert (auf DS), laesst sich von hier nicht beenden —
// das wird als Fehler gemeldet, nicht stillschweigend als Erfolg verbucht.
async function ds(cmdline, timeout = 30000) {
  const ep = await getEndpoint("ds")
  const target = ep?.host
    ? ep
    : { host: process.env.DS_HOST, user: process.env.DS_USER || "nas-user", port: 22 }
  if (!target.host) throw new Error("DS_HOST nicht gesetzt")
  return sshExec(target, cmdline, timeout)
}

export async function remoteEndProcess(ep, pid) {
  pid = Number(pid)
  if (!Number.isInteger(pid) || pid <= 1) return { ok: false, reason: "ungueltige PID" }
  if (!ep?.allowActions) return { ok: false, reason: "Aktionen für diesen Endpunkt deaktiviert" }

  let name = ""
  const isMac = ep.kind === "macos"
  if (ep.kind === "windows") {
    return { ok: false, reason: "Prozesssteuerung für Windows-Endpunkte nicht unterstützt" }
  }
  try {
    const checkCmd = isMac
      ? `ps -p ${pid} -o comm= 2>/dev/null`
      : `awk '/^Name:/{print $2; exit}' /proc/${pid}/status 2>/dev/null`
    const { stdout } = await sshExec(ep, checkCmd)
    name = stdout.trim().split("/").pop() || ""
  } catch {
    return { ok: false, reason: `${ep.name} nicht erreichbar` }
  }
  if (!name) return { ok: true, reason: "schon weg", already: true }
  if (REMOTE_PROTECT_PROC.test(name) || (isMac && /^(launchd|WindowServer|kernel_task)$/i.test(name))) {
    return { ok: false, reason: `${name} ist ein Systemdienst — gesperrt` }
  }

  const { stdout } = await sshExec(
    ep,
    `kill -TERM ${pid} 2>/dev/null; for i in 1 2 3 4 5; do kill -0 ${pid} 2>/dev/null || break; sleep 1; done; ` +
      `kill -0 ${pid} 2>/dev/null && kill -KILL ${pid} 2>/dev/null; sleep 1; ` +
      `kill -0 ${pid} 2>/dev/null && echo LEBT || echo WEG`,
    40000
  )
  return stdout.includes("WEG")
    ? { ok: true, reason: `${name} beendet` }
    : { ok: false, reason: `${name} überlebt (fehlende Berechtigung)` }
}

export async function remoteStopContainer(ep, id, currentName = "") {
  if (!/^[a-f0-9]{6,64}$/i.test(id)) return { ok: false, reason: "ungueltige ID" }
  if (!ep?.allowActions) return { ok: false, reason: "Aktionen für diesen Endpunkt deaktiviert" }
  if (REMOTE_PROTECT_CT.test(currentName)) return { ok: false, reason: `${currentName} ist geschützt` }

  const { stdout } = await sshExec(
    ep,
    `docker stop ${id} >/dev/null 2>&1; docker inspect --format '{{.State.Running}}' ${id} 2>/dev/null`,
    60000
  )
  return stdout.trim() === "false"
    ? { ok: true, reason: "gestoppt" }
    : { ok: false, reason: "läuft noch" }
}

export async function remoteStartContainer(ep, id) {
  if (!/^[a-f0-9]{6,64}$/i.test(id)) return { ok: false, reason: "ungueltige ID" }
  if (!ep?.allowActions) return { ok: false, reason: "Aktionen für diesen Endpunkt deaktiviert" }
  const { stdout } = await sshExec(
    ep,
    `docker start ${id} >/dev/null 2>&1; docker inspect --format '{{.State.Running}}' ${id} 2>/dev/null`,
    60000
  )
  return stdout.trim() === "true" ? { ok: true, reason: "gestartet" } : { ok: false, reason: "startet nicht" }
}

export async function dsEndProcess(pid) {
  pid = Number(pid)
  if (!Number.isInteger(pid) || pid <= 1) return { ok: false, reason: "ungueltige PID" }

  let name = ""
  try {
    const { stdout } = await ds(`awk '/^Name:/{print $2; exit}' /proc/${pid}/status 2>/dev/null`)
    name = stdout.trim()
  } catch {
    return { ok: false, reason: "DS nicht erreichbar" }
  }
  if (!name) return { ok: true, reason: "schon weg", already: true }
  if (DS_PROTECT_PROC.test(name)) return { ok: false, reason: `${name} ist ein Systemdienst — gesperrt` }

  // TERM, warten, KILL, dann nachsehen — alles in einem SSH-Aufruf, damit
  // die Latenz nicht viermal anfaellt.
  const { stdout } = await ds(
    `kill -TERM ${pid} 2>/dev/null; for i in 1 2 3 4 5; do kill -0 ${pid} 2>/dev/null || break; sleep 1; done; ` +
      `kill -0 ${pid} 2>/dev/null && kill -KILL ${pid} 2>/dev/null; sleep 1; ` +
      `kill -0 ${pid} 2>/dev/null && echo LEBT || echo WEG`,
    40000
  )
  return stdout.includes("WEG")
    ? { ok: true, reason: `${name} beendet` }
    : { ok: false, reason: `${name} ueberlebt (gehoert vermutlich root — ohne sudo nicht beendbar)` }
}

export async function dsStopContainer(id, currentName = "") {
  if (!/^[a-f0-9]{6,64}$/i.test(id)) return { ok: false, reason: "ungueltige ID" }
  if (DS_PROTECT_CT.test(currentName)) return { ok: false, reason: `${currentName} ist geschuetzt` }

  // /usr/local/bin/docker — auf der DS ist docker NICHT im PATH.
  const { stdout } = await ds(
    `/usr/local/bin/docker stop ${id} >/dev/null 2>&1; /usr/local/bin/docker inspect --format '{{.State.Running}}' ${id} 2>/dev/null`,
    60000
  )
  return stdout.trim() === "false"
    ? { ok: true, reason: "gestoppt" }
    : { ok: false, reason: "laeuft noch" }
}

export async function dsStartContainer(id) {
  if (!/^[a-f0-9]{6,64}$/i.test(id)) return { ok: false, reason: "ungueltige ID" }
  const { stdout } = await ds(
    `/usr/local/bin/docker start ${id} >/dev/null 2>&1; /usr/local/bin/docker inspect --format '{{.State.Running}}' ${id} 2>/dev/null`,
    60000
  )
  return stdout.trim() === "true" ? { ok: true, reason: "gestartet" } : { ok: false, reason: "startet nicht" }
}

// ── Dateibrowser ──────────────────────────────────────────────────────
// Je Unterordner ein eigenes Zeitlimit statt einem grossen `du -d1`.
// Grund: ein einziger langsamer Zweig blockiert sonst die GANZE Ausgabe —
// gemessen am 25.08.2026 lief `du -x -d1 /` ueber 100 s und lieferte
// danach gar nichts. Einzeln gemessen liefert jeder fertige Zweig seine
// Zahl, und nur der langsame wird als "nicht gemessen" markiert.
export async function diskTree(dir, host = "vps", timeoutS = 60) {
  if (typeof dir !== "string" || !dir.startsWith("/") || dir.includes("..") || /['"$`\\;|&]/.test(dir))
    return { ok: false, reason: "ungueltiger Pfad" }

  const script =
    `for s in "${dir}"/*/ "${dir}"/.*/; do ` +
    `[ -d "$s" ] || continue; s=\${s%/}; b=\${s##*/}; ` +
    `[ "$b" = "." ] || [ "$b" = ".." ] && continue; ` +
    // KEINE Pipe hinter timeout: `timeout ... | cut` liefert in $? den
    // Status von cut (immer 0), nie die 124 von timeout — der Zweig
    // "nicht gemessen" waere damit toter Code und ein riesiger Ordner
    // fiele lautlos aus der Liste.
    `o=$(timeout ${timeoutS} du -x -s -k "$s" 2>/dev/null); rc=$?; ` +
    `k=\${o%%[!0-9]*}; ` +
    `if [ -z "$k" ]; then [ $rc -eq 124 ] && printf -- '-1\\t%s\\n' "$s"; ` +
    `else printf '%s\\t%s\\n' "$k" "$s"; fi; done; ` +
    `echo "###FILES"; ` +
    `find "${dir}" -maxdepth 1 -xdev -type f -size +50M -printf '%s\\t%f\\n' 2>/dev/null | sort -rn | head -8`

  let out
  try {
    let r
    if (host === "vps") {
      r = await run("bash", ["-c", script], { timeout: 180000, maxBuffer: 4 * 1024 * 1024 })
    } else if (host === "ds") {
      r = await ds(script, 180000)
    } else {
      const ep = typeof host === "object" ? host : await getEndpoint(host)
      if (!ep || !ep.enabled) return { ok: false, reason: "Endpunkt nicht gefunden oder deaktiviert" }
      if (ep.kind === "windows") return { ok: false, reason: "Dateibrowser für Windows-Endpunkte nicht unterstützt" }
      if (ep.kind === "macos") {
        const macScript =
          `for s in "${dir}"/*/ "${dir}"/.*/; do ` +
          `[ -d "$s" ] || continue; s=\${s%/}; b=\${s##*/}; ` +
          `[ "$b" = "." ] || [ "$b" = ".." ] && continue; ` +
          `k=$(du -x -s -k "$s" 2>/dev/null | awk '{print $1}'); ` +
          `[ -n "$k" ] && printf '%s\\t%s\\n' "$k" "$s"; done; ` +
          `echo "###FILES"; ` +
          `find "${dir}" -maxdepth 1 -xdev -type f -size +50M -exec stat -f '%z\t%N' {} + 2>/dev/null | awk -F'\t' '{n=$2; sub(/^.*\\//,"",n); print $1"\t"n}' | sort -rn | head -8`
        r = await sshExec(ep, macScript, 180000)
      } else {
        r = ep.transport === "local"
          ? await run("bash", ["-c", script], { timeout: 180000, maxBuffer: 4 * 1024 * 1024 })
          : await sshExec(ep, script, 180000)
      }
    }
    out = r.stdout
  } catch (e) {
    return { ok: false, reason: (e.stderr || e.message || "Messung fehlgeschlagen").slice(0, 150) }
  }

  const [dirPart, filePart = ""] = out.split("###FILES")
  const dirs = []
  for (const line of dirPart.trim().split("\n")) {
    if (!line.trim()) continue
    const [kb, path] = line.split("\t")
    dirs.push({
      path,
      name: path.split("/").pop(),
      // -1 heisst "nicht gemessen", NICHT "leer". Ein 57-GB-Ordner darf
      // nicht aussehen wie ein leerer.
      mb: Number(kb) === -1 ? null : Math.round(Number(kb) / 1024),
      timedOut: Number(kb) === -1,
    })
  }
  // Ungemessenes ZUERST: sonst schneidet ein Limit genau die Zeilen ab,
  // die eine Warnung sind.
  dirs.sort((a, b) => (a.timedOut !== b.timedOut ? (a.timedOut ? -1 : 1) : (b.mb || 0) - (a.mb || 0)))

  const files = []
  for (const line of filePart.trim().split("\n")) {
    if (!line.trim()) continue
    const [size, name] = line.split("\t")
    files.push({ name, mb: Math.round(Number(size) / 1048576) })
  }
  return { ok: true, dir, dirs: dirs.slice(0, 40), files }
}
