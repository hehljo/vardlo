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
import { useI18n, type TranslationKey } from "@/i18n/core"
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

type TranslateFn = (key: TranslationKey, vars?: Record<string, string | number | null | undefined>) => string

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

function sessionStatusLabel(status: string | undefined, t: TranslateFn): { text: string; variant: "default" | "secondary" | "warn" } {
  const s = (status || "").toLowerCase()
  if (s === "working" || s === "running") return { text: t("ai.sessionWorking"), variant: "default" }
  if (s === "blocked" || s === "waiting_approval") return { text: t("ai.sessionWaiting"), variant: "warn" }
  return { text: t("ai.sessionReady"), variant: "secondary" }
}

function copyText(text: string, copiedLabel: string, onDone: (msg: string) => void) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(() => onDone(copiedLabel)).catch(() => onDone(text))
  } else {
    onDone(text)
  }
}

function fmtResetDateTime(iso: string | null | undefined, intlLocale: string): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  const date = d.toLocaleDateString(intlLocale, { day: "2-digit", month: "2-digit", year: "numeric" })
  const time = d.toLocaleTimeString(intlLocale, { hour: "2-digit", minute: "2-digit" })
  return `${date} ${time}`
}

function fmtShortDate(iso: string | null | undefined, intlLocale: string): string {
  if (!iso) return "—"
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString(intlLocale, { day: "2-digit", month: "2-digit", year: "numeric" })
}

function fmtDecimal(val: number | null | undefined, intlLocale: string): string {
  if (val == null || !Number.isFinite(val)) return "—"
  return val.toLocaleString(intlLocale, { maximumFractionDigits: 1 })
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

function codexTileBadge(
  cr: CodexResetStatus | null | undefined,
  t: TranslateFn,
  intlLocale: string
): {
  text: string
  variant: "ok" | "warn" | "secondary" | "default"
  title: string
} | null {
  if (!cr?.available) return null
  const probs = cr.probabilities ? `24h: ${cr.probabilities.h24}% · 48h: ${cr.probabilities.h48}%` : ""
  if (cr.signal?.active_watch) {
    const targetFmt = fmtResetDateTime(cr.signal.watch_target_at, intlLocale)
    const label = targetFmt || cr.signal.watch_window_label || t("ai.resetSoon")
    return {
      text: t("ai.resetPrefix", { label }),
      variant: "ok",
      title: t("ai.codexWatchTitle", { label, probs: probs ? ` · ${probs}` : "" }),
    }
  }
  const lastFmt = fmtResetDateTime(cr.last_reset_at, intlLocale)
  if (!lastFmt) return null
  return {
    text: t("ai.resetPrefix", { label: lastFmt }),
    variant: cr.service_status?.degraded ? "warn" : "secondary",
    title: t("ai.codexLastTitle", { last: lastFmt, probs: probs ? ` · ${probs}` : "" }),
  }
}

function claudeTileBadge(
  cr: ClaudeResetStatus | null | undefined,
  t: TranslateFn,
  intlLocale: string
): {
  text: string
  variant: "ok" | "secondary"
  title: string
} | null {
  if (!cr?.available) return null
  const activeBanked = cr.banked_resets?.find((b) => b.active)
  const lastFmt = fmtResetDateTime(cr.last_reset_at, intlLocale)
  const daysStr = cr.days_since_last_reset != null
    ? t("ai.daysAgoParen", { days: fmtDecimal(cr.days_since_last_reset, intlLocale) })
    : ""
  if (activeBanked?.usable_until) {
    const untilFmt = fmtResetDateTime(activeBanked.usable_until, intlLocale) || fmtShortDate(activeBanked.usable_until, intlLocale)
    return {
      text: t("ai.claudeCreditsShort", { until: untilFmt }),
      variant: "ok",
      title: t("ai.claudeCreditsTitle", {
        until: untilFmt,
        scope: activeBanked.scope ? `, ${activeBanked.scope}` : "",
        last: lastFmt ? t("ai.claudeLastResetSub", { last: lastFmt }) : "",
      }),
    }
  }
  if (!lastFmt) return null
  return {
    text: t("ai.resetPrefix", { label: lastFmt }),
    variant: "secondary",
    title: t("ai.claudeLastTitle", { last: lastFmt, days: daysStr }),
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
  const { t, intlLocale } = useI18n()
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
          if (active) setErr(e instanceof Error ? e.message : t("common.loadError"))
        })
    }
    runFetch()
    const timer = setInterval(runFetch, 60000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [t])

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
          <span>{t("ai.title")}</span>
          {(data?.sessions?.length ?? 0) > 0 && (
            <Badge variant="secondary" className="tabular-nums">
              {t("ai.activeSessionsBadge", { count: data!.sessions!.length })}
            </Badge>
          )}
          <ChevronRight className="ml-auto h-4 w-4 text-muted-foreground" />
        </CardTitle>
        <CardDescription>
          {t("ai.tileDesc")}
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
                        aria-label={t("ai.prevAccount", { tool: TOOL_LABEL[tool] })}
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
                        aria-label={t("ai.nextAccount", { tool: TOOL_LABEL[tool] })}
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
                            title={t("ai.copyStartCmdTitle", { cmd: shown.start_cmd })}
                            aria-label={t("ai.copyStartCmdAria", { tool: TOOL_LABEL[tool], name: shown.name })}
                            onClick={(e) => {
                              e.stopPropagation()
                              const key = `${tool}:${shown.name}`
                              copyText(shown.start_cmd, t("common.commandCopied"), () => {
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
                          label={t("ai.limit5h")}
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
                          label={t("ai.limit7d")}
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
                    <p className="text-xs text-muted-foreground">{t("ai.noProfileYet")}</p>
                  )}
                  {tool === "codex" && data.codex_reset?.available && (
                    <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-border/60 pt-1.5">
                      <div className="flex flex-wrap items-center gap-1">
                        {(() => {
                          const rb = codexTileBadge(data.codex_reset, t, intlLocale)
                          if (!rb) return null
                          return (
                            <Badge variant={rb.variant} title={rb.title} className="tabular-nums">
                              {rb.text}
                            </Badge>
                          )
                        })()}
                        {data.codex_reset.service_status?.degraded && (
                          <Badge variant="warn">{t("ai.openaiOutage")}</Badge>
                        )}
                      </div>
                      <a
                        href={safeHref(data.codex_reset.source) || BRAND.externalSources.codexReset}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="ml-auto text-xs text-muted-foreground underline decoration-dotted hover:text-foreground"
                      >
                        {t("ai.dataCodexSource")}
                      </a>
                    </div>
                  )}
                  {tool === "claude" && data.claude_reset?.available && (
                    <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-border/60 pt-1.5">
                      <div className="flex flex-wrap items-center gap-1">
                        {(() => {
                          const cb = claudeTileBadge(data.claude_reset, t, intlLocale)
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
                        {t("ai.dataClaudeSource")}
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
  const { t } = useI18n()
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
      setErr(e instanceof Error ? e.message : t("common.fetchFailed"))
    } finally {
      setBusy(false)
    }
  }, [onAddonChange, t])

  useEffect(() => {
    let active = true
    api.aiStatus(false)
      .then((res) => {
        if (!active) return
        setData(res)
        onAddonChange({ aiAccounts: { enabled: res.enabled, lockedOff: res.lockedOff } })
      })
      .catch((e) => {
        if (active) setErr(e instanceof Error ? e.message : t("common.fetchFailed"))
      })
      .finally(() => {
        if (active) setBusy(false)
      })
    return () => {
      active = false
    }
  }, [onAddonChange, t])

  const th = data?.config?.thresholds ?? { warn_5h: 75, crit_5h: 90, warn_7d: 85, crit_7d: 95 }
  const visibleTools = filter === "all" ? TOOL_ORDER : [filter]
  const visibleSessions = (data?.sessions || []).filter((s) => filter === "all" || s.tool === filter)
  const disabledTotal = TOOL_ORDER.reduce(
    (sum, tool) => sum + (data?.tools[tool] || []).filter((a) => !a.enabled).length,
    0
  )

  const toggleAccountEnabled = async (acc: AiAccount) => {
    setErr("")
    try {
      await api.aiUpdateProfile(acc.tool, acc.name, { enabled: !acc.enabled })
      notify(acc.enabled ? t("ai.accountHidden", { name: acc.name }) : t("ai.accountEnabled", { name: acc.name }))
      await load(true)
    } catch (e) {
      setErr(e instanceof Error ? e.message : t("ai.statusChangeFailed"))
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold">{t("ai.title")}</h1>
          <p className="text-xs text-muted-foreground">
            {t("ai.subtitle")}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)}>
            <SlidersHorizontal /> {t("ai.settingsButton")}
          </Button>
          <Button variant="outline" size="sm" onClick={() => setCreateOpen(true)}>
            <Plus /> {t("ai.addAccountButton")}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => load(true)} disabled={busy}>
            <RefreshCw className={cn(busy && "animate-spin")} /> {t("common.live")}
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
              {t("ai.addonDisabledDesc")}
            </p>
            {!data.lockedOff && (
              <Button size="sm" onClick={() => setSettingsOpen(true)}>
                <SlidersHorizontal /> {t("ai.addonConfigure")}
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
              {t("ai.filterAll")}
            </Button>
            {TOOL_ORDER.map((tool) => {
              const activeCount = (data.tools[tool] || []).filter((a) => a.enabled).length
              return (
                <Button
                  key={tool}
                  size="sm"
                  variant={filter === tool ? "default" : "outline"}
                  onClick={() => setFilter(tool)}
                >
                  {TOOL_LABEL[tool]} ({activeCount})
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
                {showDisabled ? t("ai.hideDisabled") : t("ai.showDisabled", { count: disabledTotal })}
              </Button>
            )}
          </div>

          <CollapsibleCard
            id="ai.recommended"
            title={<><Terminal className="h-4 w-4" /> {t("ai.recommendedTitle")}</>}
            description={t("ai.recommendedDesc")}
            contentClassName="grid gap-2 sm:grid-cols-3"
          >
            {TOOL_ORDER.map((tool) => {
              const rec = data.recommendations[tool]
              return (
                <div key={tool} className="min-w-0 rounded-lg border p-2.5 space-y-1.5">
                  <div className="text-xs font-semibold">{TOOL_LABEL[tool]}</div>
                  {rec ? (
                    <>
                      <div className="text-xs text-muted-foreground">
                        <span className="font-medium text-foreground">{rec.name}</span> · 5h {Math.round(rec.used_5h)}% · 7d {Math.round(rec.used_7d)}%
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        className="w-full max-w-full min-w-0 justify-start font-mono text-xs"
                        onClick={() => copyText(rec.start_cmd, t("common.commandCopied"), notify)}
                      >
                        <Copy /> <span className="min-w-0 truncate">{rec.start_cmd}</span>
                      </Button>
                    </>
                  ) : (
                    <div className="text-xs text-muted-foreground">{t("ai.noFreeAccount")}</div>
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
                        {t("ai.dataCodexSource")} <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    {tool === "claude" && data.claude_reset && (
                      <a
                        href={safeHref(data.claude_reset.source) || BRAND.externalSources.claudeReset}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 underline decoration-dotted hover:text-foreground"
                      >
                        {t("ai.dataClaudeSource")} <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    <span>
                      {enabledAccs.length} {enabledAccs.length === 1 ? t("ai.accountSingular") : t("ai.accountPlural")}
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
                        ? t("ai.allHiddenForTool", { tool: TOOL_LABEL[tool] })
                        : t("ai.noneForTool", { tool: TOOL_LABEL[tool] })}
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
                        onCopy={(txt) => copyText(txt, t("common.commandCopied"), notify)}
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
            notify(t("ai.profileCreated"))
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
            notify(t("ai.profileSaved"))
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
            notify(t("ai.authSaved"))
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
            notify(t("ai.herdrStarted", { pane: res.pane_id }))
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
            notify(t("ai.settingsSaved"))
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
  const { t } = useI18n()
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
              {acc.running_sessions?.length
                ? t("ai.activeSessionsBadge", { count: acc.running_sessions.length })
                : t("ai.currentSession")}
            </Badge>
          )}
          {acc.plan && <Badge variant="outline">{acc.plan}</Badge>}
          {acc.available_reset_credits != null && acc.available_reset_credits > 0 && (
            <Badge variant="ok">{t("ai.resetCredits", { count: acc.available_reset_credits })}</Badge>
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
                label={t("ai.limit5hFull")}
                usedMb={Math.round(pool["5h"].used_percent)}
                totalMb={100}
                warn={thresholds.warn_5h}
                crit={thresholds.crit_5h}
                hint={t("ai.resetPrefix", { label: pool["5h"].reset_label })}
                unit="percent"
              />
            )}
            {pool.weekly && (
              <Meter
                label={t("ai.limit7dFull")}
                usedMb={Math.round(pool.weekly.used_percent)}
                totalMb={100}
                warn={thresholds.warn_7d}
                crit={thresholds.crit_7d}
                hint={t("ai.resetPrefix", { label: pool.weekly.reset_label })}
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
              {t("ai.defaultModelLabel")} <span className="font-mono text-foreground">{acc.default_model}</span>
              {acc.default_effort ? ` (${acc.default_effort})` : ""}
            </span>
          )}
          {acc.credit_balance != null && <span>{t("ai.creditsLabel", { amount: String(acc.credit_balance) })}</span>}
          {acc.available_reset_credits != null && (
            <span>
              {t("ai.resetCredits", { count: acc.available_reset_credits })}
            </span>
          )}
        </div>
      )}

      {(acc.running_sessions?.length ?? 0) > 0 && (
        <div className="flex flex-wrap gap-1.5 text-xs">
          {acc.running_sessions!.map((s) => {
            const st = sessionStatusLabel(s.status, t)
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
        <Button variant="outline" size="sm" onClick={() => onCopy(acc.start_cmd)} aria-label={t("ai.copyAccountStartCmdAria", { name: acc.name })}>
          <Copy /> {t("ai.startCommandBtn")}
        </Button>
        {herdrAvailable && acc.enabled && (
          <Button variant="outline" size="sm" onClick={onStartHerdr} aria-label={t("ai.startInHerdrAria", { name: acc.name })}>
            <Play /> {t("ai.startInHerdr")}
          </Button>
        )}
        <Button variant="outline" size="sm" onClick={onEdit} aria-label={t("ai.configureAccountAria", { name: acc.name })}>
          <Settings2 /> {t("common.configure")}
        </Button>
        <Button variant="outline" size="sm" onClick={onAuth} aria-label={t("ai.loginAccountAria", { name: acc.name })}>
          <KeyRound /> {t("ai.loginTokenBtn")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={onToggleEnabled}
          aria-label={t("ai.toggleAccountAria", { name: acc.name, action: acc.enabled ? t("ai.hideAccountBtn") : t("ai.enableAccountBtn") })}
        >
          {acc.enabled ? <><EyeOff /> {t("ai.hideAccountBtn")}</> : <><Eye /> {t("ai.enableAccountBtn")}</>}
        </Button>
      </div>
    </CollapsibleCard>
  )
}

function surfaceBadge(status: string, t: TranslateFn): { label: string; variant: "ok" | "warn" | "destructive" | "secondary" } {
  const s = status.toLowerCase()
  if (s === "operational") return { label: t("ai.surfaceOk"), variant: "ok" }
  if (s === "degraded_performance") return { label: t("ai.surfaceDegraded"), variant: "warn" }
  if (s === "partial_outage") return { label: t("ai.surfacePartial"), variant: "warn" }
  if (s === "major_outage") return { label: t("ai.surfaceMajor"), variant: "destructive" }
  if (s === "under_maintenance") return { label: t("ai.surfaceMaintenance"), variant: "secondary" }
  return { label: status, variant: "secondary" }
}

function confidenceLabel(conf: string | undefined, t: TranslateFn): string {
  if (conf === "high") return t("ai.confHigh")
  if (conf === "medium") return t("ai.confMedium")
  if (conf === "low") return t("ai.confLow")
  return conf || "—"
}

function signalStateLabel(state: string | undefined, t: TranslateFn): string {
  if (state === "QUIET") return t("ai.signalQuiet")
  if (state === "TEASE") return t("ai.signalTease")
  if (state === "UNCLEAR") return t("ai.signalUnclear")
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
  const { t } = useI18n()
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
      <span className="text-warning">
        {t("ai.trackerOffline")}{error ? `: ${error}` : "."}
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
  const { t } = useI18n()
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 text-xs text-muted-foreground">
      <span>
        {updatedFmt ? t("ai.sourceUpdatedAt", { date: updatedFmt }) : fallbackText}
        {stale ? t("ai.cacheFallback") : ""}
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
  const { t } = useI18n()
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
          aria-label={t("ai.openEventSourceAria", { date: ariaDate })}
          className="inline-flex shrink-0 items-center gap-1 text-muted-foreground underline decoration-dotted hover:text-foreground"
        >
          {t("ai.evidence")} <ExternalLink className="h-3 w-3" />
        </a>
      )}
    </div>
  )
}

function CodexResetCard({ resetData }: { resetData: CodexResetStatus }) {
  const { t, intlLocale } = useI18n()
  const [showAllTimeline, setShowAllTimeline] = useState(false)
  const sourceHref = safeHref(resetData.source) || BRAND.externalSources.codexReset
  const badge = codexTileBadge(resetData, t, intlLocale)
  const degraded = Boolean(resetData.service_status?.degraded)
  const lastFmt = fmtResetDateTime(resetData.last_reset_at, intlLocale)
  const updatedFmt = fmtResetDateTime(resetData.updated_at || resetData.fetched_at, intlLocale)
  const alert = resetData.signal?.latest_alert
  const alertUrl = safeHref(alert?.url)
  const incidentUrl = safeHref(resetData.service_status?.active_incident?.url)
  const events = resetData.timeline || []
  const shownEvents = showAllTimeline ? events : events.slice(0, 4)

  const ageStr = resetData.age_days === 0
    ? t("ai.todayParen")
    : resetData.age_days != null
      ? t("ai.daysAgoShortParen", { days: resetData.age_days })
      : ""

  const descParts = [
    lastFmt ? t("ai.codexResetLast", { last: lastFmt, age: ageStr }) : null,
    resetData.time_window?.label ? t("ai.codexResetWindow", { label: resetData.time_window.label, tz: resetData.time_window.timezone }) : null,
    resetData.confidence ? t("ai.codexResetConfidence", { conf: confidenceLabel(resetData.confidence, t) }) : null,
  ].filter(Boolean)

  return (
    <CollapsibleCard
      id="ai.codex_reset"
      headerClassName="pb-2"
      contentClassName="space-y-3"
      title={(
        <>
          <Globe className="h-4 w-4" />
          <span>{t("ai.codexResetTitle")}</span>
          {resetData.available && (
            <Badge variant={degraded ? "warn" : "ok"}>
              {degraded ? t("ai.openaiOutage") : t("ai.codexOperational")}
            </Badge>
          )}
          {badge && (
            <Badge variant={badge.variant} className="tabular-nums">
              {badge.text}
            </Badge>
          )}
        </>
      )}
      description={descParts.length > 0 ? descParts.join(" · ") : t("ai.codexResetDescFallback")}
    >
      {!resetData.available ? (
        <ResetOfflineNotice
          sourceHref={sourceHref}
          sourceLabel={t("ai.dataCodexSource")}
          error={resetData.error}
        />
      ) : (
        <>
          {resetData.signal?.active_watch && (
            <div className="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs space-y-1">
              <div className="font-semibold text-success">
                {t("ai.codexActiveWatch")}{resetData.signal.watch_window_label ? ` (${resetData.signal.watch_window_label})` : ""}
              </div>
              {alert?.summary && <p className="text-foreground">{alert.summary}</p>}
            </div>
          )}

          {resetData.probabilities && (
            <div className="grid gap-3 sm:grid-cols-2">
              {[
                { label: t("ai.codexChance24"), pct: resetData.probabilities.h24, range: resetData.probabilities.range_24h },
                { label: t("ai.codexChance48"), pct: resetData.probabilities.h48, range: resetData.probabilities.range_48h },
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
                      {item.range ? t("ai.codexRange", { low: item.range[0], high: item.range[1] }) : t("ai.codexHistoricModel")}
                    </span>
                    {resetData.cadence?.recent_median_days != null && (
                      <span>{t("ai.codexMedian", { days: fmtDecimal(resetData.cadence.recent_median_days, intlLocale) })}</span>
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
                  {t("ai.codexSignalStatus")} <span className="text-foreground">{signalStateLabel(resetData.signal?.state, t)}</span>
                </span>
                {resetData.wait_comparison && (
                  <span className="text-muted-foreground tabular-nums">
                    {t("ai.codexWaitComparison", {
                      wait: fmtDecimal(resetData.wait_comparison.wait_days, intlLocale),
                      med: fmtDecimal(resetData.wait_comparison.median_days, intlLocale),
                      mean: fmtDecimal(resetData.wait_comparison.mean_days, intlLocale),
                    })}
                  </span>
                )}
              </div>
              {alert && (
                <div className="flex flex-wrap items-start justify-between gap-2 text-muted-foreground">
                  <span className="min-w-0">
                    {alert.observation_message || alert.summary}
                    {alert.observed_at && ` (${fmtResetDateTime(alert.observed_at, intlLocale) || ""})`}
                  </span>
                  {alertUrl && (
                    <a
                      href={alertUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex shrink-0 items-center gap-1 text-foreground underline decoration-dotted"
                    >
                      {t("ai.source")} <ExternalLink className="h-3 w-3" />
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
                  {t("ai.codexServicesTitle")}
                </span>
                <span className="text-xs text-muted-foreground">
                  {resetData.service_status.description || (degraded ? t("ai.codexDegraded") : t("ai.codexAllOperational"))}
                </span>
              </div>
              {resetData.service_status.active_incident && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-warning/10 px-2.5 py-1.5 text-xs text-warning">
                  <span>{t("ai.codexIncident", { name: resetData.service_status.active_incident.name })}</span>
                  {incidentUrl && (
                    <a
                      href={incidentUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 underline"
                    >
                      {t("ai.statusLink")} <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
              )}
              {resetData.service_status.surfaces.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {resetData.service_status.surfaces.map((sf) => {
                    const st = surfaceBadge(sf.status, t)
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
                <span className="text-xs font-medium text-muted-foreground">{t("ai.recentResetEvents")}</span>
                {events.length > 4 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowAllTimeline((v) => !v)}
                  >
                    {showAllTimeline ? t("ai.showLess") : t("ai.showAllCount", { count: events.length })}
                  </Button>
                )}
              </div>
              <div className="space-y-1.5">
                {shownEvents.map((ev) => {
                  const isBanked = ev.banked_grant || ev.group === "credits"
                  return (
                    <ResetTimelineRow
                      key={ev.id}
                      dateLabel={fmtShortDate(ev.observed_at || ev.announced_at || ev.date, intlLocale)}
                      badgeLabel={isBanked ? t("ai.badgeResetCredits") : t("ai.badgeGlobalReset")}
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
            fallbackText={t("ai.liveForecast")}
            stale={resetData.stale}
            sourceHref={sourceHref}
            sourceLabel={t("ai.dataCodexSource")}
          />
        </>
      )}
    </CollapsibleCard>
  )
}

function ClaudeResetCard({ resetData }: { resetData: ClaudeResetStatus }) {
  const { t, intlLocale } = useI18n()
  const [showAllTimeline, setShowAllTimeline] = useState(false)
  const sourceHref = safeHref(resetData.source) || BRAND.externalSources.claudeReset
  const badge = claudeTileBadge(resetData, t, intlLocale)
  const lastFmt = fmtResetDateTime(resetData.last_reset_at, intlLocale)
  const allUsersFmt = fmtShortDate(resetData.last_reset_all_users_at, intlLocale)
  const fetchedFmt = fmtResetDateTime(resetData.fetched_at, intlLocale)
  const activeBanked = (resetData.banked_resets || []).filter((b) => b.active)
  const events = resetData.timeline || []
  const shownEvents = showAllTimeline ? events : events.slice(0, 4)

  const descParts = [
    lastFmt
      ? `${t("ai.codexResetLast", {
          last: lastFmt,
          age: resetData.days_since_last_reset != null
            ? t("ai.daysAgoParen", { days: fmtDecimal(resetData.days_since_last_reset, intlLocale) })
            : "",
        })}`
      : null,
    resetData.last_reset_all_users_at ? t("ai.claudeResetAllUsers", { date: allUsersFmt }) : null,
    resetData.stats?.mean_gap_days != null
      ? t("ai.claudeResetMeanGap", { days: fmtDecimal(resetData.stats.mean_gap_days, intlLocale) })
      : null,
  ].filter(Boolean)

  return (
    <CollapsibleCard
      id="ai.claude_reset"
      headerClassName="pb-2"
      contentClassName="space-y-3"
      title={(
        <>
          <Globe className="h-4 w-4" />
          <span>{t("ai.claudeResetTitle")}</span>
          {badge && (
            <Badge variant={badge.variant} className="tabular-nums">
              {badge.text}
            </Badge>
          )}
        </>
      )}
      description={descParts.length > 0 ? descParts.join(" · ") : t("ai.claudeResetDescFallback")}
    >
      {!resetData.available ? (
        <ResetOfflineNotice
          sourceHref={sourceHref}
          sourceLabel={t("ai.dataClaudeSource")}
          error={resetData.error}
        />
      ) : (
        <>
          {activeBanked.map((b) => {
            const bUrl = safeHref(b.url)
            const untilFmt = fmtResetDateTime(b.usable_until, intlLocale) || fmtShortDate(b.usable_until, intlLocale)
            return (
              <div
                key={b.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="font-semibold text-success">
                    {t("ai.claudeBankedAvailable", { until: untilFmt })}
                  </div>
                  <div className="text-foreground">
                    {b.scope ? t("ai.claudeBankedEligible", { scope: b.scope }) : ""}
                    {t("ai.claudeBankedGranted", { date: fmtShortDate(b.date, intlLocale) })}
                  </div>
                </div>
                {bUrl && (
                  <a
                    href={bUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex shrink-0 items-center gap-1 font-medium text-foreground underline decoration-dotted"
                  >
                    {t("ai.announcement")} <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            )
          })}

          {resetData.stats && (
            <div className="grid gap-2.5 sm:grid-cols-3 text-xs">
              <div className="rounded-lg border p-2.5 space-y-0.5">
                <div className="text-muted-foreground">{t("ai.statLastReset")}</div>
                <div className="font-semibold tabular-nums">
                  {resetData.days_since_last_reset != null
                    ? t("ai.daysAgo", { days: fmtDecimal(resetData.days_since_last_reset, intlLocale) })
                    : "—"}
                </div>
                <div className="text-muted-foreground tabular-nums">
                  {lastFmt || "—"}{resetData.last_reset_scope ? ` · ${resetData.last_reset_scope}` : ""}
                </div>
              </div>
              <div className="rounded-lg border p-2.5 space-y-0.5">
                <div className="text-muted-foreground">{t("ai.statRecordedResets")}</div>
                <div className="font-semibold tabular-nums">
                  {t("ai.statResetsCount", { count: resetData.stats.reset_count ?? "—" })}
                  {resetData.stats.banked_reset_count != null
                    ? t("ai.statBankedCount", { count: resetData.stats.banked_reset_count })
                    : ""}
                </div>
                <div className="text-muted-foreground tabular-nums">
                  {resetData.stats.policy_change_count != null
                    ? t("ai.statPolicyCount", { count: resetData.stats.policy_change_count })
                    : t("ai.statSinceStart")}
                </div>
              </div>
              <div className="rounded-lg border p-2.5 space-y-0.5">
                <div className="text-muted-foreground">{t("ai.statGaps")}</div>
                <div className="font-semibold tabular-nums">
                  {t("ai.statMeanGap", { days: fmtDecimal(resetData.stats.mean_gap_days, intlLocale) })}
                </div>
                <div className="text-muted-foreground tabular-nums">
                  {t("ai.statLongestGap", { days: fmtDecimal(resetData.stats.longest_gap_days, intlLocale) })}
                </div>
              </div>
            </div>
          )}

          {shownEvents.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">{t("ai.recentClaudeEvents")}</span>
                {events.length > 4 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowAllTimeline((v) => !v)}
                  >
                    {showAllTimeline ? t("ai.showLess") : t("ai.showAllCount", { count: events.length })}
                  </Button>
                )}
              </div>
              <div className="space-y-1.5">
                {shownEvents.map((ev) => {
                  const isPolicy = ev.kind === "policy"
                  const isBanked = ev.reset_type === "banked"
                  const badgeLabel = isPolicy
                    ? t("ai.badgePolicyChange")
                    : isBanked
                      ? t("ai.badgeResetCredits")
                      : t("ai.badgeGlobalReset")
                  const badgeVariant = isPolicy ? "outline" : isBanked ? "ok" : "secondary"
                  const extras = [
                    ev.scope || null,
                    ev.verification === "provisional" ? t("ai.provisional") : null,
                  ].filter((x): x is string => Boolean(x))
                  const meta = [
                    ev.account ? `@${ev.account}` : null,
                    ev.usable_until ? t("ai.untilDate", { date: fmtShortDate(ev.usable_until, intlLocale) }) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                  return (
                    <ResetTimelineRow
                      key={ev.id}
                      dateLabel={fmtShortDate(ev.date, intlLocale)}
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
            fallbackText={t("ai.liveCatalog")}
            stale={resetData.stale}
            sourceHref={sourceHref}
            sourceLabel={t("ai.dataClaudeSource")}
          />
        </>
      )}
    </CollapsibleCard>
  )
}

function RunningSessionsCard({ sessions }: { sessions: AiSession[] }) {
  const { t } = useI18n()
  return (
    <CollapsibleCard
      id="ai.sessions"
      headerClassName="pb-2"
      contentClassName="space-y-1.5"
      title={<><Terminal className="h-4 w-4" /> {t("ai.sessionsTitle", { count: sessions.length })}</>}
      description={t("ai.sessionsDesc")}
    >
      {sessions.map((s) => {
        const st = sessionStatusLabel(s.status, t)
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
  const { t } = useI18n()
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
      setErr(ex instanceof Error ? ex.message : t("ai.startFailed"))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={() => onClose()}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("ai.herdrStartTitle", { tool: TOOL_LABEL[acc.tool], name: acc.name })}</DialogTitle>
          <DialogDescription>
            {t("ai.herdrStartDesc")} <span className="font-mono">{acc.cli_cmd}</span>.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">{t("ai.herdrCwdLabel")}</label>
            <Input value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder={t("ai.herdrCwdPlaceholder")} required />
          </div>
          {workspaces.length > 0 && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">{t("ai.herdrWorkspaceLabel")}</label>
              <select
                value={workspaceId}
                onChange={(e) => setWorkspaceId(e.target.value)}
                className="h-9 w-full rounded-md border bg-background px-2.5 text-sm"
              >
                {workspaces.map((w) => (
                  <option key={w.workspace_id} value={w.workspace_id}>
                    {w.label} ({w.workspace_id}){w.focused ? ` · ${t("common.activeLower")}` : ""}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">{t("ai.herdrModelLabel")}</label>
              <Input value={model} onChange={(e) => setModel(e.target.value)} placeholder={t("ai.herdrDefaultPlaceholder")} />
            </div>
            {acc.tool !== "codex" && (
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">{t("ai.herdrEffortLabel")}</label>
                <Input value={effort} onChange={(e) => setEffort(e.target.value)} placeholder={t("ai.herdrDefaultPlaceholder")} />
              </div>
            )}
          </div>
          {err && <p className="text-xs text-error">{err}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="animate-spin" />} {t("ai.herdrOpenAndStart")}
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
  const { t } = useI18n()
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
      setErr(e instanceof Error ? e.message : t("ai.createError"))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("ai.createTitle")}</DialogTitle>
          <DialogDescription>
            {t("ai.createDesc")}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {TOOL_ORDER.map((toolKey) => (
              <Button
                key={toolKey}
                type="button"
                size="sm"
                variant={tool === toolKey ? "default" : "outline"}
                onClick={() => setTool(toolKey)}
              >
                {TOOL_LABEL[toolKey]}
              </Button>
            ))}
          </div>
          <Input
            placeholder={t("ai.createNamePlaceholder")}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
          <Input
            placeholder={t("ai.createNotePlaceholder")}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              placeholder={t("ai.createModelPlaceholder")}
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
            <Input
              placeholder={t("ai.createEffortPlaceholder")}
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
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="animate-spin" />} {t("ai.createSubmit")}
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
  const { t } = useI18n()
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
      setErr(e instanceof Error ? e.message : t("common.saveFailed"))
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
            {t("ai.editDesc")}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3">
            <Checkbox checked={enabled} onCheckedChange={(v) => setEnabled(Boolean(v))} />
            <span className="text-sm">{t("ai.editActiveLabel")}</span>
          </label>
          <Input placeholder={t("ai.editNotePlaceholder")} value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="grid gap-2 sm:grid-cols-2">
            <Input placeholder={t("ai.editModelPlaceholder")} value={model} onChange={(e) => setModel(e.target.value)} />
            <Input placeholder={t("ai.editEffortPlaceholder")} value={effort} onChange={(e) => setEffort(e.target.value)} />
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
            placeholder={t("ai.editAllowedPlaceholder")}
            value={allowed}
            onChange={(e) => setAllowed(e.target.value)}
          />
          {err && <p className="text-sm text-error">{err}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="animate-spin" />} {t("common.save")}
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
  const { t } = useI18n()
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
          setErr(res.error || t("ai.authDeviceFailed"))
          setPollState("")
        }
      } catch (e) {
        if (!active) return
        setErr(e instanceof Error ? e.message : t("ai.authPollError"))
      }
    }, 3000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [device, onAuthenticated, t])

  const startDevice = async () => {
    setBusy(true)
    setErr("")
    try {
      const res = await api.aiCodexDeviceStart(acc.name)
      setDevice(res)
      setPollState(t("ai.authWaitBrowser"))
    } catch (e) {
      setErr(e instanceof Error ? e.message : t("ai.startFailed"))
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
      setErr(e instanceof Error ? e.message : t("ai.authClaudeStartFailed"))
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
      setErr(e instanceof Error ? e.message : t("ai.authClaudeCodeInvalid"))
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
      setErr(e instanceof Error ? e.message : t("ai.authImportFailed"))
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
          <DialogTitle>{t("ai.authTitle", { cmd: acc.cli_cmd })}</DialogTitle>
          <DialogDescription>
            {t("ai.authDesc")}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {acc.tool === "codex" && (
            <div className="space-y-2 rounded-lg border p-3">
              <div className="text-xs font-medium">{t("ai.authOpenAiHeading")}</div>
              {!device ? (
                <Button size="sm" onClick={startDevice} disabled={busy}>
                  {busy && <Loader2 className="animate-spin" />} {t("ai.authRequestCode")}
                </Button>
              ) : (
                <div className="space-y-2 text-xs">
                  <div>
                    {t("ai.authStep1Open")}{" "}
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
                    <span>{t("ai.authStep2Code")}</span>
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
              <div className="text-xs font-medium">{t("ai.authClaudeHeading")}</div>
              {!claudeOAuth ? (
                <Button size="sm" onClick={startClaude} disabled={busy}>
                  {busy && <Loader2 className="animate-spin" />} {t("ai.authGenerateLink")}
                </Button>
              ) : (
                <form onSubmit={submitClaude} className="space-y-2 text-xs">
                  <div>
                    {t("ai.authStep1Open")}{" "}
                    <a
                      href={claudeOAuth.auth_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="break-all font-medium underline"
                    >
                      {t("ai.authOpenAnthropic")}
                    </a>
                  </div>
                  <Input
                    placeholder={t("ai.authPasteCodePlaceholder")}
                    value={claudeCode}
                    onChange={(e) => setClaudeCode(e.target.value)}
                    required
                  />
                  <Button type="submit" size="sm" disabled={busy || !claudeCode.trim()}>
                    {busy && <Loader2 className="animate-spin" />} {t("ai.authSubmitCode")}
                  </Button>
                </form>
              )}
            </div>
          )}

          <div className="rounded-lg border p-3 text-xs space-y-1">
            <div className="font-medium">{t("ai.authTerminalAlt")}</div>
            <code className="block rounded bg-secondary px-2 py-1.5 font-mono">{cliHint}</code>
          </div>

          <form onSubmit={submitImport} className="space-y-2">
            <label className="block text-xs font-medium">
              {acc.tool === "codex"
                ? t("ai.authImportCodexLabel")
                : acc.tool === "claude"
                  ? t("ai.authImportClaudeLabel")
                  : t("ai.authImportAgyLabel")}
            </label>
            <textarea
              ref={secretRef}
              className="min-h-24 w-full rounded-md border bg-transparent p-2 font-mono text-base sm:text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              placeholder={"{ ... }"}
              onChange={(e) => setHasSecret(e.target.value.trim().length > 0)}
            />
            {err && <p className="text-sm text-error">{err}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={onClose}>{t("common.close")}</Button>
              <Button type="submit" disabled={busy || !hasSecret}>
                {busy && <Loader2 className="animate-spin" />} {t("ai.authImportBtn")}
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
  const { t } = useI18n()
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
      setErr(e instanceof Error ? e.message : t("common.saveFailed"))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("ai.addonTitle")}</DialogTitle>
          <DialogDescription>
            {t("ai.addonDesc", { brand: BRAND.brandName })}
          </DialogDescription>
        </DialogHeader>
        {lockedOff ? (
          <p className="text-sm text-warning">
            {t("ai.addonLockedPre")} <code>{"ENABLE_AI_ACCOUNTS=false"}</code> {t("ai.addonLockedMid")} <code>{".env"}</code> {t("ai.addonLockedPost")}
          </p>
        ) : (
          <form onSubmit={submit} className="space-y-3">
            <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3">
              <Checkbox checked={addonEnabled} onCheckedChange={(v) => setAddonEnabled(Boolean(v))} />
              <span className="text-sm">{t("ai.addonShowInBrand", { brand: BRAND.brandName })}</span>
            </label>
            <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3">
              <Checkbox checked={includeDefault} onCheckedChange={(v) => setIncludeDefault(Boolean(v))} />
              <span className="text-sm">{t("ai.addonIncludeDefault")}</span>
            </label>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <label className="space-y-1">
                <span>{t("ai.addonWarn5h")}</span>
                <Input type="number" min={1} max={100} value={warn5h} onChange={(e) => setWarn5h(e.target.value)} />
              </label>
              <label className="space-y-1">
                <span>{t("ai.addonCrit5h")}</span>
                <Input type="number" min={1} max={100} value={crit5h} onChange={(e) => setCrit5h(e.target.value)} />
              </label>
              <label className="space-y-1">
                <span>{t("ai.addonWarn7d")}</span>
                <Input type="number" min={1} max={100} value={warn7d} onChange={(e) => setWarn7d(e.target.value)} />
              </label>
              <label className="space-y-1">
                <span>{t("ai.addonCrit7d")}</span>
                <Input type="number" min={1} max={100} value={crit7d} onChange={(e) => setCrit7d(e.target.value)} />
              </label>
            </div>
            <label className="block space-y-1 text-xs">
              <span>{t("ai.addonCacheTtl")}</span>
              <Input type="number" min={15} max={3600} value={cacheTtl} onChange={(e) => setCacheTtl(e.target.value)} />
            </label>
            {err && <p className="text-sm text-error">{err}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
              <Button type="submit" disabled={busy}>
                {busy && <Loader2 className="animate-spin" />} {t("common.save")}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
