import { useCallback, useEffect, useMemo, useState } from "react"
import {
  api, fmtMb, SessionExpired,
  type AddonState, type Tile, type Target, type ActResult, type Mem, type Volume, type Finding, type JournalEntry,
  type WolTarget, type ProxmoxTileData, type DashboardLayout, type TileId, type EndpointConfig, type EndpointKind,
  type RemoteMeta,
  type HostAppsResponse,
} from "@/lib/api"
import { translate, useI18n, type LocalePreference, type TranslationKey } from "@/i18n/core"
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
import { HostAppsSection } from "@/components/AppsPanel"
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
  Eye, EyeOff, GripVertical, HelpCircle, LayoutGrid, RotateCcw, Code2, Plus, Cpu, Thermometer, Trash2, Laptop, Monitor, ExternalLink, Copy, Globe,
} from "lucide-react"

type View =
  | { name: "overview" }
  | { name: "host"; host: string }
  | { name: "disk"; host: string; dir: string }
  | { name: "ai" }
  | { name: "proxmox" }

const GROUP_KEY: Record<string, TranslationKey> = {
  docker: "group.docker",
  mcp: "group.mcp",
  agent: "group.agent",
  dev: "group.dev",
  bots: "group.bots",
  other: "group.other",
  index: "group.index",
  dsm: "group.dsm",
  system: "group.system",
}

const MOUNT_KEY: Record<string, TranslationKey> = {
  "/": "mount.root",
  "/volume1": "mount.volume1",
  "/volume2": "mount.volume2",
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
  const { t } = useI18n()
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
        setBootErr(err instanceof Error ? err.message : translate("auth.serverUnreachable"))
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
        message={bootErr || t("auth.serverUnreachable")}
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

function LanguageQuickButton() {
  const { locale, setLocalePreference, t } = useI18n()
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-8 gap-1 px-2 text-xs"
      aria-label={t("header.languageToggleLabel")}
      onClick={() => setLocalePreference(locale === "de" ? "en" : "de")}
    >
      <Globe className="h-3.5 w-3.5" />
      {locale.toUpperCase()}
    </Button>
  )
}

function BrandFooter({ compact = false }: { compact?: boolean }) {
  const { t } = useI18n()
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
          {BRAND.brandName} · {t("footer.by")}{" "}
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
          {t("footer.github")} <ExternalLink className="h-3 w-3" />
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
  const { t } = useI18n()
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <div className="mb-2 flex items-center justify-between gap-2">
            <VardloLockup className="w-[148px]" />
            <LanguageQuickButton />
          </div>
          <CardTitle>{t("auth.connectionInterrupted")}</CardTitle>
          <CardDescription>{message}</CardDescription>
        </CardHeader>
        <CardContent>
          <Button type="button" className="w-full" onClick={onRetry}>
            <RefreshCw /> {t("auth.retry")}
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
  const { t, pref: localePref, setLocalePreference } = useI18n()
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
          <Button variant="ghost" size="icon" onClick={back} aria-label={t("common.back")}>
            <ArrowLeft />
          </Button>
        ) : (
          <VardloSymbol className="h-7 w-7" />
        )}
        <div className="flex-1 font-semibold tracking-tight">{BRAND.brandName}</div>
        <span className="text-xs text-muted-foreground">{user}</span>
        <Button variant="ghost" size="icon" onClick={() => setModulesOpen(true)} aria-label={t("header.modulesConfigure")}>
          <SlidersHorizontal />
        </Button>
        <Button variant="ghost" size="icon" onClick={() => setSnippetsOpen(true)} aria-label={t("header.snippets")}>
          <Code2 />
        </Button>
        <Button variant="ghost" size="icon" onClick={() => setPw(true)} aria-label={t("auth.changeAccess")}>
          <KeyRound />
        </Button>
        <Button variant="ghost" size="icon" onClick={() => setHelpOpen(true)} aria-label={t("header.helpAndSetup")}>
          <HelpCircle />
        </Button>
        {onLogout && (
          <Button variant="ghost" size="icon" onClick={onLogout} aria-label={t("header.logout")}>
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
              <DialogTitle>{t("modules.title")}</DialogTitle>
              <DialogDescription>
                {t("modules.description")}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium">{t("modules.appearance")}</div>
                  <div className="text-xs text-muted-foreground">{t("modules.appearanceDesc")}</div>
                </div>
                <div className="flex gap-1" role="group" aria-label={t("modules.appearance")}>
                  {([
                    ["system", t("modules.themeSystem")],
                    ["light", t("modules.themeLight")],
                    ["dark", t("modules.themeDark")],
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
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium">{t("modules.language")}</div>
                  <div className="text-xs text-muted-foreground">{t("modules.languageDesc")}</div>
                </div>
                <div className="flex gap-1" role="group" aria-label={t("modules.language")}>
                  {([
                    ["system", t("modules.languageSystem")],
                    ["de", t("modules.languageDe")],
                    ["en", t("modules.languageEn")],
                  ] as [LocalePreference, string][]).map(([key, label]) => (
                    <Button
                      key={key}
                      type="button"
                      size="sm"
                      variant={localePref === key ? "default" : "outline"}
                      onClick={() => setLocalePreference(key)}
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
                          ? t("common.raspberryPi")
                          : ep.kind === "diskstation"
                            ? t("common.nas")
                            : ep.kind === "vps"
                              ? t("common.localHost")
                              : ep.kind === "macos"
                                ? t("common.macos")
                                : ep.kind === "windows"
                                  ? t("common.windows")
                                  : t("common.linux")}
                      </Badge>
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {ep.lockedOff
                        ? t("common.lockedViaEnv")
                        : ep.enabled
                          ? ep.transport === "local"
                            ? t("modules.activeLocalHost")
                            : t("modules.activeRemoteHost", { user: ep.user, host: ep.host || t("common.hostMissing") })
                          : t("common.disabled")}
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
                            {deletingId === ep.id ? <Loader2 className="animate-spin" /> : t("common.delete")}
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setConfirmDeleteId(null)}>
                            {t("common.no")}
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="icon"
                          variant="ghost"
                          className="h-8 w-8 text-error"
                          aria-label={t("modules.removeEndpointLabel", { name: ep.name })}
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
                      {t("common.configure")}
                    </Button>
                  </div>
                </div>
              ))}
              {!addons.proxmox?.lockedOff && (
                <div className="flex items-center justify-between gap-2 rounded-lg border p-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium">{t("modules.proxmoxName")}</div>
                    <div className="truncate text-xs text-muted-foreground">
                      {addons.proxmox?.enabled
                        ? `${t("common.active")} · ${addons.proxmox.host || t("common.hostMissing")}`
                        : t("common.disabled")}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => { setModulesOpen(false); setPveOpen(true) }}
                  >
                    {t("common.configure")}
                  </Button>
                </div>
              )}
              {!addons.aiAccounts.lockedOff && (
                <div className="flex items-center justify-between gap-2 rounded-lg border p-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium">{t("modules.aiAccountsName")}</div>
                    <div className="truncate text-xs text-muted-foreground">
                      {addons.aiAccounts.enabled ? t("common.active") : t("common.disabled")}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => { setModulesOpen(false); setAiOpen(true) }}
                  >
                    {t("common.configure")}
                  </Button>
                </div>
              )}
              <Button
                type="button"
                variant="outline"
                className="w-full"
                onClick={() => { setModulesOpen(false); setEditingEp(null); setEpDialogOpen(true) }}
              >
                <Plus className="h-4 w-4" /> {t("modules.addEndpoint")}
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
  const { t } = useI18n()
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
          <p>{t("auth.resetHintIntro")}</p>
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
              aria-label={t("auth.resetHintCopyLabel")}
              title={t("auth.resetHintCopyLabel")}
            >
              {copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
            </Button>
          </div>
          <p className="text-[11px]">
            {t("auth.resetHintRestart", { cmd: `systemctl restart ${BRAND.serviceName}` })}
          </p>
        </div>
      )}
    </div>
  )
}

function AccountDialog({
  open, onOpenChange, user, resetCommand, onUserChange,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  user: string
  resetCommand: string
  onUserChange: (u: string) => void
}) {
  const { t } = useI18n()
  const [oldP, setOldP] = useState(""), [newP, setNewP] = useState(""), [rep, setRep] = useState("")
  const [newU, setNewU] = useState(user)
  const [msg, setMsg] = useState(""), [ok, setOk] = useState(false), [busy, setBusy] = useState(false)

  useEffect(() => {
    if (open) { setNewU(user); setMsg(""); setOk(false); setOldP(""); setNewP(""); setRep("") }
  }, [open, user])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setMsg(""); setOk(false)
    if (newP !== rep) { setMsg(t("auth.passwordsMismatch")); return }
    const nameNeu = newU.trim() !== "" && newU.trim() !== user
    if (!nameNeu && newP === "") { setMsg(t("auth.nothingChanged")); return }
    setBusy(true)
    try {
      const r = await api.account(oldP, newP, newU.trim())
      onUserChange(r.user)
      setOk(true)
      setMsg(nameNeu && newP ? t("auth.changedBoth")
        : nameNeu ? t("auth.changedUser") : t("auth.changedPass"))
      setOldP(""); setNewP(""); setRep("")
    } catch (e) { setMsg(e instanceof Error ? e.message : t("common.error")) } finally { setBusy(false) }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("auth.changeAccess")}</DialogTitle>
          <DialogDescription>
            {t("auth.changeAccessDesc")}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <Input type="password" placeholder={t("auth.oldPasswordPlaceholder")} value={oldP}
            onChange={(e) => setOldP(e.target.value)} autoComplete="current-password" required />
          <Input placeholder={t("auth.displayNamePlaceholder")} value={newU}
            onChange={(e) => setNewU(e.target.value)} autoComplete="username" autoCapitalize="none" />
          <Input type="password" placeholder={t("auth.newPasswordPlaceholder")} value={newP}
            onChange={(e) => setNewP(e.target.value)} autoComplete="new-password" />
          <Input type="password" placeholder={t("auth.repeatPasswordPlaceholder")} value={rep}
            onChange={(e) => setRep(e.target.value)} autoComplete="new-password" />
          {msg && (
            <p className={cn("text-sm", ok ? "text-success" : "text-error")}>
              {msg}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t("common.close")}</Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="animate-spin" />}{t("auth.submitChange")}
            </Button>
          </div>
          <PasswordResetHint resetCommand={resetCommand} label={t("auth.oldPasswordForgot")} />
        </form>
      </DialogContent>
    </Dialog>
  )
}

function Login({ configured, resetCommand, onDone }: {
  configured: boolean
  resetCommand: string
  onDone: (u: string) => void
}) {
  const { t, intlLocale } = useI18n()
  const [p, setP] = useState("")
  const [err, setErr] = useState(""), [busy, setBusy] = useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(""); setBusy(true)
    try {
      if (!configured) await api.setup("", p)
      const r = await api.login("", p)
      onDone(r.user)
    } catch (e) { setErr(e instanceof Error ? e.message : t("common.error")) } finally { setBusy(false) }
  }

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <div className="mb-2 flex items-center justify-between gap-2">
            <VardloLockup className="w-[148px]" />
            <LanguageQuickButton />
          </div>
          <CardTitle>{configured ? t("auth.login") : t("auth.setup")}</CardTitle>
          <CardDescription>
            {configured ? BRAND.taglines[intlLocale] : t("auth.firstStartHint")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-3">
            <Input type="password" placeholder={t("auth.passwordPlaceholder")} value={p} onChange={(e) => setP(e.target.value)}
              autoComplete={configured ? "current-password" : "new-password"} required autoFocus />
            {err && <p className="text-sm text-error">{err}</p>}
            <Button type="submit" className="w-full" disabled={busy}>
              {busy && <Loader2 className="animate-spin" />}
              {configured ? t("auth.login") : t("auth.setup")}
            </Button>
            {configured && <PasswordResetHint resetCommand={resetCommand} label={t("auth.forgotPassword")} />}
          </form>
        </CardContent>
      </Card>
      <BrandFooter compact />
    </div>
  )
}

function JournalBody() {
  const { t, intlLocale } = useI18n()
  const [eintraege, setEintraege] = useState<JournalEntry[] | null>(null)

  useEffect(() => {
    api.journal().then((r) => setEintraege(r.entries)).catch(() => setEintraege([]))
  }, [])

  const wann = (iso: string) => {
    const d = new Date(iso)
    const heute = new Date()
    const tage = Math.floor((+new Date(heute.toDateString()) - +new Date(d.toDateString())) / 86400000)
    const uhr = d.toLocaleTimeString(intlLocale, { hour: "2-digit", minute: "2-digit" })
    if (tage === 0) return t("journal.today", { time: uhr })
    if (tage === 1) return t("journal.yesterday", { time: uhr })
    return `${d.toLocaleDateString(intlLocale, { day: "2-digit", month: "2-digit" })} ${uhr}`
  }

  if (!eintraege) {
    return <Loader2 className="mx-auto my-4 h-5 w-5 animate-spin text-muted-foreground" />
  }
  if (eintraege.length === 0) {
    return (
      <p className="py-3 text-center text-sm text-muted-foreground">
        {t("journal.empty")}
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
              {t("journal.meta", { kind: e.art, host: e.host, when: wann(e.zeit), who: e.wer })}
              {e.ref ? ` · pid ${e.ref}` : ""}
            </div>
            {!e.ok && e.grund && (
              <div className="mt-0.5 text-xs text-warning">
                {t("journal.notExecuted", { reason: e.grund })}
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
  const { t } = useI18n()
  return (
    <CollapsibleCard
      id="host.vps.journal"
      defaultOpen={false}
      title={<><History className="h-4 w-4" />{t("journal.title")}</>}
      description={t("journal.description")}
    >
      <JournalBody />
    </CollapsibleCard>
  )
}

const DEFAULT_LAYOUT: DashboardLayout = {
  order: ["vps", "ds", "proxmox", "ai", "wol"],
  wide: ["proxmox", "ai", "wol"],
  hidden: [],
}

const STATIC_TILE_KEY: Record<string, TranslationKey> = {
  vps: "tile.vps",
  ds: "tile.ds",
  proxmox: "tile.proxmox",
  ai: "tile.ai",
  wol: "tile.wol",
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
  const { t } = useI18n()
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
    const timer = setInterval(load, 30000)
    return () => { active = false; clearInterval(timer) }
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
    const key = STATIC_TILE_KEY[id]
    return key ? t(key) : rawId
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
        <h1 className="text-sm font-medium text-muted-foreground">{t("overview.title")}</h1>
        <div className="flex flex-wrap items-center gap-1.5">
          {editing && (
            <Button variant="ghost" size="sm" onClick={() => commitLayout(DEFAULT_LAYOUT)}>
              <RotateCcw /> {t("overview.defaultLayout")}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => setAddOpen(true)}>
            <Plus /> {t("overview.addEndpoint")}
          </Button>
          <Button
            variant={editing ? "default" : "outline"}
            size="sm"
            onClick={() => { setEditing((e) => !e); setDragId(null); setOverId(null) }}
          >
            {editing ? <><Check /> {t("overview.done")}</> : <><LayoutGrid /> {t("overview.arrange")}</>}
          </Button>
          <Button variant="ghost" size="sm" onClick={load} disabled={busy}>
            <RefreshCw className={cn(busy && "animate-spin")} /> {t("overview.refresh")}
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
                        aria-label={t("overview.moveUp", { name: tileLabel(id) })}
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
                        aria-label={t("overview.moveDown", { name: tileLabel(id) })}
                        onClick={() => moveStep(id, 1)}
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        aria-label={t("overview.toggleWidth", { name: tileLabel(id) })}
                        onClick={() => toggleWide(id)}
                      >
                        {isWide
                          ? <><Columns2 className="h-3.5 w-3.5" /> {t("overview.widthHalf")}</>
                          : <><Maximize2 className="h-3.5 w-3.5" /> {t("overview.widthFull")}</>}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2"
                        disabled={visibleOrder.length <= 1}
                        aria-label={t("overview.hideTile", { name: tileLabel(id) })}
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
                              {t("common.delete")}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-xs"
                              onClick={() => setConfirmTileDelete(null)}
                            >
                              {t("common.no")}
                            </Button>
                          </>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-error"
                            aria-label={t("overview.removeTile", { name: tileLabel(id) })}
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
                      {t("overview.noTargetsConfigured", { name: tileLabel(id) })}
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
            <CardTitle className="text-sm">{t("overview.hiddenTiles")}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {hiddenTiles.map((id) => (
              <Button key={id} size="sm" variant="outline" onClick={() => toggleHidden(id)}>
                <Eye className="h-3.5 w-3.5" /> {t("overview.showTile", { name: tileLabel(id) })}
              </Button>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  )
}

const WOL_POLL_MS = 5000
const WOL_GIVEUP_MS = 180000

function WolPanel({ onTargetsChange }: { onTargetsChange?: (count: number) => void }) {
  const { t } = useI18n()
  const [targets, setTargets] = useState<WolTarget[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState("")
  const [waiting, setWaiting] = useState<Record<string, number>>({})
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

  const wartend = Object.keys(waiting).length > 0
  useEffect(() => {
    const anzeige = wartend ? setInterval(() => setTick((n) => n + 1), 1000) : null
    const messung = setInterval(load, wartend ? WOL_POLL_MS : 60000)
    return () => { if (anzeige) clearInterval(anzeige); clearInterval(messung) }
  }, [wartend, load])

  useEffect(() => {
    if (!targets) return
    setWaiting((w) => {
      const next = { ...w }
      let geaendert = false
      for (const target of targets) {
        if (next[target.id] == null) continue
        if ((target.measured && target.reachable) || Date.now() - next[target.id] > WOL_GIVEUP_MS) {
          delete next[target.id]
          geaendert = true
        }
      }
      return geaendert ? next : w
    })
  }, [targets])

  async function weck(target: WolTarget) {
    setBusy(target.id); setMsg("")
    try {
      const r = await api.wake(target.id)
      setMsg(r.reason)
      if (r.ok && !r.already) setWaiting((w) => ({ ...w, [target.id]: Date.now() }))
      await load()
    } catch (e) {
      setMsg(e instanceof Error ? e.message : t("wol.sendFailed"))
    } finally { setBusy(null) }
  }

  if (!targets?.length) return null

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <Power className="h-4 w-4" /> {t("wol.title")}
        </CardTitle>
        <CardDescription>
          {t("wol.description")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {msg && <p className="rounded-lg bg-secondary/60 px-3 py-2 text-xs">{msg}</p>}
        {targets.map((target) => {
          const seit = waiting[target.id]
          const sek = seit ? Math.floor((now - seit) / 1000) : 0
          return (
            <div key={target.id} className="flex items-center gap-3 rounded-lg border px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium">{target.name}</span>
                  {!target.measured ? (
                    <Badge variant="secondary">{t("wol.notMeasurable")}</Badge>
                  ) : target.reachable ? (
                    <Badge variant="ok">
                      <Check className="mr-1 h-3 w-3" /> {t("wol.reachable")}
                    </Badge>
                  ) : seit ? (
                    <Badge variant="warn">
                      <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                      {t("wol.booting", { min: Math.floor(sek / 60), sec: String(sek % 60).padStart(2, "0") })}
                    </Badge>
                  ) : (
                    <Badge variant="secondary">{t("wol.off")}</Badge>
                  )}
                </div>
                <p className="text-xs text-muted-foreground tabular-nums">
                  {target.ip ? `${target.ip} · ` : ""}{target.mac}
                  {target.reason ? ` · ${target.reason}` : ""}
                </p>
              </div>
              <Button
                size="sm"
                variant={target.measured && target.reachable ? "ghost" : "default"}
                disabled={busy === target.id || Boolean(seit)}
                onClick={() => weck(target)}
              >
                {busy === target.id ? <Loader2 className="animate-spin" /> : <Power />}
                {target.measured && target.reachable ? t("wol.wakeAgain") : t("wol.wake")}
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
  const { t, intlLocale } = useI18n()
  const [confirmRemove, setConfirmRemove] = useState(false)

  const mountLabel = (mount: string): string => {
    const k = MOUNT_KEY[mount]
    if (k) return t(k)
    if (mount.startsWith("/volume")) return t("mount.volumeN", { n: mount.slice(7) })
    return mount
  }

  const groupLabel = (g: string): string => {
    const k = GROUP_KEY[g]
    return k ? t(k) : g
  }

  if (!tile.reachable) {
    return (
      <Card
        className={cn("border-error/40 transition-colors", !disabled && "cursor-pointer hover:bg-accent/40")}
        onClick={() => { if (!disabled) onOpen() }}
      >
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">{icon}<span className="truncate">{title}</span>
            <Badge variant="destructive" className="ml-auto shrink-0">{t("common.unreachableLower")}</Badge>
          </CardTitle>
          {tile.targetHost && tile.transport === "ssh" && (
            <CardDescription className="truncate font-mono text-xs">{tile.targetHost}</CardDescription>
          )}
        </CardHeader>
        <CardContent className="space-y-2.5">
          <p className="text-xs text-muted-foreground">{tile.error}</p>
          {(onConfigure || onDelete) && (
            <div className="flex flex-wrap gap-1.5" onClick={(e) => e.stopPropagation()}>
              {onConfigure && (
                <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={onConfigure}>
                  <SlidersHorizontal className="h-3.5 w-3.5" /> {t("common.configure")}
                </Button>
              )}
              {onDelete && (
                confirmRemove ? (
                  <>
                    <Button type="button" size="sm" variant="destructive" className="h-7 text-xs" onClick={onDelete}>
                      {t("common.removeConfirm")}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setConfirmRemove(false)}>
                      {t("common.no")}
                    </Button>
                  </>
                ) : (
                  <Button type="button" size="sm" variant="ghost" className="h-7 text-xs text-error" onClick={() => setConfirmRemove(true)}>
                    <Trash2 className="h-3.5 w-3.5" /> {t("common.remove")}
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
          <span>{t("common.coresAndLoad", { cores: c.cores, load: c.load1.toFixed(2) })}</span>
          {tile.containers != null && tile.containers > 0 && (
            <span>{t("common.containersCount", { running: tile.containersRunning, total: tile.containers })}</span>
          )}
          {tile.tmux != null && <span>{t("common.tmuxCount", { count: tile.tmux })}</span>}
          {throttledNow && <Badge variant="destructive">{t("tile.throttled")}</Badge>}
          {failedCount > 0 && <Badge variant="warn">{t("tile.failedUnits", { count: failedCount })}</Badge>}
          {!!tile.findingCount && (
            <Badge variant={tile.worstFinding === "crit" ? "destructive" : tile.worstFinding === "warn" ? "warn" : "secondary"}>
              {t("tile.findingBadge", {
                count: tile.findingCount,
                word: tile.findingCount === 1 ? t("tile.findingOne") : t("tile.findingMany"),
              })}
            </Badge>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2.5">
        {c.busyPct != null && <Meter label={t("common.cpu")} usedMb={busyPct} totalMb={100} warn={70} crit={90} unit="percent" />}
        <Meter label={t("common.ram")} usedMb={m.ramUsedMb} totalMb={m.ramTotalMb} warn={75} crit={90} />
        <Meter label={t("common.swap")} usedMb={m.swapUsedMb} totalMb={m.swapTotalMb} warn={50} crit={80} />
        {tile.volumes?.slice(0, 3).map((v) => (
          <Meter key={v.mount} label={mountLabel(v.mount)} hint={v.mount} usedMb={v.usedMb} totalMb={v.totalMb} warn={80} crit={92} />
        ))}
        {tile.groups && (
          <div className="pt-1 space-y-0.5">
            {Object.entries(tile.groups).sort((a, b) => b[1].swapMb - a[1].swapMb).slice(0, 3).map(([k, g]) => (
              <div key={k} className="flex justify-between text-xs text-muted-foreground tabular-nums">
                <span>{groupLabel(k)}</span>
                <span>{fmtMb(g.swapMb, intlLocale)} · {g.count}×</span>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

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
  const { t, intlLocale } = useI18n()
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
  const [appsData, setAppsData] = useState<HostAppsResponse | null>(null)
  const [appsBusy, setAppsBusy] = useState(false)
  const [fortschritt, setFortschritt] = useState<{
    fertig: number; gesamt: number; aktuell: string; ok: number; fehl: number; nachmessen: boolean
  } | null>(null)
  const [result, setResult] = useState<Awaited<ReturnType<typeof api.act>> | null>(null)

  const mountLabel = (mount: string): string => {
    const k = MOUNT_KEY[mount]
    if (k) return t(k)
    if (mount.startsWith("/volume")) return t("mount.volumeN", { n: mount.slice(7) })
    return mount
  }

  const groupLabel = useCallback((g: string): string => {
    const k = GROUP_KEY[g]
    return k ? t(k) : g
  }, [t])

  const key = (target: Target) => `${target.host}:${target.kind}:${target.ref}`

  const loadApps = useCallback(async (force = false) => {
    if (endpoint?.kind === "windows") {
      setAppsData(null)
      return
    }
    setAppsBusy(true)
    try {
      setAppsData(await api.hostApps(host, force))
    } catch {
      // App-Erkennung ist optional — Host-Detail bleibt nutzbar
    } finally {
      setAppsBusy(false)
    }
  }, [host, endpoint?.kind])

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
        setErr(d.error || t("common.unreachableLower"))
        setMem(null); setVolumes([]); setGroups(null); setUnassigned(null); setFinds([]); setCands([]); setAppsData(null)
        return
      }

      setMem(d.mem); setVolumes(d.volumes ?? []); setGroups(d.groups ?? null)
      setUnassigned(d.unassignedMb != null ? { mb: d.unassignedMb, pct: d.unassignedPct ?? 0 } : null)
      setFinds(d.findings ?? [])

      const list: Candidate[] = []
      if (host === "vps") {
        for (const tm of d.tmux ?? []) {
          list.push({
            host: "vps", kind: "tmux", ref: tm.name, owner: tm.owner,
            sock: `/tmp/tmux-${tm.owner === "root" ? "0" : "1001"}/default`,
            label: t("host.tmuxLabel", { name: tm.name }),
            sub: `${t("host.tmuxSub", { owner: tm.owner, count: tm.count })}${tm.attached ? t("host.tmuxAttached") : ""}`,
            mb: tm.rssMb + tm.swapMb, locked: !canAct, lockReason: !canAct ? t("common.readOnly") : undefined,
            section: t("host.tmuxSection"),
          })
        }
        for (const c of d.docker) {
          list.push({
            host: "vps", kind: "docker", ref: c.id, name: c.name,
            label: c.name, sub: t("host.containerSub", { size: fmtMb((c.rssMb ?? 0) + (c.swapMb ?? 0), intlLocale) }),
            mb: (c.rssMb ?? 0) + (c.swapMb ?? 0),
            locked: c.protected || !canAct, lockReason: !canAct ? t("common.readOnly") : t("host.lockDbGateway"),
            section: t("host.dockerSection"),
          })
        }
        for (const p of d.processes.filter((p) => p.group !== "other").sort((a, b) => b.rssMb + b.swapMb - (a.rssMb + a.swapMb))) {
          list.push({
            host: "vps", kind: "proc", ref: p.pid,
            label: `${p.label}${p.project ? ` · ${p.project}` : ""}`,
            sub: `pid ${p.pid}${p.ageH ? ` · ${p.ageH}h` : ""}`,
            mb: p.rssMb + p.swapMb, locked: p.protected || !canAct,
            lockReason: !canAct ? t("common.readOnly") : t("host.lockSystemService"),
            section: groupLabel(p.group),
          })
        }
      } else {
        for (const c of d.docker) {
          list.push({
            host, kind: c.running ? "docker" : "docker-start", ref: c.id, name: c.name,
            label: c.name, sub: c.running ? t("host.containerRunningSub", { status: c.status ?? "" }) : t("common.stopped"),
            mb: 0, locked: c.protected || !canAct,
            lockReason: !canAct ? t("common.readOnly") : t("common.protected"),
            section: t("host.dockerSection"),
          })
        }
        for (const p of d.processes) {
          list.push({
            host, kind: "proc", ref: p.pid, label: p.name,
            sub: p.cmd && p.cmd !== p.name ? `pid ${p.pid} · ${p.cmd}` : `pid ${p.pid}`,
            mb: p.rssMb + p.swapMb, locked: p.protected || !canAct,
            lockReason: !canAct ? t("common.readOnly") : host === "ds" ? t("host.lockSynologyService") : t("host.lockSystemService"),
            section: groupLabel(p.group),
          })
        }
      }
      setCands(list)
    } catch (e) {
      setErr(e instanceof SessionExpired ? t("auth.sessionExpiredLogin") : e instanceof Error ? e.message : t("common.error"))
    } finally { setBusy(false) }
  }, [host, groupLabel, intlLocale, t])

  useEffect(() => {
    void load()
    void loadApps()
  }, [load, loadApps, endpointEpoch])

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
    setFortschritt({ fertig: 0, gesamt: chosen.length, aktuell: "", ok: 0, fehl: 0, nachmessen: false })
    try {
      const r = await api.actStream(
        chosen.map(({ host, kind, ref, name, owner, sock, label, mb }) =>
          ({ host, kind, ref, name, owner, sock, label, mb })),
        (f) => setFortschritt((vorher) => {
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
    } catch (e) { setErr(e instanceof Error ? e.message : t("common.error")) }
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
                meta.uptimeSec ? t("host.uptime", { uptime: fmtHostUptime(meta.uptimeSec) }) : "",
              ].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-1">
          {endpoint && !endpoint.lockedOff && (
            <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)}>
              <SlidersHorizontal /> {t("common.module")}
            </Button>
          )}
          {endpoint?.kind !== "windows" && (
            <Button variant="ghost" size="sm" onClick={() => onDisk(rootDir)}>
              <Folder /> {t("host.files")}
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => { void load(true); void loadApps(true) }} disabled={busy} aria-label={t("overview.refresh")}>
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
            {t("host.readOnlyBanner")} <strong>{t("common.module")}</strong>).
          </CardContent>
        </Card>
      )}

      {meta?.throttled?.anyNow && (
        <Card className="border-error/40">
          <CardContent className="flex gap-2 pt-4 text-sm">
            <AlertTriangle className="h-4 w-4 shrink-0 text-error" />
            <div>
              <div className="font-medium">{t("host.throttledTitle", { raw: meta.throttled.raw })}</div>
              <div className="text-xs text-muted-foreground">
                {[
                  meta.throttled.undervoltageNow && t("host.undervoltageNow"),
                  meta.throttled.throttledNow && t("host.throttledNow"),
                  meta.throttled.freqCappedNow && t("host.freqCappedNow"),
                ].filter(Boolean).join(" · ")}
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {failedUnits.length > 0 && (
        <CollapsibleCard
          id={`host.${host}.failed`}
          title={<><AlertTriangle className="h-4 w-4 text-warning" />{t("host.failedUnits")}<Badge variant="warn">{failedUnits.length}</Badge></>}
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
          title={t("host.utilization")}
          contentClassName="space-y-2.5"
        >
          <Meter label={t("common.ram")} usedMb={mem.ramUsedMb} totalMb={mem.ramTotalMb} warn={75} crit={90} />
          <Meter label={t("common.swap")} usedMb={mem.swapUsedMb} totalMb={mem.swapTotalMb} warn={50} crit={80} />
          {volumes.map((v) => (
            <Meter key={v.mount} label={mountLabel(v.mount)} hint={v.mount} usedMb={v.usedMb} totalMb={v.totalMb} warn={80} crit={92} />
          ))}
        </CollapsibleCard>
      )}

      <HostAppsSection
        host={host}
        hostName={title}
        allowActions={allowActions}
        appsData={appsData}
        appsBusy={appsBusy}
        onRefresh={() => void loadApps(true)}
        onUpdated={() => {
          void loadApps(true)
          void load(true)
        }}
      />

      {groups && (
        <CollapsibleCard
          id={`host.${host}.swap`}
          title={t("host.swapBreakdown")}
          description={t("host.swapBreakdownDesc")}
          contentClassName="space-y-1"
        >
          {Object.entries(groups).sort((a, b) => b[1].swapMb - a[1].swapMb).map(([k, g]) => (
            <div key={k} className="flex justify-between text-xs tabular-nums">
              <span className="text-muted-foreground">{groupLabel(k)}</span>
              <span className="font-medium">{fmtMb(g.swapMb, intlLocale)} <span className="text-muted-foreground">· {g.count}×</span></span>
            </div>
          ))}
          {unassigned && (
            <div className="flex justify-between border-t pt-1 text-xs tabular-nums">
              <span className="text-muted-foreground">{t("host.unassigned")}</span>
              <span className={cn("font-medium",
                unassigned.mb < 0 || unassigned.pct > 15 ? "text-error" : "text-muted-foreground")}>
                {fmtMb(unassigned.mb, intlLocale)} ({unassigned.pct}%)
                {unassigned.mb < 0 && t("host.doubleCounted")}
                {unassigned.pct > 15 && t("host.groupMissing")}
              </span>
            </div>
          )}
        </CollapsibleCard>
      )}

      {finds.length > 0 && (
        <CollapsibleCard
          id={`host.${host}.findings`}
          title={<><Wrench className="h-4 w-4" />{t("host.findingsTitle")}<Badge variant="secondary">{finds.length}</Badge></>}
          description={t("host.findingsDesc")}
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
                  {f.action && (
                    <Button size="sm" variant="outline" onClick={() => {
                      const target = f.action!
                      setSel(new Set([`${target.host}:${target.kind}:${target.ref}`]))
                      setConfirm(true)
                    }}>{t("host.terminate")}</Button>
                  )}
                  {f.fix && (
                    <Button size="sm" variant="outline" disabled={busy} onClick={async () => {
                      setBusy(true); setMaintainMsg("")
                      try {
                        const r = await api.maintain(f.fix!.kind)
                        setMaintainMsg(r.ok ? t("host.doneReason", { reason: r.reason }) : t("host.unchangedReason", { reason: r.reason }))
                        await load()
                      } catch (e) {
                        setMaintainMsg(e instanceof Error ? e.message : t("common.error"))
                      } finally { setBusy(false) }
                    }}>{f.fix.label}</Button>
                  )}
                  {f.browse && (
                    <Button size="sm" variant="ghost" onClick={() => onDisk(f.browse!)}>
                      <Folder />{t("host.view")}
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
        title={t("host.freeMemoryTitle")}
        description={t("host.freeMemoryDesc")}
        contentClassName="space-y-2"
      >
          {!cands ? <Loader2 className="mx-auto my-6 h-5 w-5 animate-spin text-muted-foreground" />
            : cands.length === 0 ? <p className="py-4 text-center text-sm text-muted-foreground">{t("host.nothingFound")}</p>
            : sections.map(([section, items]) => {
                const open = expanded.has(section)
                const free = items.filter((c) => !c.locked)
                const allOn = free.length > 0 && free.every((c) => sel.has(key(c)))
                const sectionSum = items.reduce((a, c) => a + c.mb, 0)
                return (
                  <div key={section} className="rounded-lg border">
                    <div className="flex items-center gap-2 px-2 py-2">
                      <Checkbox
                        checked={allOn}
                        disabled={free.length === 0}
                        onCheckedChange={() => {
                          const n = new Set(sel)
                          for (const c of free) allOn ? n.delete(key(c)) : n.add(key(c))
                          setSel(n)
                        }}
                        aria-label={t("host.sectionAllLabel", { section })}
                      />
                      <button className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        onClick={() => {
                          const n = new Set(expanded); open ? n.delete(section) : n.add(section); setExpanded(n)
                        }}>
                        <span className="truncate text-sm font-medium">{section}</span>
                        <Badge variant="secondary" className="shrink-0">{items.length}</Badge>
                        <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">{fmtMb(sectionSum, intlLocale)}</span>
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
                                  {c.locked ? t("host.lockedReason", { reason: c.lockReason || "" }) : c.sub}
                                </div>
                              </div>
                              {c.kind === "docker-start"
                                ? <Badge variant="secondary"><Play className="mr-1 h-3 w-3" />{t("common.start")}</Badge>
                                : c.mb > 0 && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{fmtMb(c.mb, intlLocale)}</span>}
                            </label>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
      </CollapsibleCard>

      {fortschritt && (
        <div className="safe-x safe-bottom fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 p-3 backdrop-blur">
          <div className="mx-auto max-w-3xl space-y-2">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="font-medium">
                {fortschritt.nachmessen
                  ? t("host.measuringMemory")
                  : t("host.progressDone", { done: fortschritt.fertig, total: fortschritt.gesamt })}
              </span>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {t("host.progressOk", { count: fortschritt.ok })}
                {fortschritt.fehl > 0 && <span className="text-error">{t("host.progressFail", { count: fortschritt.fehl })}</span>}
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
              <div className="font-medium">{t("host.selectedCount", { count: chosen.length })}</div>
              <div className="text-xs text-muted-foreground">{t("host.estimatedSize", { size: fmtMb(sum, intlLocale) })}</div>
            </div>
            <Button variant="outline" size="sm" onClick={() => setSel(new Set())}>{t("host.discard")}</Button>
            <Button variant="destructive" size="sm" onClick={() => setConfirm(true)} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : <Square />} {t("host.stopAndTerminate")}
            </Button>
          </div>
        </div>
      )}

      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("host.confirmStopTitle")}</DialogTitle>
            <DialogDescription>
              {t("host.confirmStopDesc", { count: chosen.length, size: fmtMb(sum, intlLocale) })}
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-56 space-y-1 overflow-y-auto text-sm">
            {chosen.map((c) => (
              <li key={key(c)} className="flex justify-between gap-2">
                <span className="truncate">{c.label}</span>
                <span className="shrink-0 text-muted-foreground">{fmtMb(c.mb, intlLocale)}</span>
              </li>
            ))}
          </ul>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirm(false)}>{t("common.cancel")}</Button>
            <Button variant="destructive" onClick={doAct}>{t("host.confirmStopAction")}</Button>
          </div>
        </DialogContent>
      </Dialog>

      <ResultDialog result={result} onClose={() => setResult(null)} />
    </div>
  )
}

function ResultDialog({ result, onClose }: { result: Awaited<ReturnType<typeof api.act>> | null; onClose: () => void }) {
  const { t, intlLocale } = useI18n()
  if (!result) return null
  const freed = result.freedSwapMb ?? 0
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("host.resultTitle", { ok: result.ok, failed: result.failed })}</DialogTitle>
          <DialogDescription>{t("host.resultDesc")}</DialogDescription>
        </DialogHeader>
        {result.before && result.after && (
          <div className="space-y-1 rounded-lg bg-secondary/50 p-3 text-sm tabular-nums">
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t("common.swap")}</span>
              <span>{fmtMb(result.before.swapUsedMb, intlLocale)} → {fmtMb(result.after.swapUsedMb, intlLocale)}{" "}
                <span className={cn("font-medium", freed > 0 ? "text-success" : "text-warning")}>
                  ({freed > 0 ? "−" : "+"}{fmtMb(Math.abs(freed), intlLocale)})
                </span>
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t("common.ram")}</span>
              <span>{fmtMb(result.before.ramUsedMb, intlLocale)} → {fmtMb(result.after.ramUsedMb, intlLocale)}</span>
            </div>
          </div>
        )}
        <ul className="max-h-64 space-y-1.5 overflow-y-auto text-sm">
          {result.results.map((r: ActResult, i: number) => (
            <li key={i} className="flex items-start gap-2">
              <Badge variant={r.ok ? "ok" : "destructive"} className="mt-0.5 shrink-0">{r.ok ? t("common.ok") : t("common.failed")}</Badge>
              <div className="min-w-0">
                <div className="truncate">{r.label ?? String(r.ref)}</div>
                <div className="text-xs text-muted-foreground">{r.reason}</div>
              </div>
            </li>
          ))}
        </ul>
        <Button onClick={onClose}>{t("common.close")}</Button>
      </DialogContent>
    </Dialog>
  )
}

function DiskBrowser({ host, dir, onNav }: { host: string; dir: string; onNav: (d: string) => void }) {
  const { t, intlLocale } = useI18n()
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
        <h1 className="text-lg font-semibold">{t("disk.title")}</h1>
        <p className="truncate font-mono text-xs text-muted-foreground">{dir}</p>
      </div>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" onClick={() => onNav(dir.replace(/\/[^/]+\/?$/, "") || "/")}
          disabled={dir === "/"}>
          <ArrowLeft /> {t("disk.up")}
        </Button>
      </div>

      {busy && (
        <Card><CardContent className="flex items-center gap-2 pt-4 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> {t("disk.measuring")}
        </CardContent></Card>
      )}

      {data && !data.ok && (
        <Card className="border-error/40"><CardContent className="pt-4 text-sm">{data.reason}</CardContent></Card>
      )}

      {data?.ok && (
        <>
          <CollapsibleCard
            id={`disk.${host}.dirs`}
            title={t("disk.dirsTitle", { count: data.dirs.length })}
            contentClassName="space-y-1"
          >
            {data.dirs.length === 0 && <p className="text-sm text-muted-foreground">{t("disk.noSubdirs")}</p>}
            {data.dirs.map((d) => (
              <button key={d.path} onClick={() => onNav(d.path)}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-accent/50">
                <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{d.name}</span>
                {d.timedOut ? <Badge variant="warn" className="shrink-0">{t("disk.notMeasured")}</Badge> : (
                  <>
                    <div className="hidden h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-secondary sm:block">
                      <div className="h-full bg-brand" style={{ width: `${((d.mb ?? 0) / max) * 100}%` }} />
                    </div>
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{fmtMb(d.mb, intlLocale)}</span>
                  </>
                )}
              </button>
            ))}
          </CollapsibleCard>
          {data.files.length > 0 && (
            <CollapsibleCard
              id={`disk.${host}.files`}
              title={<><FileWarning className="h-4 w-4" />{t("disk.largeFilesTitle")}</>}
              contentClassName="space-y-1"
            >
              {data.files.map((f) => (
                <div key={f.name} className="flex justify-between gap-2 text-sm">
                  <span className="truncate font-mono text-xs">{f.name}</span>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{fmtMb(f.mb, intlLocale)}</span>
                </div>
              ))}
            </CollapsibleCard>
          )}
        </>
      )}
    </div>
  )
}
