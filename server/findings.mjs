// Auffälligkeiten, die keine Kennzahl allein zeigt.
//
// Der Anlass: die Messung meldete "Swap 86%" und "Load 2.65" — beides
// richtig und beides ohne Handlungshinweis. Was tatsächlich half, waren
// Beobachtungen wie "ein Prozess läuft seit zwei Tagen auf 99% CPU" oder
// "journald hält 2,2 GB". Solche Befunde stehen in keiner Balkenanzeige.
//
// Zwei Regeln für alles hier:
//
// 1. Ein Befund braucht einen SCHWELLENWERT und eine Zahl, keine Meinung.
//    "viel Speicher" ist kein Befund, "2,2 GB in journald" ist einer.
// 2. Ein Hinweis, der im gesunden Fall erscheint, wird weggeklickt und
//    schützt danach gar nichts mehr. Lieber zu selten als zu oft.

import { readFile, readlink } from "node:fs/promises"
import { execFile } from "node:child_process"
import { promisify } from "node:util"

const run = promisify(execFile)

async function readOr(p, f = "") {
  try {
    return await readFile(p, "utf8")
  } catch {
    return f
  }
}

// Dauerläufer: hohe CPU über lange Zeit. Das ist fast immer ein
// vergessener Prozess, kein laufender Auftrag — und der häufigste Grund
// für eine Last, die man sich nicht erklären kann.
// Aus einer Kommandozeile das herausziehen, was ein Mensch braucht:
// WAS laeuft da und WOZU gehoert es. Der Rest ist Rauschen.
//
// Der Anlass (04.09.2026): gemeldet wurde
//   "/root/.nvm/.../node --heap-prof-interval=524288 --cpu-prof-inter"
// — hundert Zeichen Aufrufflaggen, abgeschnitten genau vor der einzigen
// Angabe, die zaehlt. Die lag am ENDE: der Pfad des Testskripts. Ein
// Interpreter-Aufruf traegt seine Bedeutung hinten, nicht vorne.
function describeCmd(args, cwd) {
  const parts = args.split(/\s+/)
  const exe = parts[0].split("/").pop() || parts[0]
  // Erstes Argument, das nach Datei aussieht und keine Flagge ist. Bei
  // node/python/ruby ist das ausgefuehrte Skript die eigentliche Antwort
  // auf "was laeuft da?".
  const script = parts.slice(1).find((a) => !a.startsWith("-") && /\.(mjs|cjs|js|ts|py|rb|sh)$/.test(a))
  const project = cwd ? cwd.split("/").filter(Boolean).pop() : ""
  return {
    // Anzeigename: die Skriptdatei, sonst das Programm.
    what: script ? script.split("/").pop() : exe,
    script: script || "",
    project: project || "",
    exe,
  }
}

async function longRunners() {
  const out = []
  try {
    const { stdout } = await run("ps", ["-eo", "pid,pcpu,etimes,args", "--no-headers"], { timeout: 10000 })
    for (const line of stdout.split("\n")) {
      const m = line.trim().match(/^(\d+)\s+([\d.]+)\s+(\d+)\s+(.*)$/)
      if (!m) continue
      const [, pid, cpu, secs, args] = m
      // 50% über mehr als einen Tag. Beides muss zutreffen: ein kurzer
      // Build darf 100% ziehen, und ein Dienst darf lange laufen.
      if (Number(cpu) >= 50 && Number(secs) > 86400) {
        // /proc/<pid>/cwd ist ein Symlink, kein Textfile — deshalb
        // readlink und nicht readOr. Liefert das Arbeitsverzeichnis und
        // damit den Projektnamen.
        let dir = ""
        try {
          dir = await readlink(`/proc/${pid}/cwd`)
        } catch {}
        const d = describeCmd(args, dir)
        const tage = Math.floor(Number(secs) / 86400)

        // Verwaist: Elternprozess ist systemd (PPID 1). Dann hat die
        // Shell, die den Lauf gestartet hat, laengst zugemacht — ein
        // vergessener Vorgang, kein betreuter Auftrag. Das ist fuer die
        // Entscheidung "darf ich das beenden?" die wichtigste Angabe.
        let verwaist = false
        try {
          const stat4 = await readOr(`/proc/${pid}/stat`)
          const ppid = Number(stat4.slice(stat4.lastIndexOf(")") + 2).split(" ")[1])
          verwaist = ppid === 1
        } catch {}

        const wo = d.project ? `im Projekt „${d.project}"` : "ohne erkennbares Projekt"
        const satz =
          `${d.what} läuft seit ${tage} Tagen ${wo} und beansprucht dauerhaft ` +
          `einen ganzen Prozessorkern (${cpu}%).` +
          (verwaist
            ? " Das Terminal, in dem es gestartet wurde, ist längst zu — " +
              "es arbeitet für niemanden mehr und ist mit hoher Wahrscheinlichkeit hängengeblieben."
            : "") +
          (d.script ? ` Ausgeführt wird: ${d.script}` : "")

        out.push({
          kind: "longrunner",
          severity: "warn",
          // Der Titel nennt die Sache beim Namen statt nur die Zahlen.
          title: `${d.what} läuft seit ${tage} Tagen auf vollem Kern`,
          detail: satz,
          action: { host: "vps", kind: "proc", ref: Number(pid), label: d.what },
        })
      }
    }
  } catch {}
  return out
}

// journald wächst unbegrenzt, bis SystemMaxUse greift — und das ist per
// Voreinstellung 10% der Partition. Auf einer 193-GB-Platte sind das
// 19 GB Logs, bevor überhaupt etwas passiert.
async function journalSize() {
  try {
    const { stdout } = await run("journalctl", ["--disk-usage"], { timeout: 15000 })
    const m = stdout.match(/take up ([\d.]+)([KMG])/)
    if (!m) return []
    const mb = Number(m[1]) * ({ K: 1 / 1024, M: 1, G: 1024 })[m[2]]
    if (mb < 1024) return []
    return [
      {
        kind: "journal",
        severity: mb > 4096 ? "warn" : "info",
        title: `journald hält ${(mb / 1024).toFixed(1)} GB Logs`,
        detail:
          "Voreinstellung ist 10% der Partition. Begrenzen mit " +
          "`journalctl --vacuum-size=500M` und SystemMaxUse=500M in /etc/systemd/journald.conf.",
        fix: { kind: "vacuum-journal", label: "auf 500 MB kürzen" },
      },
    ]
  } catch {
    return []
  }
}

// Doppelte MCP-Server: dasselbe Werkzeug mehrfach, weil mehrere Sessions
// je eine eigene Instanz starten. Am 29.08.2026 liefen chrome-devtools,
// notebooklm und playwright je zweimal — zusammen 1,5 GB Swap.
async function duplicateMcp(procs) {
  const byLabel = new Map()
  for (const p of procs.filter((p) => p.group === "mcp")) {
    const l = byLabel.get(p.label) ?? []
    l.push(p)
    byLabel.set(p.label, l)
  }
  // EIN Befund für alle Doppelungen, nicht einer je Werkzeug. Sechs
  // Zeilen mit demselben Text sind keine sechs Erkenntnisse — sie
  // verdrängen nur die Befunde, die wirklich etwas Neues sagen.
  const dups = [...byLabel.entries()].filter(([, l]) => l.length >= 2)
  if (dups.length === 0) return []
  const mb = dups.reduce((a, [, l]) => a + l.reduce((x, p) => x + p.rssMb + p.swapMb, 0), 0)
  if (mb < 500) return []
  const names = dups
    .sort((a, b) => b[1].length - a[1].length)
    .map(([label, l]) => `${label} ${l.length}×`)
    .slice(0, 4)
    .join(", ")
  return [
    {
      kind: "duplicate-mcp",
      severity: "info",
      title: `MCP-Server mehrfach vorhanden (${(mb / 1024).toFixed(1)} GB)`,
      detail:
        `${names}${dups.length > 4 ? " u.a." : ""} — jede Agenten-Session startet eigene. ` +
        "Sie verschwinden mit ihrer Session; einzeln beenden macht die Session kaputt.",
    },
  ]
}

// Alte Dev-Server: vite/next/nodemon, die seit Tagen laufen, weil
// niemand das Terminal geschlossen hat.
function staleDev(procs) {
  return procs
    .filter((p) => p.group === "dev" && (p.ageH ?? 0) >= 48 && p.rssMb + p.swapMb > 100)
    .map((p) => ({
      kind: "stale-dev",
      severity: "info",
      title: `${p.label} läuft seit ${Math.floor((p.ageH ?? 0) / 24)} Tagen`,
      detail: `${p.project || p.cmd.slice(0, 60)} — ${p.rssMb + p.swapMb} MB`,
      action: { host: "vps", kind: "proc", ref: p.pid, label: `${p.label} ${p.project ?? ""}`.trim() },
    }))
}

// Swap-Aufteilung geht nicht auf: entweder fehlt eine Gruppe oder etwas
// zählt doppelt. Das ist ein Fehler IM WERKZEUG und gehört deshalb
// sichtbar gemacht, nicht geglättet.
function balanceCheck(snap) {
  if (snap.unassignedMb < 0)
    return [
      {
        kind: "balance",
        severity: "warn",
        title: `Swap-Bilanz negativ (${snap.unassignedMb} MB)`,
        detail: "Gruppen überlappen — dieselben Prozesse werden zweimal gezählt.",
      },
    ]
  if (snap.unassignedPct > 15)
    return [
      {
        kind: "balance",
        severity: "warn",
        title: `${snap.unassignedPct}% des Swaps nicht zugeordnet`,
        detail: `${snap.unassignedMb} MB fehlen in der Aufteilung — es gibt eine Gruppe, nach der nicht gesucht wird.`,
      },
    ]
  return []
}

// Volle Platte, aber erst wenn es knapp wird. Eine Warnung ab 80% wäre
// auf einem NAS Dauerzustand und würde ignoriert.
function diskPressure(volumes) {
  return (volumes ?? [])
    .filter((v) => v.pct >= 90)
    .map((v) => ({
      kind: "disk",
      severity: v.pct >= 95 ? "crit" : "warn",
      title: `${v.mount} zu ${v.pct}% belegt`,
      detail: `${Math.round((v.totalMb - v.usedMb) / 1024)} GB frei`,
    }))
}

// Große Log- und Cache-Ordner im System.
async function bigLogs() {
  const out = []
  for (const dir of ["/var/log", "/var/cache", "/root/.npm/_cacache"]) {
    try {
      const { stdout } = await run("du", ["-x", "-s", "-m", dir], { timeout: 30000 })
      const mb = Number(stdout.split(/\s+/)[0])
      if (mb >= 2048)
        out.push({
          kind: "bigdir",
          severity: "info",
          title: `${dir} belegt ${(mb / 1024).toFixed(1)} GB`,
          detail: "Im Dateibrowser nachsehen, was darin liegt.",
          browse: dir,
        })
    } catch {}
  }
  return out
}

export async function findings(snap) {
  const [runners, journal, mcp, logs] = await Promise.all([
    longRunners(),
    journalSize(),
    duplicateMcp(snap.processes ?? []),
    bigLogs(),
  ])
  const all = [
    ...balanceCheck(snap),
    ...runners,
    ...diskPressure(snap.volumes),
    ...journal,
    ...logs,
    ...staleDev(snap.processes ?? []),
    ...mcp,
  ]
  const rank = { crit: 0, warn: 1, info: 2 }
  return all.sort((a, b) => rank[a.severity] - rank[b.severity])
}

// journald kürzen. Kein Löschen von Dateien von Hand: `--vacuum-size`
// ist der vorgesehene Weg und lässt die aktive Datei in Ruhe.
export async function vacuumJournal() {
  try {
    const before = await run("journalctl", ["--disk-usage"], { timeout: 15000 })
    await run("journalctl", ["--vacuum-size=500M"], { timeout: 120000 })
    const after = await run("journalctl", ["--disk-usage"], { timeout: 15000 })
    const num = (s) => {
      const m = s.match(/take up ([\d.]+)([KMG])/)
      return m ? Number(m[1]) * ({ K: 1 / 1024, M: 1, G: 1024 })[m[2]] : 0
    }
    const b = num(before.stdout),
      a = num(after.stdout)
    // Nachgemessen, nicht behauptet: der Aufruf meldet Erfolg, auch wenn
    // nichts zu kürzen war.
    return { ok: a < b, reason: `${(b / 1024).toFixed(1)} GB → ${(a / 1024).toFixed(1)} GB`, freedMb: Math.round(b - a) }
  } catch (e) {
    return { ok: false, reason: String(e.message).slice(0, 150) }
  }
}
