// Generischer SSH-Collector für Linux, Raspberry Pi, macOS und Windows.
// Läuft agentenlos über einen einzigen gebündelten SSH-Aufruf pro Abruf.

import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { sshBaseArgs } from "./endpoints.mjs"

const run = promisify(execFile)

export const LINUX_SCRIPT = [
  'echo "###META"',
  'printf "arch=%s\\n" "$(uname -m 2>/dev/null || true)"',
  'printf "hostname=%s\\n" "$(hostname 2>/dev/null || true)"',
  'printf "uptime=%s\\n" "$(cut -d. -f1 /proc/uptime 2>/dev/null || true)"',
  'printf "model=%s\\n" "$(tr -d \'\\0\\n\' < /proc/device-tree/model 2>/dev/null || true)"',
  'printf "os=%s\\n" "$(. /etc/os-release 2>/dev/null && printf "%s" "$PRETTY_NAME" || true)"',
  'echo "###CPUSTAT_A"',
  "head -1 /proc/stat 2>/dev/null || true",
  "sleep 0.35",
  'echo "###CPUSTAT_B"',
  "head -1 /proc/stat 2>/dev/null || true",
  'echo "###MEM"',
  "grep -E '^(MemTotal|MemAvailable|SwapTotal|SwapFree):' /proc/meminfo 2>/dev/null || true",
  'echo "###LOAD"',
  "cat /proc/loadavg 2>/dev/null || true",
  'echo "###NPROC"',
  "nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo 2>/dev/null || echo 1",
  'echo "###THERMAL"',
  'printf "temp_mc=%s\\n" "$(cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null || true)"',
  'if command -v vcgencmd >/dev/null 2>&1; then printf "throttled=%s\\n" "$(vcgencmd get_throttled 2>/dev/null | cut -d= -f2 || true)"; fi',
  'echo "###DF"',
  "df -PB1 -l 2>/dev/null | awk 'NR>1 && $1 ~ /^\\/dev\\// && $6 !~ /^\\/boot/ && $2 >= 134217728'",
  'echo "###PROC"',
  "awk 'function flush(){if(pid!=\"\"&&r!=\"\"&&(r+s)>=4096) printf \"%s\\t%s\\t%s\\t%s\\n\",pid,n,r,s}",
  "FNR==1{flush();split(FILENAME,a,\"/\");pid=a[3];n=\"\";r=\"\";s=0}",
  "/^Name:/{n=$2}",
  "/^VmRSS:/{r=$2}",
  "/^VmSwap:/{s=$2}",
  "END{flush()}' /proc/[0-9]*/status 2>/dev/null | sort -t'\t' -k3 -nr | head -40 > /tmp/.sw_rproc",
  'while IFS="	" read -r pid n r s; do',
  '  c=$(tr \'\\0\' \' \' < "/proc/$pid/cmdline" 2>/dev/null | cut -c1-100)',
  '  printf \'%s\\t%s\\t%s\\t%s\\t%s\\n\' "$pid" "$n" "$r" "$s" "$c"',
  'done < /tmp/.sw_rproc',
  'rm -f /tmp/.sw_rproc',
  'echo "###DOCKER"',
  "if command -v docker >/dev/null 2>&1; then docker ps -a --format '{{.ID}}\\t{{.Names}}\\t{{.State}}\\t{{.Status}}' 2>/dev/null || true; fi",
  'echo "###FAILED"',
  "if command -v systemctl >/dev/null 2>&1; then systemctl --failed --type=service --no-legend --plain 2>/dev/null | head -10 || true; fi",
  'echo "###END"',
].join("\n")

export const MACOS_SCRIPT = [
  'echo "###META"',
  'printf "arch=%s\\n" "$(uname -m 2>/dev/null || true)"',
  'printf "hostname=%s\\n" "$(hostname -s 2>/dev/null || hostname 2>/dev/null || true)"',
  'printf "model=%s\\n" "$(sysctl -n hw.model 2>/dev/null || true)"',
  'printf "os=%s %s\\n" "$(sw_vers -productName 2>/dev/null || echo macOS)" "$(sw_vers -productVersion 2>/dev/null || true)"',
  'BOOT=$(sysctl -n kern.boottime 2>/dev/null | sed -n "s/.*sec = \\([0-9]*\\).*/\\1/p")',
  'NOW=$(date +%s 2>/dev/null || echo 0)',
  'if [ -n "$BOOT" ] && [ "$NOW" -gt "$BOOT" ] 2>/dev/null; then printf "uptime=%s\\n" "$((NOW - BOOT))"; fi',
  'echo "###MEM"',
  'printf "mem_bytes=%s\\n" "$(sysctl -n hw.memsize 2>/dev/null || echo 0)"',
  "vm_stat 2>/dev/null || true",
  'echo "###CPU"',
  'printf "cores=%s\\n" "$(sysctl -n hw.ncpu 2>/dev/null || echo 1)"',
  'printf "load=%s\\n" "$(sysctl -n vm.loadavg 2>/dev/null || true)"',
  'echo "###DF"',
  "df -k -l 2>/dev/null | awk 'NR>1 && $1 ~ /^\\/dev\\// && ($NF==\"/\" || $NF==\"/System/Volumes/Data\" || $NF ~ /^\\/Volumes\\//) {print $1\"\\t\"($2*1024)\"\\t\"($3*1024)\"\\t\"$NF}'",
  'echo "###PROC"',
  "ps -Ao pid=,rss=,comm= -r 2>/dev/null | head -35",
  'echo "###DOCKER"',
  "if command -v docker >/dev/null 2>&1; then docker ps -a --format '{{.ID}}\\t{{.Names}}\\t{{.State}}\\t{{.Status}}' 2>/dev/null || true; fi",
  'echo "###END"',
].join("\n")

const WINDOWS_PS = [
  "$os=Get-CimInstance Win32_OperatingSystem",
  "$cpus=@(Get-CimInstance Win32_Processor)",
  "$cores=($cpus|Measure-Object -Property NumberOfLogicalProcessors -Sum).Sum",
  "$load=($cpus|Measure-Object -Property LoadPercentage -Average).Average",
  "$up=[int]((Get-Date)-$os.LastBootUpTime).TotalSeconds",
  'Write-Output "###META"',
  'Write-Output ("arch="+$env:PROCESSOR_ARCHITECTURE)',
  'Write-Output ("hostname="+$env:COMPUTERNAME)',
  'Write-Output ("uptime="+$up)',
  'Write-Output ("os="+$os.Caption)',
  'Write-Output "###MEM"',
  'Write-Output ("total_kb="+$os.TotalVisibleMemorySize)',
  'Write-Output ("free_kb="+$os.FreePhysicalMemory)',
  'Write-Output "###CPU"',
  'Write-Output ("cores="+$cores)',
  'Write-Output ("busy="+$load)',
  'Write-Output "###DF"',
  'Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3"|ForEach-Object{if($_.Size -gt 0){$u=$_.Size-$_.FreeSpace;Write-Output ($_.DeviceID+"`t"+$_.Size+"`t"+$u+"`t"+$_.DeviceID)}}',
  'Write-Output "###PROC"',
  'Get-Process|Sort-Object WorkingSet64 -Descending|Select-Object -First 35|ForEach-Object{$mb=[int]([math]::Round($_.WorkingSet64/1MB));if($mb -ge 10){Write-Output ($_.Id.ToString()+"`t"+$_.ProcessName+"`t"+$mb)}}',
  'Write-Output "###END"',
].join(";")

export const WINDOWS_CMD = `powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(WINDOWS_PS, "utf16le").toString("base64")}`

function section(text, name) {
  const re = new RegExp(`###${name}\\r?\\n([\\s\\S]*?)(?=###|$)`)
  const m = text.match(re)
  return m ? m[1].trim() : ""
}

function parseMetaSection(out) {
  const meta = {}
  for (const line of section(out, "META").split(/\r?\n/)) {
    const idx = line.indexOf("=")
    if (idx > 0) meta[line.slice(0, idx).trim()] = line.slice(idx + 1).trim()
  }
  return meta
}

function cpuFromStat(line) {
  const v = String(line || "").trim().split(/\s+/).slice(1).map(Number)
  return {
    total: v.slice(0, 8).reduce((a, b) => a + (b || 0), 0),
    idle: (v[3] || 0) + (v[4] || 0),
    iowait: v[4] || 0,
  }
}

export function decodeThrottled(hexStr) {
  const clean = String(hexStr || "").trim()
  if (!/^0x[0-9a-f]+$/i.test(clean)) return null
  const val = Number.parseInt(clean, 16)
  return {
    raw: clean,
    undervoltageNow: (val & 0x1) !== 0,
    freqCappedNow: (val & 0x2) !== 0,
    throttledNow: (val & 0x4) !== 0,
    softTempLimitNow: (val & 0x8) !== 0,
    undervoltagePast: (val & 0x10000) !== 0,
    throttledPast: (val & 0x40000) !== 0,
    anyNow: (val & 0xf) !== 0,
  }
}

export function parseRemotePayload(out, ep) {
  if (!out || !out.includes("###END")) {
    return {
      host: ep.id,
      name: ep.name,
      kind: ep.kind,
      ts: Date.now(),
      reachable: false,
      error: "Unvollständige Antwort — Messung abgebrochen",
    }
  }

  const kb = (n) => Math.round(n / 1024)
  const meta = parseMetaSection(out)

  const mem = {}
  for (const line of section(out, "MEM").split("\n")) {
    const m = line.match(/^(\w+):\s+(\d+)/)
    if (m) mem[m[1]] = Number(m[2])
  }

  const load = section(out, "LOAD").split(/\s+/).map(Number)
  const cores = Math.max(1, Number(section(out, "NPROC")) || 1)
  const cpuA = cpuFromStat(section(out, "CPUSTAT_A"))
  const cpuB = cpuFromStat(section(out, "CPUSTAT_B"))
  const dt = cpuB.total - cpuA.total
  const di = cpuB.idle - cpuA.idle
  const dw = cpuB.iowait - cpuA.iowait

  let tempC = null
  let throttled = null
  for (const line of section(out, "THERMAL").split("\n")) {
    const idx = line.indexOf("=")
    if (idx <= 0) continue
    const k = line.slice(0, idx).trim()
    const v = line.slice(idx + 1).trim()
    if (k === "temp_mc" && /^\d+$/.test(v)) {
      const raw = Number(v)
      tempC = Math.round((raw > 1000 ? raw / 1000 : raw) * 10) / 10
    } else if (k === "throttled" && v) {
      throttled = decodeThrottled(v)
    }
  }

  const processes = []
  for (const line of section(out, "PROC").split("\n")) {
    if (!line.trim()) continue
    const [pid, name, rss, swap, ...rest] = line.split("\t")
    const cmd = rest.join("\t")
    if (!pid || !name) continue
    processes.push({
      kind: "proc",
      pid: Number(pid),
      name,
      label: name,
      cmd: (cmd || name).slice(0, 120),
      rssMb: kb(Number(rss) || 0),
      swapMb: kb(Number(swap) || 0),
      protected: /^(systemd|sshd|tailscaled|dockerd|containerd|agetty|dbus|init|wpa_supplicant|dhcpcd|NetworkManager|avahi-daemon)/i.test(name),
      group: /^(docker|containerd)/i.test(name)
        ? "docker"
        : /^(systemd|dbus|udev)/i.test(name)
          ? "system"
          : "other",
    })
  }

  const docker = []
  for (const line of section(out, "DOCKER").split("\n")) {
    if (!line.trim()) continue
    const [id, name, state, status] = line.split("\t")
    if (!id || !name) continue
    docker.push({
      kind: "docker",
      id,
      name,
      state,
      status,
      running: state === "running",
      memMeasured: false,
      protected: /(postgres|redis|traefik|caddy|portainer)/i.test(name),
    })
  }

  const volumes = []
  for (const line of section(out, "DF").split("\n")) {
    if (!line.trim()) continue
    const p = line.trim().split(/\s+/)
    if (p.length < 6) continue
    const total = Number(p[1])
    const used = Number(p[2])
    if (!Number.isFinite(total) || total <= 0) continue
    volumes.push({
      device: p[0],
      totalMb: Math.round(total / 1048576),
      usedMb: Math.round(used / 1048576),
      mount: p[5],
      pct: Math.round((used / total) * 100),
    })
  }

  const failedUnits = []
  for (const line of section(out, "FAILED").split("\n")) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const unit = trimmed.split(/\s+/)[0]
    if (unit) failedUnits.push(unit)
  }

  return {
    host: ep.id,
    name: ep.name,
    kind: ep.kind,
    ts: Date.now(),
    reachable: true,
    allowActions: ep.allowActions !== false,
    rootDir: ep.rootDir || "/",
    meta: {
      arch: meta.arch || "",
      hostname: meta.hostname || "",
      uptimeSec: Number(meta.uptime) || 0,
      model: meta.model || "",
      os: meta.os || "",
      tempC,
      throttled,
    },
    mem: {
      ramTotalMb: kb(mem.MemTotal || 0),
      ramUsedMb: kb((mem.MemTotal || 0) - (mem.MemAvailable || 0)),
      ramAvailMb: kb(mem.MemAvailable || 0),
      swapTotalMb: kb(mem.SwapTotal || 0),
      swapUsedMb: kb((mem.SwapTotal || 0) - (mem.SwapFree || 0)),
    },
    cpu: {
      cores,
      busyPct: dt > 0 ? Math.max(0, Math.min(100, Math.round(((dt - di) / dt) * 100))) : 0,
      ioWaitPct: dt > 0 ? Math.max(0, Math.min(100, Math.round((dw / dt) * 100))) : 0,
      load1: load[0] || 0,
      load5: load[1] || 0,
      load15: load[2] || 0,
    },
    processes: processes.sort((a, b) => b.rssMb + b.swapMb - (a.rssMb + a.swapMb)).slice(0, 40),
    docker,
    volumes,
    failedUnits,
  }
}

export function parseMacOsPayload(out, ep) {
  if (!out || !out.includes("###END")) {
    return {
      host: ep.id,
      name: ep.name,
      kind: ep.kind,
      ts: Date.now(),
      reachable: false,
      error: "Unvollständige Antwort — Messung abgebrochen",
    }
  }

  const meta = parseMetaSection(out)
  const memText = section(out, "MEM")
  const memBytes = Number((memText.match(/^mem_bytes=(\d+)/m) || [])[1] || 0)
  const pageSize = Number((memText.match(/page size of (\d+) bytes/i) || [])[1] || 16384)
  const pages = (label) => {
    const m = memText.match(new RegExp(`^${label}:\\s+(\\d+)\\.`, "m"))
    return m ? Number(m[1]) : 0
  }
  const activePages = pages("Pages active") + pages("Pages wired down") + pages("Pages occupied by compressor")
  const ramTotalMb = Math.round(memBytes / 1048576)
  const ramUsedMb = Math.min(ramTotalMb, Math.round((activePages * pageSize) / 1048576))

  const cpuText = section(out, "CPU")
  const cores = Math.max(1, Number((cpuText.match(/^cores=(\d+)/m) || [])[1] || 1))
  const loadMatch = cpuText.match(/^load=\{\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)/m)
  const load1 = Number(loadMatch?.[1] || 0)
  const load5 = Number(loadMatch?.[2] || 0)
  const load15 = Number(loadMatch?.[3] || 0)

  const volumes = []
  for (const line of section(out, "DF").split("\n")) {
    if (!line.trim()) continue
    const [device, totalStr, usedStr, mount] = line.split("\t")
    const total = Number(totalStr)
    const used = Number(usedStr)
    if (!device || !mount || !Number.isFinite(total) || total <= 0) continue
    volumes.push({
      device,
      totalMb: Math.round(total / 1048576),
      usedMb: Math.round(used / 1048576),
      mount,
      pct: Math.round((used / total) * 100),
    })
  }

  const processes = []
  for (const line of section(out, "PROC").split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)
    if (!m) continue
    const pid = Number(m[1])
    const rssMb = Math.round(Number(m[2]) / 1024)
    const cmd = m[3].trim()
    const name = cmd.split("/").pop() || cmd
    if (rssMb < 10) continue
    processes.push({
      kind: "proc",
      pid,
      name,
      label: name,
      cmd: cmd.slice(0, 120),
      rssMb,
      swapMb: 0,
      protected: /^(launchd|sshd|tailscaled|WindowServer|kernel_task)/i.test(name),
      group: "other",
    })
  }

  const docker = []
  for (const line of section(out, "DOCKER").split("\n")) {
    if (!line.trim()) continue
    const [id, name, state, status] = line.split("\t")
    if (!id || !name) continue
    docker.push({
      kind: "docker",
      id,
      name,
      state,
      status,
      running: state === "running",
      memMeasured: false,
      protected: /(postgres|redis|traefik|caddy|portainer)/i.test(name),
    })
  }

  return {
    host: ep.id,
    name: ep.name,
    kind: "macos",
    ts: Date.now(),
    reachable: true,
    allowActions: ep.allowActions !== false,
    rootDir: ep.rootDir || "/",
    meta: {
      arch: meta.arch || "",
      hostname: meta.hostname || "",
      uptimeSec: Number(meta.uptime) || 0,
      model: meta.model || "",
      os: meta.os || "macOS",
      tempC: null,
      throttled: null,
    },
    mem: {
      ramTotalMb,
      ramUsedMb,
      ramAvailMb: Math.max(0, ramTotalMb - ramUsedMb),
      swapTotalMb: 0,
      swapUsedMb: 0,
    },
    cpu: {
      cores,
      busyPct: Math.min(100, Math.round((load1 / cores) * 100)),
      load1,
      load5,
      load15,
    },
    processes: processes.slice(0, 40),
    docker,
    volumes,
    failedUnits: [],
  }
}

export function parseWindowsPayload(out, ep) {
  if (!out || !out.includes("###END")) {
    return {
      host: ep.id,
      name: ep.name,
      kind: ep.kind,
      ts: Date.now(),
      reachable: false,
      error: "Unvollständige Antwort — Messung abgebrochen",
    }
  }

  const meta = parseMetaSection(out)
  const memText = section(out, "MEM")
  const totalKb = Number((memText.match(/^total_kb=(\d+)/m) || [])[1] || 0)
  const freeKb = Number((memText.match(/^free_kb=(\d+)/m) || [])[1] || 0)
  const ramTotalMb = Math.round(totalKb / 1024)
  const ramAvailMb = Math.round(freeKb / 1024)
  const ramUsedMb = Math.max(0, ramTotalMb - ramAvailMb)

  const cpuText = section(out, "CPU")
  const cores = Math.max(1, Number((cpuText.match(/^cores=(\d+)/m) || [])[1] || 1))
  const busyPct = Math.max(0, Math.min(100, Math.round(Number((cpuText.match(/^busy=([\d.,]+)/m) || [])[1]?.replace(",", ".") || 0))))

  const volumes = []
  for (const line of section(out, "DF").split(/\r?\n/)) {
    if (!line.trim()) continue
    const [device, totalStr, usedStr, mount] = line.split("\t")
    const total = Number(totalStr)
    const used = Number(usedStr)
    if (!device || !mount || !Number.isFinite(total) || total <= 0) continue
    volumes.push({
      device,
      totalMb: Math.round(total / 1048576),
      usedMb: Math.round(used / 1048576),
      mount,
      pct: Math.round((used / total) * 100),
    })
  }

  const processes = []
  for (const line of section(out, "PROC").split(/\r?\n/)) {
    if (!line.trim()) continue
    const [pidStr, name, mbStr] = line.split("\t")
    const pid = Number(pidStr)
    const rssMb = Number(mbStr) || 0
    if (!pid || !name) continue
    processes.push({
      kind: "proc",
      pid,
      name,
      label: name,
      cmd: name,
      rssMb,
      swapMb: 0,
      protected: /^(System|Registry|csrss|wininit|winlogon|services|lsass|svchost|smss|dwm|Memory Compression|tailscaled)$/i.test(name),
      group: "other",
    })
  }

  return {
    host: ep.id,
    name: ep.name,
    kind: "windows",
    ts: Date.now(),
    reachable: true,
    allowActions: false,
    rootDir: ep.rootDir || "C:\\",
    meta: {
      arch: meta.arch || "",
      hostname: meta.hostname || "",
      uptimeSec: Number(meta.uptime) || 0,
      model: "",
      os: meta.os || "Windows",
      tempC: null,
      throttled: null,
    },
    mem: {
      ramTotalMb,
      ramUsedMb,
      ramAvailMb,
      swapTotalMb: 0,
      swapUsedMb: 0,
    },
    cpu: {
      cores,
      busyPct,
      load1: 0,
      load5: 0,
      load15: 0,
    },
    processes: processes.slice(0, 40),
    docker: [],
    volumes,
    failedUnits: [],
  }
}

function friendlySshError(e) {
  const errText = String(e.stderr || e.message || "unbekannt").trim()
  const tsDenied = errText.match(/tailnet policy does not permit you to SSH as user "([^"]+)"/i)
  if (tsDenied) {
    return `Tailscale-SSH verbietet Benutzer „${tsDenied[1]}“ — in Modul-Einstellungen meist auf „root“ ändern oder Tailnet-ACL anpassen`
  }
  if (e.code === "ETIMEDOUT" || /timed out/i.test(errText)) {
    return "SSH-Zeitüberschreitung — Gerät offline oder Tailscale nicht aktiv"
  }
  if (/Connection refused/i.test(errText)) {
    return "SSH abgelehnt — läuft sshd auf dem Gerät?"
  }
  if (/Permission denied/i.test(errText)) {
    return "SSH-Anmeldung abgelehnt — SSH-Key hinterlegen (ssh-copy-id)"
  }
  return errText.split(/\r?\n/)[0].slice(0, 200)
}

export async function detectRemoteKind(ep) {
  const probeUnix = 'uname -sr 2>/dev/null; tr -d "\\0" < /proc/device-tree/model 2>/dev/null || true; test -f /etc/synoinfo.conf && echo __SYNO__ || true'
  try {
    const { stdout } = await run("ssh", [...sshBaseArgs(ep, 4), probeUnix], { timeout: 10000, maxBuffer: 512 * 1024 })
    if (stdout.includes("__SYNO__")) return "diskstation"
    if (/Darwin/i.test(stdout)) return "macos"
    if (/Raspberry|\+rpt-rpi-|raspi/i.test(stdout)) return "raspberry"
    if (/Linux/i.test(stdout)) return "linux"
  } catch (e) {
    const combined = `${e.stderr || ""}\n${e.stdout || ""}\n${e.message || ""}`
    if (/tailnet policy|Permission denied|Connection refused|timed out|ETIMEDOUT|No route|Could not resolve/i.test(combined)) {
      throw new Error(friendlySshError(e))
    }
  }
  try {
    const { stdout } = await run(
      "ssh",
      [...sshBaseArgs(ep, 4), "powershell -NoProfile -NonInteractive -Command \"Write-Output $env:OS\""],
      { timeout: 10000, maxBuffer: 256 * 1024 }
    )
    if (/Windows_NT/i.test(stdout)) return "windows"
  } catch (e) {
    throw new Error(friendlySshError(e))
  }
  return "linux"
}

export async function snapshotRemote(ep) {
  if (!ep?.host) {
    return {
      host: ep?.id || "remote",
      name: ep?.name || "Endpunkt",
      kind: ep?.kind || "linux",
      ts: Date.now(),
      reachable: false,
      error: "Host / Tailscale-IP nicht konfiguriert",
    }
  }
  const t0 = Date.now()
  try {
    const script = ep.kind === "windows"
      ? WINDOWS_CMD
      : ep.kind === "macos"
        ? MACOS_SCRIPT
        : LINUX_SCRIPT
    const r = await run(
      "ssh",
      [...sshBaseArgs(ep, 4), script],
      { timeout: 15000, maxBuffer: 4 * 1024 * 1024 }
    )
    const parsed = ep.kind === "windows"
      ? parseWindowsPayload(r.stdout, ep)
      : ep.kind === "macos"
        ? parseMacOsPayload(r.stdout, ep)
        : parseRemotePayload(r.stdout, ep)
    return { ...parsed, tookMs: Date.now() - t0 }
  } catch (e) {
    return {
      host: ep.id,
      name: ep.name,
      kind: ep.kind,
      ts: Date.now(),
      reachable: false,
      error: friendlySshError(e),
    }
  }
}
