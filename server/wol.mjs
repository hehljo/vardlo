// Wake-on-LAN fuer Rechner im Heim-LAN, ausgeloest vom VPS.
//
// Der Weg ist zwangslaeufig indirekt: ein Magic Packet ist ein
// UDP-Broadcast und stirbt am ersten Router. Vom VPS aus laesst sich der
// Gaming-PC also NICHT direkt wecken — auch nicht ueber Tailscale, denn
// Tailscale routet Unicast zwischen Knoten, keinen LAN-Broadcast. Der
// einzige Rechner, der dauerhaft im richtigen Netz haengt und den wir
// erreichen, ist die DiskStation. Sie sendet, wir geben nur den Befehl:
//
//     VPS  --ssh/tailscale-->  DiskStation  --broadcast-->  Gaming-PC
//
// GRUNDSATZ (derselbe wie in actions.mjs): Ein Rueckgabewert ist keine
// Wirkung. Ein Sendebefehl meldet Erfolg, sobald das Paket die
// Netzwerkkarte verlassen hat — ueber den Zustand des Zielrechners sagt
// das GAR NICHTS. Ob der PC wirklich hochkommt, weiss nur, wer danach
// nachsieht. Deshalb ist die Erreichbarkeitspruefung hier kein Beiwerk,
// sondern der eigentliche Beweis.
//
// ── Warum Python und nicht `synonet` ────────────────────────────────
// Der Nutzer weckt den PC seit Monaten per `synonet --wake <mac> eth0`
// aus dem DSM-Aufgabenplaner. Der Aufruf ist erprobt — aber NICHT ueber
// diesen Weg nutzbar, gemessen am 04.09.2026:
//
//   /usr/syno/sbin/synonet  →  -rwx------  root root
//
// Der Aufgabenplaner laeuft als root, unsere SSH-Sitzung als normaler
// Benutzer; `sudo` verlangt auf der DS ein Passwort. Der erprobte Pfad
// existiert fuer uns also schlicht nicht. Ein Magic Packet ist dafuer
// zu simpel, um daran zu scheitern: 6x 0xFF, dann 16x die MAC, als
// UDP-Broadcast. Python3 liegt auf der DS (/usr/bin/python3) und darf
// broadcasten, ohne root zu sein.
//
// ── Warum nicht `eth0` ──────────────────────────────────────────────
// Die DS faehrt Open vSwitch (Virtual Machine Manager), das LAN-Interface
// heisst dort haeufig `ovs_eth0` — ein `eth0` gibt es nicht. Der
// Sender bindet deshalb an gar kein Interface namentlich, sondern
// schickt an die Broadcast-Adressen; das ueberlebt auch ein Umbenennen.

import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { getEndpoint, sshBaseArgs } from "./endpoints.mjs"

const run = promisify(execFile)

// ── Zielrechner ───────────────────────────────────────────────────────
// Aus der Umgebung, damit MAC und Ports nicht im Code stehen. Format:
//   WOL_TARGETS=id|Anzeigename|mac|ports[,weiterer...]
// Trenner ist bewusst `|`, nicht `:` — eine MAC enthaelt selbst
// Doppelpunkte und wuerde jeden Doppelpunkt-Parser zerlegen.
//
// Die Sondierungsports sind bewusst TCP und bewusst mehrere. ICMP waere
// hier die falsche Messgroesse: die Windows-Firewall verwirft Ping in der
// Standardeinstellung, ein wacher PC saehe damit aus wie ein toter. Ein
// TCP-Connect auf einen Port, den Windows selbst offenhaelt (RDP 3389,
// SMB 445, RPC 135), beweist dagegen: Netzwerkstack oben, Dienste
// gestartet, anmeldebereit.
// `ip` ist optional und nur ein Rueckfall. Er ist noetig, weil der
// ARP-Cache genau dann leer ist, wenn man ihn am dringendsten braucht:
// ein schlafender Rechner faellt nach wenigen Minuten heraus, und
// unmittelbar nach dem Wecken steht er noch nicht wieder drin. Ohne
// Rueckfall haette die Kachel in der gesamten Hochfahrphase keine
// Adresse zum Anklopfen — gemessen am 04.09.2026, der Eintrag war nach
// dem Ausschalten verschwunden.
const DEFAULT_TARGETS = []

const MAC_RE = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i
const ID_RE = /^[a-z0-9-]{1,32}$/i
const IP_RE = /^\d{1,3}(\.\d{1,3}){3}$/

function parseTargets() {
  const raw = process.env.WOL_TARGETS
  if (!raw) return DEFAULT_TARGETS

  const out = []
  for (const entry of raw.split(",")) {
    const [id, name, mac, ip = "", ports = "3389/445/135"] = entry.trim().split("|")
    if (!ID_RE.test(id || "") || !MAC_RE.test(mac || "")) continue
    const portList = String(ports)
      .split("/")
      .map((p) => Number(p))
      .filter((p) => Number.isInteger(p) && p > 0 && p < 65536)
    if (!portList.length) continue
    out.push({
      id,
      name: name || id,
      mac: mac.toLowerCase(),
      ip: IP_RE.test(ip) ? ip : null,
      ports: portList,
    })
  }
  return out.length ? out : DEFAULT_TARGETS
}

export const WOL_TARGETS = parseTargets()

export function findTarget(id) {
  return WOL_TARGETS.find((t) => t.id === id) || null
}

async function dsTarget() {
  const ep = await getEndpoint("ds")
  const host = ep?.host || process.env.DS_HOST || ""
  const user = ep?.user || process.env.DS_USER || "nas-user"
  const port = ep?.port || 22
  return { host, user, port }
}

async function ds(cmdline, timeout = 20000) {
  const t = await dsTarget()
  return run(
    "ssh",
    [...sshBaseArgs(t, 8), cmdline],
    { timeout }
  )
}

// ── Erreichbarkeit ────────────────────────────────────────────────────
// Gemessen wird VON DER DISKSTATION AUS, nicht vom VPS. Das ist keine
// Bequemlichkeit, sondern notwendig: der Gaming-PC hat keine
// Tailscale-Adresse und ist vom VPS aus ueberhaupt nicht adressierbar.
// Die einzige Stelle, die ihn sehen kann, ist dieselbe, die ihn weckt.
//
// Gemessen wird AUSSCHLIESSLICH per TCP-Connect. Der ARP-Zustand wird
// bewusst NICHT als Erreichbarkeitssignal verwendet, auch wenn er
// verlockend aussieht: `ip neigh` meldet fuer einen laengst
// ausgeschalteten Rechner munter `REACHABLE`, weil der Kernel nur seinen
// eigenen Cache beschreibt, nicht den Zustand der Gegenstelle. Am
// 04.09.2026 lieferte genau diese Verwechslung in einem Testlauf sechsmal
// hintereinander "REACHABLE" fuer einen PC, der stromlos war. ARP dient
// hier nur der IP-Findung — nie dem Urteil.
//
// Die Rueckgabe kennt DREI Ausgaenge, nicht zwei: erreichbar, nicht
// erreichbar, und "nicht gemessen" (DS weg, SSH aus). Der dritte ist
// wichtig — waere er als "nicht erreichbar" getarnt, wuerde eine kaputte
// SSH-Verbindung als schlafender PC angezeigt, und man wartete auf einen
// Rechner, der laengst laeuft.
export async function probe(target) {
  const t = typeof target === "string" ? findTarget(target) : target
  if (!t) return { measured: false, reachable: false, reason: "unbekanntes Ziel" }
  const dsCfg = await dsTarget()
  if (!dsCfg.host) return { measured: false, reachable: false, reason: "DS_HOST nicht gesetzt" }

  const mac = t.mac
  // Je Port ein TCP-Connect mit kurzem Zeitlimit. Das abschliessende
  // `|| true` je Test ist noetig, nicht kosmetisch: ein zugemachter Port
  // liefert einen Fehlercode, und der wuerde sich sonst bis zum
  // Exit-Code des ganzen Aufrufs durchschlagen.
  const portTests = t.ports
    .map((p) => `{ timeout 2 sh -c "echo >/dev/tcp/$IP/${p}" 2>/dev/null && echo "OPEN ${p}"; } || true`)
    .join("; ")

  let out
  try {
    const r = await ds(
      // IP zur MAC finden. Der ARP-Cache ist die einzige Quelle, die ohne
      // feste IP-Vergabe auskommt; `ip neigh` als zweiter Versuch, falls
      // `arp` fehlt. Ein ausgeschalteter Rechner steht oft noch drin —
      // deshalb ist die gefundene IP nur eine Adresse zum Anklopfen,
      // keine Aussage ueber seinen Zustand.
      //
      // Zwei Fallen, beide am 04.09.2026 gemessen:
      //
      // 1. KEINE geschachtelten Anfuehrungszeichen. execFile uebergibt
      //    das Kommando als EIN Argument, die Gegenseite zerlegt es aber
      //    erneut mit ihrer Shell; ein `awk '...'` bricht dabei auf und
      //    die Sondierung lief mit "Command failed" ins Leere. Deshalb
      //    `grep -i`, dessen Muster in doppelte Quotes passt.
      //
      // 2. `cut -d" "` trifft NICHT: `arp -n` trennt seine Spalten mit
      //    mehreren Leerzeichen, das Feld 1 waere leer. `tr -s` presst
      //    sie vorher auf eines zusammen.
      //
      // Und `exit 0` am Ende: ohne das bestimmt der letzte Befehl den
      // Exit-Code — ein zugemachter Port ist aber ein MESSERGEBNIS, kein
      // Fehler. Sonst faellt jede Sondierung eines schlafenden Rechners
      // in den catch-Zweig und meldet "nicht gemessen" statt "aus".
      `IP=$(arp -n 2>/dev/null | tr -s " " | grep -i " ${mac} " | head -1 | cut -d" " -f1); ` +
        `if [ -z "$IP" ]; then IP=$(ip neigh 2>/dev/null | tr -s " " | grep -i "lladdr ${mac} " | head -1 | cut -d" " -f1); fi; ` +
        // Rueckfall auf die konfigurierte IP. Erst hier, nicht zuerst:
        // der ARP-Cache kennt die AKTUELLE Adresse, die feste ist nur
        // eine Annahme aus der Vergangenheit.
        (t.ip ? `if [ -z "$IP" ]; then IP=${t.ip}; fi; ` : "") +
        `if [ -z "$IP" ]; then echo NOIP; else echo "IP $IP"; ${portTests}; fi; exit 0`,
      25000
    )
    out = r.stdout
  } catch (e) {
    // SSH selbst kaputt — das ist "nicht gemessen", nicht "PC ist aus".
    return {
      measured: false,
      reachable: false,
      reason: String(e.stderr || e.message || "DS nicht erreichbar").slice(0, 150),
    }
  }

  const ipLine = out.match(/^IP (\S+)/m)
  const openPorts = [...out.matchAll(/^OPEN (\d+)/gm)].map((m) => Number(m[1]))

  if (!ipLine) {
    // Keine IP bekannt: der Rechner hat sich seit dem letzten
    // Cache-Verfall nicht gemeldet. Gemessen, aber ohne Adresse — es
    // gibt nichts, wo man anklopfen koennte.
    return { measured: true, reachable: false, ip: null, openPorts: [], reason: "keine IP bekannt" }
  }

  return {
    measured: true,
    reachable: openPorts.length > 0,
    ip: ipLine[1],
    openPorts,
    reason: openPorts.length
      ? `erreichbar (Port ${openPorts.join(", ")})`
      : "antwortet noch nicht",
  }
}

// ── Magic Packet ──────────────────────────────────────────────────────
// Die MAC wird als Hex-Literal in den Python-Aufruf gesetzt, nachdem sie
// gegen MAC_RE geprueft wurde — sie kann damit keine Sonderzeichen
// enthalten. Gesendet wird an die allgemeine und die subnetz-eigene
// Broadcast-Adresse, jeweils auf Port 9 und 7: Karten und Router sind
// da unterschiedlich waehlerisch, und vier Pakete kosten nichts.
// Das Python-Programm geht base64-kodiert ueber die Leitung. Grund ist
// derselbe wie bei der Sondierung: execFile uebergibt EIN Argument, die
// Gegenseite zerlegt es mit ihrer eigenen Shell erneut — ein Programm mit
// Anfuehrungszeichen, Klammern und Zeilenumbruechen ueberlebt das nicht
// zuverlaessig. Base64 enthaelt nur [A-Za-z0-9+/=] und hat damit kein
// einziges Zeichen, an dem sich eine Shell verschlucken koennte.
//
// Die Broadcast-Adresse wird zur Laufzeit aus den Interfaces der DS
// gelesen, statt "192.168.1.255" fest einzutragen: eine feste Adresse
// waere eine Vermutung ueber das Heimnetz, die beim naechsten
// Router-Wechsel still falsch wird.
// Exportiert, damit die Zielermittlung geprueft werden kann, ohne sie im
// Test nachzubauen. Ein Test, der die Logik selbst enthaelt, prueft nur
// seine eigene Kopie.
export function wakeScript(mac) {
  const hex = mac.replace(/:/g, "").toLowerCase()
  const py = [
    "import socket,sys,subprocess,re",
    `pkt=b"\\xff"*6+bytes.fromhex("${hex}")*16`,
    "d={'255.255.255.255'}",
    "try:",
    "    o=subprocess.run(['ip','-4','addr'],capture_output=True,text=True,timeout=5).stdout",
    // Nur echte LAN-Interfaces. Ohne den Filter gingen die Pakete auch an
    // jede Docker-Bridge und jedes Container-Netz der DS — gemessen am
    // 04.09.2026 waren das 54 statt 4 Pakete. Geschadet hat es nicht,
    // aber es verschickt ein Weckpaket fuer einen Heim-PC in ein Dutzend
    // Container-Netze, in denen er nie sein kann.
    //
    // `ip -4 addr` gruppiert je Interface: eine Kopfzeile '<n>: <name>:'
    // und darunter eingerueckte inet-Zeilen. Durchgegangen wird
    // zeilenweise mit einem mitgefuehrten Interface-Namen — bewusst ohne
    // mehrzeiligen Regex: dieses Programm laeuft durch Node, base64 und
    // eine fremde Shell, und jede Backslash-Ebene darin ist eine
    // Gelegenheit, ein Muster still zu zerlegen. Ein zu scharfes Muster
    // faellt hier nicht auf — es liefert einfach weniger Ziele. Genau das
    // passierte am 04.09.2026: uebrig blieb nur 255.255.255.255, die
    // subnetz-eigene Broadcast-Adresse fehlte.
    "    cur=''",
    "    for ln in o.splitlines():",
    "        if ln[:1].isdigit() and ': ' in ln:",
    "            cur=ln.split(': ',1)[1].split(':')[0].split('@')[0].strip()",
    "        elif ' brd ' in ln and ' inet ' in ln:",
    "            if cur=='lo' or cur.startswith(('docker','br-','veth','hassio','tun','tap','sit')): continue",
    "            p=ln.split()",
    "            d.add(p[p.index('brd')+1])",
    "except Exception: pass",
    "d-={'127.255.255.255'}",
    // 169.254.x ist link-local: ein Interface ohne DHCP-Antwort. Dort
    // haengt definitiv kein konfigurierter Heim-PC.
    "d={a for a in d if not a.startswith('169.254.')}",
    "s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)",
    "s.setsockopt(socket.SOL_SOCKET,socket.SO_BROADCAST,1)",
    "n=0",
    "for a in sorted(d):",
    "    for p in (9,7):",
    "        try:",
    "            s.sendto(pkt,(a,p)); n+=1",
    "        except OSError as e:",
    "            print('FEHLER %s:%d %s'%(a,p,e),file=sys.stderr)",
    "print('SENT %d'%n)",
  ].join("\n")
  return `echo ${Buffer.from(py).toString("base64")} | base64 -d | python3`
}

// ── Wecken ────────────────────────────────────────────────────────────
// Sendet das Magic Packet und meldet AUSDRUECKLICH nur, dass gesendet
// wurde. Der Aufrufer ist dafuer zustaendig, danach zu messen; diese
// Funktion behauptet nichts ueber den Zustand des Zielrechners.
export async function wake(id) {
  const t = findTarget(id)
  if (!t) return { ok: false, reason: "unbekanntes Ziel" }
  const dsCfg = await dsTarget()
  if (!dsCfg.host) return { ok: false, reason: "DS_HOST nicht gesetzt" }

  // Nochmal geprueft, obwohl parseTargets() schon prueft: diese Zeile
  // geht in eine Shell. Eine Pruefung am Eingang schuetzt nicht, wenn
  // spaeter jemand einen zweiten Weg zu dieser Funktion baut.
  if (!MAC_RE.test(t.mac)) return { ok: false, reason: "ungueltige Zielkonfiguration" }

  // Ein bereits laufender Rechner soll nicht als "geweckt" gemeldet
  // werden — sonst steht im Protokoll ein Weckvorgang, der keiner war.
  const before = await probe(t)
  if (before.measured && before.reachable) {
    return { ok: true, already: true, reason: `${t.name} war schon wach`, probe: before }
  }

  let out
  try {
    const r = await ds(wakeScript(t.mac), 20000)
    out = r.stdout
  } catch (e) {
    return {
      ok: false,
      reason: String(e.stderr || e.message || "Senden fehlgeschlagen").slice(0, 150),
    }
  }

  // "SENT 0" heisst: Python lief, aber jedes einzelne sendto() ist
  // gescheitert. Ohne diese Pruefung waere ein erfolgreicher Prozessstart
  // als erfolgreicher Versand durchgegangen — der Klassiker.
  const sent = Number((out.match(/SENT (\d+)/) || [])[1] || 0)
  if (sent === 0) return { ok: false, reason: "kein Paket verschickt (Broadcast blockiert?)" }

  // Bewusst KEIN "geweckt". Gesendet ist nicht wach.
  return {
    ok: true,
    sent,
    reason: `Magic Packet an ${t.name} gesendet (${sent}x) — Erreichbarkeit wird geprueft`,
    probe: before,
  }
}
