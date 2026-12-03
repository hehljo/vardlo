import { useCallback, useEffect, useRef, useState } from "react"
import {
  api,
  type AddonState,
  type AiAccount,
  type AiConfig,
  type AiPool,
  type AiSession,
  type AiStatusResponse,
  type AiTool,
  type ClaudeResetStatus,
  type CodexResetStatus,
} from "@/lib/api"
import { cn } from "@/lib/utils"
import { BRAND } from "@/lib/brand"
import { useCardOpen } from "@/lib/cardState"
import { CollapsibleCard } from "@/components/CollapsibleCard"
import { Meter } from "@/components/Meter"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  Activity,
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Terminal,
} from "lucide-react"

const TOOL_LABEL: Record<AiTool, string> = {
  agy: "Antigravity",
  claude: "Claude Code",
  codex: "Codex CLI",
}

const TOOL_ORDER: AiTool[] = ["agy", "claude", "codex"]

function primaryPool(acc: AiAccount): { key: string; pool: AiPool | null } {
  const pools = acc.pools || {}
  if (acc.tool === "agy" && pools.gemini) return { key: "gemini", pool: pools.gemini }
  if (pools.primary) return { key: "primary", pool: pools.primary }
  const firstKey = Object.keys(pools)[0]
  return { key: firstKey || "primary", pool: firstKey ? pools[firstKey] : null }
}

function statusBadgeVariant(acc: AiAccount): "ok" | "warn" | "destructive" | "secondary" | "default" {
  if (!acc.enabled) return "secondary"
  if (acc.exhausted || acc.status === "expired" || acc.status === "error" || acc.status === "blocked") {
    return "destructive"
  }
  if (acc.status === "unauthenticated" || acc.status === "keyring_only" || acc.status === "stale") {
    return "warn"
  }
  if (acc.active) return "default"
  if (acc.status === "ok") return "ok"
  return "secondary"
}

function shortPath(p?: string): string {
  if (!p) return "—"
  const parts = p.split("/").filter(Boolean)
  return parts.length <= 2 ? p : `…/${parts.slice(-2).join("/")}`
}

function sessionStatusLabel(status?: string): { text: string; variant: "default" | "secondary" | "warn" } {
  const s = (status || "").toLowerCase()
  if (s === "working" || s === "running") return { text: "arbeitet", variant: "default" }
  if (s === "blocked" || s === "waiting_approval") return { text: "wartet", variant: "warn" }
  return { text: "bereit", variant: "secondary" }
}

function copyText(text: string, onDone: (msg: string) => void) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(() => onDone("Befehl kopiert")).catch(() => onDone(text))
  } else {
    onDone(text)
  }
}

function fmtResetDateTime(iso?: string | null): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  const date = d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" })
  const time = d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })
  return `${date} ${time}`
}

function fmtShortDate(iso?: string | null): string {
  if (!iso) return "—"
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" })
}

function fmtDecimalDe(val?: number | null): string {
  if (val == null || !Number.isFinite(val)) return "—"
  return val.toLocaleString("de-DE", { maximumFractionDigits: 1 })
}

function safeHref(url?: string | null): string | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null
  } catch {
    return null
  }
}

function codexTileBadge(cr?: CodexResetStatus | null): {
  text: string
  variant: "ok" | "warn" | "secondary" | "default"
  title: string
} | null {
  if (!cr?.available) return null
  const probs = cr.probabilities ? `24h: ${cr.probabilities.h24}% · 48h: ${cr.probabilities.h48}%` : ""
  if (cr.signal?.active_watch) {
    const targetFmt = fmtResetDateTime(cr.signal.watch_target_at)
    const label = targetFmt || cr.signal.watch_window_label || "bald"
    return {
      text: `Reset: ${label}`,
      variant: "ok",
      title: `Angekündigter globaler Codex-Reset (${label})${probs ? ` · ${probs}` : ""} · Data: codex-reset.com`,
    }
  }
  const lastFmt = fmtResetDateTime(cr.last_reset_at)
  if (!lastFmt) return null
  return {
    text: `Reset: ${lastFmt}`,
    variant: cr.service_status?.degraded ? "warn" : "secondary",
    title: `Letzter bestätigter globaler Codex-Reset: ${lastFmt}${probs ? ` · ${probs}` : ""} · Data: codex-reset.com`,
  }
}

function claudeTileBadge(cr?: ClaudeResetStatus | null): {
  text: string
  variant: "ok" | "secondary"
  title: string
} | null {
  if (!cr?.available) return null
  const activeBanked = cr.banked_resets?.find((b) => b.active)
  const lastFmt = fmtResetDateTime(cr.last_reset_at)
  const daysStr = cr.days_since_last_reset != null ? ` (vor ${fmtDecimalDe(cr.days_since_last_reset)} Tagen)` : ""
  if (activeBanked?.usable_until) {
    const untilFmt = fmtResetDateTime(activeBanked.usable_until) || fmtShortDate(activeBanked.usable_until)
    return {
      text: `Reset-Guthaben bis ${untilFmt}`,
      variant: "ok",
      title: `Einmaliges Reset-Guthaben zum Selbst-Einlösen (bis ${untilFmt}${activeBanked.scope ? `, ${activeBanked.scope}` : ""})${lastFmt ? ` · Letzter Reset: ${lastFmt}` : ""} · Data: claude-resets.com`,
    }
  }
  if (!lastFmt) return null
  return {
    text: `Reset: ${lastFmt}`,
    variant: "secondary",
    title: `Letzter Claude-Reset: ${lastFmt}${daysStr} · Data: claude-resets.com`,
  }
}

export function AiAccountsTile({
  onOpen,
  compact = false,
  disabled = false,
}: {
  onOpen: () => void
  compact?: boolean
  disabled?: boolean
}) {
  const [data, setData] = useState<AiStatusResponse | null>(null)
  const [err, setErr] = useState("")
  const [selectedNames, setSelectedNames] = useState<Partial<Record<AiTool, string>>>({})
  const [copiedKey, setCopiedKey] = useState("")

  useEffect(() => {
    let active = true
    const runFetch = () => {
      api.aiStatus(false)
        .then((res) => {
          if (active) {
            setErr("")
            setData(res)
          }
        })
        .catch((e) => {
          if (active) setErr(e instanceof Error ? e.message : "Fehler beim Laden")
        })
    }
    runFetch()
    const t = setInterval(runFetch, 60000)
    return () => {
      active = false
      clearInterval(t)
    }
  }, [])

  if (data && !data.enabled) return null

  const cycleAccount = (tool: AiTool, list: AiAccount[], currentIdx: number, delta: number) => {
    if (list.length <= 1) return
    const nextIdx = (currentIdx + delta + list.length) % list.length
    const next = list[nextIdx]
    if (next) setSelectedNames((prev) => ({ ...prev, [tool]: next.name }))
  }

  return (
    <Card
      className={cn("transition-colors", !disabled && "cursor-pointer hover:bg-accent/40")}
      onClick={() => { if (!disabled) onOpen() }}
    >
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Sparkles className="h-4 w-4" />
          <span>KI-Konten</span>
          {(data?.sessions?.length ?? 0) > 0 && (
            <Badge variant="secondary" className="tabular-nums">
              {data!.sessions!.length} aktiv
            </Badge>
          )}
          <ChevronRight className="ml-auto h-4 w-4 text-muted-foreground" />
        </CardTitle>
        <CardDescription>
          Live-Kontingente und Profile für Antigravity, Claude Code und Codex CLI
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2.5">
        {err && <p className="text-xs text-error">{err}</p>}
        {!data && !err && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
        {data && (
          <div className={cn("grid gap-2.5", !compact && "sm:grid-cols-3")}>
            {TOOL_ORDER.map((tool) => {
              const list = (data.tools[tool] || []).filter((a) => a.enabled)
              const rec = data.recommendations[tool]
              const pickedName = selectedNames[tool]
              let shownIdx = pickedName ? list.findIndex((a) => a.name === pickedName) : -1
              if (shownIdx < 0 && rec) shownIdx = list.findIndex((a) => a.name === rec.name)
              if (shownIdx < 0) shownIdx = list.findIndex((a) => a.enabled)
              if (shownIdx < 0 && list.length > 0) shownIdx = 0
              const shown = shownIdx >= 0 ? list[shownIdx] : undefined
              const { pool } = shown ? primaryPool(shown) : { pool: null }
              const w5 = pool?.["5h"]
              const ww = pool?.weekly
              const th = data.config?.thresholds ?? { warn_5h: 75, crit_5h: 90, warn_7d: 85, crit_7d: 95 }
              return (
                <div key={tool} className="min-w-0 rounded-lg border p-2.5 space-y-1.5">
                  <div
                    className="flex items-center justify-between gap-2"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span className="truncate text-xs font-semibold">{TOOL_LABEL[tool]}</span>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        disabled={list.length <= 1}
                        aria-label={`Vorheriges ${TOOL_LABEL[tool]}-Konto`}
                        onClick={(e) => {
                          e.stopPropagation()
                          cycleAccount(tool, list, shownIdx, -1)
                        }}
                        className="relative inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-35 after:absolute after:-inset-2.5 after:content-['']"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                      </button>
                      <Badge variant="secondary" className="tabular-nums">
                        {list.length > 0 ? `${shownIdx + 1}/${list.length}` : "0/0"}
                      </Badge>
                      <button
                        type="button"
                        disabled={list.length <= 1}
                        aria-label={`Nächstes ${TOOL_LABEL[tool]}-Konto`}
                        onClick={(e) => {
                          e.stopPropagation()
                          cycleAccount(tool, list, shownIdx, 1)
                        }}
                        className="relative inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-35 after:absolute after:-inset-2.5 after:content-['']"
                      >
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  {shown ? (
                    <>
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex min-w-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
                          <span className="truncate font-medium">{shown.name}</span>
                          <button
                            type="button"
                            title={`Kopieren: ${shown.start_cmd}`}
                            aria-label={`Startbefehl für ${TOOL_LABEL[tool]} ${shown.name} kopieren`}
                            onClick={(e) => {
                              e.stopPropagation()
                              const key = `${tool}:${shown.name}`
                              copyText(shown.start_cmd, () => {
                                setCopiedKey(key)
                                setTimeout(() => setCopiedKey((cur) => (cur === key ? "" : cur)), 2000)
                              })
                            }}
                            className="relative inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground after:absolute after:-inset-2 after:content-['']"
                          >
                            {copiedKey === `${tool}:${shown.name}` ? (
                              <Check className="h-3.5 w-3.5 text-success" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                        <Badge variant={statusBadgeVariant(shown)}>{shown.status_label}</Badge>
                      </div>
                      {w5 && (
                        <Meter
                          label="5h"
                          usedMb={Math.round(w5.used_percent)}
                          totalMb={100}
                          warn={th.warn_5h}
                          crit={th.crit_5h}
                          hint={w5.reset_label}
                          unit="percent"
                        />
                      )}
                      {ww && (
                        <Meter
                          label="7 Tage"
                          usedMb={Math.round(ww.used_percent)}
                          totalMb={100}
                          warn={th.warn_7d}
                          crit={th.crit_7d}
                          hint={ww.reset_label}
                          unit="percent"
                        />
                      )}
                      {!w5 && !ww && (
                        <p className="truncate text-xs text-muted-foreground">
                          {shown.error || shown.cli_cmd}
                        </p>
                      )}
                    </>
                  ) : (
                    <p className="text-xs text-muted-foreground">Noch kein Profil</p>
                  )}
                  {tool === "codex" && data.codex_reset?.available && (
                    <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-border/60 pt-1.5">
                      <div className="flex flex-wrap items-center gap-1">
                        {(() => {
                          const rb = codexTileBadge(data.codex_reset)
                          if (!rb) return null
                          return (
                            <Badge variant={rb.variant} title={rb.title} className="tabular-nums">
                              {rb.text}
                            </Badge>
                          )
                        })()}
                        {data.codex_reset.service_status?.degraded && (
                          <Badge variant="warn">OpenAI-Störung</Badge>
                        )}
                      </div>
                      <a
                        href={safeHref(data.codex_reset.source) || BRAND.externalSources.codexReset}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="ml-auto text-xs text-muted-foreground underline decoration-dotted hover:text-foreground"
                      >
                        Data: codex-reset.com
                      </a>
                    </div>
                  )}
                  {tool === "claude" && data.claude_reset?.available && (
                    <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-border/60 pt-1.5">
                      <div className="flex flex-wrap items-center gap-1">
                        {(() => {
                          const cb = claudeTileBadge(data.claude_reset)
                          if (!cb) return null
                          return (
                            <Badge variant={cb.variant} title={cb.title} className="tabular-nums">
                              {cb.text}
                            </Badge>
                          )
                        })()}
                      </div>
                      <a
                        href={safeHref(data.claude_reset.source) || BRAND.externalSources.claudeReset}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="ml-auto text-xs text-muted-foreground underline decoration-dotted hover:text-foreground"
                      >
                        Data: claude-resets.com
                      </a>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

export function AiAccountsView({
  onAddonChange,
}: {
  onAddonChange: (next: AddonState) => void
}) {
  const [data, setData] = useState<AiStatusResponse | null>(null)
  const [filter, setFilter] = useState<AiTool | "all">("all")
  const [busy, setBusy] = useState(true)
  const [err, setErr] = useState("")
  const [toast, setToast] = useState("")
  const [createOpen, setCreateOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [editAcc, setEditAcc] = useState<AiAccount | null>(null)
  const [authAcc, setAuthAcc] = useState<AiAccount | null>(null)
  const [launchAcc, setLaunchAcc] = useState<AiAccount | null>(null)
  const [showDisabled, toggleShowDisabled] = useCardOpen("ai.show_disabled", false)

  const notify = useCallback((msg: string) => {
    setToast(msg)
    setTimeout(() => setToast((cur) => (cur === msg ? "" : cur)), 3000)
  }, [])

  const load = useCallback(async (force = false) => {
    setBusy(true)
    setErr("")
    try {
      const res = await api.aiStatus(force)
      setData(res)
      onAddonChange({ aiAccounts: { enabled: res.enabled, lockedOff: res.lockedOff } })
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Abruf fehlgeschlagen")
    } finally {
      setBusy(false)
    }
  }, [onAddonChange])

  useEffect(() => {
    let active = true
    api.aiStatus(false)
      .then((res) => {
        if (!active) return
        setData(res)
        onAddonChange({ aiAccounts: { enabled: res.enabled, lockedOff: res.lockedOff } })
      })
      .catch((e) => {
        if (active) setErr(e instanceof Error ? e.message : "Abruf fehlgeschlagen")
      })
      .finally(() => {
        if (active) setBusy(false)
      })
    return () => {
      active = false
    }
  }, [onAddonChange])

  const th = data?.config?.thresholds ?? { warn_5h: 75, crit_5h: 90, warn_7d: 85, crit_7d: 95 }
  const visibleTools = filter === "all" ? TOOL_ORDER : [filter]
  const visibleSessions = (data?.sessions || []).filter((s) => filter === "all" || s.tool === filter)
  const disabledTotal = TOOL_ORDER.reduce(
    (sum, t) => sum + (data?.tools[t] || []).filter((a) => !a.enabled).length,
    0
  )

  const toggleAccountEnabled = async (acc: AiAccount) => {
    setErr("")
    try {
      await api.aiUpdateProfile(acc.tool, acc.name, { enabled: !acc.enabled })
      notify(acc.enabled ? `${acc.name} ausgeblendet` : `${acc.name} aktiviert`)
      await load(true)
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Status konnte nicht geändert werden")
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold">KI-Konten</h1>
          <p className="text-xs text-muted-foreground">
            Alle Profile für Antigravity (`agy-p`), Claude (`claude-p`) und Codex (`codex-p`)
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)}>
            <SlidersHorizontal /> Einstellungen
          </Button>
          <Button variant="outline" size="sm" onClick={() => setCreateOpen(true)}>
            <Plus /> Konto
          </Button>
          <Button variant="ghost" size="sm" onClick={() => load(true)} disabled={busy}>
            <RefreshCw className={cn(busy && "animate-spin")} /> Live
          </Button>
        </div>
      </div>

      {toast && (
        <div className="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs text-success">
          <Check className="mr-1.5 inline h-3.5 w-3.5" />
          {toast}
        </div>
      )}

      {err && (
        <Card className="border-error/40">
          <CardContent className="flex gap-2 pt-4 text-sm">
            <AlertTriangle className="h-4 w-4 shrink-0 text-error" />
            {err}
          </CardContent>
        </Card>
      )}

      {data && !data.enabled && (
        <Card>
          <CardContent className="space-y-3 pt-4">
            <p className="text-sm text-muted-foreground">
              Das KI-Konten-Addon ist aktuell deaktiviert. Du kannst es jederzeit über die Addon-Einstellungen wieder einschalten.
            </p>
            {!data.lockedOff && (
              <Button size="sm" onClick={() => setSettingsOpen(true)}>
                <SlidersHorizontal /> Addon konfigurieren
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      {data?.enabled && (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant={filter === "all" ? "default" : "outline"}
              onClick={() => setFilter("all")}
            >
              Alle
            </Button>
            {TOOL_ORDER.map((t) => {
              const activeCount = (data.tools[t] || []).filter((a) => a.enabled).length
              return (
                <Button
                  key={t}
                  size="sm"
                  variant={filter === t ? "default" : "outline"}
                  onClick={() => setFilter(t)}
                >
                  {TOOL_LABEL[t]} ({activeCount})
                </Button>
              )
            })}
            {disabledTotal > 0 && (
              <Button
                size="sm"
                variant={showDisabled ? "secondary" : "ghost"}
                className="ml-auto"
                onClick={toggleShowDisabled}
              >
                {showDisabled ? <EyeOff /> : <Eye />}
                {showDisabled ? "Deaktivierte ausblenden" : `Deaktivierte (${disabledTotal})`}
              </Button>
            )}
          </div>

          <CollapsibleCard
            id="ai.recommended"
            title={<><Terminal className="h-4 w-4" /> Empfohlener nächster Start</>}
            description="Wählt je Tool das aktive Konto mit der geringsten 5h-/7d-Last."
            contentClassName="grid gap-2 sm:grid-cols-3"
          >
            {TOOL_ORDER.map((t) => {
              const rec = data.recommendations[t]
              return (
                <div key={t} className="min-w-0 rounded-lg border p-2.5 space-y-1.5">
                  <div className="text-xs font-semibold">{TOOL_LABEL[t]}</div>
                  {rec ? (
                    <>
                      <div className="text-xs text-muted-foreground">
                        <span className="font-medium text-foreground">{rec.name}</span> · 5h {Math.round(rec.used_5h)}% · 7d {Math.round(rec.used_7d)}%
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        className="w-full max-w-full min-w-0 justify-start font-mono text-xs"
                        onClick={() => copyText(rec.start_cmd, notify)}
                      >
                        <Copy /> <span className="min-w-0 truncate">{rec.start_cmd}</span>
                      </Button>
                    </>
                  ) : (
                    <div className="text-xs text-muted-foreground">Kein freies Konto verfügbar</div>
                  )}
                </div>
              )
            })}
          </CollapsibleCard>

          {visibleSessions.length > 0 && (
            <RunningSessionsCard sessions={visibleSessions} />
          )}

          {visibleTools.map((tool) => {
            const allAccs = data.tools[tool] || []
            const enabledAccs = allAccs.filter((a) => a.enabled)
            const accs = showDisabled ? allAccs : enabledAccs
            return (
              <div key={tool} className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <h2 className="text-sm font-semibold">{TOOL_LABEL[tool]}</h2>
                  <div className="flex items-center gap-3 text-xs text-muted-foreground">
                    {tool === "codex" && data.codex_reset && (
                      <a
                        href={safeHref(data.codex_reset.source) || BRAND.externalSources.codexReset}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 underline decoration-dotted hover:text-foreground"
                      >
                        Data: codex-reset.com <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    {tool === "claude" && data.claude_reset && (
                      <a
                        href={safeHref(data.claude_reset.source) || BRAND.externalSources.claudeReset}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 underline decoration-dotted hover:text-foreground"
                      >
                        Data: claude-resets.com <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    <span>
                      {enabledAccs.length} {enabledAccs.length === 1 ? "Konto" : "Konten"}
                    </span>
                  </div>
                </div>
                {tool === "codex" && data.codex_reset && (
                  <CodexResetCard resetData={data.codex_reset} />
                )}
                {tool === "claude" && data.claude_reset && (
                  <ClaudeResetCard resetData={data.claude_reset} />
                )}
                {accs.length === 0 ? (
                  <Card>
                    <CardContent className="pt-4 text-sm text-muted-foreground">
                      {allAccs.length > 0
                        ? `Alle Profile für ${TOOL_LABEL[tool]} sind ausgeblendet.`
                        : `Noch keine Profile für ${TOOL_LABEL[tool]} vorhanden.`}
                    </CardContent>
                  </Card>
                ) : (
                  <div className="grid gap-2.5">
                    {accs.map((acc) => (
                      <AccountCard
                        key={`${acc.tool}:${acc.name}`}
                        acc={acc}
                        thresholds={th}
                        herdrAvailable={Boolean(data.config?.herdr_available)}
                        onCopy={(txt) => copyText(txt, notify)}
                        onStartHerdr={() => setLaunchAcc(acc)}
                        onToggleEnabled={() => void toggleAccountEnabled(acc)}
                        onEdit={() => setEditAcc(acc)}
                        onAuth={() => setAuthAcc(acc)}
                      />
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </>
      )}

      {createOpen && (
        <CreateProfileDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          modelHints={data?.config?.model_hints}
          onCreated={async () => {
            notify("Profil angelegt")
            await load(true)
          }}
        />
      )}

      {editAcc && (
        <EditProfileDialog
          key={`${editAcc.tool}:${editAcc.name}`}
          acc={editAcc}
          modelHints={data?.config?.model_hints?.[editAcc.tool]}
          onClose={() => setEditAcc(null)}
          onSaved={async () => {
            setEditAcc(null)
            notify("Profil gespeichert")
            await load(true)
          }}
        />
      )}

      {authAcc && (
        <AuthDialog
          key={`${authAcc.tool}:${authAcc.name}`}
          acc={authAcc}
          onClose={() => setAuthAcc(null)}
          onAuthenticated={async () => {
            setAuthAcc(null)
            notify("Anmeldung gespeichert")
            await load(true)
          }}
        />
      )}

      {launchAcc && (
        <StartHerdrDialog
          key={`launch:${launchAcc.tool}:${launchAcc.name}`}
          acc={launchAcc}
          workspaces={data?.config?.workspaces || []}
          onClose={() => setLaunchAcc(null)}
          onStarted={async (res) => {
            setLaunchAcc(null)
            notify(`Herdr-Tab gestartet (${res.pane_id})`)
            await load(true)
          }}
        />
      )}

      {settingsOpen && (
        <AddonSettingsDialog
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          config={data?.config}
          lockedOff={Boolean(data?.lockedOff)}
          onSaved={async (next) => {
            setSettingsOpen(false)
            onAddonChange({ aiAccounts: { enabled: next.addon_enabled, lockedOff: Boolean(data?.lockedOff) } })
            notify("Einstellungen gespeichert")
            await load(true)
          }}
        />
      )}
    </div>
  )
}

function AccountCard({
  acc,
  thresholds,
  herdrAvailable,
  onCopy,
  onStartHerdr,
  onToggleEnabled,
  onEdit,
  onAuth,
}: {
  acc: AiAccount
  thresholds: AiConfig["thresholds"]
  herdrAvailable: boolean
  onCopy: (txt: string) => void
  onStartHerdr: () => void
  onToggleEnabled: () => void
  onEdit: () => void
  onAuth: () => void
}) {
  const poolEntries = Object.entries(acc.pools || {})
  return (
    <CollapsibleCard
      id={`ai.acc.${acc.tool}.${acc.name}`}
      className={cn(!acc.enabled && "opacity-65")}
      headerClassName="pb-2"
      contentClassName="space-y-3"
      title={(
        <>
          <span className="text-base">{acc.name}</span>
          <Badge variant={statusBadgeVariant(acc)}>{acc.status_label}</Badge>
          {acc.active && (
            <Badge variant="secondary">
              {acc.running_sessions?.length ? `${acc.running_sessions.length} aktiv` : "aktuelle Session"}
            </Badge>
          )}
          {acc.plan && <Badge variant="outline">{acc.plan}</Badge>}
          {acc.available_reset_credits != null && acc.available_reset_credits > 0 && (
            <Badge variant="ok">Reset-Credits: {acc.available_reset_credits}</Badge>
          )}
        </>
      )}
      description={(
        <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
          <span className="font-mono">{acc.cli_cmd}</span>
          {acc.email && <span>{acc.email}</span>}
          {acc.note && <span>· {acc.note}</span>}
        </span>
      )}
    >
      {acc.error && (
        <p className="rounded-md bg-secondary/70 px-2.5 py-1.5 text-xs text-warning">
          {acc.error}
        </p>
      )}

      {poolEntries.map(([poolKey, pool]) => (
        <div key={poolKey} className="space-y-2 rounded-lg border p-2.5">
          {poolEntries.length > 1 && (
            <div className="text-xs font-medium text-muted-foreground">{poolKey}</div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            {pool["5h"] && (
              <Meter
                label="5h-Limit"
                usedMb={Math.round(pool["5h"].used_percent)}
                totalMb={100}
                warn={thresholds.warn_5h}
                crit={thresholds.crit_5h}
                hint={`Reset: ${pool["5h"].reset_label}`}
                unit="percent"
              />
            )}
            {pool.weekly && (
              <Meter
                label="7-Tage-Limit"
                usedMb={Math.round(pool.weekly.used_percent)}
                totalMb={100}
                warn={thresholds.warn_7d}
                crit={thresholds.crit_7d}
                hint={`Reset: ${pool.weekly.reset_label}`}
                unit="percent"
              />
            )}
          </div>
        </div>
      ))}

      {(acc.default_model || acc.credit_balance != null || acc.available_reset_credits != null) && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {acc.default_model && (
            <span>
              Standard: <span className="font-mono text-foreground">{acc.default_model}</span>
              {acc.default_effort ? ` (${acc.default_effort})` : ""}
            </span>
          )}
          {acc.credit_balance != null && <span>Credits: {String(acc.credit_balance)}</span>}
          {acc.available_reset_credits != null && (
            <span>
              Reset-Credits: <span className="font-medium text-foreground">{acc.available_reset_credits}</span>
            </span>
          )}
        </div>
      )}

      {(acc.running_sessions?.length ?? 0) > 0 && (
        <div className="flex flex-wrap gap-1.5 text-xs">
          {acc.running_sessions!.map((s) => {
            const st = sessionStatusLabel(s.status)
            const loc = s.pane_id || s.tmux_pane || `PID ${s.pid}`
            return (
              <span
                key={`${s.pid}:${loc}`}
                title={s.cwd || ""}
                className="inline-flex max-w-full items-center gap-1.5 rounded-md border bg-secondary/40 px-2 py-0.5 text-muted-foreground"
              >
                <span className="font-mono text-foreground">{shortPath(s.cwd)}</span>
                <span>· {loc}</span>
                <span>· {st.text}</span>
              </span>
            )
          })}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => onCopy(acc.start_cmd)} aria-label={`Startbefehl für ${acc.name} kopieren`}>
          <Copy /> Startbefehl
        </Button>
        {herdrAvailable && acc.enabled && (
          <Button variant="outline" size="sm" onClick={onStartHerdr} aria-label={`${acc.name} in Herdr starten`}>
            <Play /> In Herdr starten
          </Button>
        )}
        <Button variant="outline" size="sm" onClick={onEdit} aria-label={`${acc.name} konfigurieren`}>
          <Settings2 /> Konfigurieren
        </Button>
        <Button variant="outline" size="sm" onClick={onAuth} aria-label={`${acc.name} anmelden`}>
          <KeyRound /> Anmelden / Token
        </Button>
        <Button variant="ghost" size="sm" onClick={onToggleEnabled} aria-label={`${acc.name} ${acc.enabled ? "ausblenden" : "aktivieren"}`}>
          {acc.enabled ? <><EyeOff /> Ausblenden</> : <><Eye /> Aktivieren</>}
        </Button>
      </div>
    </CollapsibleCard>
  )
}

function surfaceBadge(status: string): { label: string; variant: "ok" | "warn" | "destructive" | "secondary" } {
  const s = status.toLowerCase()
  if (s === "operational") return { label: "OK", variant: "ok" }
  if (s === "degraded_performance") return { label: "Verzögert", variant: "warn" }
  if (s === "partial_outage") return { label: "Teilausfall", variant: "warn" }
  if (s === "major_outage") return { label: "Ausfall", variant: "destructive" }
  if (s === "under_maintenance") return { label: "Wartung", variant: "secondary" }
  return { label: status, variant: "secondary" }
}

function confidenceLabel(conf?: string): string {
  if (conf === "high") return "hoch"
  if (conf === "medium") return "mittel"
  if (conf === "low") return "niedrig"
  return conf || "—"
}

function signalStateLabel(state?: string): string {
  if (state === "QUIET") return "ruhig (kein neues Signal)"
  if (state === "TEASE") return "Hinweis aktiv"
  if (state === "UNCLEAR") return "unklar"
  return state || "—"
}

function ResetOfflineNotice({
  sourceHref,
  sourceLabel,
  error,
}: {
  sourceHref: string
  sourceLabel: string
  error?: string
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
      <span className="text-warning">
        Reset-Tracker aktuell nicht erreichbar{error ? `: ${error}` : "."}
      </span>
      <a
        href={sourceHref}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 underline decoration-dotted hover:text-foreground"
      >
        {sourceLabel} <ExternalLink className="h-3 w-3" />
      </a>
    </div>
  )
}

function ResetSourceFooter({
  updatedFmt,
  fallbackText,
  stale,
  sourceHref,
  sourceLabel,
}: {
  updatedFmt: string | null
  fallbackText: string
  stale?: boolean
  sourceHref: string
  sourceLabel: string
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 text-xs text-muted-foreground">
      <span>
        {updatedFmt ? `Stand: ${updatedFmt}` : fallbackText}
        {stale ? " · Cache (Offline-Fallback)" : ""}
      </span>
      <a
        href={sourceHref}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 font-medium text-foreground underline decoration-dotted"
      >
        {sourceLabel} <ExternalLink className="h-3 w-3" />
      </a>
    </div>
  )
}

function ResetTimelineRow({
  dateLabel,
  badgeLabel,
  badgeVariant,
  extraBadges,
  meta,
  summary,
  url,
  ariaDate,
}: {
  dateLabel: string
  badgeLabel: string
  badgeVariant: "ok" | "secondary" | "outline"
  extraBadges?: string[]
  meta?: string | null
  summary: string
  url: string | null
  ariaDate: string
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono text-muted-foreground">{dateLabel}</span>
          <Badge variant={badgeVariant}>{badgeLabel}</Badge>
          {extraBadges?.map((b) => (
            <Badge key={b} variant="outline">{b}</Badge>
          ))}
          {meta && <span className="text-muted-foreground">{meta}</span>}
        </div>
        <p className="text-foreground break-words">{summary}</p>
      </div>
      {url && (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Quelle zu Ereignis vom ${ariaDate} öffnen`}
          className="inline-flex shrink-0 items-center gap-1 text-muted-foreground underline decoration-dotted hover:text-foreground"
        >
          Beleg <ExternalLink className="h-3 w-3" />
        </a>
      )}
    </div>
  )
}

function CodexResetCard({ resetData }: { resetData: CodexResetStatus }) {
  const [showAllTimeline, setShowAllTimeline] = useState(false)
  const sourceHref = safeHref(resetData.source) || BRAND.externalSources.codexReset
  const badge = codexTileBadge(resetData)
  const degraded = Boolean(resetData.service_status?.degraded)
  const lastFmt = fmtResetDateTime(resetData.last_reset_at)
  const updatedFmt = fmtResetDateTime(resetData.updated_at || resetData.fetched_at)
  const alert = resetData.signal?.latest_alert
  const alertUrl = safeHref(alert?.url)
  const incidentUrl = safeHref(resetData.service_status?.active_incident?.url)
  const events = resetData.timeline || []
  const shownEvents = showAllTimeline ? events : events.slice(0, 4)

  const descParts = [
    lastFmt ? `Letzter Reset: ${lastFmt}${resetData.age_days === 0 ? " (heute)" : resetData.age_days != null ? ` (vor ${resetData.age_days}d)` : ""}` : null,
    resetData.time_window?.label ? `Übliches Fenster: ${resetData.time_window.label} ${resetData.time_window.timezone}` : null,
    resetData.confidence ? `Konfidenz: ${confidenceLabel(resetData.confidence)}` : null,
  ].filter(Boolean)

  return (
    <CollapsibleCard
      id="ai.codex_reset"
      headerClassName="pb-2"
      contentClassName="space-y-3"
      title={(
        <>
          <Globe className="h-4 w-4" />
          <span>Globaler Codex-Reset &amp; Dienststatus</span>
          {resetData.available && (
            <Badge variant={degraded ? "warn" : "ok"}>
              {degraded ? "OpenAI-Störung" : "Codex betriebsbereit"}
            </Badge>
          )}
          {badge && (
            <Badge variant={badge.variant} className="tabular-nums">
              {badge.text}
            </Badge>
          )}
        </>
      )}
      description={descParts.length > 0 ? descParts.join(" · ") : "Globale Reset-Prognose, Signal-Tracker und Codex-Dienststatus"}
    >
      {!resetData.available ? (
        <ResetOfflineNotice
          sourceHref={sourceHref}
          sourceLabel="Data: codex-reset.com"
          error={resetData.error}
        />
      ) : (
        <>
          {resetData.signal?.active_watch && (
            <div className="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs space-y-1">
              <div className="font-semibold text-success">
                Aktives Reset-Signal{resetData.signal.watch_window_label ? ` (${resetData.signal.watch_window_label})` : ""}
              </div>
              {alert?.summary && <p className="text-foreground">{alert.summary}</p>}
            </div>
          )}

          {resetData.probabilities && (
            <div className="grid gap-3 sm:grid-cols-2">
              {[
                { label: "Reset-Chance (24h)", pct: resetData.probabilities.h24, range: resetData.probabilities.range_24h },
                { label: "Reset-Chance (48h)", pct: resetData.probabilities.h48, range: resetData.probabilities.range_48h },
              ].map((item) => (
                <div key={item.label} className="space-y-1 rounded-lg border p-2.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-xs font-medium text-muted-foreground">{item.label}</span>
                    <span className="text-xs font-semibold tabular-nums">{Math.round(item.pct)}%</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-secondary">
                    <div
                      className="h-full rounded-full bg-brand transition-all"
                      style={{ width: `${Math.min(100, Math.max(0, item.pct))}%` }}
                    />
                  </div>
                  <div className="flex justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                    <span>
                      {item.range ? `Spanne: ${item.range[0]}–${item.range[1]} %` : "Historisches Modell"}
                    </span>
                    {resetData.cadence?.recent_median_days != null && (
                      <span>Median: {fmtDecimalDe(resetData.cadence.recent_median_days)}d</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {(resetData.cadence || resetData.wait_comparison || alert) && (
            <div className="rounded-lg border bg-secondary/30 p-2.5 space-y-1.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <Clock className="h-3.5 w-3.5 text-muted-foreground" />
                  Signalstatus: <span className="text-foreground">{signalStateLabel(resetData.signal?.state)}</span>
                </span>
                {resetData.wait_comparison && (
                  <span className="text-muted-foreground tabular-nums">
                    Wartezeit: {fmtDecimalDe(resetData.wait_comparison.wait_days)}d · Typisch {fmtDecimalDe(resetData.wait_comparison.median_days)}d · Ø {fmtDecimalDe(resetData.wait_comparison.mean_days)}d
                  </span>
                )}
              </div>
              {alert && (
                <div className="flex flex-wrap items-start justify-between gap-2 text-muted-foreground">
                  <span className="min-w-0">
                    {alert.observation_message || alert.summary}
                    {alert.observed_at && ` (${fmtResetDateTime(alert.observed_at) || ""})`}
                  </span>
                  {alertUrl && (
                    <a
                      href={alertUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex shrink-0 items-center gap-1 text-foreground underline decoration-dotted"
                    >
                      Quelle <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
              )}
            </div>
          )}

          {resetData.service_status && (
            <div className="space-y-2 rounded-lg border p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                  <Activity className="h-3.5 w-3.5 text-muted-foreground" />
                  OpenAI Codex-Dienste
                </span>
                <span className="text-xs text-muted-foreground">
                  {resetData.service_status.description || (degraded ? "Beeinträchtigung erkannt" : "Alle Dienste aktiv")}
                </span>
              </div>
              {resetData.service_status.active_incident && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-warning/10 px-2.5 py-1.5 text-xs text-warning">
                  <span>Vorfall: {resetData.service_status.active_incident.name}</span>
                  {incidentUrl && (
                    <a
                      href={incidentUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 underline"
                    >
                      Status <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
              )}
              {resetData.service_status.surfaces.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {resetData.service_status.surfaces.map((sf) => {
                    const st = surfaceBadge(sf.status)
                    return (
                      <div
                        key={sf.id}
                        className="inline-flex items-center gap-1.5 rounded-md border bg-secondary/40 px-2 py-1 text-xs"
                      >
                        <span className="text-foreground">{sf.label}</span>
                        <Badge variant={st.variant}>{st.label}</Badge>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {shownEvents.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">Letzte Reset-Ereignisse</span>
                {events.length > 4 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowAllTimeline((v) => !v)}
                  >
                    {showAllTimeline ? "Weniger anzeigen" : `Alle ${events.length} anzeigen`}
                  </Button>
                )}
              </div>
              <div className="space-y-1.5">
                {shownEvents.map((ev) => {
                  const isBanked = ev.banked_grant || ev.group === "credits"
                  return (
                    <ResetTimelineRow
                      key={ev.id}
                      dateLabel={fmtShortDate(ev.observed_at || ev.announced_at || ev.date)}
                      badgeLabel={isBanked ? "Reset-Guthaben" : "Globaler Reset"}
                      badgeVariant={isBanked ? "ok" : "secondary"}
                      meta={ev.source_label}
                      summary={ev.summary}
                      url={safeHref(ev.url)}
                      ariaDate={ev.date}
                    />
                  )
                })}
              </div>
            </div>
          )}

          <ResetSourceFooter
            updatedFmt={updatedFmt}
            fallbackText="Live-Prognose"
            stale={resetData.stale}
            sourceHref={sourceHref}
            sourceLabel="Data: codex-reset.com"
          />
        </>
      )}
    </CollapsibleCard>
  )
}

function ClaudeResetCard({ resetData }: { resetData: ClaudeResetStatus }) {
  const [showAllTimeline, setShowAllTimeline] = useState(false)
  const sourceHref = safeHref(resetData.source) || BRAND.externalSources.claudeReset
  const badge = claudeTileBadge(resetData)
  const lastFmt = fmtResetDateTime(resetData.last_reset_at)
  const allUsersFmt = fmtShortDate(resetData.last_reset_all_users_at)
  const fetchedFmt = fmtResetDateTime(resetData.fetched_at)
  const activeBanked = (resetData.banked_resets || []).filter((b) => b.active)
  const events = resetData.timeline || []
  const shownEvents = showAllTimeline ? events : events.slice(0, 4)

  const descParts = [
    lastFmt
      ? `Letzter Reset: ${lastFmt}${resetData.days_since_last_reset != null ? ` (vor ${fmtDecimalDe(resetData.days_since_last_reset)} Tagen)` : ""}`
      : null,
    resetData.last_reset_all_users_at ? `Alle Nutzer: ${allUsersFmt}` : null,
    resetData.stats?.mean_gap_days != null ? `Ø Abstand: ${fmtDecimalDe(resetData.stats.mean_gap_days)} Tage` : null,
  ].filter(Boolean)

  return (
    <CollapsibleCard
      id="ai.claude_reset"
      headerClassName="pb-2"
      contentClassName="space-y-3"
      title={(
        <>
          <Globe className="h-4 w-4" />
          <span>Claude-Resets &amp; Limit-Verlauf</span>
          {badge && (
            <Badge variant={badge.variant} className="tabular-nums">
              {badge.text}
            </Badge>
          )}
        </>
      )}
      description={descParts.length > 0 ? descParts.join(" · ") : "Historie der Claude-Code-Resets und Limit-Änderungen"}
    >
      {!resetData.available ? (
        <ResetOfflineNotice
          sourceHref={sourceHref}
          sourceLabel="Data: claude-resets.com"
          error={resetData.error}
        />
      ) : (
        <>
          {activeBanked.map((b) => {
            const bUrl = safeHref(b.url)
            const untilFmt = fmtResetDateTime(b.usable_until) || fmtShortDate(b.usable_until)
            return (
              <div
                key={b.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="font-semibold text-success">
                    Reset-Guthaben verfügbar · einlösbar bis {untilFmt}
                  </div>
                  <div className="text-foreground">
                    {b.scope ? `Berechtigt: ${b.scope} · ` : ""}
                    Am {fmtShortDate(b.date)} gewährt — kann bei Bedarf selbst ausgelöst werden
                  </div>
                </div>
                {bUrl && (
                  <a
                    href={bUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex shrink-0 items-center gap-1 font-medium text-foreground underline decoration-dotted"
                  >
                    Ankündigung <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            )
          })}

          {resetData.stats && (
            <div className="grid gap-2.5 sm:grid-cols-3 text-xs">
              <div className="rounded-lg border p-2.5 space-y-0.5">
                <div className="text-muted-foreground">Letzter Reset</div>
                <div className="font-semibold tabular-nums">
                  {resetData.days_since_last_reset != null ? `vor ${fmtDecimalDe(resetData.days_since_last_reset)} Tagen` : "—"}
                </div>
                <div className="text-muted-foreground tabular-nums">
                  {lastFmt || "—"}{resetData.last_reset_scope ? ` · ${resetData.last_reset_scope}` : ""}
                </div>
              </div>
              <div className="rounded-lg border p-2.5 space-y-0.5">
                <div className="text-muted-foreground">Erfasste Resets</div>
                <div className="font-semibold tabular-nums">
                  {resetData.stats.reset_count ?? "—"} Resets
                  {resetData.stats.banked_reset_count != null ? ` (${resetData.stats.banked_reset_count} zum Einlösen)` : ""}
                </div>
                <div className="text-muted-foreground tabular-nums">
                  {resetData.stats.policy_change_count != null
                    ? `${resetData.stats.policy_change_count} Limit-Erhöhungen/-Änderungen`
                    : "Seit Aufzeichnungsbeginn"}
                </div>
              </div>
              <div className="rounded-lg border p-2.5 space-y-0.5">
                <div className="text-muted-foreground">Abstände zwischen Resets</div>
                <div className="font-semibold tabular-nums">
                  Ø {fmtDecimalDe(resetData.stats.mean_gap_days)} Tage
                </div>
                <div className="text-muted-foreground tabular-nums">
                  Längste Pause: {fmtDecimalDe(resetData.stats.longest_gap_days)} Tage
                </div>
              </div>
            </div>
          )}

          {shownEvents.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">Letzte Claude-Ereignisse</span>
                {events.length > 4 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowAllTimeline((v) => !v)}
                  >
                    {showAllTimeline ? "Weniger anzeigen" : `Alle ${events.length} anzeigen`}
                  </Button>
                )}
              </div>
              <div className="space-y-1.5">
                {shownEvents.map((ev) => {
                  const isPolicy = ev.kind === "policy"
                  const isBanked = ev.reset_type === "banked"
                  const badgeLabel = isPolicy ? "Limit-Änderung" : isBanked ? "Reset-Guthaben" : "Globaler Reset"
                  const badgeVariant = isPolicy ? "outline" : isBanked ? "ok" : "secondary"
                  const extras = [
                    ev.scope || null,
                    ev.verification === "provisional" ? "vorläufig" : null,
                  ].filter((x): x is string => Boolean(x))
                  const meta = [
                    ev.account ? `@${ev.account}` : null,
                    ev.usable_until ? `bis ${fmtShortDate(ev.usable_until)}` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                  return (
                    <ResetTimelineRow
                      key={ev.id}
                      dateLabel={fmtShortDate(ev.date)}
                      badgeLabel={badgeLabel}
                      badgeVariant={badgeVariant}
                      extraBadges={extras}
                      meta={meta || null}
                      summary={ev.note}
                      url={safeHref(ev.url)}
                      ariaDate={ev.date}
                    />
                  )
                })}
              </div>
            </div>
          )}

          <ResetSourceFooter
            updatedFmt={fetchedFmt}
            fallbackText="Live-Katalog"
            stale={resetData.stale}
            sourceHref={sourceHref}
            sourceLabel="Data: claude-resets.com"
          />
        </>
      )}
    </CollapsibleCard>
  )
}

function RunningSessionsCard({ sessions }: { sessions: AiSession[] }) {
  return (
    <CollapsibleCard
      id="ai.sessions"
      headerClassName="pb-2"
      contentClassName="space-y-1.5"
      title={<><Terminal className="h-4 w-4" /> Laufende Sessions ({sessions.length})</>}
      description="Erkannte Prozesse von Antigravity, Claude Code und Codex CLI samt Profil-Zuordnung"
    >
      {sessions.map((s) => {
        const st = sessionStatusLabel(s.status)
        const loc = s.pane_id || s.tmux_pane || `PID ${s.pid}`
        return (
          <div
            key={`${s.tool}:${s.pid}`}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <Badge variant="outline">{TOOL_LABEL[s.tool] ?? s.tool}</Badge>
              <span className="font-medium">@{s.account || s.profile || "default"}</span>
              <Badge variant={st.variant}>{st.text}</Badge>
              {s.model && <span className="font-mono text-muted-foreground">{s.model}</span>}
            </div>
            <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
              <span className="truncate font-mono" title={s.cwd || ""}>
                {shortPath(s.cwd)}
              </span>
              <span className="shrink-0 font-mono">{loc}</span>
            </div>
          </div>
        )
      })}
    </CollapsibleCard>
  )
}

function StartHerdrDialog({
  acc,
  workspaces,
  onClose,
  onStarted,
}: {
  acc: AiAccount
  workspaces: NonNullable<AiConfig["workspaces"]>
  onClose: () => void
  onStarted: (res: { pane_id: string; tab_id: string }) => Promise<void>
}) {
  const defaultWs = workspaces.find((w) => w.focused)?.workspace_id || workspaces[0]?.workspace_id || ""
  const [cwd, setCwd] = useState("/root/vps-dashboard")
  const [workspaceId, setWorkspaceId] = useState(defaultWs)
  const [model, setModel] = useState(acc.default_model || "")
  const [effort, setEffort] = useState(acc.default_effort || "")
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState("")

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErr("")
    setBusy(true)
    try {
      const res = await api.aiStartHerdrSession({
        tool: acc.tool,
        name: acc.name,
        cwd: cwd.trim(),
        model: model.trim(),
        effort: effort.trim(),
        workspaceId: workspaceId.trim(),
      })
      await onStarted(res)
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Start fehlgeschlagen")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={() => onClose()}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>In Herdr starten: {TOOL_LABEL[acc.tool]} · {acc.name}</DialogTitle>
          <DialogDescription>
            Öffnet einen neuen Herdr-Tab im gewählten Arbeitsverzeichnis und startet <span className="font-mono">{acc.cli_cmd}</span>.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Arbeitsverzeichnis (unter /root)</label>
            <Input value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="/root/projekt" required />
          </div>
          {workspaces.length > 0 && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Herdr-Workspace</label>
              <select
                value={workspaceId}
                onChange={(e) => setWorkspaceId(e.target.value)}
                className="h-9 w-full rounded-md border bg-background px-2.5 text-sm"
              >
                {workspaces.map((w) => (
                  <option key={w.workspace_id} value={w.workspace_id}>
                    {w.label} ({w.workspace_id}){w.focused ? " · aktiv" : ""}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Modell (optional)</label>
              <Input value={model} onChange={(e) => setModel(e.target.value)} placeholder="Standard" />
            </div>
            {acc.tool !== "codex" && (
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Effort (optional)</label>
                <Input value={effort} onChange={(e) => setEffort(e.target.value)} placeholder="Standard" />
              </div>
            )}
          </div>
          {err && <p className="text-xs text-error">{err}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>Abbrechen</Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="animate-spin" />} Tab öffnen & starten
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function CreateProfileDialog({
  open,
  onOpenChange,
  modelHints,
  onCreated,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  modelHints?: Record<AiTool, string[]>
  onCreated: () => Promise<void>
}) {
  const [tool, setTool] = useState<AiTool>("codex")
  const [name, setName] = useState("")
  const [note, setNote] = useState("")
  const [model, setModel] = useState("")
  const [effort, setEffort] = useState("")
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState("")

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErr("")
    setBusy(true)
    try {
      await api.aiCreateProfile({
        tool,
        name: name.trim(),
        note: note.trim(),
        default_model: model.trim(),
        default_effort: effort.trim(),
      })
      onOpenChange(false)
      await onCreated()
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Fehler beim Anlegen")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Neues KI-Profil anlegen</DialogTitle>
          <DialogDescription>
            Erstellt einen isolierten Profilordner mit Verlinkung auf deine globalen Regeln und Skills.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {TOOL_ORDER.map((t) => (
              <Button
                key={t}
                type="button"
                size="sm"
                variant={tool === t ? "default" : "outline"}
                onClick={() => setTool(t)}
              >
                {TOOL_LABEL[t]}
              </Button>
            ))}
          </div>
          <Input
            placeholder="Profilname (z. B. acc1, acc2, firma)"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
          <Input
            placeholder="Notiz / Zweck (optional)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              placeholder="Standard-Modell (optional)"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
            <Input
              placeholder="Effort (low / medium / high / xhigh)"
              value={effort}
              onChange={(e) => setEffort(e.target.value)}
            />
          </div>
          {modelHints?.[tool]?.length ? (
            <div className="flex flex-wrap gap-1">
              {modelHints[tool].map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setModel(m)}
                  className="min-h-11 rounded border px-2.5 py-1 text-xs hover:bg-accent"
                >
                  {m}
                </button>
              ))}
            </div>
          ) : null}
          {err && <p className="text-sm text-error">{err}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Abbrechen</Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="animate-spin" />} Anlegen
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function EditProfileDialog({
  acc,
  modelHints,
  onClose,
  onSaved,
}: {
  acc: AiAccount
  modelHints?: string[]
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const [enabled, setEnabled] = useState(acc.enabled)
  const [note, setNote] = useState(acc.note || "")
  const [model, setModel] = useState(acc.default_model || "")
  const [effort, setEffort] = useState(acc.default_effort || "")
  const [allowed, setAllowed] = useState((acc.allowed_models || []).join(", "))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState("")

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setErr("")
    try {
      await api.aiUpdateProfile(acc.tool, acc.name, {
        enabled,
        note: note.trim(),
        default_model: model.trim(),
        default_effort: effort.trim(),
        allowed_models: allowed
          .split(/[\n,]/)
          .map((s) => s.trim())
          .filter(Boolean),
      })
      await onSaved()
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Fehler beim Speichern")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {TOOL_LABEL[acc.tool]} · {acc.name}
          </DialogTitle>
          <DialogDescription>
            Profilregeln, Standardmodell und Notiz konfigurieren.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3">
            <Checkbox checked={enabled} onCheckedChange={(v) => setEnabled(Boolean(v))} />
            <span className="text-sm">Konto aktiv (in Empfehlungen & Usage anzeigen)</span>
          </label>
          <Input placeholder="Notiz" value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="grid gap-2 sm:grid-cols-2">
            <Input placeholder="Standard-Modell" value={model} onChange={(e) => setModel(e.target.value)} />
            <Input placeholder="Standard-Effort" value={effort} onChange={(e) => setEffort(e.target.value)} />
          </div>
          {modelHints?.length ? (
            <div className="flex flex-wrap gap-1">
              {modelHints.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setModel(m)}
                  className="min-h-11 rounded border px-2.5 py-1 text-xs hover:bg-accent"
                >
                  {m}
                </button>
              ))}
            </div>
          ) : null}
          <Input
            placeholder="Erlaubte Modelle (kommagetrennt)"
            value={allowed}
            onChange={(e) => setAllowed(e.target.value)}
          />
          {err && <p className="text-sm text-error">{err}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>Abbrechen</Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="animate-spin" />} Speichern
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function AuthDialog({
  acc,
  onClose,
  onAuthenticated,
}: {
  acc: AiAccount
  onClose: () => void
  onAuthenticated: () => Promise<void>
}) {
  const secretRef = useRef<HTMLTextAreaElement | null>(null)
  const [hasSecret, setHasSecret] = useState(false)
  const [device, setDevice] = useState<{ job_id: string; user_code: string; verification_url: string } | null>(null)
  const [claudeOAuth, setClaudeOAuth] = useState<{ job_id: string; auth_url: string } | null>(null)
  const [claudeCode, setClaudeCode] = useState("")
  const [pollState, setPollState] = useState("")
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState("")

  useEffect(() => {
    if (!device) return
    let active = true
    const timer = setInterval(async () => {
      try {
        const res = await api.aiCodexDevicePoll(device.job_id)
        if (!active) return
        if (res.status === "completed") {
          clearInterval(timer)
          await onAuthenticated()
        } else if (res.status === "error") {
          clearInterval(timer)
          setErr(res.error || "Device-Auth fehlgeschlagen")
          setPollState("")
        }
      } catch (e) {
        if (!active) return
        setErr(e instanceof Error ? e.message : "Poll-Fehler")
      }
    }, 3000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [device, onAuthenticated])

  const startDevice = async () => {
    setBusy(true)
    setErr("")
    try {
      const res = await api.aiCodexDeviceStart(acc.name)
      setDevice(res)
      setPollState("Warte auf Bestätigung im Browser …")
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Start fehlgeschlagen")
    } finally {
      setBusy(false)
    }
  }

  const startClaude = async () => {
    setBusy(true)
    setErr("")
    try {
      const res = await api.aiClaudeOAuthStart(acc.name)
      setClaudeOAuth({ job_id: res.job_id, auth_url: res.auth_url })
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Claude OAuth Start fehlgeschlagen")
    } finally {
      setBusy(false)
    }
  }

  const submitClaude = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!claudeOAuth) return
    setBusy(true)
    setErr("")
    try {
      await api.aiClaudeOAuthSubmit(claudeOAuth.job_id, claudeCode)
      await onAuthenticated()
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Claude-Code ungültig")
    } finally {
      setBusy(false)
    }
  }

  const submitImport = async (e: React.FormEvent) => {
    e.preventDefault()
    const rawSecret = secretRef.current?.value || ""
    setBusy(true)
    setErr("")
    try {
      await api.aiAuthImport(acc.tool, acc.name, rawSecret)
      await onAuthenticated()
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Import fehlgeschlagen")
    } finally {
      setBusy(false)
    }
  }

  const cliHint =
    acc.tool === "codex"
      ? `${acc.cli_cmd} login --device-auth`
      : acc.tool === "claude"
        ? `${acc.cli_cmd} auth login`
        : `${acc.cli_cmd}`

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Anmelden: {acc.cli_cmd}</DialogTitle>
          <DialogDescription>
            Zugangsdaten werden ausschließlich serverseitig (0600) gespeichert und nie wieder ausgeliefert.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {acc.tool === "codex" && (
            <div className="space-y-2 rounded-lg border p-3">
              <div className="text-xs font-medium">OpenAI Device-Auth direkt im Browser</div>
              {!device ? (
                <Button size="sm" onClick={startDevice} disabled={busy}>
                  {busy && <Loader2 className="animate-spin" />} Device-Code anfordern
                </Button>
              ) : (
                <div className="space-y-2 text-xs">
                  <div>
                    1. Öffne{" "}
                    <a
                      href={device.verification_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium underline"
                    >
                      {device.verification_url}
                    </a>
                  </div>
                  <div className="flex items-center gap-2">
                    <span>2. Code:</span>
                    <code className="rounded bg-secondary px-2 py-1 font-mono text-sm font-bold">
                      {device.user_code}
                    </code>
                  </div>
                  {pollState && (
                    <div className="flex items-center gap-1.5 text-muted-foreground">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" /> {pollState}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {acc.tool === "claude" && (
            <div className="space-y-2 rounded-lg border p-3">
              <div className="text-xs font-medium">Claude OAuth direkt im Browser</div>
              {!claudeOAuth ? (
                <Button size="sm" onClick={startClaude} disabled={busy}>
                  {busy && <Loader2 className="animate-spin" />} Login-Link erzeugen
                </Button>
              ) : (
                <form onSubmit={submitClaude} className="space-y-2 text-xs">
                  <div>
                    1. Öffne{" "}
                    <a
                      href={claudeOAuth.auth_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="break-all font-medium underline"
                    >
                      Anthropic Login öffnen
                    </a>
                  </div>
                  <Input
                    placeholder="2. Bestätigungscode hier einfügen"
                    value={claudeCode}
                    onChange={(e) => setClaudeCode(e.target.value)}
                    required
                  />
                  <Button type="submit" size="sm" disabled={busy || !claudeCode.trim()}>
                    {busy && <Loader2 className="animate-spin" />} Code absenden
                  </Button>
                </form>
              )}
            </div>
          )}

          <div className="rounded-lg border p-3 text-xs space-y-1">
            <div className="font-medium">Alternativ im Terminal:</div>
            <code className="block rounded bg-secondary px-2 py-1.5 font-mono">{cliHint}</code>
          </div>

          <form onSubmit={submitImport} className="space-y-2">
            <label className="block text-xs font-medium">
              {acc.tool === "codex"
                ? "Oder auth.json / API-Key (sk-...) einfügen:"
                : acc.tool === "claude"
                  ? "Oder .credentials.json / Setup-Token einfügen:"
                  : "Oder antigravity-oauth-token JSON einfügen:"}
            </label>
            <textarea
              ref={secretRef}
              className="min-h-24 w-full rounded-md border bg-transparent p-2 font-mono text-base sm:text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              placeholder="{ ... }"
              onChange={(e) => setHasSecret(e.target.value.trim().length > 0)}
            />
            {err && <p className="text-sm text-error">{err}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={onClose}>Schließen</Button>
              <Button type="submit" disabled={busy || !hasSecret}>
                {busy && <Loader2 className="animate-spin" />} Importieren
              </Button>
            </div>
          </form>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function AddonSettingsDialog({
  open,
  onOpenChange,
  config,
  lockedOff,
  onSaved,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  config?: AiConfig
  lockedOff: boolean
  onSaved: (next: AiConfig) => Promise<void>
}) {
  const [addonEnabled, setAddonEnabled] = useState(config?.addon_enabled ?? true)
  const [includeDefault, setIncludeDefault] = useState(config?.include_default ?? true)
  const [cacheTtl, setCacheTtl] = useState(String(config?.cache_ttl_sec ?? 60))
  const [warn5h, setWarn5h] = useState(String(config?.thresholds.warn_5h ?? 75))
  const [crit5h, setCrit5h] = useState(String(config?.thresholds.crit_5h ?? 90))
  const [warn7d, setWarn7d] = useState(String(config?.thresholds.warn_7d ?? 85))
  const [crit7d, setCrit7d] = useState(String(config?.thresholds.crit_7d ?? 95))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState("")

  useEffect(() => {
    if (!open || config) return
    let active = true
    api.aiStatus(false).then((s) => {
      if (!active) return
      if (s.config) {
        setAddonEnabled(s.config.addon_enabled)
        setIncludeDefault(s.config.include_default)
        setCacheTtl(String(s.config.cache_ttl_sec))
        setWarn5h(String(s.config.thresholds.warn_5h))
        setCrit5h(String(s.config.thresholds.crit_5h))
        setWarn7d(String(s.config.thresholds.warn_7d))
        setCrit7d(String(s.config.thresholds.crit_7d))
      } else {
        setAddonEnabled(s.enabled)
      }
    }).catch(() => {})
    return () => {
      active = false
    }
  }, [open, config])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setErr("")
    try {
      const r = await api.aiConfig({
        addon_enabled: addonEnabled,
        include_default: includeDefault,
        cache_ttl_sec: Number(cacheTtl) || 60,
        thresholds: {
          warn_5h: Number(warn5h) || 75,
          crit_5h: Number(crit5h) || 90,
          warn_7d: Number(warn7d) || 85,
          crit_7d: Number(crit7d) || 95,
        },
      })
      await onSaved(r.config)
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Fehler beim Speichern")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>KI-Konten Addon konfigurieren</DialogTitle>
          <DialogDescription>
            Schalte das Addon in {BRAND.brandName} ein/aus und passe Warnschwellen sowie Cache-Dauer an.
          </DialogDescription>
        </DialogHeader>
        {lockedOff ? (
          <p className="text-sm text-warning">
            Durch <code>ENABLE_AI_ACCOUNTS=false</code> in <code>.env</code> gesperrt.
          </p>
        ) : (
          <form onSubmit={submit} className="space-y-3">
            <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3">
              <Checkbox checked={addonEnabled} onCheckedChange={(v) => setAddonEnabled(Boolean(v))} />
              <span className="text-sm">KI-Konten-Addon in {BRAND.brandName} anzeigen</span>
            </label>
            <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3">
              <Checkbox checked={includeDefault} onCheckedChange={(v) => setIncludeDefault(Boolean(v))} />
              <span className="text-sm">Standard-Konten (`~/.claude`, `~/.codex`, `~/.gemini`) einbeziehen</span>
            </label>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <label className="space-y-1">
                <span>5h Warnung (%)</span>
                <Input type="number" min={1} max={100} value={warn5h} onChange={(e) => setWarn5h(e.target.value)} />
              </label>
              <label className="space-y-1">
                <span>5h Kritisch (%)</span>
                <Input type="number" min={1} max={100} value={crit5h} onChange={(e) => setCrit5h(e.target.value)} />
              </label>
              <label className="space-y-1">
                <span>7d Warnung (%)</span>
                <Input type="number" min={1} max={100} value={warn7d} onChange={(e) => setWarn7d(e.target.value)} />
              </label>
              <label className="space-y-1">
                <span>7d Kritisch (%)</span>
                <Input type="number" min={1} max={100} value={crit7d} onChange={(e) => setCrit7d(e.target.value)} />
              </label>
            </div>
            <label className="block space-y-1 text-xs">
              <span>API-Cache TTL (Sekunden)</span>
              <Input type="number" min={15} max={3600} value={cacheTtl} onChange={(e) => setCacheTtl(e.target.value)} />
            </label>
            {err && <p className="text-sm text-error">{err}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Abbrechen</Button>
              <Button type="submit" disabled={busy}>
                {busy && <Loader2 className="animate-spin" />} Speichern
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
