// Dashboard-Server. Bindet NUR an Tailscale + localhost.
//
// Das Dashboard darf Prozesse beenden und Container stoppen. Es gehoert
// deshalb nicht ans offene Netz — auch nicht "kurz zum Testen". Die
// Bindung ist die eigentliche Sicherung; der Login ist die zweite.

import express from "express"
import session from "express-session"
import FileStoreFactory from "session-file-store"
import helmet from "helmet"
import rateLimit from "express-rate-limit"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { networkInterfaces } from "node:os"

import {
  CONF_DIR,
  DEFAULT_USER,
  ROOT_DIR as ROOT,
  getResetCommand,
  hashPassword,
  loadConfig,
  loadOrCreateSecret,
  saveConfig,
  verifyPassword,
} from "./auth-config.mjs"
import { snapshot } from "./collect.mjs"
import { snapshotDs } from "./collect-ds.mjs"
import { snapshotRemote, detectRemoteKind } from "./collect-remote.mjs"
import * as act from "./actions.mjs"
import { findings, vacuumJournal } from "./findings.mjs"
import { WOL_TARGETS, findTarget, wake, probe } from "./wol.mjs"
import * as aiAccounts from "./ai-accounts.mjs"
import { CODEX_RESET_SOURCE, getCodexResetStatus } from "./codex-reset.mjs"
import { CLAUDE_RESET_SOURCE, getClaudeResetStatus } from "./claude-reset.mjs"
import * as proxmox from "./proxmox.mjs"
import * as proxmoxApps from "./proxmox-apps.mjs"
import * as hostApps from "./host-apps.mjs"
import * as endpointsStore from "./endpoints.mjs"
import * as layoutStore from "./layout.mjs"
import * as snippetsStore from "./snippets.mjs"

const PORT = Number(process.env.PORT || 8899)

// Tailscale-Adresse dieses Hosts finden. Ohne sie waere die einzige
// Alternative 0.0.0.0 — und damit das offene Netz.
function tailscaleIp() {
  for (const list of Object.values(networkInterfaces())) {
    for (const i of list || []) {
      if (i.family === "IPv4" && i.address.startsWith("100.")) return i.address
    }
  }
  return null
}

const app = express()
app.set("trust proxy", 1)
app.use(express.json({ limit: "64kb" }))
app.use(
  helmet({
    // Ohne HTTPS wuerde HSTS die Seite unerreichbar machen.
    hsts: false,
    // upgrade-insecure-requests MUSS aus.
    //
    // Helmet setzt die Direktive standardmaessig. Der Browser laedt dann
    // zwar die Seite ueber http, holt aber CSS und JS ueber https — und
    // bekommt ERR_SSL_PROTOCOL_ERROR, weil hier kein TLS lauscht. Die
    // Seite bleibt komplett schwarz: HTML kommt an, das leere <div id=
    // "root"> wird nie gefuellt. Gemessen am 29.08.2026 ueber die
    // Tailscale-IP; ueber 127.0.0.1 faellt es NICHT auf, weil localhost
    // als vertrauenswuerdiger Ursprung gilt und die Direktive dort nicht
    // greift. Genau deshalb sah der lokale Test gruen aus.
    //
    // Wer spaeter echtes HTTPS davorsetzt (tailscale serve), kann sie
    // wieder anschalten — noetig ist sie dann aber auch nicht mehr.
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        manifestSrc: ["'self'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
      },
    },
  })
)

// Das Signier-Geheimnis MUSS vor dem Sitzungs-Aufbau auf der Platte
// stehen — und zwar auch dann, wenn noch gar nichts eingerichtet ist.
//
// Vorher stand hier `cfg.sessionSecret || randomBytes(32)`: fehlte die
// Konfiguration beim Start, lief der Prozess mit einem Zufallswert, den
// er nirgends festhielt. Die Einrichtung schrieb danach ein EIGENES
// sessionSecret in die Datei — der laufende Prozess signierte aber
// weiter mit seinem Zufallswert. Beim naechsten Neustart wuerfelte er
// erneut, und jedes bestehende Cookie war ungueltig: 401, im Browser als
// "Sitzung abgelaufen". Gemessen 03.09.2026: Prozessstart 08:40:07,
// Konfiguration geschrieben 08:46:17 — sechs Minuten Versatz, und das
// Geheimnis in der Datei war nie das, mit dem signiert wurde.
//
// Deshalb: einmal erzeugen, sofort speichern, ab da unveraendert. Die
// Einrichtung erzeugt KEIN neues mehr (siehe /api/setup).
const SESSION_SECRET = await loadOrCreateSecret()

// Sessions auf Platte statt im RAM: ein Neustart des Service (Deploy,
// Absturz, Server-Reboot) darf angemeldete Geraete nicht ausloggen. Mit
// MemoryStore (Default) war jede Sitzung nach einem Neustart tot — das
// Cookie im Browser sah gueltig aus, der Server kannte die Session-ID
// aber nicht mehr und antwortete 401 "Sitzung abgelaufen". Gemessen
// 03.09.2026: Neustart am 01.09. abends, danach fuer alle bestehenden
// Cookies sofort 401.
const FileStore = FileStoreFactory(session)
app.use(
  session({
    name: "dash.sid",
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    store: new FileStore({
      path: join(CONF_DIR, "sessions"),
      ttl: 30 * 24 * 3600,
      retries: 0,
      // Fehler des Sitzungsspeichers nicht verschlucken: schlaegt das
      // Lesen oder Schreiben fehl, soll das in der Logdatei stehen und
      // nicht wortlos verschwinden. Die Anmeldung ist zwar abgeschaltet,
      // die Sitzung traegt aber weiter den Anzeigenamen.
      logFn: (...a) => console.error("[SESSION-STORE]", ...a),
    }),
    cookie: { httpOnly: true, sameSite: "lax", maxAge: 30 * 24 * 3600 * 1000 },
  })
)

// Anmeldeversuche begrenzen. Auch im Tailnet: ein kompromittiertes
// Geraet im eigenen Netz ist genau der Fall, gegen den der Login steht.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Zu viele Fehlversuche — bitte in ein paar Minuten erneut versuchen" },
})

// Anmeldung ueber Tailscale statt ueber Passwort und Sitzung
// (04.09.2026). Die eigene Sitzungsverwaltung war ueber Tage die
// Fehlerquelle statt eine Sicherung — wiederholt "Sitzung abgelaufen"
// direkt nach dem Anmelden.
//
// `tailscale serve` setzt bei jedem Aufruf Kopfzeilen mit der Identitaet
// des anfragenden Geraets (gemessen 04.09.2026: tailscale-user-login,
// tailscale-user-name). Tailscale hat da bereits angemeldet — ein
// zweites Passwort davor bringt keinen zusaetzlichen Schutz, nur eine
// zweite Stelle, die kaputtgehen kann. Kein Cookie, keine Sitzung,
// nichts, was ablaufen kann.
//
// WICHTIG — warum die Herkunft geprueft wird: eine Kopfzeile kann jeder
// mitschicken. Wuerde sie blind geglaubt, koennte ein direkter Aufruf an
// Port 8899 sich als beliebiger Nutzer ausgeben. Tailscale setzt die
// Kopfzeilen nur beim Weiterreichen und entfernt mitgebrachte dabei —
// aber nur auf DIESEM Weg. Deshalb zaehlt die Identitaet ausschliesslich
// bei einem Aufruf ueber 127.0.0.1 (so kommt der Proxy an) und nie von
// einer anderen Adresse.
const TS_LOGIN = "tailscale-user-login"

function tailscaleUser(req) {
  const login = req.headers[TS_LOGIN]
  if (!login) return null
  // Der Weiterleitung kommt aus dem eigenen Rechner. Ein Aufruf, der
  // direkt von einer Tailscale-Adresse kommt, hat den Proxy NICHT
  // durchlaufen — seine Kopfzeilen sind dann selbst gesetzt.
  const from = req.socket?.remoteAddress || ""
  const ueberProxy = from === "127.0.0.1" || from === "::1" || from === "::ffff:127.0.0.1"
  if (!ueberProxy) return null
  return String(req.headers["tailscale-user-name"] || login).trim() || null
}

function requireAuth(req, res, next) {
  const u = tailscaleUser(req)
  if (u) {
    req.tsUser = u
    return next()
  }
  // Kein Tailscale-Kopf: der Zugriff laeuft direkt auf Port 8899 statt
  // ueber den Proxy. Das ist im Tailnet weiterhin moeglich und bleibt
  // erlaubt — die Bindung an Tailscale und localhost (siehe Kopf der
  // Datei) ist die Sicherung, die hier traegt. Wer das enger haben will,
  // ersetzt die naechste Zeile durch ein 401.
  return next()
}

// ── Einrichtung & Anmeldung ───────────────────────────────────────────
app.get("/api/setup-state", async (_req, res) => {
  const c = await loadConfig()
  res.json({
    configured: Boolean(c?.passHash),
    resetCommand: getResetCommand(),
  })
})

app.post("/api/setup", loginLimiter, async (req, res) => {
  const existing = await loadConfig()
  // Einrichtung nur EINMAL. Sonst koennte jeder das Passwort neu setzen,
  // solange er die Seite erreicht.
  if (existing?.passHash) return res.status(403).json({ error: "bereits eingerichtet" })
  const { user, pass } = req.body || {}
  // KEINE Laengenvorgabe (bewusst, 29.08.2026). Der Rate-Limiter bleibt
  // die Schranke gegen Durchprobieren: er wirkt unabhaengig davon, wie
  // lang das Passwort ist. Eine Mindestlaenge, die der Betreiber selbst
  // fuer sich festlegt, ist eine Bevormundung ohne Schutzwirkung — wer
  // sie umgehen will, haengt eine 1 an.
  //
  // Der Benutzername ist OPTIONAL (29.08.2026): es gibt genau einen
  // Zugang, ein Name unterscheidet also nichts. Wird keiner angegeben,
  // steht DEFAULT_USER in der Konfiguration — das Feld bleibt erhalten,
  // damit Sitzung, Anzeige und spaetere Mehrbenutzer-Faelle nicht auf
  // null laufen muessen.
  if (!pass) return res.status(400).json({ error: "Passwort noetig" })
  // sessionSecret NICHT neu erzeugen und NICHT ueberschreiben: es steht
  // beim Start bereits in der Datei und ist der Wert, mit dem dieser
  // Prozess signiert. Ein neues hier waere sofort wirkungslos (die
  // Middleware haelt das alte) und beim naechsten Neustart toedlich —
  // genau der Fehler, der zu "Sitzung abgelaufen" fuehrte. Bestehende
  // Felder deshalb uebernehmen statt die Datei zu ersetzen.
  await saveConfig({
    ...(existing || {}),
    user: String(user || "").trim() || DEFAULT_USER,
    passHash: await hashPassword(pass),
    sessionSecret: SESSION_SECRET,
  })
  res.json({ ok: true })
})

app.post("/api/login", loginLimiter, async (req, res) => {
  const c = await loadConfig()
  if (!c?.passHash) return res.status(400).json({ error: "noch nicht eingerichtet" })
  const { user, pass } = req.body || {}
  // Der Benutzername wird nur geprueft, WENN einer mitgeschickt wird.
  // Es gibt genau einen Zugang; das Passwort allein entscheidet. Ein
  // trotzdem gesendeter Name muss aber stimmen, sonst waere ein
  // ausgefuelltes Feld wirkungslos — und ein Feld, das nichts tut, ist
  // schlimmer als keins.
  //
  // bcrypt.compare IMMER ausfuehren, auch bei falschem Namen: ein
  // frueher Ausstieg antwortet messbar schneller und verraet damit,
  // ob der Name stimmt.
  const passOk = await verifyPassword(pass, c.passHash)
  const userOk = user == null || String(user).trim() === "" || String(user).trim() === c.user
  if (!passOk || !userOk) return res.status(401).json({ error: "Passwort falsch" })
  req.session.user = c.user
  // Ausdruecklich speichern, bevor geantwortet wird: sonst kann die
  // Antwort samt Cookie beim Client sein, bevor der FileStore die Datei
  // geschrieben hat — der naechste Aufruf faende die Sitzung dann nicht.
  req.session.save((err) => {
    if (err) {
      console.error("[LOGIN] Speichern fehlgeschlagen:", err)
      return res.status(500).json({ error: "Sitzung nicht speicherbar" })
    }
    res.json({ ok: true, user: c.user })
  })
})

// Zugang aendern: Benutzername, Passwort oder beides. Verlangt IMMER das
// alte Passwort, auch bei bestehender Sitzung — ein unbeaufsichtigtes,
// angemeldetes Geraet darf nicht reichen, um den Zugang zu uebernehmen.
//
// Beides in EINER Route, nicht in zweien: sonst braeuchte das Umbenennen
// eine eigene Passwortpruefung und man haette zwei Stellen, die dieselbe
// Regel durchsetzen muessen. Wer nur eines aendern will, laesst das
// andere Feld leer.
app.post("/api/account", requireAuth, loginLimiter, async (req, res) => {
  const c = await loadConfig()
  const { oldPass, newPass, newUser } = req.body || {}
  if (!c?.passHash) return res.status(400).json({ error: "noch nicht eingerichtet" })
  if (!(await verifyPassword(oldPass, c.passHash)))
    return res.status(401).json({ error: "altes Passwort falsch" })

  const wantsUser = newUser != null && String(newUser).trim() !== "" && String(newUser).trim() !== c.user
  const wantsPass = newPass != null && String(newPass) !== ""
  if (!wantsUser && !wantsPass)
    return res.status(400).json({ error: "nichts zu aendern" })

  // Keine Laengenvorgabe fuers Passwort (bewusst, 29.08.2026) — siehe
  // /api/setup. Der Benutzername braucht dagegen eine Form, weil er in
  // die Sitzung und in Vergleiche geht: Leerzeichen am Rand wuerden ein
  // "admin " erzeugen, das sich beim Anmelden nicht tippen laesst.
  const user = wantsUser ? String(newUser).trim() : c.user
  if (wantsUser && /\s/.test(user))
    return res.status(400).json({ error: "Benutzername ohne Leerzeichen" })

  const next = { ...c, user }
  if (wantsPass) next.passHash = await hashPassword(newPass)

  // sessionSecret NICHT erneuern: das wuerde alle anderen Geraete
  // abmelden, auch die berechtigten. Wer das will, meldet sich dort ab.
  await saveConfig(next)

  // Die laufende Sitzung traegt den ALTEN Namen. Ohne dieses Nachziehen
  // zeigt die Kopfzeile bis zum naechsten Anmelden den alten Wert —
  // gemessen: /api/me liefert req.session.user, nicht die Konfiguration.
  if (req.session) req.session.user = user
  res.json({ ok: true, user })
})

app.post("/api/logout", (req, res) => req.session.destroy(() => res.json({ ok: true })))

// Meldet IMMER einen Benutzer, damit das Frontend das Dashboard zeigt
// statt der Anmeldemaske (App.tsx: `if (!user) return <Login …>`). Ohne
// festen Wert kaeme trotz Tailscale-Anmeldung weiter die Maske — die
// Oberflaeche wuerde also etwas verlangen, was der Server nicht mehr
// prueft. Kein Neubau des Frontends noetig.
//
// Der angezeigte Name kommt bevorzugt von Tailscale: ueber den Proxy
// steht in der Kopfzeile der echte Name des Geraetebesitzers, und der
// gehoert in die Kopfzeile der Oberflaeche.
app.get("/api/me", (req, res) =>
  res.json({
    user: tailscaleUser(req) || req.session?.user || DEFAULT_USER,
    authRequired: false,
  })
)

// ── Messung ───────────────────────────────────────────────────────────
// Zwischenspeicher mit drei Eigenschaften, jede gegen einen gemessenen
// Fehler (29.08.2026):
//
//  1. LAUFENDE Messung wird mitgespeichert, nicht nur das Ergebnis.
//     Ohne das startet jeder parallele Aufruf eine eigene Messung — bei
//     der DS also mehrere SSH-Sitzungen gleichzeitig auf einem Host, der
//     ohnehin an der IO haengt. Der Cache machte die Last damit groesser
//     statt kleiner.
//  2. Die DS-Frist war mit 20 s KUERZER als die Messung selbst dauert
//     (gemessen 8,0 / 10,0 / 12,5 / 25,9 s je nach IO-Last). Ein Cache,
//     der ablaeuft bevor sein Inhalt fertig ist, ist keiner.
//  3. Abgelaufene Werte werden bei `stale` weiter ausgeliefert und die
//     neue Messung laeuft im Hintergrund. Sonst wartet der erste Aufruf
//     nach Ablauf wieder die vollen 8-26 s.
const cache = new Map()
const inflight = new Map()

function refresh(key, fn) {
  if (inflight.has(key)) return inflight.get(key)
  const p = (async () => fn())()
    .then((val) => {
      cache.set(key, { ts: Date.now(), val })
      return val
    })
    .finally(() => inflight.delete(key))
  inflight.set(key, p)
  return p
}

// ms    = Frist, innerhalb derer der Wert ohne Nachmessen gilt
// stale = zusaetzliche Spanne, in der der alte Wert SOFORT zurueckgeht
//         und die Messung nebenher laeuft (0 = kein Hintergrundlauf)
async function cached(key, ms, fn, stale = 0) {
  const hit = cache.get(key)
  const age = hit ? Date.now() - hit.ts : Infinity
  if (hit && age < ms) return hit.val
  if (hit && age < ms + stale) {
    refresh(key, fn).catch(() => {})
    return hit.val
  }
  return refresh(key, fn)
}

// Die DS im Hintergrund warmhalten, damit der erste Aufruf nach einer
// Pause nicht der langsame ist. Intervall > Messdauer, sonst stapeln
// sich die Laeufe — `refresh` faengt das zwar ab, aber dann misst man
// dauerhaft statt periodisch.
const DS_TTL = 60000
const DS_STALE = 10 * 60000
setInterval(async () => {
  const dsEp = await endpointsStore.getEndpoint("ds").catch(() => null)
  if (dsEp?.enabled && dsEp?.host) refresh("host:ds", () => snapshotDs(dsEp)).catch(() => {})
}, DS_TTL).unref()
endpointsStore.getEndpoint("ds").then((dsEp) => {
  if (dsEp?.enabled && dsEp?.host) refresh("host:ds", () => snapshotDs(dsEp)).catch(() => {})
}).catch(() => {})

async function mapWithLimit(items, limit, fn) {
  const results = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++
      try {
        results[idx] = { status: "fulfilled", value: await fn(items[idx], idx) }
      } catch (reason) {
        results[idx] = { status: "rejected", reason }
      }
    }
  })
  await Promise.all(workers)
  return results
}

async function snapshotForEndpoint(ep) {
  if (!ep) throw new Error("Endpunkt fehlt")
  if (ep.id === "vps") {
    return cached("host:vps", 4000, async () => {
      const snap = await snapshot()
      return {
        ...snap,
        host: "vps",
        name: ep.name,
        kind: ep.kind,
        allowActions: ep.allowActions !== false,
        rootDir: ep.rootDir || "/",
      }
    })
  }
  if (ep.id === "ds") {
    return cached("host:ds", DS_TTL, () => snapshotDs(ep), DS_STALE)
  }
  return cached(`host:${ep.id}`, 15000, () => snapshotRemote(ep), 60000)
}

app.get("/api/vps", requireAuth, async (_req, res) => {
  try {
    const ep = await endpointsStore.getEndpoint("vps")
    const snap = await snapshotForEndpoint(ep || { id: "vps", name: "VPS", kind: "vps", allowActions: true, rootDir: "/" })
    // Befunde separat zwischenspeichern: sie kosten `du`-Laeufe und
    // aendern sich viel langsamer als die Speicherwerte.
    const f = await cached("findings", 120000, () => findings(snap))
    res.json({ ...snap, findings: f })
  } catch (e) {
    res.status(500).json({ error: String(e.message).slice(0, 200) })
  }
})

app.get("/api/ds", requireAuth, async (_req, res) => {
  try {
    const ep = await endpointsStore.getEndpoint("ds")
    if (!ep?.enabled) return res.status(400).json({ error: "DiskStation-Modul ist deaktiviert" })
    res.json(await snapshotForEndpoint(ep))
  } catch (e) {
    res.status(500).json({ error: String(e.message).slice(0, 200) })
  }
})

app.get("/api/hosts/:id", requireAuth, async (req, res) => {
  try {
    const ep = await endpointsStore.getEndpoint(req.params.id)
    if (!ep) return res.status(404).json({ error: "Endpunkt nicht gefunden" })
    if (!ep.enabled) return res.status(400).json({ error: `${ep.name} ist deaktiviert` })
    const force = req.query.force === "1" || req.query.force === "true"
    if (force) {
      cache.delete(`host:${ep.id}`)
      hostApps.invalidateHostAppsCache(ep.id)
    }
    const snap = await snapshotForEndpoint(ep)
    if (ep.id === "vps") {
      if (force) cache.delete("findings")
      const f = await cached("findings", 120000, () => findings(snap))
      return res.json({ ...snap, findings: f })
    }
    res.json(snap)
  } catch (e) {
    res.status(500).json({ error: String(e.message).slice(0, 200) })
  }
})

app.get("/api/hosts/:id/apps", requireAuth, async (req, res) => {
  try {
    const ep = await endpointsStore.getEndpoint(req.params.id)
    if (!ep) return res.status(404).json({ error: "Endpunkt nicht gefunden" })
    if (!ep.enabled) return res.status(400).json({ error: `${ep.name} ist deaktiviert` })
    const force = req.query.force === "1" || req.query.force === "true"
    res.json(await hostApps.discoverHostApps(ep.id, { force }))
  } catch (e) {
    res.status(500).json({ error: String(e.message).slice(-200) })
  }
})

// Kacheln fuer die Startseite. Bewusst EIN Aufruf: die Uebersicht soll
// auch dann etwas zeigen, wenn ein Host klemmt — deshalb allSettled und
// ein ausdruecklicher Fehlerzustand je Host statt einer leeren Kachel.
app.get("/api/overview", requireAuth, async (req, res) => {
  const force = req.query.force === "1" || req.query.force === "true"
  const [endpoints, pveCfg] = await Promise.all([
    endpointsStore.listEndpoints(),
    proxmox.getProxmoxConfig().catch(() => ({ enabled: false })),
  ])
  const activeEndpoints = endpoints.filter((ep) => ep.enabled)
  if (force) {
    for (const ep of activeEndpoints) cache.delete(`host:${ep.id}`)
    if (pveCfg.enabled) cache.delete("proxmox")
  }

  const [hostResults, pveRes] = await Promise.all([
    mapWithLimit(activeEndpoints, 6, (ep) => snapshotForEndpoint(ep)),
    pveCfg.enabled ? cached("proxmox", 15000, proxmox.snapshotProxmox, 60000).then(
      (value) => ({ status: "fulfilled", value }),
      (reason) => ({ status: "rejected", reason })
    ) : Promise.resolve({ status: "fulfilled", value: null }),
  ])

  const vpsIdx = activeEndpoints.findIndex((e) => e.id === "vps")
  const vpsResult = vpsIdx >= 0 ? hostResults[vpsIdx] : null
  const fnd = vpsResult?.status === "fulfilled"
    ? await cached("findings", 120000, () => findings(vpsResult.value)).catch(() => [])
    : []

  const buildTile = (r, ep) => {
    const tileId = endpointsStore.tileIdForEndpoint(ep)
    if (r.status === "rejected") {
      return {
        id: ep.id,
        tileId,
        host: ep.id === "ds" ? "diskstation" : ep.id,
        name: ep.name,
        kind: ep.kind,
        transport: ep.transport,
        targetHost: ep.host,
        allowActions: ep.allowActions !== false,
        rootDir: ep.rootDir || "/",
        reachable: false,
        error: String(r.reason?.message || r.reason).slice(0, 150),
      }
    }
    const s = r.value
    if (s.reachable === false) {
      return {
        id: ep.id,
        tileId,
        host: ep.id === "ds" ? "diskstation" : ep.id,
        name: ep.name,
        kind: ep.kind,
        transport: ep.transport,
        targetHost: ep.host,
        allowActions: ep.allowActions !== false,
        rootDir: ep.rootDir || "/",
        reachable: false,
        error: s.error,
      }
    }
    return {
      id: ep.id,
      tileId,
      host: ep.id === "ds" ? "diskstation" : ep.id,
      name: ep.name,
      kind: ep.kind,
      transport: ep.transport,
      targetHost: ep.host,
      allowActions: ep.allowActions !== false,
      rootDir: ep.rootDir || "/",
      reachable: true,
      ts: s.ts,
      mem: s.mem,
      cpu: s.cpu,
      meta: s.meta || null,
      groups: s.groups || null,
      unassignedMb: s.unassignedMb ?? null,
      unassignedPct: s.unassignedPct ?? null,
      containers: (s.docker || []).length,
      containersRunning: (s.docker || []).filter((d) => d.running !== false).length,
      volumes: s.volumes || null,
      tmux: s.tmux?.length ?? null,
      failedUnits: s.failedUnits || null,
      findingCount: ep.id === "vps" ? (fnd?.length ?? 0) : 0,
      worstFinding: ep.id === "vps" ? (fnd?.[0]?.severity ?? null) : null,
    }
  }

  const hosts = activeEndpoints.map((ep, idx) => buildTile(hostResults[idx], ep))
  const vpsTile = hosts.find((h) => h.id === "vps") || null
  const dsTile = hosts.find((h) => h.id === "ds") || null

  let proxmoxTile = null
  if (pveCfg.enabled) {
    if (pveRes.status === "rejected") {
      proxmoxTile = { host: "proxmox", enabled: true, reachable: false, error: String(pveRes.reason?.message || pveRes.reason).slice(0, 150) }
    } else if (pveRes.value && pveRes.value.enabled !== false) {
      const p = pveRes.value
      proxmoxTile = p.reachable
        ? {
            host: "proxmox",
            enabled: true,
            reachable: true,
            ts: p.ts,
            pveHost: p.pveHost,
            pveVersion: p.pveVersion,
            mem: p.mem,
            cpu: p.cpu,
            volumes: p.volumes || null,
            summary: p.summary || null,
          }
        : { host: "proxmox", enabled: true, reachable: false, error: p.error }
    }
  }
  res.json({ hosts, vps: vpsTile, ds: dsTile, proxmox: proxmoxTile })
})

// ── Aktionsprotokoll ──────────────────────────────────────────────────
// Was beendet wurde, muss nachlesbar bleiben (04.09.2026). Vorher
// verschwand ein beendeter Prozess spurlos: der Hinweis war weg, die
// Last war weg — aber niemand konnte spaeter sagen, WAS da eigentlich
// beendet wurde und ob es hätte laufen sollen. Genau diese Frage kommt
// erst Tage spaeter, wenn etwas fehlt.
//
// Bewusst eine schlichte Datei statt einer Datenbank: der Bestand ist
// klein, und er muss auch dann lesbar sein, wenn das Dashboard nicht
// laeuft. Neuester Eintrag steht oben.
const JOURNAL = join(CONF_DIR, "aktionen.json")
const JOURNAL_MAX = 200

async function journalRead() {
  try {
    const j = JSON.parse(await readFile(JOURNAL, "utf8"))
    return Array.isArray(j) ? j : []
  } catch {
    return []
  }
}

async function journalAdd(eintraege) {
  if (!eintraege.length) return
  try {
    const alt = await journalRead()
    const neu = [...eintraege, ...alt].slice(0, JOURNAL_MAX)
    await mkdir(CONF_DIR, { recursive: true })
    await writeFile(JOURNAL, JSON.stringify(neu, null, 2), { mode: 0o600 })
  } catch (e) {
    // Ein fehlgeschlagenes Protokoll darf die Aktion nicht kippen — die
    // ist zu dem Zeitpunkt laengst ausgefuehrt. Aber sichtbar sein muss
    // es, sonst fehlen Eintraege und niemand weiss warum.
    console.error("[JOURNAL] Schreiben fehlgeschlagen:", e.message)
  }
}

app.get("/api/journal", requireAuth, async (_req, res) => {
  res.json({ entries: await journalRead() })
})

// ── Aktionen ──────────────────────────────────────────────────────────
// Sammelaktion: mehrere Ziele auf einmal, Ergebnis je Ziel EINZELN
// zurueck. Eine Sammelmeldung "12 erledigt" verschweigt, welches der
// zwoelf in Wahrheit ueberlebt hat.
const actionLimiter = rateLimit({ windowMs: 60 * 1000, max: 30 })

// Ein Ziel abarbeiten. Ausgelagert, damit der Fortschritts-Stream und
// die einfache Antwort DIESELBE Logik benutzen statt zweier Kopien.
async function runTarget(t) {
  try {
    const ep = await endpointsStore.getEndpoint(t.host)
    if (!ep || !ep.enabled) return { ok: false, reason: "Endpunkt nicht gefunden oder deaktiviert" }
    if (!ep.allowActions) return { ok: false, reason: "Aktionen für diesen Endpunkt deaktiviert" }

    if (ep.id === "ds") {
      if (t.kind === "proc") return await act.dsEndProcess(t.ref)
      if (t.kind === "docker") return await act.dsStopContainer(t.ref, t.name || "")
      if (t.kind === "docker-start") return await act.dsStartContainer(t.ref)
      return { ok: false, reason: "unbekannte Aktion" }
    }
    if (ep.id === "vps") {
      if (t.kind === "proc") return await act.endProcess(t.ref)
      if (t.kind === "docker") return await act.stopContainer(t.ref)
      if (t.kind === "docker-start") return await act.startContainer(t.ref)
      if (t.kind === "tmux") return await act.killTmux(t.ref, t.owner, t.sock)
      return { ok: false, reason: "unbekannte Aktion" }
    }
    if (t.kind === "proc") return await act.remoteEndProcess(ep, t.ref)
    if (t.kind === "docker") return await act.remoteStopContainer(ep, t.ref, t.name || "")
    if (t.kind === "docker-start") return await act.remoteStartContainer(ep, t.ref)
    return { ok: false, reason: "unbekannte Aktion" }
  } catch (e) {
    return { ok: false, reason: String(e.message).slice(0, 150) }
  }
}

app.post("/api/act", requireAuth, actionLimiter, async (req, res) => {
  const { targets, stream } = req.body || {}
  if (!Array.isArray(targets) || targets.length === 0 || targets.length > 80)
    return res.status(400).json({ error: "targets fehlt oder zu viele" })

  const measureHostId = String(targets[0]?.host || "vps").toLowerCase()
  const measureEp = await endpointsStore.getEndpoint(measureHostId).catch(() => null)
  const measureMem = async () => {
    if (!measureEp) return snapshot().then((s) => s.mem).catch(() => null)
    cache.delete(`host:${measureEp.id}`)
    return snapshotForEndpoint(measureEp).then((s) => s?.mem || null).catch(() => null)
  }

  // Ausgangswerte VOR der ersten Aktion. Ohne sie gibt es hinterher
  // nichts, wogegen man das Ergebnis halten koennte — und die geschaetzte
  // Ersparnis aus der Auswahl ist keine Antwort auf "hat es gewirkt?".
  const before = await measureMem()

  // Fortschritt melden, solange gearbeitet wird. Ohne das bleibt die
  // Oberflaeche bei 40 Containern mehrere Minuten stumm — gemessen am
  // 04.09.2026: 48 auf 8 heruntergefahren, sichtbar war nur ein
  // Spinner, und der Nutzer hielt den Lauf fuer haengengeblieben.
  // Ein Ladebalken ohne Fortschritt ist von einem Absturz nicht zu
  // unterscheiden.
  //
  // Bewusst zeilenweises JSON (NDJSON) statt SSE: die Gegenstelle ist
  // ein einzelner fetch(), kein EventSource — und POST kann EventSource
  // ohnehin nicht.
  let send = null
  if (stream) {
    res.writeHead(200, {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      // Ohne das puffert ein zwischengeschalteter Proxy die Zeilen bis
      // zum Ende — und der Fortschritt kaeme genau dann an, wenn er
      // nicht mehr gebraucht wird.
      "X-Accel-Buffering": "no",
    })
    send = (o) => res.write(JSON.stringify(o) + "\n")
    send({ typ: "start", gesamt: targets.length })
  }

  const results = []
  for (const t of targets) {
    // VOR der Aktion melden, nicht danach: der Name dessen, woran
    // gerade gearbeitet wird, ist die eigentliche Information — ein
    // Container kann 30 s zum Stoppen brauchen.
    send?.({ typ: "start-ziel", index: results.length, label: t.label || t.name || String(t.ref) })
    const r = await runTarget(t)
    results.push({ ...t, ...r })
    send?.({
      typ: "ziel",
      index: results.length - 1,
      gesamt: targets.length,
      label: t.label || t.name || String(t.ref),
      ok: Boolean(r.ok),
      reason: String(r.reason || "").slice(0, 200),
    })
  }

  // Protokollieren, BEVOR die Messung nachgezogen wird: was hier steht,
  // ist das Ergebnis je Ziel — auch die fehlgeschlagenen. Ein Protokoll,
  // das nur Erfolge kennt, laesst genau die Faelle weg, die man spaeter
  // sucht.
  const epList = await endpointsStore.listEndpoints().catch(() => [])
  const nameById = new Map(epList.map((e) => [e.id, e.name]))
  await journalAdd(
    results.map((r) => ({
      zeit: new Date().toISOString(),
      wer: req.tsUser || req.session?.user || DEFAULT_USER,
      was: r.label || r.name || String(r.ref),
      host: nameById.get(r.host) || (r.host === "ds" ? "DiskStation" : r.host === "vps" ? "VPS" : String(r.host || "VPS")),
      art: { proc: "Prozess beendet", docker: "Container gestoppt", "docker-start": "Container gestartet", tmux: "tmux-Sitzung beendet" }[r.kind] || r.kind,
      ref: r.ref,
      ok: Boolean(r.ok),
      grund: r.ok ? "" : String(r.reason || "").slice(0, 200),
      // Auch ein erfolgreicher Lauf hat manchmal etwas zu sagen: "schon
      // weg" heisst, dass gar nichts beendet wurde, weil der Prozess
      // bereits fort war. Ohne diesen Zusatz stuende im Protokoll
      // "Prozess beendet" fuer etwas, das nie lief.
      hinweis: r.ok && r.reason && r.reason !== "beendet" ? String(r.reason).slice(0, 200) : undefined,
    }))
  )

  for (const r of results) {
    cache.delete(`host:${r.host}`)
    hostApps.invalidateHostAppsCache(r.host)
  }
  cache.delete("host:vps")
  cache.delete("host:ds")
  hostApps.invalidateHostAppsCache("vps")
  hostApps.invalidateHostAppsCache("ds")
  // Die Befunde MUESSEN mit verworfen werden. Sonst steht ein gerade
  // beendeter Dauerlaeufer noch zwei Minuten als offener Hinweis da —
  // und ein Hinweis, der nach der Erledigung stehenbleibt, wird bald
  // gar nicht mehr gelesen.
  cache.delete("findings")
  // Der Kernel gibt Swap verzoegert frei — sofort messen waere
  // irrefuehrend. Auch das gehoert gemeldet: sonst steht die Anzeige
  // nach dem letzten Ziel noch drei Sekunden scheinbar grundlos still.
  send?.({ typ: "nachmessen" })
  await new Promise((r) => setTimeout(r, 3000))
  const after = await measureMem()

  const antwort = {
    results,
    ok: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    before,
    after,
    freedSwapMb: before && after ? before.swapUsedMb - after.swapUsedMb : null,
    freedRamMb: before && after ? before.ramUsedMb - after.ramUsedMb : null,
  }

  if (send) {
    send({ typ: "fertig", ...antwort })
    return res.end()
  }
  res.json(antwort)
})

// Wartungsaktionen, die kein Prozess-Ziel haben.
app.post("/api/maintain", requireAuth, actionLimiter, async (req, res) => {
  const { kind } = req.body || {}
  if (kind === "vacuum-journal") {
    const r = await vacuumJournal()
    await journalAdd([
      {
        zeit: new Date().toISOString(),
        wer: req.tsUser || req.session?.user || DEFAULT_USER,
        was: "journald",
        host: "VPS",
        art: "Logs gekürzt",
        ref: null,
        ok: Boolean(r?.ok ?? true),
        grund: r?.ok === false ? String(r.reason || "").slice(0, 200) : "",
      },
    ])
    cache.delete("findings")
    return res.json(r)
  }
  res.status(400).json({ error: "unbekannte Wartung" })
})

app.post("/api/disk", requireAuth, async (req, res) => {
  const { dir, host } = req.body || {}
  const hostId = String(host || "vps").trim().toLowerCase()
  res.json(await act.diskTree(String(dir || "/"), hostId))
})

// ── Dashboard-Layout (Reihenfolge, Breite, ausgeblendete Kacheln) ─────
app.get("/api/layout", requireAuth, async (_req, res) => {
  try {
    res.json(await layoutStore.getLayout())
  } catch (e) {
    res.status(500).json({ error: String(e.message).slice(-200) })
  }
})

app.put("/api/layout", requireAuth, actionLimiter, async (req, res) => {
  try {
    res.json(await layoutStore.saveLayout(req.body))
  } catch (e) {
    res.status(400).json({ error: String(e.message).slice(-200) })
  }
})

app.patch("/api/layout/card", requireAuth, actionLimiter, async (req, res) => {
  try {
    const { id, open } = req.body || {}
    res.json(await layoutStore.setCardState(id, open))
  } catch (e) {
    res.status(400).json({ error: String(e.message).slice(-200) })
  }
})

// ── Snippet-Manager ───────────────────────────────────────────────────
await snippetsStore.seedIfMissing().catch(() => {})

app.get("/api/snippets", requireAuth, async (_req, res) => {
  try {
    res.json({ snippets: await snippetsStore.listSnippets() })
  } catch (e) {
    res.status(500).json({ error: String(e.message).slice(-200) })
  }
})

app.post("/api/snippets", requireAuth, actionLimiter, async (req, res) => {
  try {
    const item = await snippetsStore.createSnippet(req.body || {})
    res.json({ ok: true, snippet: item })
  } catch (e) {
    res.status(400).json({ error: String(e.message).slice(-200) })
  }
})

app.patch("/api/snippets/:id", requireAuth, actionLimiter, async (req, res) => {
  try {
    const item = await snippetsStore.updateSnippet(req.params.id, req.body || {})
    res.json({ ok: true, snippet: item })
  } catch (e) {
    res.status(400).json({ error: String(e.message).slice(-200) })
  }
})

app.delete("/api/snippets/:id", requireAuth, actionLimiter, async (req, res) => {
  try {
    res.json(await snippetsStore.deleteSnippet(req.params.id))
  } catch (e) {
    res.status(400).json({ error: String(e.message).slice(-200) })
  }
})

// ── Optionales Addon: KI-Konten & universelle Endpunkt-Module ──────────
app.get("/api/addons", requireAuth, async (_req, res) => {
  try {
    const [aiState, pveState, endpoints] = await Promise.all([
      aiAccounts.getAddonState(),
      proxmox.getProxmoxConfig(),
      endpointsStore.listEndpoints(),
    ])
    res.json({ aiAccounts: aiState, proxmox: pveState, endpoints })
  } catch (e) {
    res.status(500).json({ error: String(e.message).slice(0, 200) })
  }
})

app.get("/api/endpoints", requireAuth, async (_req, res) => {
  try {
    res.json({ endpoints: await endpointsStore.listEndpoints() })
  } catch (e) {
    res.status(500).json({ error: String(e.message).slice(0, 200) })
  }
})

app.get("/api/endpoints/tailscale-peers", requireAuth, async (_req, res) => {
  try {
    res.json(await endpointsStore.listTailscalePeers())
  } catch (e) {
    res.status(500).json({ error: String(e.message).slice(0, 200) })
  }
})

app.post("/api/endpoints/test", requireAuth, actionLimiter, async (req, res) => {
  try {
    const requestedKind = String(req.body?.kind || "auto").trim()
    if (!["auto", "diskstation", "linux", "raspberry", "macos", "windows"].includes(requestedKind)) {
      return res.status(400).json({ error: "Ungültiger Endpunkt-Typ" })
    }
    const checked = endpointsStore.validateEndpointTarget({
      kind: requestedKind === "auto" ? "linux" : requestedKind,
      transport: "ssh",
      host: req.body?.host,
      user: req.body?.user,
      port: req.body?.port ?? 22,
    })
    if (!checked.host) {
      return res.status(400).json({ error: "Bitte Hostname oder Tailscale-IP angeben" })
    }

    let resolvedKind = requestedKind
    if (requestedKind === "auto") {
      try {
        resolvedKind = await detectRemoteKind({ host: checked.host, user: checked.user, port: checked.port })
      } catch (e) {
        return res.json({ ok: false, tookMs: null, error: String(e.message).slice(0, 200) })
      }
    }

    const snap = resolvedKind === "diskstation"
      ? await snapshotDs({ host: checked.host, user: checked.user, port: checked.port, name: "DiskStation" })
      : await snapshotRemote({ id: "test", name: "Test", kind: resolvedKind, host: checked.host, user: checked.user, port: checked.port })
    if (!snap.reachable) {
      return res.json({ ok: false, detectedKind: resolvedKind, tookMs: snap.tookMs ?? null, error: snap.error || "Host nicht erreichbar" })
    }
    const detectedRootDir = resolvedKind === "diskstation"
      ? "/volume1"
      : resolvedKind === "windows"
        ? (snap.volumes?.[0]?.mount || "C:\\")
        : "/"
    return res.json({
      ok: true,
      detectedKind: resolvedKind,
      detectedName: snap.meta?.hostname || checked.host,
      detectedRootDir,
      tookMs: snap.tookMs ?? null,
      summary: {
        hostname: snap.meta?.hostname || checked.host,
        model: snap.meta?.model || "",
        os: snap.meta?.os || "",
        tempC: snap.meta?.tempC ?? null,
        cores: snap.cpu?.cores ?? null,
        ramTotalMb: snap.mem?.ramTotalMb ?? null,
        dockerCount: (snap.docker || []).length,
        volumesCount: (snap.volumes || []).length,
      },
    })
  } catch (e) {
    res.status(400).json({ error: String(e.message).slice(0, 200) })
  }
})

app.post("/api/endpoints", requireAuth, actionLimiter, async (req, res) => {
  try {
    const ep = await endpointsStore.createEndpoint(req.body || {})
    const tileId = endpointsStore.tileIdForEndpoint(ep)
    try {
      const ly = await layoutStore.getLayout()
      if (!ly.order.includes(tileId)) {
        await layoutStore.saveLayout({ ...ly, order: [...ly.order, tileId] })
      }
    } catch { /* Layout-Erweiterung ist best effort */ }
    await journalAdd([{
      zeit: new Date().toISOString(),
      wer: req.tsUser || req.session?.user || DEFAULT_USER,
      was: `${ep.name} (${ep.host})`,
      host: ep.name,
      art: "Endpunkt angelegt",
      ref: null,
      ok: true,
      grund: "",
    }])
    res.json({ ok: true, endpoint: ep })
  } catch (e) {
    res.status(400).json({ error: String(e.message).slice(0, 200) })
  }
})

app.patch("/api/endpoints/:id", requireAuth, actionLimiter, async (req, res) => {
  try {
    const ep = await endpointsStore.updateEndpoint(req.params.id, req.body || {})
    cache.delete(`host:${ep.id}`)
    await journalAdd([{
      zeit: new Date().toISOString(),
      wer: req.tsUser || req.session?.user || DEFAULT_USER,
      was: ep.name,
      host: ep.name,
      art: "Endpunkt-Modul geändert",
      ref: null,
      ok: true,
      grund: "",
    }])
    res.json({ ok: true, endpoint: ep })
  } catch (e) {
    res.status(400).json({ error: String(e.message).slice(0, 200) })
  }
})

app.delete("/api/endpoints/:id", requireAuth, actionLimiter, async (req, res) => {
  try {
    const r = await endpointsStore.deleteEndpoint(req.params.id)
    cache.delete(`host:${r.id}`)
    const tileId = endpointsStore.tileIdForEndpoint(r.id)
    try {
      const ly = await layoutStore.getLayout()
      await layoutStore.saveLayout({
        ...ly,
        order: ly.order.filter((x) => x !== tileId),
        wide: ly.wide.filter((x) => x !== tileId),
        hidden: ly.hidden.filter((x) => x !== tileId),
      })
    } catch { /* best effort */ }
    await journalAdd([{
      zeit: new Date().toISOString(),
      wer: req.tsUser || req.session?.user || DEFAULT_USER,
      was: r.id,
      host: "VPS",
      art: "Endpunkt entfernt",
      ref: null,
      ok: true,
      grund: "",
    }])
    res.json(r)
  } catch (e) {
    res.status(400).json({ error: String(e.message).slice(0, 200) })
  }
})

// ── Optionales Modul: Proxmox VE (über SSH + pvesh) ───────────────────
app.get("/api/proxmox", requireAuth, async (req, res) => {
  try {
    const force = req.query.force === "1" || req.query.force === "true"
    if (force) cache.delete("proxmox")
    res.json(await cached("proxmox", 15000, proxmox.snapshotProxmox, 60000))
  } catch (e) {
    res.status(500).json({ error: String(e.message).slice(0, 200) })
  }
})

app.post("/api/proxmox/config", requireAuth, actionLimiter, async (req, res) => {
  try {
    const cfg = await proxmox.updateProxmoxConfig(req.body || {})
    cache.delete("proxmox")
    proxmoxApps.invalidateProxmoxAppsCache()
    await journalAdd([{
      zeit: new Date().toISOString(),
      wer: req.tsUser || req.session?.user || DEFAULT_USER,
      was: "Proxmox-Modul",
      host: "VPS",
      art: "Konfiguration geändert",
      ref: null,
      ok: true,
      grund: "",
    }])
    res.json({ ok: true, config: cfg })
  } catch (e) {
    res.status(400).json({ error: String(e.message).slice(0, 200) })
  }
})

app.post("/api/proxmox/guest", requireAuth, actionLimiter, async (req, res) => {
  const { node, type, vmid, action, name } = req.body || {}
  const actionLabel = { start: "VM/CT gestartet", shutdown: "VM/CT heruntergefahren", reboot: "VM/CT neu gestartet" }[action] || String(action || "")
  try {
    const r = await proxmox.controlProxmoxGuest({ node, type, vmid, action })
    cache.delete("proxmox")
    proxmoxApps.invalidateProxmoxAppsCache()
    await journalAdd([{
      zeit: new Date().toISOString(),
      wer: req.tsUser || req.session?.user || DEFAULT_USER,
      was: name ? `${name} (${type}/${vmid})` : `${type}/${vmid}`,
      host: "Proxmox",
      art: actionLabel,
      ref: Number(vmid) || null,
      ok: true,
      grund: "",
    }])
    res.json(r)
  } catch (e) {
    await journalAdd([{
      zeit: new Date().toISOString(),
      wer: req.tsUser || req.session?.user || DEFAULT_USER,
      was: name ? `${name} (${type}/${vmid})` : `${type}/${vmid}`,
      host: "Proxmox",
      art: actionLabel,
      ref: Number(vmid) || null,
      ok: false,
      grund: String(e.message || "").slice(-200),
    }])
    res.status(400).json({ error: String(e.message).slice(-200) })
  }
})

app.get("/api/proxmox/apps", requireAuth, async (req, res) => {
  try {
    const force = req.query.force === "1" || req.query.force === "true"
    res.json(await proxmoxApps.discoverProxmoxApps({ force }))
  } catch (e) {
    res.status(500).json({ error: String(e.message).slice(-200) })
  }
})

async function streamAppUpdate(req, res, {
  logTag,
  validate,
  runUpdate,
  startPayload,
  onSuccessCacheClear,
  journalMeta,
}) {
  const { stream } = req.body || {}
  let checked
  try {
    checked = validate()
  } catch (e) {
    const msg = String(e.message).slice(-200)
    console.error(`[${logTag}] invalid input: ${msg}`)
    return res.status(400).json({ error: msg })
  }

  let send = null
  let heartbeat = null
  if (stream) {
    res.setTimeout(360000)
    res.writeHead(200, {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    })
    send = (o) => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(JSON.stringify(o) + "\n")
      }
    }
    send({ typ: "start", ...startPayload(checked) })
    heartbeat = setInterval(() => send({ typ: "ping" }), 5000)
  }

  try {
    const r = await runUpdate(checked, (ev) => {
      send?.(ev)
    })
    console.log(`[${logTag}] done appId=${checked.appId} ok=${Boolean(r.ok)} reason=${r.reason || ""}`)
    onSuccessCacheClear?.(checked, r)
    const verNote = r.ok && r.previousVersion && r.app?.currentVersion && r.previousVersion !== r.app.currentVersion
      ? `${r.previousVersion} → ${r.app.currentVersion}`
      : undefined
    const meta = journalMeta(checked, r)
    await journalAdd([{
      zeit: new Date().toISOString(),
      wer: req.tsUser || req.session?.user || DEFAULT_USER,
      was: meta.was,
      host: meta.host,
      art: "App aktualisiert",
      ref: meta.ref,
      ok: Boolean(r.ok),
      grund: r.ok ? "" : String(r.reason || "").slice(-200),
      hinweis: verNote,
    }])

    if (send) {
      send({
        typ: "fertig",
        ok: Boolean(r.ok),
        reason: r.reason || "",
        app: r.app,
        previousVersion: r.previousVersion || "",
      })
      return res.end()
    }
    if (!r.ok) return res.status(400).json({ error: r.reason || "Update fehlgeschlagen", app: r.app })
    return res.json({ ok: true, app: r.app, previousVersion: r.previousVersion || "" })
  } catch (e) {
    const msg = String(e?.message || "Update fehlgeschlagen").slice(-200)
    console.error(`[${logTag}] error appId=${checked.appId}: ${msg}`)
    const meta = journalMeta(checked, null)
    await journalAdd([{
      zeit: new Date().toISOString(),
      wer: req.tsUser || req.session?.user || DEFAULT_USER,
      was: meta.errorWas || meta.was,
      host: meta.host,
      art: "App aktualisiert",
      ref: meta.ref,
      ok: false,
      grund: msg,
    }])
    if (send) {
      send({ typ: "fertig", ok: false, reason: msg })
      return res.end()
    }
    return res.status(400).json({ error: msg })
  } finally {
    if (heartbeat) clearInterval(heartbeat)
  }
}

app.post("/api/hosts/:id/apps/update", requireAuth, actionLimiter, async (req, res) => {
  const { appId, stream } = req.body || {}
  console.log(`[HOST-APP-UPDATE] request hostId=${req.params.id} appId=${appId} stream=${Boolean(stream)}`)
  return streamAppUpdate(req, res, {
    logTag: "HOST-APP-UPDATE",
    validate: () => hostApps.validateHostAppActionInput({ hostId: req.params.id, appId }),
    runUpdate: (checked, onLog) => hostApps.runHostAppUpdate(checked, onLog),
    startPayload: (checked) => ({ hostId: checked.hostId, appId: checked.appId }),
    onSuccessCacheClear: (checked) => {
      cache.delete(`host:${checked.hostId}`)
      if (checked.hostId === "vps") cache.delete("findings")
    },
    journalMeta: (checked, r) => ({
      was: r?.app?.name || checked.appId,
      errorWas: checked.appId,
      host: r?.hostName || checked.hostId,
      ref: checked.appId,
    }),
  })
})

app.post("/api/proxmox/apps/update", requireAuth, actionLimiter, async (req, res) => {
  const { vmid, appId, stream } = req.body || {}
  console.log(`[PROXMOX-UPDATE] request vmid=${vmid} appId=${appId} stream=${Boolean(stream)}`)
  return streamAppUpdate(req, res, {
    logTag: "PROXMOX-UPDATE",
    validate: () => proxmoxApps.validateProxmoxAppActionInput({ vmid, appId }),
    runUpdate: (checked, onLog) => proxmoxApps.runProxmoxAppUpdate(checked, onLog),
    startPayload: (checked) => ({ vmid: checked.vmid, appId: checked.appId }),
    onSuccessCacheClear: () => cache.delete("proxmox"),
    journalMeta: (checked, r) => {
      const appName = r?.app?.name || checked.appId
      const guestLabel = r?.app?.guestName ? `${r.app.guestName} (${checked.vmid})` : `CT ${checked.vmid}`
      return {
        was: `${appName} · ${guestLabel}`,
        errorWas: `${checked.appId} (CT ${checked.vmid})`,
        host: "Proxmox",
        ref: checked.vmid,
      }
    },
  })
})

app.get("/api/ai/status", requireAuth, async (req, res) => {
  try {
    const force = req.query.force === "1" || req.query.force === "true"
    if (force) cache.delete("ai-status")
    const data = await cached("ai-status", 15000, () => aiAccounts.getAiStatus({ force }), 30000)
    res.json(data)
  } catch (e) {
    res.status(500).json({ error: String(e.message).slice(0, 200) })
  }
})

app.get("/api/ai/codex-reset", requireAuth, async (req, res) => {
  try {
    const state = await aiAccounts.getAddonState()
    if (!state.enabled) {
      return res.json({ available: false, enabled: false, source: CODEX_RESET_SOURCE })
    }
    const force = req.query.force === "1" || req.query.force === "true"
    const data = await getCodexResetStatus({ force })
    res.json(data)
  } catch (e) {
    res.status(500).json({ error: String(e.message).slice(0, 200) })
  }
})

app.get("/api/ai/claude-reset", requireAuth, async (req, res) => {
  try {
    const state = await aiAccounts.getAddonState()
    if (!state.enabled) {
      return res.json({ available: false, enabled: false, source: CLAUDE_RESET_SOURCE })
    }
    const force = req.query.force === "1" || req.query.force === "true"
    const data = await getClaudeResetStatus({ force })
    res.json(data)
  } catch (e) {
    res.status(500).json({ error: String(e.message).slice(0, 200) })
  }
})

app.post("/api/ai/config", requireAuth, actionLimiter, async (req, res) => {
  try {
    const r = await aiAccounts.updateAiConfig(req.body || {})
    cache.delete("ai-status")
    await journalAdd([{
      zeit: new Date().toISOString(),
      wer: req.tsUser || req.session?.user || DEFAULT_USER,
      was: "KI-Konten-Addon",
      host: "VPS",
      art: "Konfiguration geändert",
      ref: null,
      ok: true,
      grund: "",
    }])
    res.json(r)
  } catch (e) {
    res.status(400).json({ error: String(e.message).slice(0, 200) })
  }
})

app.post("/api/ai/profiles", requireAuth, actionLimiter, async (req, res) => {
  try {
    const r = await aiAccounts.createAiProfile(req.body || {})
    cache.delete("ai-status")
    await journalAdd([{
      zeit: new Date().toISOString(),
      wer: req.tsUser || req.session?.user || DEFAULT_USER,
      was: `${r.tool}-p ${r.name}`,
      host: "VPS",
      art: "KI-Profil angelegt",
      ref: null,
      ok: true,
      grund: "",
    }])
    res.json(r)
  } catch (e) {
    res.status(400).json({ error: String(e.message).slice(0, 200) })
  }
})

app.patch("/api/ai/profiles/:tool/:name", requireAuth, actionLimiter, async (req, res) => {
  try {
    const { tool, name } = req.params
    const r = await aiAccounts.updateAiProfile(tool, name, req.body || {})
    cache.delete("ai-status")
    res.json(r)
  } catch (e) {
    res.status(400).json({ error: String(e.message).slice(0, 200) })
  }
})

app.post("/api/ai/auth/codex-device/start", requireAuth, actionLimiter, async (req, res) => {
  try {
    const { name } = req.body || {}
    const r = await aiAccounts.startCodexDeviceAuth(name)
    cache.delete("ai-status")
    res.json(r)
  } catch (e) {
    res.status(400).json({ error: String(e.message).slice(0, 200) })
  }
})

app.post("/api/ai/auth/codex-device/poll", requireAuth, async (req, res) => {
  try {
    const { jobId } = req.body || {}
    const r = await aiAccounts.pollCodexDeviceAuth(jobId)
    if (r.status === "completed") {
      cache.delete("ai-status")
      await journalAdd([{
        zeit: new Date().toISOString(),
        wer: req.tsUser || req.session?.user || DEFAULT_USER,
        was: `codex-p ${r.name}`,
        host: "VPS",
        art: "Device-Auth abgeschlossen",
        ref: null,
        ok: true,
        grund: "",
      }])
    }
    res.json(r)
  } catch (e) {
    res.status(400).json({ error: String(e.message).slice(0, 200) })
  }
})

app.post("/api/ai/auth/import", requireAuth, actionLimiter, async (req, res) => {
  try {
    const { tool, name, secret } = req.body || {}
    const r = await aiAccounts.importAiCredentials({ tool, name, secret })
    cache.delete("ai-status")
    await journalAdd([{
      zeit: new Date().toISOString(),
      wer: req.tsUser || req.session?.user || DEFAULT_USER,
      was: `${r.tool}-p ${r.name}`,
      host: "VPS",
      art: "Zugangsdaten gespeichert",
      ref: null,
      ok: true,
      grund: "",
    }])
    res.json(r)
  } catch (e) {
    res.status(400).json({ error: String(e.message).slice(0, 200) })
  }
})

app.post("/api/ai/auth/claude-oauth/start", requireAuth, actionLimiter, async (req, res) => {
  try {
    const { name } = req.body || {}
    const r = await aiAccounts.startClaudeOAuth(name)
    res.json(r)
  } catch (e) {
    res.status(400).json({ error: String(e.message).slice(0, 200) })
  }
})

app.post("/api/ai/auth/claude-oauth/submit", requireAuth, actionLimiter, async (req, res) => {
  try {
    const { jobId, code } = req.body || {}
    const r = await aiAccounts.submitClaudeOAuthCode(jobId, code)
    cache.delete("ai-status")
    await journalAdd([{
      zeit: new Date().toISOString(),
      wer: req.tsUser || req.session?.user || DEFAULT_USER,
      was: `claude-p ${r.name || ""}`.trim(),
      host: "VPS",
      art: "Claude OAuth abgeschlossen",
      ref: null,
      ok: true,
      grund: "",
    }])
    res.json(r)
  } catch (e) {
    res.status(400).json({ error: String(e.message).slice(0, 200) })
  }
})

app.post("/api/ai/session-start", requireAuth, actionLimiter, async (req, res) => {
  try {
    const r = await aiAccounts.startHerdrSession(req.body || {})
    cache.delete("ai-status")
    await journalAdd([{
      zeit: new Date().toISOString(),
      wer: req.tsUser || req.session?.user || DEFAULT_USER,
      was: `${r.tool}:${r.name}`,
      host: "VPS",
      art: "Herdr-Tab gestartet",
      ref: null,
      ok: true,
      grund: "",
      hinweis: r.pane_id ? `Pane ${r.pane_id} in ${r.cwd}` : r.cwd,
    }])
    res.json(r)
  } catch (e) {
    res.status(400).json({ error: String(e.message).slice(0, 200) })
  }
})

// ── Wake-on-LAN ───────────────────────────────────────────────────────
// Zwei getrennte Routen, weil es zwei getrennte Vorgaenge sind: senden
// (einmalig, veraendernd, protokolliert) und nachsehen (beliebig oft,
// folgenlos). Ein gemeinsamer Endpunkt haette entweder das Protokoll mit
// jedem Statusabruf vollgeschrieben oder das Nachsehen an das
// Aktionslimit gebunden.
app.get("/api/wol", requireAuth, async (_req, res) => {
  // Ohne den Zustand waere die Kachel nach einem Neuladen der Seite
  // meinungslos: sie wuesste nicht, ob der Rechner laeuft.
  const zustand = await Promise.all(
    WOL_TARGETS.map(async (t) => ({
      id: t.id,
      name: t.name,
      mac: t.mac,
      ...(await probe(t)),
    }))
  )
  res.json({ targets: zustand })
})

app.post("/api/wol", requireAuth, actionLimiter, async (req, res) => {
  const { id } = req.body || {}
  const t = findTarget(String(id || ""))
  if (!t) return res.status(400).json({ error: "unbekanntes Ziel" })

  const r = await wake(t.id)

  // Auch der Fehlschlag gehoert ins Protokoll: "ich hab doch auf den
  // Knopf gedrueckt" ist spaeter nur beantwortbar, wenn beide Ausgaenge
  // aufgezeichnet sind.
  await journalAdd([
    {
      zeit: new Date().toISOString(),
      wer: req.tsUser || req.session?.user || DEFAULT_USER,
      was: t.name,
      host: "DiskStation",
      art: "Aufwecken (WoL)",
      ref: t.mac,
      ok: Boolean(r.ok),
      grund: r.ok ? "" : String(r.reason || "").slice(0, 200),
      // "war schon wach" ist ein Erfolg, bei dem nichts passiert ist.
      // Ohne den Hinweis stuende im Protokoll ein Weckvorgang, der keiner
      // war.
      hinweis: r.ok && r.already ? "war schon wach — nichts gesendet" : undefined,
    },
  ])

  res.json({ ...r, id: t.id, name: t.name })
})

// ── Auslieferung ──────────────────────────────────────────────────────
app.use(express.static(join(ROOT, "dist"), {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-store")
  },
}))
app.get(/^(?!\/api).*/, (_req, res) => {
  res.setHeader("Cache-Control", "no-store")
  res.sendFile(join(ROOT, "dist", "index.html"))
})

const ts = tailscaleIp()
const hosts = ["127.0.0.1", ts].filter(Boolean)
for (const h of hosts) {
  app.listen(PORT, h, () => console.log(`Dashboard: http://${h}:${PORT}`))
}
if (!ts) console.warn("WARNUNG: keine Tailscale-Adresse gefunden — nur lokal erreichbar")
