// Messung der DiskStation ueber SSH.
//
// Die DS ist NICHT einfach ein zweiter Linux-Host mit denselben Pfaden.
// Gemessen am 29.08.2026 auf einer DS720+ (DSM, Kernel 4.4):
//
//  - cgroup v1, nicht v2: es gibt KEIN memory.swap.current und kein
//    cgroup.procs an denselben Stellen. Container-Swap ist darueber also
//    nicht abgreifbar — wir zaehlen ihn aus den Prozessen selbst.
//  - `docker` liegt nicht im PATH, sondern unter /usr/local/bin/docker.
//  - `sudo` verlangt trotz SSH-Key ein Passwort ("a terminal is required").
//    Alles hier muss deshalb OHNE sudo auskommen.
//  - `docker stats` lief in einen Timeout, solange die IO-Last hoch war.
//    Deshalb wird es nicht verwendet.
//
// Wer diese vier Punkte uebergeht, bekommt keine Fehlermeldung, sondern
// leere Werte, die wie "alles ruhig" aussehen.

import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { getEndpoint, sshBaseArgs } from "./endpoints.mjs"

const run = promisify(execFile)

const DOCKER = "/usr/local/bin/docker"

// Ein einziger SSH-Aufruf fuer alles. Jede Messung einzeln zu holen
// kostet auf einem Host mit 70% IO-Wait mehrere Sekunden pro Runde.
// Das Shell-Skript bewusst als Array von Zeilen statt als Template-Literal:
// in einem Template-Literal — auch String.raw — bleibt ${...} eine
// JS-Interpolation, und jede Shell-Variable ${r:-0} bricht die Datei.
// Ein Array kann man ausserdem zeilenweise lesen und aendern.
const SCRIPT = [
  'echo "###MEM"',
  "grep -E '^(MemTotal|MemAvailable|SwapTotal|SwapFree):' /proc/meminfo",
  'echo "###LOAD"',
  "cat /proc/loadavg",
  'echo "###CPUSTAT"',
  "head -1 /proc/stat",
  'echo "###NPROC"',
  "grep -c ^processor /proc/cpuinfo",
  'echo "###DF"',
  "df -PB1 2>/dev/null | grep -E '^/dev/(md|mapper)' | grep -v '@appdata'",
  'echo "###PROC"',
  // Nur Prozesse ueber 20 MB. Frueher lief hier eine Shell-Schleife mit
  // vier Subprozessen je Prozess (3x awk + tr). Bei 829 Prozessen sind
  // das ueber 3300 Prozessstarts auf einem Host mit 70% IO-Wait —
  // gemessen 4,5 s allein dafuer. EIN awk ueber alle status-Dateien
  // liefert dieselben Zeilen in 3,5 s und skaliert nicht mit der
  // Prozesszahl. Die Kommandozeile kommt danach aus einer zweiten,
  // kurzen Schleife: nur noch fuer die wenigen Treffer, nicht fuer alle.
  "awk 'FNR==1{split(FILENAME,a,\"/\");pid=a[3];n=\"\";r=\"\";s=\"\"}",
  "/^Name:/{n=$2}",
  "/^VmRSS:/{r=$2}",
  "/^VmSwap:/{s=$2}",
  "ENDFILE{if(r!=\"\" && (r+(s==\"\"?0:s))>=20480) print pid\"\\t\"n\"\\t\"r\"\\t\"(s==\"\"?0:s)}' /proc/[0-9]*/status 2>/dev/null > /tmp/.sw_proc",
  'while IFS="	" read -r pid n r s; do',
  '  c=$(tr \'\\0\' \' \' < "/proc/$pid/cmdline" 2>/dev/null | cut -c1-90)',
  '  printf \'%s\\t%s\\t%s\\t%s\\t%s\\n\' "$pid" "$n" "$r" "$s" "$c"',
  'done < /tmp/.sw_proc',
  'rm -f /tmp/.sw_proc',
  'echo "###DOCKER"',
  DOCKER + " ps -a --format '{{.ID}}\\t{{.Names}}\\t{{.State}}\\t{{.Status}}' 2>/dev/null",
  'echo "###END"',
].join("\n")

function section(text, name) {
  const re = new RegExp(`###${name}\\n([\\s\\S]*?)(?=###|$)`)
  const m = text.match(re)
  return m ? m[1].trim() : ""
}

// Zwei CPU-Messungen mit Abstand, damit die Auslastung echt gemessen und
// nicht aus der Load geraten wird. Auf der DS ist das besonders wichtig:
// dort steht die Load bei 25, waehrend die CPU ueberwiegend WARTET
// (70% IO-Wait). Wer die Load als Auslastung ausgibt, meldet Vollast auf
// einem Geraet, das kaum rechnet — und sucht den Fehler an der falschen
// Stelle.
function cpuFromStat(line) {
  const v = line.trim().split(/\s+/).slice(1).map(Number)
  return {
    total: v.slice(0, 8).reduce((a, b) => a + (b || 0), 0),
    idle: (v[3] || 0) + (v[4] || 0),
    iowait: v[4] || 0,
  }
}

export async function snapshotDs(endpointOverride = null) {
  const ep = endpointOverride || (await getEndpoint("ds"))
  const host = ep?.host || process.env.DS_HOST
  const user = ep?.user || process.env.DS_USER || "nas-user"
  const port = ep?.port || 22
  if (!host) {
    return {
      host: "ds",
      name: ep?.name || "DiskStation",
      kind: "diskstation",
      ts: Date.now(),
      reachable: false,
      error: "DiskStation-Host nicht konfiguriert",
    }
  }
  const t0 = Date.now()
  let out
  try {
    const r = await run(
      "ssh",
      [...sshBaseArgs({ host, user, port }, 8), SCRIPT],
      { timeout: 45000, maxBuffer: 8 * 1024 * 1024 }
    )
    out = r.stdout
  } catch (e) {
    // "Nicht erreichbar" ist NIE dasselbe wie "in Ordnung". Der Fehler
    // wird durchgereicht, damit die Oberflaeche ihn zeigen kann, statt
    // leere Werte als gesunden Zustand darzustellen.
    return {
      host: "ds",
      name: ep?.name || "DiskStation",
      kind: "diskstation",
      ts: Date.now(),
      reachable: false,
      error:
        e.code === "ETIMEDOUT" || /timed out/i.test(e.message || "")
          ? "SSH-Zeitueberschreitung — DS antwortet nicht (hohe IO-Last?)"
          : /Connection refused/i.test(e.stderr || "")
            ? "SSH abgelehnt — Dienst in DSM abgeschaltet? (Systemsteuerung → Terminal & SNMP)"
            : (e.stderr || e.message || "unbekannt").split("\n")[0].slice(0, 200),
    }
  }

  if (!out.includes("###END")) {
    return {
      host: "diskstation",
      ts: Date.now(),
      reachable: false,
      error: "Unvollstaendige Antwort — Messung abgebrochen",
    }
  }

  const kb = (n) => Math.round(n / 1024)
  const mem = {}
  for (const line of section(out, "MEM").split("\n")) {
    const m = line.match(/^(\w+):\s+(\d+)/)
    if (m) mem[m[1]] = Number(m[2])
  }

  const load = section(out, "LOAD").split(/\s+/).map(Number)
  const cores = Number(section(out, "NPROC")) || 1
  const cpuA = cpuFromStat(section(out, "CPUSTAT"))

  // Prozesse
  const processes = []
  for (const line of section(out, "PROC").split("\n")) {
    if (!line.trim()) continue
    const [pid, name, rss, swap, ...rest] = line.split("\t")
    const cmd = rest.join("\t")
    processes.push({
      kind: "proc",
      pid: Number(pid),
      name,
      label: name,
      cmd: (cmd || name).slice(0, 120),
      rssMb: kb(Number(rss)),
      swapMb: kb(Number(swap)),
      // Synologys eigene Dienste NIE zum Beenden anbieten. mdssd ist der
      // Medien-Indexer und haelt hier den meisten Speicher (711 MB Swap am
      // 29.08.2026) — ihn zu killen repariert nichts, DSM startet ihn neu.
      protected: /^(syno|mdssd|scemd|nginx|dockerd|containerd|sshd|systemd)/i.test(name),
      group: /^mdssd/.test(name)
        ? "index"
        : /^syno/i.test(name)
          ? "dsm"
          : "other",
    })
  }

  // Container. Ohne cgroup v2 gibt es keinen verlaesslichen Container-Swap;
  // wir zeigen Status und Namen und weisen das offen aus, statt eine Zahl
  // zu erfinden.
  const docker = []
  for (const line of section(out, "DOCKER").split("\n")) {
    if (!line.trim()) continue
    const [id, name, state, status] = line.split("\t")
    docker.push({
      kind: "docker",
      id,
      name,
      state,
      status,
      running: state === "running",
      memMeasured: false,
      protected: /(Seerr-DB|portainer|postgres)/i.test(name),
    })
  }

  // Volumes aus df. Auf der DS sind /volume1 und /volume2 die echten
  // Datentraeger; die @appdata-Zeilen sind Bind-Mounts derselben Geraete
  // und wuerden denselben Platz mehrfach zaehlen — sie werden schon im
  // Shell-Teil herausgefiltert.
  const volumes = []
  for (const line of section(out, "DF").split("\n")) {
    if (!line.trim()) continue
    const p = line.trim().split(/\s+/)
    if (p.length < 6) continue
    volumes.push({
      device: p[0],
      totalMb: Math.round(Number(p[1]) / 1048576),
      usedMb: Math.round(Number(p[2]) / 1048576),
      mount: p[5],
      pct: Math.round((Number(p[2]) / Number(p[1])) * 100),
    })
  }

  return {
    host: "ds",
    name: ep?.name || "DiskStation",
    kind: "diskstation",
    ts: Date.now(),
    reachable: true,
    allowActions: ep?.allowActions !== false,
    rootDir: ep?.rootDir || "/volume1",
    tookMs: Date.now() - t0,
    mem: {
      ramTotalMb: kb(mem.MemTotal || 0),
      ramUsedMb: kb((mem.MemTotal || 0) - (mem.MemAvailable || 0)),
      ramAvailMb: kb(mem.MemAvailable || 0),
      swapTotalMb: kb(mem.SwapTotal || 0),
      swapUsedMb: kb((mem.SwapTotal || 0) - (mem.SwapFree || 0)),
    },
    cpu: {
      cores,
      load1: load[0] || 0,
      load5: load[1] || 0,
      load15: load[2] || 0,
      // Momentaufnahme der kumulierten Zaehler. Der Verlauf entsteht aus
      // den Differenzen zwischen zwei Abrufen — siehe history.mjs.
      raw: cpuA,
    },
    processes: processes.sort((a, b) => b.rssMb + b.swapMb - (a.rssMb + a.swapMb)).slice(0, 40),
    docker,
    volumes,
  }
}
