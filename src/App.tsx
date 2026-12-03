import { useCallback, useEffect, useMemo, useState } from "react"
import {
  api, fmtMb, SessionExpired,
  type AddonState, type Tile, type Target, type ActResult, type Mem, type Volume, type Finding, type JournalEntry,
  type WolTarget, type ProxmoxTileData, type DashboardLayout, type TileId, type EndpointConfig, type EndpointKind,
  type RemoteMeta,
} from "@/lib/api"
import { cn, copyToClipboard } from "@/lib/utils"
import { BRAND, applyThemePreference, getStoredTheme, type ThemePreference } from "@/lib/brand"
import { hydrateCardStates } from "@/lib/cardState"
import { VardloLockup, VardloSymbol } from "@/components/VardloLogo"
import { CollapsibleCard } from "@/components/CollapsibleCard"
import { Meter } from "@/components/Meter"
import { AddonSettingsDialog, AiAccountsTile, AiAccountsView } from "@/components/AiAccountsPanel"
import { HelpDialog } from "@/components/HelpDialog"
import { SnippetsDialog } from "@/components/SnippetsDialog"
import { ProxmoxSettingsDialog, ProxmoxTile, ProxmoxView } from "@/components/ProxmoxPanel"
import { EndpointSettingsDialog } from "@/components/EndpointsPanel"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog"
import {
  Server, HardDrive, RefreshCw, LogOut, ChevronRight, ArrowLeft, Square,
  Folder, AlertTriangle, Play, Lock, Loader2, FileWarning, Wrench, Info, KeyRound,
  History, Check, Power, SlidersHorizontal, ArrowUp, ArrowDown, Columns2, Maximize2,
  Eye, EyeOff, GripVertical, HelpCircle, LayoutGrid, RotateCcw, Code2, Plus, Cpu, Thermometer, Trash2, Laptop, Monitor, ExternalLink, Copy,
} from "lucide-react"

type View =
  | { name: "overview" }
  | { name: "host"; host: string }
  | { name: "disk"; host: string; dir: string }
  | { name: "ai" }
  | { name: "proxmox" }

const GROUP_LABEL: Record<string, string> = {
  docker: "Docker-Container", mcp: "MCP-Server", agent: "KI-Agenten",
  dev: "Dev-Server/Build", bots: "Condriano-Bots", other: "übrige Prozesse",
  index: "Medien-Indexer", dsm: "DSM-Dienste", system: "Systemdienste",
}

// Ein nacktes "/" im Balken sagt niemandem, was da vollaeuft. Der
// Mountpoint bleibt als Hinweis rechts stehen, vorne steht, worum es geht.
const MOUNT_LABEL: Record<string, string> = {
  "/": "Systempartition",
  "/volume1": "Volume 1 — Medien",
  "/volume2": "Volume 2 — Daten",
}

function mountLabel(mount: string): string {
  return MOUNT_LABEL[mount] ?? (mount.startsWith("/volume") ? `Volume ${mount.slice(7)}` : mount)
}

const DEFAULT_RESET_COMMAND = "node server/reset-password.mjs"

async function fetchBootstrapData() {
  let me: { user: string | null; authRequired?: boolean } | null = null
  try {
    me = await api.me()
  } catch (err) {
    if (!(err instanceof SessionExpired)) {
      // Kurzer Wiederholungsversuch fängt einen laufenden Service-Neustart
      // ab, statt den Nutzer fälschlich in die Passwort-Maske zu schicken.
      await new Promise((r) => setTimeout(r, 700))
      try {
        me = await api.me()
      } catch (retryErr) {
        if (!(retryErr instanceof SessionExpired)) throw retryErr
      }
    }
  }
  const [setup, addons] = await Promise.all([
    api.setupState().catch(() => ({ configured: true, resetCommand: DEFAULT_RESET_COMMAND })),
    me
      ? api.addons().catch(() => ({ aiAccounts: { enabled: false }, endpoints: [] }))
      : Promise.resolve({ aiAccounts: { enabled: false }, endpoints: [] }),
  ])
  return { me, setup, addons }
}

export default function App() {
  const [user, setUser] = useState<string | null>(null)
  const [authRequired, setAuthRequired] = useState(false)
  const [ready, setReady] = useState(false)
  const [bootErr, setBootErr] = useState("")
  const [bootEpoch, setBootEpoch] = useState(0)
  const [configured, setConfigured] = useState(true)
  const [resetCommand, setResetCommand] = useState(DEFAULT_RESET_COMMAND)
  const [view, setView] = useState<View>({ name: "overview" })
  const [addons, setAddons] = useState<AddonState>({
    aiAccounts: { enabled: false },
    proxmox: { enabled: false, host: "", user: "root", allowActions: true },
    endpoints: [],
  })
  const [endpointEpoch, setEndpointEpoch] = useState(0)

  const refreshAddons = useCallback(async () => {
    try {
      const next = await api.addons()
      setAddons(next)
    } catch { /* ignorieren */ }
    setEndpointEpoch((n) => n + 1)
  }, [])

  useEffect(() => {
    let active = true
    fetchBootstrapData()
      .then(({ me, setup, addons: nextAddons }) => {
        if (!active) return
        setBootErr("")
        setConfigured(setup.configured)
        if (setup.resetCommand) setResetCommand(setup.resetCommand)
        if (!me) {
          setUser(null)
          setAuthRequired(true)
          return
        }
        setUser(me.user)
        setAuthRequired(me.authRequired !== false)
        setAddons(nextAddons)
      })
      .catch((err) => {
        if (!active) return
        setBootErr(err instanceof Error ? err.message : "Server nicht erreichbar")
      })
      .finally(() => {
        if (active) setReady(true)
      })
    return () => { active = false }
  }, [bootEpoch])

  if (!ready) return <Splash />
  if (bootErr) {
    return (
      <ConnectionError
        message={bootErr}
        onRetry={() => {
          setReady(false)
          setBootErr("")
          setBootEpoch((n) => n + 1)
        }}
      />
    )
  }
  if (!user) {
    return (
      <Login
        configured={configured}
        resetCommand={resetCommand}
        onDone={(u) => { setUser(u); setConfigured(true) }}
      />
    )
  }

  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <Header
        user={user}
        resetCommand={resetCommand}
        addons={addons}
        onAddonsChange={setAddons}
        onEndpointsChanged={refreshAddons}
        onLogout={authRequired ? () => api.logout().then(() => setUser(null)) : undefined}
        onUserChange={setUser}
        back={view.name !== "overview" ? () => setView(
          view.name === "disk" ? { name: "host", host: view.host } : { name: "overview" }
        ) : undefined}
      />
      <main className="safe-x mx-auto w-full max-w-3xl flex-1 px-3 pb-10 pt-3">
        {view.name === "overview" && (
          <Overview
            aiEnabled={addons.aiAccounts.enabled}
            proxmoxEnabled={Boolean(addons.proxmox?.enabled)}
            endpoints={addons.endpoints || []}
            endpointEpoch={endpointEpoch}
            onEndpointsChanged={refreshAddons}
            onOpen={(h) => setView({ name: "host", host: h })}
            onOpenAi={() => setView({ name: "ai" })}
            onOpenProxmox={() => setView({ name: "proxmox" })}
          />
        )}
        {view.name === "host" && (
          <HostDetail
            host={view.host}
            endpoint={(addons.endpoints || []).find((e) => e.id === view.host) || null}
            endpointEpoch={endpointEpoch}
            onEndpointsChanged={refreshAddons}
            onDeleted={() => setView({ name: "overview" })}
            onDisk={(dir) => setView({ name: "disk", host: view.host, dir })}
          />
        )}
        {view.name === "disk" && (
          <DiskBrowser host={view.host} dir={view.dir} onNav={(dir) => setView({ name: "disk", host: view.host, dir })} />
        )}
        {view.name === "ai" && <AiAccountsView onAddonChange={(next) => setAddons((prev) => ({ ...prev, ...next }))} />}
        {view.name === "proxmox" && <ProxmoxView onAddonChange={(next) => setAddons((prev) => ({ ...prev, ...next }))} />}
      </main>
      <BrandFooter />
    </div>
  )
}

function BrandFooter({ compact = false }: { compact?: boolean }) {
  const publisherHost = BRAND.publisher.url.replace(/^https?:\/\/|\/+$/g, "")
  return (
    <footer
      className={cn(
        "safe-x text-xs text-muted-foreground",
        compact
          ? "w-full max-w-sm text-center"
          : "mx-auto w-full max-w-3xl border-t border-border/60 px-3 pb-12 pt-4"
      )}
    >
      <div className={cn("flex flex-wrap items-center gap-x-2 gap-y-1", compact ? "justify-center" : "justify-between")}>
        <span>
          {BRAND.brandName} · von{" "}
          <a
            href={BRAND.publisher.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 py-1 font-medium text-foreground underline decoration-dotted underline-offset-4 hover:text-primary"
          >
            {BRAND.publisher.name} ({publisherHost}) <ExternalLink className="h-3 w-3" />
          </a>
        </span>
        <a
          href={BRAND.repoUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 py-1 font-medium text-foreground underline decoration-dotted underline-offset-4 hover:text-primary"
        >
          GitHub <ExternalLink className="h-3 w-3" />
        </a>
      </div>
    </footer>
  )
}

function Splash() {
  return (
    <div className="flex min-h-dvh items-center justify-center">
      <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
    </div>
  )
}

function ConnectionError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <VardloLockup className="mb-2 w-[148px]" />
          <CardTitle>Verbindung unterbrochen</CardTitle>
          <CardDescription>{message}</CardDescription>
        </CardHeader>
        <CardContent>
          <Button type="button" className="w-full" onClick={onRetry}>
            <RefreshCw /> Erneut versuchen
          </Button>
        </CardContent>
      </Card>
      <BrandFooter compact />
    </div>
  )
}

function Header({ user, resetCommand, addons, onAddonsChange, onEndpointsChanged, onLogout, onUserChange, back }: {
  user: string
  resetCommand: string
  addons: AddonState
  onAddonsChange: (a: AddonState) => void
  onEndpointsChanged: () => void
  onLogout?: () => void
  onUserChange: (u: string) => void
  back?: () => void
}) {
  const [pw, setPw] = useState(false)
  const [snippetsOpen, setSnippetsOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [modulesOpen, setModulesOpen] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)
  const [pveOpen, setPveOpen] = useState(false)
  const [epDialogOpen, setEpDialogOpen] = useState(false)
  const [editingEp, setEditingEp] = useState<EndpointConfig | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [themePref, setThemePref] = useState<ThemePreference>(() => getStoredTheme())
  const endpoints = addons.endpoints || []

  const changeTheme = (next: ThemePreference) => {
    setThemePref(next)
    applyThemePreference(next)
  }

  const deleteCustomEndpoint = async (id: string) => {
    setDeletingId(id)
    try {
      await api.deleteEndpoint(id)
      setConfirmDeleteId(null)
      onEndpointsChanged()
    } catch { /* Fehler im Dialog wird ggf. beim Öffnen sichtbar */ }
    finally { setDeletingId(null) }
  }

  return (
    <header className="safe-top sticky top-0 z-20 border-b bg-background/85 backdrop-blur">
      <div className="mx-auto flex max-w-3xl items-center gap-2 px-3 py-2.5">
        {back ? (
          <Button variant="ghost" size="icon" onClick={back} aria-label="Zurück">
            <ArrowLeft />
          </Button>
        ) : (
          <VardloSymbol className="h-7 w-7" />
        )}
        <div className="flex-1 font-semibold tracking-tight">{BRAND.brandName}</div>
        <span className="text-xs text-muted-foreground">{user}</span>
        <Button variant="ghost" size="icon" onClick={() => setModulesOpen(true)} aria-label="Module konfigurieren">
          <SlidersHorizontal />
        </Button>
        <Button variant="ghost" size="icon" onClick={() => setSnippetsOpen(true)} aria-label="Snippets">
          <Code2 />
        </Button>
        <Button variant="ghost" size="icon" onClick={() => setPw(true)} aria-label="Zugang ändern">
          <KeyRound />
        </Button>
        <Button variant="ghost" size="icon" onClick={() => setHelpOpen(true)} aria-label="Hilfe & Einrichtung">
          <HelpCircle />
        </Button>
        {onLogout && (
          <Button variant="ghost" size="icon" onClick={onLogout} aria-label="Abmelden">
            <LogOut />
          </Button>
        )}
      </div>
      <AccountDialog open={pw} onOpenChange={setPw} user={user} resetCommand={resetCommand} onUserChange={onUserChange} />
      <SnippetsDialog open={snippetsOpen} onOpenChange={setSnippetsOpen} />
      <HelpDialog
        open={helpOpen}
        onOpenChange={setHelpOpen}
        resetCommand={resetCommand}
        onOpenSnippets={() => {
          setHelpOpen(false)
          setSnippetsOpen(true)
        }}
      />
      {modulesOpen && (
        <Dialog open={modulesOpen} onOpenChange={setModulesOpen}>
          <DialogContent className="max-h-[85dvh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Module verwalten</DialogTitle>
              <DialogDescription>
                Alle Host-Module (VPS, DiskStation, Linux, Raspberry Pi, macOS, Windows) sowie Proxmox und KI-Konten zentral konfigurieren.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium">Darstellung</div>
                  <div className="text-xs text-muted-foreground">Farbschema (Midnight Teal)</div>
                </div>
                <div className="flex gap-1" role="group" aria-label="Darstellung">
                  {([
                    ["system", "System"],
                    ["light", "Hell"],
                    ["dark", "Dunkel"],
                  ] as const).map(([key, label]) => (
                    <Button
                      key={key}
                      type="button"
                      size="sm"
                      variant={themePref === key ? "default" : "outline"}
                      onClick={() => changeTheme(key)}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
              </div>
              {endpoints.map((ep) => (
                <div key={ep.id} className="flex items-center justify-between gap-2 rounded-lg border p-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-sm font-medium">
                      <span className="truncate">{ep.name}</span>
                      <Badge variant="secondary" className="text-[10px]">
                        {ep.kind === "raspberry"
                          ? "Raspberry Pi"
                          : ep.kind === "diskstation"
                            ? "NAS"
                            : ep.kind === "vps"
                              ? "Lokal"
                              : ep.kind === "macos"
                                ? "macOS"
                                : ep.kind === "windows"
                                  ? "Windows"
                                  : "Linux"}
                      </Badge>
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {ep.lockedOff
                        ? "Über .env gesperrt"
                        : ep.enabled
                          ? ep.transport === "local"
                            ? "Aktiv · lokaler Host"
                            : `Aktiv · ${ep.user}@${ep.host || "Host fehlt"}`
                          : "Deaktiviert"}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {!ep.builtin && (
                      confirmDeleteId === ep.id ? (
                        <>
                          <Button
                            size="sm"
                            variant="destructive"
                            disabled={deletingId === ep.id}
                            onClick={() => deleteCustomEndpoint(ep.id)}
                          >
                            {deletingId === ep.id ? <Loader2 className="animate-spin" /> : "Löschen"}
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setConfirmDeleteId(null)}>
                            Nein
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="icon"
                          variant="ghost"
                          className="h-8 w-8 text-error"
                          aria-label={`${ep.name} entfernen`}
                          onClick={() => setConfirmDeleteId(ep.id)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={Boolean(ep.lockedOff)}
                      onClick={() => { setModulesOpen(false); setConfirmDeleteId(null); setEditingEp(ep); setEpDialogOpen(true) }}
                    >
                      Konfigurieren
                    </Button>
                  </div>
                </div>
              ))}
              {!addons.proxmox?.lockedOff && (
                <div className="flex items-center justify-between gap-2 rounded-lg border p-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium">Proxmox VE</div>
                    <div className="truncate text-xs text-muted-foreground">
                      {addons.proxmox?.enabled
                        ? `Aktiv · ${addons.proxmox.host || "Host fehlt"}`
                        : "Deaktiviert"}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => { setModulesOpen(false); setPveOpen(true) }}
                  >
                    Konfigurieren
                  </Button>
                </div>
              )}
              {!addons.aiAccounts.lockedOff && (
                <div className="flex items-center justify-between gap-2 rounded-lg border p-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium">KI-Konten</div>
                    <div className="truncate text-xs text-muted-foreground">
                      {addons.aiAccounts.enabled ? "Aktiv" : "Deaktiviert"}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => { setModulesOpen(false); setAiOpen(true) }}
                  >
                    Konfigurieren
                  </Button>
                </div>
              )}
              <Button
                type="button"
                variant="outline"
                className="w-full"
                onClick={() => { setModulesOpen(false); setEditingEp(null); setEpDialogOpen(true) }}
              >
                <Plus className="h-4 w-4" /> Endpunkt hinzufügen
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
      {epDialogOpen && (
        <EndpointSettingsDialog
          open={epDialogOpen}
          onOpenChange={setEpDialogOpen}
          endpoint={editingEp}
          existingHosts={endpoints.map((e) => e.host).filter(Boolean)}
          onSaved={() => {
            setEpDialogOpen(false)
            onEndpointsChanged()
          }}
          onDeleted={() => {
            setEpDialogOpen(false)
            onEndpointsChanged()
          }}
        />
      )}
      {aiOpen && (
        <AddonSettingsDialog
          open={aiOpen}
          onOpenChange={setAiOpen}
          lockedOff={Boolean(addons.aiAccounts.lockedOff)}
          onSaved={async (next) => {
            setAiOpen(false)
            onAddonsChange({ ...addons, aiAccounts: { enabled: next.addon_enabled, lockedOff: addons.aiAccounts.lockedOff } })
          }}
        />
      )}
      {pveOpen && (
        <ProxmoxSettingsDialog
          open={pveOpen}
          onOpenChange={setPveOpen}
          onSaved={(next) => {
            setPveOpen(false)
            onAddonsChange({ ...addons, proxmox: next })
          }}
        />
      )}
    </header>
  )
}

function PasswordResetHint({ resetCommand, label }: { resetCommand: string; label: string }) {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    if (await copyToClipboard(resetCommand)) {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    }
  }

  return (
    <div className="pt-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="text-xs text-muted-foreground underline decoration-dotted underline-offset-4 hover:text-foreground"
      >
        {label}
      </button>
      {open && (
        <div className="mt-2 space-y-2 rounded-lg border border-border/70 bg-muted/40 p-2.5 text-xs text-muted-foreground">
          <p>
            Aus Sicherheitsgründen wird das Passwort direkt per SSH auf dem Server neu gesetzt. Diesen Befehl dort ausführen:
          </p>
          <div className="flex items-center gap-2 rounded-md border bg-background px-2.5 py-1.5">
            <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-[11px] text-foreground">
              {resetCommand}
            </code>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7 shrink-0"
              onClick={handleCopy}
              aria-label="Reset-Befehl kopieren"
              title="Reset-Befehl kopieren"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
            </Button>
          </div>
          <p className="text-[11px]">
            Gilt sofort ohne Dienst-Neustart (bei aktiver Sperre nach 10 Fehlversuchen: <code className="font-mono">{`systemctl restart ${BRAND.serviceName}`}</code>).
          </p>
        </div>
      )}
    </div>
  )
}

// Zugang aendern: Benutzername, Passwort oder beides. Leere Felder
// bleiben unveraendert — so ist ein reines Umbenennen moeglich, ohne
// sich ein neues Passwort ausdenken zu muessen.
function AccountDialog({
  open, onOpenChange, user, resetCommand, onUserChange,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  user: string
  resetCommand: string
  onUserChange: (u: string) => void
}) {
  const [oldP, setOldP] = useState(""), [newP, setNewP] = useState(""), [rep, setRep] = useState("")
  const [newU, setNewU] = useState(user)
  const [msg, setMsg] = useState(""), [ok, setOk] = useState(false), [busy, setBusy] = useState(false)

  // Beim Oeffnen den aktuellen Namen vorbelegen. Ohne das steht nach
  // einer Umbenennung im wieder geoeffneten Dialog der alte Wert.
  useEffect(() => {
    if (open) { setNewU(user); setMsg(""); setOk(false); setOldP(""); setNewP(""); setRep("") }
  }, [open, user])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setMsg(""); setOk(false)
    if (newP !== rep) { setMsg("Die beiden neuen Passwörter stimmen nicht überein."); return }
    const nameNeu = newU.trim() !== "" && newU.trim() !== user
    if (!nameNeu && newP === "") { setMsg("Nichts geändert — neuen Namen oder neues Passwort eintragen."); return }
    setBusy(true)
    try {
      const r = await api.account(oldP, newP, newU.trim())
      onUserChange(r.user)
      setOk(true)
      setMsg(nameNeu && newP ? "Benutzername und Passwort geändert."
        : nameNeu ? "Benutzername geändert." : "Passwort geändert.")
      setOldP(""); setNewP(""); setRep("")
    } catch (e) { setMsg(e instanceof Error ? e.message : "Fehler") } finally { setBusy(false) }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Zugang ändern</DialogTitle>
          <DialogDescription>
            Angemeldet wird nur mit dem Passwort. Der Name dient der
            Anzeige. Was leer bleibt, bleibt wie es ist; angemeldete
            Geräte bleiben angemeldet.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <Input type="password" placeholder="Bisheriges Passwort" value={oldP}
            onChange={(e) => setOldP(e.target.value)} autoComplete="current-password" required />
          <Input placeholder="Anzeigename" value={newU}
            onChange={(e) => setNewU(e.target.value)} autoComplete="username" autoCapitalize="none" />
          <Input type="password" placeholder="Neues Passwort (leer = unverändert)" value={newP}
            onChange={(e) => setNewP(e.target.value)} autoComplete="new-password" />
          <Input type="password" placeholder="Neues Passwort wiederholen" value={rep}
            onChange={(e) => setRep(e.target.value)} autoComplete="new-password" />
          {msg && (
            <p className={cn("text-sm", ok ? "text-success" : "text-error")}>
              {msg}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Schließen</Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="animate-spin" />}Ändern
            </Button>
          </div>
          <PasswordResetHint resetCommand={resetCommand} label="Bisheriges Passwort vergessen?" />
        </form>
      </DialogContent>
    </Dialog>
  )
}

// Anmeldung NUR ueber das Passwort. Es gibt genau einen Zugang, ein
// Benutzername unterscheidet also nichts und waere ein Feld, das man
// jedes Mal ausfuellt, ohne dass es etwas entscheidet. Der Name lebt in
// der Konfiguration weiter (Kopfzeile, Sitzung) und laesst sich ueber
// den Zugang-Dialog aendern.
function Login({ configured, resetCommand, onDone }: {
  configured: boolean
  resetCommand: string
  onDone: (u: string) => void
}) {
  const [p, setP] = useState("")
  const [err, setErr] = useState(""), [busy, setBusy] = useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(""); setBusy(true)
    try {
      if (!configured) await api.setup("", p)
      // Den Namen aus der ANTWORT nehmen, nicht aus dem Formular: beim
      // Einrichten ohne Namen vergibt der Server den Vorgabewert, und
      // die Kopfzeile soll den echten Wert zeigen, nicht einen leeren.
      const r = await api.login("", p)
      onDone(r.user)
    } catch (e) { setErr(e instanceof Error ? e.message : "Fehler") } finally { setBusy(false) }
  }

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <VardloLockup className="mb-2 w-[148px]" />
          <CardTitle>{configured ? "Anmelden" : "Einrichten"}</CardTitle>
          <CardDescription>
            {configured ? BRAND.taglines["de-DE"] : "Erster Start — Passwort festlegen"}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-3">
            <Input type="password" placeholder="Passwort" value={p} onChange={(e) => setP(e.target.value)}
              autoComplete={configured ? "current-password" : "new-password"} required autoFocus />
            {err && <p className="text-sm text-error">{err}</p>}
            <Button type="submit" className="w-full" disabled={busy}>
              {busy && <Loader2 className="animate-spin" />}
              {configured ? "Anmelden" : "Einrichten"}
            </Button>
            {configured && <PasswordResetHint resetCommand={resetCommand} label="Passwort vergessen?" />}
          </form>
        </CardContent>
      </Card>
      <BrandFooter compact />
    </div>
  )
}

// ── Verlauf: was wurde beendet? ──────────────────────────────────────
// Ein beendeter Prozess verschwand vorher spurlos: Hinweis weg, Last
// weg — aber die Frage "was war das eigentlich, und hätte das laufen
// sollen?" kommt erst Tage später, wenn etwas fehlt. Dann gab es nichts
// mehr nachzulesen.
//
// Standardmäßig eingeklappt: im Normalfall interessiert der Verlauf
// nicht, und eine Liste, die immer offensteht, verdrängt die Befunde.
function JournalBody() {
  const [eintraege, setEintraege] = useState<JournalEntry[] | null>(null)

  useEffect(() => {
    api.journal().then((r) => setEintraege(r.entries)).catch(() => setEintraege([]))
  }, [])

  const wann = (iso: string) => {
    const d = new Date(iso)
    const heute = new Date()
    const tage = Math.floor((+new Date(heute.toDateString()) - +new Date(d.toDateString())) / 86400000)
    const uhr = d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })
    if (tage === 0) return `heute ${uhr}`
    if (tage === 1) return `gestern ${uhr}`
    return `${d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" })} ${uhr}`
  }

  if (!eintraege) {
    return <Loader2 className="mx-auto my-4 h-5 w-5 animate-spin text-muted-foreground" />
  }
  if (eintraege.length === 0) {
    return (
      <p className="py-3 text-center text-sm text-muted-foreground">
        Noch nichts beendet.
      </p>
    )
  }
  return (
    <div className="space-y-2">
      {eintraege.map((e, i) => (
        <div key={i} className="flex gap-2 rounded-lg border px-3 py-2">
          {e.ok
            ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" />
            : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />}
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium break-words">{e.was}</div>
            <div className="mt-0.5 text-xs leading-snug text-muted-foreground">
              {e.art} · {e.host} · {wann(e.zeit)} · durch {e.wer}
              {e.ref ? ` · pid ${e.ref}` : ""}
            </div>
            {!e.ok && e.grund && (
              <div className="mt-0.5 text-xs text-warning">
                Nicht ausgeführt: {e.grund}
              </div>
            )}
            {e.hinweis && (
              <div className="mt-0.5 text-xs leading-snug text-muted-foreground">{e.hinweis}</div>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}

function Verlauf() {
  return (
    <CollapsibleCard
      id="host.vps.journal"
      defaultOpen={false}
      title={<><History className="h-4 w-4" />Verlauf</>}
      description="Was zuletzt beendet oder gestoppt wurde."
    >
      <JournalBody />
    </CollapsibleCard>
  )
}

// ── Übersicht: flexibel anordenbare Kacheln ───────────────────────────
const DEFAULT_LAYOUT: DashboardLayout = {
  order: ["vps", "ds", "proxmox", "ai", "wol"],
  wide: ["proxmox", "ai", "wol"],
  hidden: [],
}

const STATIC_TILE_LABEL: Record<string, string> = {
  vps: "VPS",
  ds: "DiskStation",
  proxmox: "Proxmox",
  ai: "KI-Konten",
  wol: "Wake-on-LAN",
}

function hostIcon(kind?: EndpointKind) {
  if (kind === "diskstation") return <HardDrive className="h-4 w-4 shrink-0" />
  if (kind === "raspberry") return <Cpu className="h-4 w-4 shrink-0" />
  if (kind === "macos") return <Laptop className="h-4 w-4 shrink-0" />
  if (kind === "windows") return <Monitor className="h-4 w-4 shrink-0" />
  return <Server className="h-4 w-4 shrink-0" />
}

function tileIdForHost(id: string): TileId {
  if (id === "vps" || id === "ds") return id
  return `host:${id}`
}

function readCachedLayout(): DashboardLayout {
  try {
    const rawStr = localStorage.getItem(BRAND.storageKeys.layout) || localStorage.getItem(BRAND.storageKeys.layoutLegacy) || ""
    const raw = JSON.parse(rawStr)
    if (raw && Array.isArray(raw.order) && Array.isArray(raw.wide) && Array.isArray(raw.hidden)) {
      return raw
    }
  } catch { /* Standard verwenden */ }
  return DEFAULT_LAYOUT
}

function Overview({ aiEnabled, proxmoxEnabled, endpoints, endpointEpoch, onEndpointsChanged, onOpen, onOpenAi, onOpenProxmox }: {
  aiEnabled: boolean
  proxmoxEnabled: boolean
  endpoints: EndpointConfig[]
  endpointEpoch: number
  onEndpointsChanged: () => void
  onOpen: (h: string) => void
  onOpenAi: () => void
  onOpenProxmox: () => void
}) {
  const [data, setData] = useState<{ hosts?: Tile[]; vps: Tile | null; ds: Tile | null; proxmox?: ProxmoxTileData | null } | null>(null)
  const [layout, setLayout] = useState<DashboardLayout>(() => readCachedLayout())
  const [editing, setEditing] = useState(false)
  const [dragId, setDragId] = useState<TileId | null>(null)
  const [overId, setOverId] = useState<TileId | null>(null)
  const [wolCount, setWolCount] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [editingEp, setEditingEp] = useState<EndpointConfig | null>(null)
  const [confirmTileDelete, setConfirmTileDelete] = useState<string | null>(null)

  const load = useCallback(async () => {
    setBusy(true)
    try { setData(await api.overview()) } catch { /* Kacheln zeigen den Fehler selbst */ }
    finally { setBusy(false) }
  }, [])

  useEffect(() => {
    let active = true
    Promise.allSettled([api.overview(), api.layout()]).then(([ov, ly]) => {
      if (!active) return
      if (ov.status === "fulfilled") setData(ov.value)
      if (ly.status === "fulfilled") {
        setLayout(ly.value)
        hydrateCardStates(ly.value.cards)
        try { localStorage.setItem(BRAND.storageKeys.layout, JSON.stringify(ly.value)) } catch {}
      }
    })
    const t = setInterval(load, 30000)
    return () => { active = false; clearInterval(t) }
  }, [load, endpointEpoch])

  const hostTiles = useMemo<Tile[]>(() => {
    if (data?.hosts) return data.hosts
    const fallback: Tile[] = []
    if (data?.vps) fallback.push({ ...data.vps, id: "vps", tileId: "vps", name: "VPS", kind: "vps" })
    if (data?.ds) fallback.push({ ...data.ds, id: "ds", tileId: "ds", name: "DiskStation", kind: "diskstation" })
    return fallback
  }, [data])

  const hostByTileId = useMemo(() => {
    const m = new Map<TileId, Tile>()
    for (const h of hostTiles) {
      const tid = h.tileId || tileIdForHost(h.id || h.host)
      m.set(tid, h)
    }
    return m
  }, [hostTiles])

  const tileLabel = (id: TileId): string => {
    const ht = hostByTileId.get(id)
    if (ht?.name) return ht.name
    const rawId = id.startsWith("host:") ? id.slice(5) : id
    const ep = endpoints.find((e) => e.id === rawId)
    if (ep?.name) return ep.name
    return STATIC_TILE_LABEL[id] || rawId
  }

  const commitLayout = (next: DashboardLayout) => {
    setLayout(next)
    try { localStorage.setItem(BRAND.storageKeys.layout, JSON.stringify(next)) } catch {}
    void api.saveLayout(next).catch(() => {})
  }

  const isTileEnabled = (id: TileId): boolean => {
    if (id === "proxmox") return Boolean(proxmoxEnabled && data?.proxmox)
    if (id === "ai") return aiEnabled
    if (id === "wol") return wolCount === null || wolCount > 0 || editing
    if (!data) return false
    return hostByTileId.has(id)
  }

  const effectiveOrder = useMemo(() => {
    const out = [...layout.order]
    for (const h of hostTiles) {
      const tid = h.tileId || tileIdForHost(h.id || h.host)
      if (!out.includes(tid)) out.push(tid)
    }
    return out
  }, [layout.order, hostTiles])

  const visibleOrder = effectiveOrder.filter((id) => !layout.hidden.includes(id) && isTileEnabled(id))
  const hiddenTiles = layout.hidden.filter((id) => isTileEnabled(id))

  const moveStep = (id: TileId, dir: -1 | 1) => {
    const idx = visibleOrder.indexOf(id)
    const targetIdx = idx + dir
    if (idx < 0 || targetIdx < 0 || targetIdx >= visibleOrder.length) return
    const targetId = visibleOrder[targetIdx]
    const nextOrder = [...effectiveOrder]
    const a = nextOrder.indexOf(id)
    const b = nextOrder.indexOf(targetId)
    if (a < 0 || b < 0) return
    ;[nextOrder[a], nextOrder[b]] = [nextOrder[b], nextOrder[a]]
    commitLayout({ ...layout, order: nextOrder })
  }

  const dropOn = (fromId: TileId, toId: TileId) => {
    if (fromId === toId) return
    const nextOrder = effectiveOrder.filter((x) => x !== fromId)
    const targetIdx = nextOrder.indexOf(toId)
    if (targetIdx < 0) return
    nextOrder.splice(targetIdx, 0, fromId)
    commitLayout({ ...layout, order: nextOrder })
  }

  const toggleWide = (id: TileId) => {
    const wide = layout.wide.includes(id)
      ? layout.wide.filter((x) => x !== id)
      : [...layout.wide, id]
    commitLayout({ ...layout, wide })
  }

  const toggleHidden = (id: TileId) => {
    const hidden = layout.hidden.includes(id)
      ? layout.hidden.filter((x) => x !== id)
      : [...layout.hidden, id]
    commitLayout({ ...layout, hidden })
  }

  const deleteHostEndpoint = async (id: string) => {
    try {
      await api.deleteEndpoint(id)
      setConfirmTileDelete(null)
      onEndpointsChanged()
    } catch { /* ignorieren */ }
  }

  const renderTile = (id: TileId, isWide: boolean) => {
    const hostTile = hostByTileId.get(id)
    if (hostTile) {
      const targetId = hostTile.id || (id.startsWith("host:") ? id.slice(5) : id)
      const ep = endpoints.find((e) => e.id === targetId) || null
      return (
        <HostTile
          tile={hostTile}
          title={tileLabel(id)}
          icon={hostIcon(hostTile.kind)}
          onOpen={() => onOpen(targetId)}
          onConfigure={ep && !ep.lockedOff ? () => setEditingEp(ep) : undefined}
          onDelete={ep && !ep.builtin ? () => deleteHostEndpoint(ep.id) : undefined}
          disabled={editing}
        />
      )
    }
    if (id === "proxmox" && proxmoxEnabled && data?.proxmox) {
      return <ProxmoxTile tile={data.proxmox} onOpen={onOpenProxmox} disabled={editing} />
    }
    if (id === "ai" && aiEnabled) {
      return <AiAccountsTile onOpen={onOpenAi} compact={!isWide} disabled={editing} />
    }
    if (id === "wol") {
      return <WolPanel onTargetsChange={setWolCount} />
    }
    return null
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-sm font-medium text-muted-foreground">Übersicht</h1>
        <div className="flex flex-wrap items-center gap-1.5">
          {editing && (
            <Button variant="ghost" size="sm" onClick={() => commitLayout(DEFAULT_LAYOUT)}>
              <RotateCcw /> Standard
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => setAddOpen(true)}>
            <Plus /> Endpunkt
          </Button>
          <Button
            variant={editing ? "default" : "outline"}
            size="sm"
            onClick={() => { setEditing((e) => !e); setDragId(null); setOverId(null) }}
          >
            {editing ? <><Check /> Fertig</> : <><LayoutGrid /> Anordnen</>}
          </Button>
          <Button variant="ghost" size="sm" onClick={load} disabled={busy}>
            <RefreshCw className={cn(busy && "animate-spin")} /> Aktualisieren
          </Button>
        </div>
      </div>

      {addOpen && (
        <EndpointSettingsDialog
          open={addOpen}
          onOpenChange={setAddOpen}
          endpoint={null}
          existingHosts={endpoints.map((e) => e.host).filter(Boolean)}
          onSaved={() => {
            setAddOpen(false)
            onEndpointsChanged()
          }}
        />
      )}

      {editingEp && (
        <EndpointSettingsDialog
          open={Boolean(editingEp)}
          onOpenChange={(o) => { if (!o) setEditingEp(null) }}
          endpoint={editingEp}
          existingHosts={endpoints.map((e) => e.host).filter(Boolean)}
          onSaved={() => {
            setEditingEp(null)
            onEndpointsChanged()
          }}
          onDeleted={() => {
            setEditingEp(null)
            onEndpointsChanged()
          }}
        />
      )}

      {!data ? (
        <Loader2 className="mx-auto mt-8 h-6 w-6 animate-spin text-muted-foreground" />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {visibleOrder.map((id, idx) => {
            const isWide = layout.wide.includes(id)
            const content = renderTile(id, isWide)
            if (!content && !editing) return null
            return (
              <div
                key={id}
                draggable={editing}
                onDragStart={(e) => {
                  if (!editing) return
                  setDragId(id)
                  e.dataTransfer.effectAllowed = "move"
                  e.dataTransfer.setData("text/plain", id)
                }}
                onDragOver={(e) => {
                  if (!editing || !dragId || dragId === id) return
                  e.preventDefault()
                  setOverId(id)
                }}
                onDragLeave={() => { if (overId === id) setOverId(null) }}
                onDrop={(e) => {
                  if (!editing) return
                  e.preventDefault()
                  const from = (dragId || e.dataTransfer.getData("text/plain")) as TileId
                  if (from) dropOn(from, id)
                  setDragId(null)
                  setOverId(null)
                }}
                onDragEnd={() => { setDragId(null); setOverId(null) }}
                className={cn(
                  "min-w-0",
                  isWide && "sm:col-span-2",
                  editing && "space-y-1.5 rounded-xl border border-dashed p-2 transition-colors",
                  editing && overId === id && "border-primary bg-accent/30",
                  editing && dragId === id && "opacity-60"
                )}
              >
                {editing && (
                  <div className="flex flex-wrap items-center justify-between gap-1.5 px-1 text-xs">
                    <span className="inline-flex items-center gap-1 font-medium text-muted-foreground cursor-grab">
                      <GripVertical className="h-3.5 w-3.5" /> {tileLabel(id)}
                    </span>
                    <div className="flex flex-wrap items-center gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2"
                        disabled={idx === 0}
                        aria-label={`${tileLabel(id)} nach oben`}
                        onClick={() => moveStep(id, -1)}
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2"
                        disabled={idx === visibleOrder.length - 1}
                        aria-label={`${tileLabel(id)} nach unten`}
                        onClick={() => moveStep(id, 1)}
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        aria-label={`${tileLabel(id)} Breite umschalten`}
                        onClick={() => toggleWide(id)}
                      >
                        {isWide ? <><Columns2 className="h-3.5 w-3.5" /> Halb</> : <><Maximize2 className="h-3.5 w-3.5" /> Voll</>}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2"
                        disabled={visibleOrder.length <= 1}
                        aria-label={`${tileLabel(id)} ausblenden`}
                        onClick={() => toggleHidden(id)}
                      >
                        <EyeOff className="h-3.5 w-3.5" />
                      </Button>
                      {id.startsWith("host:") && (
                        confirmTileDelete === id ? (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              className="h-7 px-2 text-xs"
                              onClick={() => deleteHostEndpoint(id.slice(5))}
                            >
                              Löschen
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-xs"
                              onClick={() => setConfirmTileDelete(null)}
                            >
                              Nein
                            </Button>
                          </>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-error"
                            aria-label={`${tileLabel(id)} entfernen`}
                            onClick={() => setConfirmTileDelete(id)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )
                      )}
                    </div>
                  </div>
                )}
                {content || (
                  <Card>
                    <CardContent className="pt-4 text-xs text-muted-foreground">
                      {tileLabel(id)} (aktuell keine Ziele konfiguriert)
                    </CardContent>
                  </Card>
                )}
              </div>
            )
          })}
        </div>
      )}

      {editing && hiddenTiles.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Ausgeblendete Kacheln</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {hiddenTiles.map((id) => (
              <Button key={id} size="sm" variant="outline" onClick={() => toggleHidden(id)}>
                <Eye className="h-3.5 w-3.5" /> {tileLabel(id)} einblenden
              </Button>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  )
}

// ── Wake-on-LAN ───────────────────────────────────────────────────────
// Nach dem Senden wird engmaschig nachgesehen, bis der Rechner antwortet.
// Die Wartezeit ist bewusst ein ZUSTAND, keine feste Dauer: wie lange ein
// PC zum Hochfahren braucht, haengt an Platte, BIOS und Windows-Laune.
// Ein fester Timer wuerde entweder zu frueh aufgeben oder unnoetig lange
// stehen. Die Obergrenze ist reiner Endlosschutz — ihr Ablauf ist KEIN
// Erfolg und wird auch nicht als solcher angezeigt.
const WOL_POLL_MS = 5000
const WOL_GIVEUP_MS = 180000

function WolPanel({ onTargetsChange }: { onTargetsChange?: (count: number) => void }) {
  const [targets, setTargets] = useState<WolTarget[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState("")
  // Seit wann auf welchen Rechner gewartet wird. Ohne den Startzeitpunkt
  // liesse sich weder die verstrichene Zeit anzeigen noch das Aufgeben
  // begrenzen.
  const [waiting, setWaiting] = useState<Record<string, number>>({})
  // Nur damit die Sekundenanzeige weiterlaeuft. Bewusst NICHT mit
  // Date.now() beim Rendern geloest: das waere bei jedem Neuzeichnen ein
  // anderer Wert, auch ohne Zeitfortschritt.
  const [tick, setTick] = useState(0)
  const now = useMemo(() => Date.now(), [tick, targets])

  const load = useCallback(async () => {
    try {
      const list = (await api.wol()).targets
      setTargets(list)
      onTargetsChange?.(list.length)
    } catch { /* Panel zeigt den Fehler selbst */ }
  }, [onTargetsChange])

  useEffect(() => { load() }, [load])

  // Zwei Takte: langsam im Ruhezustand, schnell solange jemand hochfaehrt.
  // Ein durchgehend schneller Takt waere eine SSH-Verbindung zur DS alle
  // fuenf Sekunden, rund um die Uhr — fuer eine Frage, die meistens
  // niemand stellt.
  const wartend = Object.keys(waiting).length > 0
  useEffect(() => {
    // Sekundenanzeige im Sekundentakt, Messung im langsameren: die Zahl
    // soll fluessig laufen, ohne dafuer jede Sekunde eine SSH-Verbindung
    // aufzumachen.
    const anzeige = wartend ? setInterval(() => setTick((n) => n + 1), 1000) : null
    const messung = setInterval(load, wartend ? WOL_POLL_MS : 60000)
    return () => { if (anzeige) clearInterval(anzeige); clearInterval(messung) }
  }, [wartend, load])

  // Warten beenden, sobald der Rechner antwortet — oder die Obergrenze
  // erreicht ist. Beides wird hier entschieden, damit es nur eine Stelle
  // gibt, die den Wartezustand aufloest.
  useEffect(() => {
    if (!targets) return
    setWaiting((w) => {
      const next = { ...w }
      let geaendert = false
      for (const t of targets) {
        if (next[t.id] == null) continue
        if ((t.measured && t.reachable) || Date.now() - next[t.id] > WOL_GIVEUP_MS) {
          delete next[t.id]
          geaendert = true
        }
      }
      return geaendert ? next : w
    })
  }, [targets])

  async function weck(t: WolTarget) {
    setBusy(t.id); setMsg("")
    try {
      const r = await api.wake(t.id)
      setMsg(r.reason)
      // Nur warten, wenn wirklich gesendet wurde. Bei "war schon wach"
      // oder einem Fehlschlag gibt es nichts, worauf man wartet.
      if (r.ok && !r.already) setWaiting((w) => ({ ...w, [t.id]: Date.now() }))
      await load()
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Senden fehlgeschlagen")
    } finally { setBusy(null) }
  }

  if (!targets?.length) return null

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <Power className="h-4 w-4" /> Rechner im Heimnetz
        </CardTitle>
        <CardDescription>
          Geweckt wird über die DiskStation — sie sitzt im selben Netz. Der VPS
          selbst kann kein Magic Packet ins Heimnetz schicken.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {msg && <p className="rounded-lg bg-secondary/60 px-3 py-2 text-xs">{msg}</p>}
        {targets.map((t) => {
          const seit = waiting[t.id]
          const sek = seit ? Math.floor((now - seit) / 1000) : 0
          return (
            <div key={t.id} className="flex items-center gap-3 rounded-lg border px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium">{t.name}</span>
                  {/* Drei Zustaende, nicht zwei: "nicht gemessen" ist eine
                      eigene Aussage. Wer eine kaputte SSH-Verbindung als
                      "schläft" anzeigt, laesst den Nutzer auf einen
                      Rechner warten, der laengst laeuft. */}
                  {!t.measured ? (
                    <Badge variant="secondary">nicht messbar</Badge>
                  ) : t.reachable ? (
                    <Badge variant="ok">
                      <Check className="mr-1 h-3 w-3" /> erreichbar
                    </Badge>
                  ) : seit ? (
                    <Badge variant="warn">
                      <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                      fährt hoch — {Math.floor(sek / 60)}:{String(sek % 60).padStart(2, "0")}
                    </Badge>
                  ) : (
                    <Badge variant="secondary">aus</Badge>
                  )}
                </div>
                <p className="text-xs text-muted-foreground tabular-nums">
                  {t.ip ? `${t.ip} · ` : ""}{t.mac}
                  {t.reason ? ` · ${t.reason}` : ""}
                </p>
              </div>
              <Button
                size="sm"
                variant={t.measured && t.reachable ? "ghost" : "default"}
                disabled={busy === t.id || Boolean(seit)}
                onClick={() => weck(t)}
              >
                {busy === t.id ? <Loader2 className="animate-spin" /> : <Power />}
                {t.measured && t.reachable ? "Erneut wecken" : "Aufwecken"}
              </Button>
            </div>
          )
        })}
      </CardContent>
    </Card>
  )
}

function HostTile({ tile, title, icon, onOpen, onConfigure, onDelete, disabled = false }: {
  tile: Tile
  title: string
  icon: React.ReactNode
  onOpen: () => void
  onConfigure?: () => void
  onDelete?: () => void
  disabled?: boolean
}) {
  const [confirmRemove, setConfirmRemove] = useState(false)

  if (!tile.reachable) {
    return (
      <Card
        className={cn("border-error/40 transition-colors", !disabled && "cursor-pointer hover:bg-accent/40")}
        onClick={() => { if (!disabled) onOpen() }}
      >
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">{icon}<span className="truncate">{title}</span>
            <Badge variant="destructive" className="ml-auto shrink-0">nicht erreichbar</Badge>
          </CardTitle>
          {tile.targetHost && tile.transport === "ssh" && (
            <CardDescription className="truncate font-mono text-xs">{tile.targetHost}</CardDescription>
          )}
        </CardHeader>
        <CardContent className="space-y-2.5">
          {/* "Nicht erreichbar" ist nie dasselbe wie "in Ordnung" — der
              Grund gehört sichtbar hin, nicht in eine leere Kachel. */}
          <p className="text-xs text-muted-foreground">{tile.error}</p>
          {(onConfigure || onDelete) && (
            <div className="flex flex-wrap gap-1.5" onClick={(e) => e.stopPropagation()}>
              {onConfigure && (
                <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={onConfigure}>
                  <SlidersHorizontal className="h-3.5 w-3.5" /> Konfigurieren
                </Button>
              )}
              {onDelete && (
                confirmRemove ? (
                  <>
                    <Button type="button" size="sm" variant="destructive" className="h-7 text-xs" onClick={onDelete}>
                      Wirklich entfernen
                    </Button>
                    <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setConfirmRemove(false)}>
                      Nein
                    </Button>
                  </>
                ) : (
                  <Button type="button" size="sm" variant="ghost" className="h-7 text-xs text-error" onClick={() => setConfirmRemove(true)}>
                    <Trash2 className="h-3.5 w-3.5" /> Entfernen
                  </Button>
                )
              )}
            </div>
          )}
        </CardContent>
      </Card>
    )
  }

  const m = tile.mem!, c = tile.cpu!
  const loadPct = Math.min(100, Math.round((c.load1 / c.cores) * 100))
  const busyPct = c.busyPct ?? loadPct
  const tempC = tile.meta?.tempC
  const throttledNow = Boolean(tile.meta?.throttled?.anyNow)
  const failedCount = tile.failedUnits?.length ?? 0

  return (
    <Card
      className={cn("transition-colors", !disabled && "cursor-pointer hover:bg-accent/40")}
      onClick={() => { if (!disabled) onOpen() }}
    >
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          {icon}<span className="truncate">{title}</span>
          {tempC != null && (
            <Badge variant={tempC >= 80 ? "destructive" : tempC >= 70 ? "warn" : "secondary"} className="shrink-0 tabular-nums">
              <Thermometer className="mr-1 h-3 w-3" />{tempC} °C
            </Badge>
          )}
          <ChevronRight className="ml-auto h-4 w-4 shrink-0 text-muted-foreground" />
        </CardTitle>
        <CardDescription className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
          <span>{c.cores} Kerne · Load {c.load1.toFixed(2)}</span>
          {tile.containers != null && tile.containers > 0 && <span>{tile.containersRunning}/{tile.containers} Container</span>}
          {tile.tmux != null && <span>{tile.tmux} tmux</span>}
          {throttledNow && <Badge variant="destructive">Strom/Drosselung</Badge>}
          {failedCount > 0 && <Badge variant="warn">{failedCount} Dienst-Fehler</Badge>}
          {/* Befundzahl schon auf der Kachel: sonst sieht man erst nach
              einem Klick, dass es überhaupt etwas zu tun gibt. */}
          {!!tile.findingCount && (
            <Badge variant={tile.worstFinding === "crit" ? "destructive" : tile.worstFinding === "warn" ? "warn" : "secondary"}>
              {tile.findingCount} {tile.findingCount === 1 ? "Befund" : "Befunde"}
            </Badge>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2.5">
        {c.busyPct != null && <Meter label="CPU" usedMb={busyPct} totalMb={100} warn={70} crit={90} unit="percent" />}
        <Meter label="RAM" usedMb={m.ramUsedMb} totalMb={m.ramTotalMb} warn={75} crit={90} />
        <Meter label="Swap" usedMb={m.swapUsedMb} totalMb={m.swapTotalMb} warn={50} crit={80} />
        {tile.volumes?.slice(0, 3).map((v) => (
          <Meter key={v.mount} label={mountLabel(v.mount)} hint={v.mount} usedMb={v.usedMb} totalMb={v.totalMb} warn={80} crit={92} />
        ))}
        {/* Die Aufteilung schon auf der Kachel: sie beantwortet die erste
            Frage bei hohem Swap — WER hält ihn. */}
        {tile.groups && (
          <div className="pt-1 space-y-0.5">
            {Object.entries(tile.groups).sort((a, b) => b[1].swapMb - a[1].swapMb).slice(0, 3).map(([k, g]) => (
              <div key={k} className="flex justify-between text-xs text-muted-foreground tabular-nums">
                <span>{GROUP_LABEL[k] ?? k}</span>
                <span>{fmtMb(g.swapMb)} · {g.count}×</span>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

// ── Detailansicht je Host, inkl. Cleaning ────────────────────────────
type Candidate = Target & { label: string; sub: string; mb: number; locked: boolean; lockReason?: string; section: string }

function fmtHostUptime(sec?: number): string {
  if (!sec || sec <= 0) return ""
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  if (d > 0) return `${d}d ${h}h`
  const m = Math.floor((sec % 3600) / 60)
  return h > 0 ? `${h}h ${m}m` : `${m}m`
}

function HostDetail({ host, endpoint, endpointEpoch, onEndpointsChanged, onDeleted, onDisk }: {
  host: string
  endpoint: EndpointConfig | null
  endpointEpoch: number
  onEndpointsChanged: () => void
  onDeleted: () => void
  onDisk: (dir: string) => void
}) {
  const [cands, setCands] = useState<Candidate[] | null>(null)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [title, setTitle] = useState(endpoint?.name || (host === "vps" ? "VPS" : host === "ds" ? "DiskStation" : host))
  const [rootDir, setRootDir] = useState(endpoint?.rootDir || (host === "ds" ? "/volume1" : "/"))
  const [allowActions, setAllowActions] = useState(endpoint ? endpoint.allowActions : true)
  const [meta, setMeta] = useState<RemoteMeta | null>(null)
  const [failedUnits, setFailedUnits] = useState<string[]>([])
  const [mem, setMem] = useState<Mem | null>(null)
  const [volumes, setVolumes] = useState<Volume[]>([])
  const [groups, setGroups] = useState<Record<string, { swapMb: number; count: number }> | null>(null)
  const [unassigned, setUnassigned] = useState<{ mb: number; pct: number } | null>(null)
  const [err, setErr] = useState("")
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [finds, setFinds] = useState<Finding[]>([])
  const [maintainMsg, setMaintainMsg] = useState("")
  // Fortschritt des laufenden Stopplaufs. `null` heisst: laeuft gerade
  // keiner.
  const [fortschritt, setFortschritt] = useState<{
    fertig: number; gesamt: number; aktuell: string; ok: number; fehl: number; nachmessen: boolean
  } | null>(null)
  const [result, setResult] = useState<Awaited<ReturnType<typeof api.act>> | null>(null)

  const key = (t: Target) => `${t.host}:${t.kind}:${t.ref}`

  const load = useCallback(async (force = false) => {
    setBusy(true); setErr("")
    try {
      const d = await api.host(host, force)
      if (d.name) setTitle(d.name)
      if (d.rootDir) setRootDir(d.rootDir)
      const canAct = d.allowActions !== false
      setAllowActions(canAct)
      setMeta(d.meta || null)
      setFailedUnits(d.failedUnits || [])
      if (d.reachable === false) {
        setErr(d.error || "nicht erreichbar")
        setMem(null); setVolumes([]); setGroups(null); setUnassigned(null); setFinds([]); setCands([])
        return
      }

      setMem(d.mem); setVolumes(d.volumes ?? []); setGroups(d.groups ?? null)
      setUnassigned(d.unassignedMb != null ? { mb: d.unassignedMb, pct: d.unassignedPct ?? 0 } : null)
      setFinds(d.findings ?? [])

      const list: Candidate[] = []
      if (host === "vps") {
        for (const t of d.tmux ?? []) {
          list.push({
            host: "vps", kind: "tmux", ref: t.name, owner: t.owner,
            sock: `/tmp/tmux-${t.owner === "root" ? "0" : "1001"}/default`,
            label: `tmux ${t.name}`,
            sub: `${t.owner} · ${t.count} Prozesse${t.attached ? " · verbunden" : ""}`,
            mb: t.rssMb + t.swapMb, locked: !canAct, lockReason: !canAct ? "Nur Lesen" : undefined,
            section: "tmux-Sessions",
          })
        }
        for (const c of d.docker) {
          list.push({
            host: "vps", kind: "docker", ref: c.id, name: c.name,
            label: c.name, sub: `Container · ${fmtMb((c.rssMb ?? 0) + (c.swapMb ?? 0))}`,
            mb: (c.rssMb ?? 0) + (c.swapMb ?? 0),
            locked: c.protected || !canAct, lockReason: !canAct ? "Nur Lesen" : "Datenbank/Gateway",
            section: "Docker-Container",
          })
        }
        for (const p of d.processes.filter((p) => p.group !== "other").sort((a, b) => b.rssMb + b.swapMb - (a.rssMb + a.swapMb))) {
          list.push({
            host: "vps", kind: "proc", ref: p.pid,
            label: `${p.label}${p.project ? ` · ${p.project}` : ""}`,
            sub: `pid ${p.pid}${p.ageH ? ` · ${p.ageH}h` : ""}`,
            mb: p.rssMb + p.swapMb, locked: p.protected || !canAct,
            lockReason: !canAct ? "Nur Lesen" : "Systemdienst",
            section: GROUP_LABEL[p.group] ?? p.group,
          })
        }
      } else {
        for (const c of d.docker) {
          list.push({
            host, kind: c.running ? "docker" : "docker-start", ref: c.id, name: c.name,
            label: c.name, sub: c.running ? `läuft · ${c.status ?? ""}` : `gestoppt`,
            mb: 0, locked: c.protected || !canAct,
            lockReason: !canAct ? "Nur Lesen" : "geschützt",
            section: "Docker-Container",
          })
        }
        for (const p of d.processes) {
          list.push({
            host, kind: "proc", ref: p.pid, label: p.name,
            sub: p.cmd && p.cmd !== p.name ? `pid ${p.pid} · ${p.cmd}` : `pid ${p.pid}`,
            mb: p.rssMb + p.swapMb, locked: p.protected || !canAct,
            lockReason: !canAct ? "Nur Lesen" : host === "ds" ? "Synology-Dienst" : "Systemdienst",
            section: GROUP_LABEL[p.group] ?? p.group,
          })
        }
      }
      setCands(list)
    } catch (e) {
      setErr(e instanceof SessionExpired ? "Sitzung abgelaufen — neu anmelden" : e instanceof Error ? e.message : "Fehler")
    } finally { setBusy(false) }
  }, [host])

  useEffect(() => { load() }, [load, endpointEpoch])

  // Nach Gruppen bündeln, größte Gruppe zuerst. Eine Liste mit 99
  // Einträgen ist am Telefon nicht bedienbar; gebündelt sind es sechs
  // Zeilen, die man einzeln aufklappt.
  const sections = Object.entries(
    (cands ?? []).reduce<Record<string, Candidate[]>>((acc, c) => {
      (acc[c.section] ??= []).push(c)
      return acc
    }, {})
  )
    .map(([k, v]) => [k, v.sort((a, b) => b.mb - a.mb)] as [string, Candidate[]])
    .sort((a, b) => b[1].reduce((x, c) => x + c.mb, 0) - a[1].reduce((x, c) => x + c.mb, 0))

  const chosen = (cands ?? []).filter((c) => sel.has(key(c)) && !c.locked)
  const sum = chosen.reduce((a, c) => a + c.mb, 0)

  const doAct = async () => {
    setBusy(true); setConfirm(false); setErr("")
    // Zurücksetzen, sonst steht beim zweiten Lauf noch der Fortschritt
    // des ersten.
    setFortschritt({ fertig: 0, gesamt: chosen.length, aktuell: "", ok: 0, fehl: 0, nachmessen: false })
    try {
      const r = await api.actStream(
        chosen.map(({ host, kind, ref, name, owner, sock, label, mb }) =>
          ({ host, kind, ref, name, owner, sock, label, mb })),
        (f) => setFortschritt((vorher) => {
          // Rückfall, falls eine Meldung vor dem ersten Setzen eintrifft.
          const p = vorher ?? { fertig: 0, gesamt: 0, aktuell: "", ok: 0, fehl: 0, nachmessen: false }
          if (f.typ === "start") return { ...p, gesamt: f.gesamt }
          if (f.typ === "start-ziel") return { ...p, aktuell: f.label }
          if (f.typ === "nachmessen") return { ...p, aktuell: "", nachmessen: true }
          return {
            ...p,
            fertig: f.index + 1,
            gesamt: f.gesamt,
            ok: p.ok + (f.ok ? 1 : 0),
            fehl: p.fehl + (f.ok ? 0 : 1),
          }
        })
      )
      setResult(r); setSel(new Set()); await load()
    } catch (e) { setErr(e instanceof Error ? e.message : "Fehler") }
    finally { setBusy(false); setFortschritt(null) }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="truncate text-lg font-semibold">{title}</h1>
          {meta && (meta.model || meta.os || meta.uptimeSec) && (
            <p className="truncate text-xs text-muted-foreground">
              {[
                meta.model || meta.os,
                meta.arch,
                meta.uptimeSec ? `Uptime ${fmtHostUptime(meta.uptimeSec)}` : "",
              ].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-1">
          {endpoint && !endpoint.lockedOff && (
            <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)}>
              <SlidersHorizontal /> Modul
            </Button>
          )}
          {endpoint?.kind !== "windows" && (
            <Button variant="ghost" size="sm" onClick={() => onDisk(rootDir)}>
              <Folder /> Dateien
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => load(true)} disabled={busy}>
            <RefreshCw className={cn(busy && "animate-spin")} />
          </Button>
        </div>
      </div>

      {settingsOpen && endpoint && (
        <EndpointSettingsDialog
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          endpoint={endpoint}
          onSaved={(next) => {
            setSettingsOpen(false)
            onEndpointsChanged()
            if (!next.enabled) onDeleted()
            else void load(true)
          }}
          onDeleted={() => {
            setSettingsOpen(false)
            onEndpointsChanged()
            onDeleted()
          }}
        />
      )}

      {!allowActions && (
        <Card>
          <CardContent className="pt-4 text-xs text-muted-foreground">
            Schreibgeschützt: Prozesse und Container dürfen für diesen Endpunkt nicht gesteuert werden (änderbar unter <strong>Modul</strong>).
          </CardContent>
        </Card>
      )}

      {meta?.throttled?.anyNow && (
        <Card className="border-error/40">
          <CardContent className="flex gap-2 pt-4 text-sm">
            <AlertTriangle className="h-4 w-4 shrink-0 text-error" />
            <div>
              <div className="font-medium">Stromversorgung / Throttling aktiv ({meta.throttled.raw})</div>
              <div className="text-xs text-muted-foreground">
                {[
                  meta.throttled.undervoltageNow && "Unterspannung erkannt (Netzteil zu schwach)",
                  meta.throttled.throttledNow && "CPU aktuell gedrosselt",
                  meta.throttled.freqCappedNow && "Takt begrenzt",
                ].filter(Boolean).join(" · ")}
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {failedUnits.length > 0 && (
        <CollapsibleCard
          id={`host.${host}.failed`}
          title={<><AlertTriangle className="h-4 w-4 text-warning" />Fehlerhafte Dienste<Badge variant="warn">{failedUnits.length}</Badge></>}
          contentClassName="space-y-1"
        >
          {failedUnits.map((u) => (
            <div key={u} className="truncate font-mono text-xs">{u}</div>
          ))}
        </CollapsibleCard>
      )}

      {err && (
        <Card className="border-error/40">
          <CardContent className="flex gap-2 pt-4 text-sm">
            <AlertTriangle className="h-4 w-4 shrink-0 text-error" />{err}
          </CardContent>
        </Card>
      )}

      {mem && (
        <CollapsibleCard
          id={`host.${host}.mem`}
          title="Auslastung"
          contentClassName="space-y-2.5"
        >
          <Meter label="RAM" usedMb={mem.ramUsedMb} totalMb={mem.ramTotalMb} warn={75} crit={90} />
          <Meter label="Swap" usedMb={mem.swapUsedMb} totalMb={mem.swapTotalMb} warn={50} crit={80} />
          {volumes.map((v) => (
            <Meter key={v.mount} label={mountLabel(v.mount)} hint={v.mount} usedMb={v.usedMb} totalMb={v.totalMb} warn={80} crit={92} />
          ))}
        </CollapsibleCard>
      )}

      {groups && (
        <CollapsibleCard
          id={`host.${host}.swap`}
          title="Swap-Aufteilung"
          description="Die Summe muss aufgehen — sonst fehlt eine Gruppe."
          contentClassName="space-y-1"
        >
          {Object.entries(groups).sort((a, b) => b[1].swapMb - a[1].swapMb).map(([k, g]) => (
            <div key={k} className="flex justify-between text-xs tabular-nums">
              <span className="text-muted-foreground">{GROUP_LABEL[k] ?? k}</span>
              <span className="font-medium">{fmtMb(g.swapMb)} <span className="text-muted-foreground">· {g.count}×</span></span>
            </div>
          ))}
          {unassigned && (
            <div className="flex justify-between border-t pt-1 text-xs tabular-nums">
              <span className="text-muted-foreground">nicht zugeordnet</span>
              <span className={cn("font-medium",
                unassigned.mb < 0 || unassigned.pct > 15 ? "text-error" : "text-muted-foreground")}>
                {fmtMb(unassigned.mb)} ({unassigned.pct}%)
                {unassigned.mb < 0 && " — doppelt gezählt"}
                {unassigned.pct > 15 && " — Gruppe fehlt"}
              </span>
            </div>
          )}
        </CollapsibleCard>
      )}

      {finds.length > 0 && (
        <CollapsibleCard
          id={`host.${host}.findings`}
          title={<><Wrench className="h-4 w-4" />Befunde<Badge variant="secondary">{finds.length}</Badge></>}
          description="Auffälligkeiten, die keine Balkenanzeige zeigt — jede mit gemessener Zahl."
          contentClassName="space-y-2"
        >
          {maintainMsg && (
            <p className="rounded-lg bg-secondary/60 px-3 py-2 text-xs">{maintainMsg}</p>
          )}
          {finds.map((f, i) => (
            <div key={i} className="flex gap-2 rounded-lg border px-3 py-2">
              {f.severity === "crit" || f.severity === "warn"
                ? <AlertTriangle className={cn("mt-0.5 h-4 w-4 shrink-0",
                    f.severity === "crit" ? "text-error" : "text-warning")} />
                : <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />}
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium">{f.title}</div>
                <div className="mt-0.5 text-xs leading-snug text-muted-foreground">{f.detail}</div>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  {/* Ein Befund ohne Handlungsmöglichkeit ist nur eine
                      Beschwerde. Wo es einen Weg gibt, steht er hier. */}
                  {f.action && (
                    <Button size="sm" variant="outline" onClick={() => {
                      const t = f.action!
                      setSel(new Set([`${t.host}:${t.kind}:${t.ref}`]))
                      setConfirm(true)
                    }}>Beenden</Button>
                  )}
                  {f.fix && (
                    <Button size="sm" variant="outline" disabled={busy} onClick={async () => {
                      setBusy(true); setMaintainMsg("")
                      try {
                        const r = await api.maintain(f.fix!.kind)
                        // Nachgemessen berichten, nicht "erledigt" behaupten.
                        setMaintainMsg(r.ok ? `Erledigt: ${r.reason}` : `Nichts geändert: ${r.reason}`)
                        await load()
                      } catch (e) {
                        setMaintainMsg(e instanceof Error ? e.message : "Fehler")
                      } finally { setBusy(false) }
                    }}>{f.fix.label}</Button>
                  )}
                  {f.browse && (
                    <Button size="sm" variant="ghost" onClick={() => onDisk(f.browse!)}>
                      <Folder />Ansehen
                    </Button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </CollapsibleCard>
      )}

      <Verlauf />

      <CollapsibleCard
        id={`host.${host}.free`}
        title="Speicher freigeben"
        description="Container werden gestoppt, nie gelöscht — Images und Volumes bleiben, ein Klick startet sie wieder. Prozesse werden beendet. Gesperrtes ist nicht wählbar."
        contentClassName="space-y-2"
      >
          {!cands ? <Loader2 className="mx-auto my-6 h-5 w-5 animate-spin text-muted-foreground" />
            : cands.length === 0 ? <p className="py-4 text-center text-sm text-muted-foreground">Nichts gefunden.</p>
            : sections.map(([section, items]) => {
                const open = expanded.has(section)
                const free = items.filter((c) => !c.locked)
                const allOn = free.length > 0 && free.every((c) => sel.has(key(c)))
                const sum = items.reduce((a, c) => a + c.mb, 0)
                return (
                  <div key={section} className="rounded-lg border">
                    <div className="flex items-center gap-2 px-2 py-2">
                      {/* Gruppenweise an/aus. Ohne das tippt man bei 48
                          Containern achtundvierzig Mal einzeln. */}
                      <Checkbox
                        checked={allOn}
                        disabled={free.length === 0}
                        onCheckedChange={() => {
                          const n = new Set(sel)
                          for (const c of free) allOn ? n.delete(key(c)) : n.add(key(c))
                          setSel(n)
                        }}
                        aria-label={`${section} alle`}
                      />
                      <button className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        onClick={() => {
                          const n = new Set(expanded); open ? n.delete(section) : n.add(section); setExpanded(n)
                        }}>
                        <span className="truncate text-sm font-medium">{section}</span>
                        <Badge variant="secondary" className="shrink-0">{items.length}</Badge>
                        <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">{fmtMb(sum)}</span>
                        <ChevronRight className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
                      </button>
                    </div>
                    {open && (
                      <div className="space-y-0.5 border-t px-2 py-1">
                        {items.map((c) => {
                          const k = key(c)
                          const on = sel.has(k)
                          return (
                            <label key={k}
                              className={cn("flex items-center gap-3 rounded-lg px-1 py-2 text-sm",
                                c.locked ? "opacity-50" : "cursor-pointer hover:bg-accent/50")}>
                              {c.locked ? <Lock className="h-5 w-5 shrink-0 p-0.5 text-muted-foreground" />
                                : <Checkbox checked={on} onCheckedChange={() => {
                                    const n = new Set(sel); on ? n.delete(k) : n.add(k); setSel(n)
                                  }} />}
                              <div className="min-w-0 flex-1">
                                <div className="truncate font-medium">{c.label}</div>
                                <div className="truncate text-xs text-muted-foreground">
                                  {c.locked ? `gesperrt — ${c.lockReason}` : c.sub}
                                </div>
                              </div>
                              {c.kind === "docker-start"
                                ? <Badge variant="secondary"><Play className="mr-1 h-3 w-3" />starten</Badge>
                                : c.mb > 0 && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{fmtMb(c.mb)}</span>}
                            </label>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
      </CollapsibleCard>

      {/* Fortschrittsleiste. Sie ersetzt waehrend des Laufs die
          Auswahlleiste — und ist der Grund, warum diese Bedingung nicht
          an `chosen` haengt: die Auswahl wird beim Start geleert, die
          Anzeige muss aber genau dann stehenbleiben.

          Angezeigt wird der NAME des Ziels, an dem gerade gearbeitet
          wird, nicht nur eine Zahl: ein Container kann 30 s zum Stoppen
          brauchen, und in der Zeit soll sichtbar sein, dass es an ihm
          liegt und nicht an der Verbindung. */}
      {fortschritt && (
        <div className="safe-x safe-bottom fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 p-3 backdrop-blur">
          <div className="mx-auto max-w-3xl space-y-2">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="font-medium">
                {fortschritt.nachmessen
                  ? "Speicher wird nachgemessen …"
                  : `${fortschritt.fertig} von ${fortschritt.gesamt} erledigt`}
              </span>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {fortschritt.ok} ok{fortschritt.fehl > 0 && <span className="text-error"> · {fortschritt.fehl} fehl</span>}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-secondary">
              <div
                className="h-full bg-primary transition-[width] duration-300"
                style={{ width: `${fortschritt.gesamt ? (fortschritt.fertig / fortschritt.gesamt) * 100 : 0}%` }}
              />
            </div>
            {fortschritt.aktuell && (
              <p className="truncate text-xs text-muted-foreground">
                <Loader2 className="mr-1 inline h-3 w-3 animate-spin" />
                {fortschritt.aktuell}
              </p>
            )}
          </div>
        </div>
      )}

      {chosen.length > 0 && !fortschritt && (
        <div className="safe-x safe-bottom fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 p-3 backdrop-blur">
          <div className="mx-auto flex max-w-3xl items-center gap-3">
            <div className="flex-1 text-sm">
              <div className="font-medium">{chosen.length} ausgewählt</div>
              <div className="text-xs text-muted-foreground">geschätzt {fmtMb(sum)}</div>
            </div>
            <Button variant="outline" size="sm" onClick={() => setSel(new Set())}>Verwerfen</Button>
            {/* Bewusst KEINE Mülltonne: der Knopf stoppt Container und
                beendet Prozesse — gelöscht wird nirgends. Ein Symbol,
                das mehr verspricht als der Code hält, ist schlimmer als
                keins; hier führte es zur Rückfrage, ob Container beim
                "Ausführen" verschwinden. Das Quadrat ist das übliche
                Stopp-Zeichen und deckt beide Fälle. */}
            <Button variant="destructive" size="sm" onClick={() => setConfirm(true)} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : <Square />} Stoppen & beenden
            </Button>
          </div>
        </div>
      )}

      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Wirklich stoppen?</DialogTitle>
            <DialogDescription>
              {chosen.length} Einträge, geschätzt {fmtMb(sum)}. Container werden gestoppt (nicht gelöscht),
              Prozesse mit TERM beendet und erst danach hart. Gestoppte Container lassen sich
              hier wieder starten — Images und Volumes bleiben unangetastet.
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-56 space-y-1 overflow-y-auto text-sm">
            {chosen.map((c) => (
              <li key={key(c)} className="flex justify-between gap-2">
                <span className="truncate">{c.label}</span>
                <span className="shrink-0 text-muted-foreground">{fmtMb(c.mb)}</span>
              </li>
            ))}
          </ul>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirm(false)}>Abbrechen</Button>
            <Button variant="destructive" onClick={doAct}>Ja, stoppen</Button>
          </div>
        </DialogContent>
      </Dialog>

      <ResultDialog result={result} onClose={() => setResult(null)} />
    </div>
  )
}

// Ergebnis: gemessen, nicht gerechnet.
//
// Die geschätzte Ersparnis aus der Auswahl beantwortet NICHT die Frage
// "hat es gewirkt?" — der Kernel gibt Swap verzögert frei, und andere
// Prozesse belegen ihn nebenher weiter. Deshalb beide Zahlen: erwartet
// und tatsächlich. Weichen sie stark ab, ist das ein Befund.
function ResultDialog({ result, onClose }: { result: Awaited<ReturnType<typeof api.act>> | null; onClose: () => void }) {
  if (!result) return null
  const freed = result.freedSwapMb ?? 0
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{result.ok} erledigt, {result.failed} fehlgeschlagen</DialogTitle>
          <DialogDescription>Nachgemessen, nicht hochgerechnet.</DialogDescription>
        </DialogHeader>
        {result.before && result.after && (
          <div className="space-y-1 rounded-lg bg-secondary/50 p-3 text-sm tabular-nums">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Swap</span>
              <span>{fmtMb(result.before.swapUsedMb)} → {fmtMb(result.after.swapUsedMb)}{" "}
                <span className={cn("font-medium", freed > 0 ? "text-success" : "text-warning")}>
                  ({freed > 0 ? "−" : "+"}{fmtMb(Math.abs(freed))})
                </span>
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">RAM</span>
              <span>{fmtMb(result.before.ramUsedMb)} → {fmtMb(result.after.ramUsedMb)}</span>
            </div>
          </div>
        )}
        <ul className="max-h-64 space-y-1.5 overflow-y-auto text-sm">
          {result.results.map((r: ActResult, i: number) => (
            <li key={i} className="flex items-start gap-2">
              <Badge variant={r.ok ? "ok" : "destructive"} className="mt-0.5 shrink-0">{r.ok ? "ok" : "fehl"}</Badge>
              <div className="min-w-0">
                <div className="truncate">{r.label ?? String(r.ref)}</div>
                <div className="text-xs text-muted-foreground">{r.reason}</div>
              </div>
            </li>
          ))}
        </ul>
        <Button onClick={onClose}>Schließen</Button>
      </DialogContent>
    </Dialog>
  )
}

// ── Dateibrowser ─────────────────────────────────────────────────────
function DiskBrowser({ host, dir, onNav }: { host: string; dir: string; onNav: (d: string) => void }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.disk>> | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setBusy(true); setData(null)
    api.disk(dir, host).then(setData).catch(() => setData(null)).finally(() => setBusy(false))
  }, [dir, host])

  const max = Math.max(1, ...(data?.dirs.map((d) => d.mb ?? 0) ?? [1]))

  return (
    <div className="space-y-3">
      <div>
        <h1 className="text-lg font-semibold">Dateien</h1>
        <p className="truncate font-mono text-xs text-muted-foreground">{dir}</p>
      </div>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" onClick={() => onNav(dir.replace(/\/[^/]+\/?$/, "") || "/")}
          disabled={dir === "/"}>
          <ArrowLeft /> Hoch
        </Button>
      </div>

      {busy && (
        <Card><CardContent className="flex items-center gap-2 pt-4 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> messe … (große Bäume dauern)
        </CardContent></Card>
      )}

      {data && !data.ok && (
        <Card className="border-error/40"><CardContent className="pt-4 text-sm">{data.reason}</CardContent></Card>
      )}

      {data?.ok && (
        <>
          <CollapsibleCard
            id={`disk.${host}.dirs`}
            title={`Ordner (${data.dirs.length})`}
            contentClassName="space-y-1"
          >
            {data.dirs.length === 0 && <p className="text-sm text-muted-foreground">Keine Unterverzeichnisse.</p>}
            {data.dirs.map((d) => (
              <button key={d.path} onClick={() => onNav(d.path)}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-accent/50">
                <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{d.name}</span>
                {d.timedOut ? <Badge variant="warn" className="shrink-0">nicht gemessen</Badge> : (
                  <>
                    <div className="hidden h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-secondary sm:block">
                      <div className="h-full bg-brand" style={{ width: `${((d.mb ?? 0) / max) * 100}%` }} />
                    </div>
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{fmtMb(d.mb)}</span>
                  </>
                )}
              </button>
            ))}
          </CollapsibleCard>
          {data.files.length > 0 && (
            <CollapsibleCard
              id={`disk.${host}.files`}
              title={<><FileWarning className="h-4 w-4" />Große Dateien hier</>}
              contentClassName="space-y-1"
            >
              {data.files.map((f) => (
                <div key={f.name} className="flex justify-between gap-2 text-sm">
                  <span className="truncate font-mono text-xs">{f.name}</span>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{fmtMb(f.mb)}</span>
                </div>
              ))}
            </CollapsibleCard>
          )}
        </>
      )}
    </div>
  )
}
