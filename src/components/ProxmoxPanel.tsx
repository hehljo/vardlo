import { useCallback, useEffect, useState } from "react"
import {
  api,
  fmtMb,
  type AddonState,
  type ProxmoxAddonState,
  type ProxmoxApp,
  type ProxmoxAppsResponse,
  type ProxmoxGuest,
  type ProxmoxStatusResponse,
  type ProxmoxTileData,
} from "@/lib/api"
import { useI18n } from "@/i18n/core"
import { cn } from "@/lib/utils"
import { BRAND } from "@/lib/brand"
import { CollapsibleCard } from "@/components/CollapsibleCard"
import { Meter } from "@/components/Meter"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  AlertTriangle,
  Boxes,
  Check,
  ChevronDown,
  ChevronRight,
  Cpu,
  Download,
  ExternalLink,
  HardDrive,
  Loader2,
  Package,
  Play,
  Power,
  RefreshCw,
  RotateCw,
  SlidersHorizontal,
} from "lucide-react"

function fmtUptime(sec: number): string {
  if (!sec || sec <= 0) return "—"
  const days = Math.floor(sec / 86400)
  const hours = Math.floor((sec % 86400) / 3600)
  if (days > 0) return `${days}d ${hours}h`
  const mins = Math.floor((sec % 3600) / 60)
  return hours > 0 ? `${hours}h ${mins}m` : `${mins}m`
}

export function ProxmoxTile({
  tile,
  onOpen,
  disabled = false,
}: {
  tile: ProxmoxTileData
  onOpen: () => void
  disabled?: boolean
}) {
  const { t } = useI18n()
  const down = !tile.reachable
  return (
    <Card
      className={cn("transition-colors", !disabled && "cursor-pointer hover:bg-accent/40", down && "border-error/40")}
      onClick={() => { if (!disabled) onOpen() }}
    >
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <Boxes className="h-4 w-4" />
          <span>{t("proxmox.title")}</span>
          {tile.summary && (
            <Badge variant={tile.summary.running > 0 ? "ok" : "secondary"} className="tabular-nums">
              {t("proxmox.summaryActive", { running: tile.summary.running, total: tile.summary.total })}
            </Badge>
          )}
          <ChevronRight className="ml-auto h-4 w-4 text-muted-foreground" />
        </CardTitle>
        {tile.pveHost && (
          <CardDescription className="truncate font-mono text-xs">{tile.pveHost}</CardDescription>
        )}
      </CardHeader>
      <CardContent className="space-y-2.5">
        {down ? (
          <div className="flex gap-2 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-error" />
            <div>
              <div className="font-medium text-error">{t("common.unreachable")}</div>
              <div className="mt-0.5 text-xs text-muted-foreground">{tile.error}</div>
            </div>
          </div>
        ) : (
          <>
            {tile.mem && (
              <>
                <Meter label={t("common.ram")} usedMb={tile.mem.ramUsedMb} totalMb={tile.mem.ramTotalMb} warn={75} crit={90} />
                {tile.mem.swapTotalMb > 0 && (
                  <Meter label={t("common.swap")} usedMb={tile.mem.swapUsedMb} totalMb={tile.mem.swapTotalMb} warn={50} crit={80} />
                )}
              </>
            )}
            {tile.cpu && (
              <Meter
                label={`${t("common.cpu")} (${tile.cpu.cores}×)`}
                usedMb={tile.cpu.busyPct ?? 0}
                totalMb={100}
                warn={75}
                crit={90}
                hint={t("proxmox.loadHint", { load: tile.cpu.load1.toFixed(2) })}
                unit="percent"
              />
            )}
            {tile.volumes && tile.volumes.slice(0, 3).map((v) => (
              <Meter
                key={v.mount}
                label={v.mount}
                hint={v.device}
                usedMb={v.usedMb}
                totalMb={v.totalMb}
                warn={80}
                crit={92}
              />
            ))}
          </>
        )}
      </CardContent>
    </Card>
  )
}

function appSourceKey(
  sourceType: ProxmoxApp["sourceType"]
): "proxmox.appSourceCompose" | "proxmox.appSourceDocker" | "proxmox.appSourceOs" | "proxmox.appSourceHelper" {
  switch (sourceType) {
    case "docker-compose":
      return "proxmox.appSourceCompose"
    case "docker-container":
      return "proxmox.appSourceDocker"
    case "helper-os":
      return "proxmox.appSourceOs"
    default:
      return "proxmox.appSourceHelper"
  }
}

function ProxmoxAppRow({
  app,
  allowActions,
  onUpdateClick,
}: {
  app: ProxmoxApp
  allowActions: boolean
  onUpdateClick: (app: ProxmoxApp) => void
}) {
  const { t } = useI18n()
  const [servicesOpen, setServicesOpen] = useState(false)
  const hasServices = (app.services?.length ?? 0) > 1
  const currentLabel = app.currentVersion || t("proxmox.appUnknownVersion")
  const availLabel = app.availableVersion || (app.updateAvailable ? t("proxmox.appUpdateReady") : currentLabel)

  return (
    <div className="rounded-md border border-border/70 bg-muted/25 p-2.5 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-medium">{app.name}</span>
            <Badge variant="outline" className="text-[11px]">
              {t(appSourceKey(app.sourceType))}
            </Badge>
            {app.updateAvailable ? (
              <Badge variant="warn" className="text-[11px]">
                {t("proxmox.appUpdateReady")}
              </Badge>
            ) : app.currentVersion && app.updateSupported && !app.checkError ? (
              <Badge variant="ok" className="text-[11px]">
                {t("proxmox.appUpToDate")}
              </Badge>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
            <span>
              {t("proxmox.appCurrent")}: <span className="font-mono text-foreground">{currentLabel}</span>
            </span>
            {app.availableVersion && (
              <span>
                {t("proxmox.appAvailable")}:{" "}
                <span className={cn("font-mono", app.updateAvailable ? "font-semibold text-warning" : "text-foreground")}>
                  {availLabel}
                </span>
              </span>
            )}
            {app.updateNote && <span>{app.updateNote}</span>}
            {!app.updateNote && app.checkError && <span className="text-warning">{app.checkError}</span>}
          </div>

          {(app.urls?.length ?? 0) > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {app.urls!
                .filter((u) => /^https?:\/\//i.test(u))
                .map((url) => (
                  <a
                    key={url}
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={t("proxmox.appOpenUrl", { name: app.name, url })}
                    className="inline-flex max-w-full items-center gap-1 rounded border border-border/70 bg-background/60 px-1.5 py-0.5 font-mono text-[11px] text-primary transition-colors hover:bg-accent"
                  >
                    <ExternalLink className="h-3 w-3 shrink-0" />
                    <span className="truncate">{url}</span>
                  </a>
                ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {hasServices && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8 px-2 text-xs"
              onClick={() => setServicesOpen((v) => !v)}
            >
              {t("proxmox.appServicesBtn", { count: app.services!.length })}
              <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", servicesOpen && "rotate-180")} />
            </Button>
          )}
          {allowActions && app.updateSupported && (
            <Button
              type="button"
              size="sm"
              variant={app.updateAvailable ? "default" : "outline"}
              onClick={() => onUpdateClick(app)}
            >
              {app.updateAvailable ? <Download /> : <RefreshCw />}
              {app.updateAvailable && app.availableVersion
                ? t("proxmox.appUpdateToBtn", { version: app.availableVersion })
                : t("proxmox.appUpdateBtn")}
            </Button>
          )}
        </div>
      </div>

      {hasServices && servicesOpen && (
        <div className="grid gap-1 border-t border-border/50 pt-2 text-xs">
          {app.services!.map((svc) => (
            <div key={svc.containerName} className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
              <span className="truncate font-mono text-[11px] text-foreground">{svc.name}</span>
              <span className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
                <span>{svc.currentVersion || "—"}</span>
                {svc.updateAvailable && svc.availableVersion && (
                  <span className="font-semibold text-warning">→ {svc.availableVersion}</span>
                )}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function ProxmoxAppUpdateDialog({
  app,
  onClose,
}: {
  app: ProxmoxApp
  onClose: (didUpdate: boolean) => void
}) {
  const { t } = useI18n()
  const [phase, setPhase] = useState<"confirm" | "running" | "done">("confirm")
  const [logs, setLogs] = useState<string[]>([])
  const [result, setResult] = useState<{ ok: boolean; reason?: string; app?: ProxmoxApp } | null>(null)

  const startUpdate = async () => {
    setPhase("running")
    setLogs([])
    setResult(null)
    try {
      const res = await api.proxmoxAppUpdateStream(app.vmid, app.id, (ev) => {
        if (ev.typ === "info" || ev.typ === "log") {
          setLogs((prev) => [...prev.slice(-199), ev.line])
        }
      })
      setResult({ ok: res.ok, reason: res.reason, app: res.app })
    } catch (e) {
      setResult({ ok: false, reason: e instanceof Error ? e.message : t("proxmox.appUpdateFailed") })
    } finally {
      setPhase("done")
    }
  }

  const busy = phase === "running"
  const canConfirmVersions = Boolean(app.currentVersion && app.availableVersion && app.currentVersion !== app.availableVersion)

  return (
    <Dialog open onOpenChange={() => !busy && onClose(Boolean(result?.ok))}>
      <DialogContent className="max-h-[85dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("proxmox.appConfirmTitle", { name: app.name })}</DialogTitle>
          <DialogDescription>
            {canConfirmVersions
              ? t("proxmox.appConfirmDesc", {
                  guest: app.guestName,
                  vmid: app.vmid,
                  current: app.currentVersion,
                  available: app.availableVersion,
                })
              : t("proxmox.appConfirmDescGeneric", {
                  name: app.name,
                  guest: app.guestName,
                  vmid: app.vmid,
                })}
          </DialogDescription>
        </DialogHeader>

        {phase !== "confirm" && (
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs font-medium">
              {busy ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                  <span>{t("proxmox.appUpdating")}</span>
                </>
              ) : result?.ok ? (
                <>
                  <Check className="h-3.5 w-3.5 text-success" />
                  <span className="text-success">
                    {t("proxmox.appUpdateDone")}
                    {result.app?.currentVersion ? ` (${result.app.currentVersion})` : ""}
                  </span>
                </>
              ) : (
                <>
                  <AlertTriangle className="h-3.5 w-3.5 text-error" />
                  <span className="text-error">{result?.reason || t("proxmox.appUpdateFailed")}</span>
                </>
              )}
            </div>

            {logs.length > 0 && (
              <div className="space-y-1">
                <div className="text-[11px] font-medium text-muted-foreground">{t("proxmox.appLogOutput")}</div>
                <pre className="max-h-60 overflow-y-auto rounded-md border border-border bg-muted/40 p-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words">
                  {logs.join("\n")}
                </pre>
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2">
          {phase === "confirm" ? (
            <>
              <Button variant="outline" onClick={() => onClose(false)}>
                {t("common.cancel")}
              </Button>
              <Button onClick={startUpdate}>
                <Download /> {t("common.confirm")}
              </Button>
            </>
          ) : (
            <Button variant={result?.ok ? "default" : "outline"} disabled={busy} onClick={() => onClose(Boolean(result?.ok))}>
              {busy && <Loader2 className="animate-spin" />}
              {t("proxmox.appClose")}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function ProxmoxView({ onAddonChange }: { onAddonChange: (patch: Partial<AddonState>) => void }) {
  const { t, intlLocale } = useI18n()
  const [data, setData] = useState<ProxmoxStatusResponse | null>(null)
  const [appsData, setAppsData] = useState<ProxmoxAppsResponse | null>(null)
  const [appsBusy, setAppsBusy] = useState(true)
  const [filter, setFilter] = useState<"all" | "running" | "stopped">("all")
  const [busy, setBusy] = useState(true)
  const [err, setErr] = useState("")
  const [toast, setToast] = useState("")
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [pendingAction, setPendingAction] = useState<{ guest: ProxmoxGuest; action: "start" | "shutdown" | "reboot" } | null>(null)
  const [pendingAppUpdate, setPendingAppUpdate] = useState<ProxmoxApp | null>(null)
  const [acting, setActing] = useState(false)

  const notify = useCallback((msg: string) => {
    setToast(msg)
    setTimeout(() => setToast((cur) => (cur === msg ? "" : cur)), 3500)
  }, [])

  const refreshApps = useCallback(async (force = false) => {
    setAppsBusy(true)
    try {
      const res = await api.proxmoxApps(force)
      setAppsData(res)
    } catch {
      // App-Erkennung ist ergänzend; Hauptansicht bleibt nutzbar
    } finally {
      setAppsBusy(false)
    }
  }, [])

  const load = useCallback(async (force = false) => {
    setBusy(true)
    setErr("")
    try {
      const res = await api.proxmox(force)
      setData(res)
      if (force && res.enabled && res.reachable) {
        void refreshApps(true)
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : t("common.fetchFailed"))
    } finally {
      setBusy(false)
    }
  }, [refreshApps, t])

  useEffect(() => {
    let active = true
    api.proxmox(false)
      .then((res) => {
        if (active) setData(res)
      })
      .catch((e) => {
        if (active) setErr(e instanceof Error ? e.message : t("common.fetchFailed"))
      })
      .finally(() => {
        if (active) setBusy(false)
      })
    api.proxmoxApps(false)
      .then((res) => {
        if (active) setAppsData(res)
      })
      .catch(() => {})
      .finally(() => {
        if (active) setAppsBusy(false)
      })
    return () => {
      active = false
    }
  }, [t])

  const runGuestAction = async () => {
    if (!pendingAction) return
    setActing(true)
    setErr("")
    try {
      const { guest, action } = pendingAction
      await api.proxmoxGuest({
        node: guest.node,
        type: guest.type,
        vmid: guest.vmid,
        action,
        name: guest.name,
      })
      const verb = {
        start: t("proxmox.verbStart"),
        shutdown: t("proxmox.verbShutdown"),
        reboot: t("proxmox.verbReboot"),
      }[action]
      setPendingAction(null)
      notify(t("proxmox.guestNotice", { name: guest.name, vmid: guest.vmid, verb }))
      await load(true)
    } catch (e) {
      setErr(e instanceof Error ? e.message : t("common.actionFailed"))
      setPendingAction(null)
    } finally {
      setActing(false)
    }
  }

  const guests = (data?.guests || []).filter((g) => {
    if (filter === "running") return g.running
    if (filter === "stopped") return !g.running
    return true
  })

  const appsByVmid = new Map<number, ProxmoxApp[]>()
  for (const app of appsData?.apps || []) {
    const list = appsByVmid.get(app.vmid) || []
    list.push(app)
    appsByVmid.set(app.vmid, list)
  }
  const updatableApps = (appsData?.apps || []).filter((a) => a.updateAvailable && a.updateSupported)

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold">{t("proxmox.title")}</h1>
          <p className="text-xs text-muted-foreground">
            {data?.pveHost ? `${data.pveHost}${data.pveVersion ? ` · ${data.pveVersion}` : ""}` : t("proxmox.subtitleFallback")}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)}>
            <SlidersHorizontal /> {t("common.module")}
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

      {(err || (data && !data.reachable && data.enabled)) && (
        <Card className="border-error/40">
          <CardContent className="flex gap-2 pt-4 text-sm">
            <AlertTriangle className="h-4 w-4 shrink-0 text-error" />
            {err || data?.error || t("proxmox.unreachable")}
          </CardContent>
        </Card>
      )}

      {data && !data.enabled && (
        <Card>
          <CardContent className="space-y-3 pt-4">
            <p className="text-sm text-muted-foreground">
              {t("proxmox.disabled")}
            </p>
            {!data.lockedOff && (
              <Button size="sm" onClick={() => setSettingsOpen(true)}>
                <SlidersHorizontal /> {t("proxmox.configure")}
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      {data?.enabled && data.reachable && (
        <>
          {data.mem && (
            <CollapsibleCard
              id="pve.node"
              headerClassName="pb-2"
              contentClassName="space-y-2.5"
              title={(
                <>
                  <Cpu className="h-4 w-4" /> {t("proxmox.nodeTitle", { node: data.nodes?.[0]?.node || "pve" })}
                  {data.nodes?.[0]?.uptimeSec ? (
                    <Badge variant="outline">{t("proxmox.uptimeBadge", { uptime: fmtUptime(data.nodes[0].uptimeSec) })}</Badge>
                  ) : null}
                </>
              )}
            >
              <Meter label={t("common.ram")} usedMb={data.mem.ramUsedMb} totalMb={data.mem.ramTotalMb} warn={75} crit={90} />
              {data.mem.swapTotalMb > 0 && (
                <Meter label={t("common.swap")} usedMb={data.mem.swapUsedMb} totalMb={data.mem.swapTotalMb} warn={50} crit={80} />
              )}
              {data.cpu && (
                <Meter
                  label={t("proxmox.cpuCores", { cores: data.cpu.cores })}
                  usedMb={data.cpu.busyPct ?? 0}
                  totalMb={100}
                  warn={75}
                  crit={90}
                  hint={`${t("proxmox.loadHint", { load: data.cpu.load1.toFixed(2) })} / ${data.cpu.load5.toFixed(2)}`}
                  unit="percent"
                />
              )}
            </CollapsibleCard>
          )}

          {(data.storages?.length ?? 0) > 0 && (
            <CollapsibleCard
              id="pve.storages"
              headerClassName="pb-2"
              contentClassName="space-y-2.5"
              title={<><HardDrive className="h-4 w-4" /> {t("proxmox.storagesTitle", { count: data.storages!.length })}</>}
            >
              {data.storages!.map((st) => (
                <Meter
                  key={st.id}
                  label={st.storage}
                  hint={`${st.plugin}${st.shared ? t("proxmox.sharedStorage") : ""}`}
                  usedMb={st.usedMb}
                  totalMb={st.totalMb}
                  warn={80}
                  crit={92}
                />
              ))}
            </CollapsibleCard>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" variant={filter === "all" ? "default" : "outline"} onClick={() => setFilter("all")}>
                {t("proxmox.filterAll", { count: data.summary?.total ?? 0 })}
              </Button>
              <Button size="sm" variant={filter === "running" ? "default" : "outline"} onClick={() => setFilter("running")}>
                {t("proxmox.filterRunning", { count: data.summary?.running ?? 0 })}
              </Button>
              <Button size="sm" variant={filter === "stopped" ? "default" : "outline"} onClick={() => setFilter("stopped")}>
                {t("proxmox.filterStopped", { count: data.summary?.stopped ?? 0 })}
              </Button>
            </div>
            <Button size="sm" variant="outline" onClick={() => refreshApps(true)} disabled={appsBusy}>
              <RefreshCw className={cn(appsBusy && "animate-spin")} /> {t("proxmox.appsRefresh")}
            </Button>
          </div>

          {updatableApps.length > 0 && (
            <Card className="border-warning/40 bg-warning/5">
              <CardContent className="flex flex-wrap items-center justify-between gap-2 pt-4">
                <div className="flex items-center gap-2 text-sm font-medium text-warning">
                  <Package className="h-4 w-4 shrink-0" />
                  <span>
                    {updatableApps.length === 1
                      ? t("proxmox.appsUpdateBadge", { count: 1 })
                      : t("proxmox.appsUpdatesBanner", { count: updatableApps.length })}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {updatableApps.map((app) => (
                    <Button
                      key={`${app.vmid}:${app.id}`}
                      size="sm"
                      variant="outline"
                      disabled={data.allowActions === false}
                      onClick={() => setPendingAppUpdate(app)}
                    >
                      <Download />
                      <span>{app.name}</span>
                      {app.availableVersion && (
                        <span className="font-mono text-xs text-warning">{app.availableVersion}</span>
                      )}
                    </Button>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}

          <div className="grid gap-2.5">
            {guests.map((g) => {
              const guestApps = g.type === "lxc" ? (appsByVmid.get(g.vmid) || []) : []
              const guestUpdateCount = guestApps.filter((a) => a.updateAvailable && a.updateSupported).length
              return (
              <CollapsibleCard
                key={g.id}
                id={`pve.guest.${g.id}`}
                className={cn(!g.running && "opacity-75")}
                headerClassName="pb-2"
                contentClassName="space-y-2.5"
                title={(
                  <>
                    <span className="text-base">{g.name}</span>
                    <Badge variant={g.running ? "ok" : "secondary"}>
                      {g.running ? t("common.running") : t("common.stopped")}
                    </Badge>
                    <Badge variant="outline" className="font-mono">
                      {g.type.toUpperCase()} {g.vmid}
                    </Badge>
                    {guestUpdateCount > 0 && (
                      <Badge variant="warn">
                        {guestUpdateCount === 1
                          ? t("proxmox.appsUpdateBadge", { count: 1 })
                          : t("proxmox.appsUpdatesBadge", { count: guestUpdateCount })}
                      </Badge>
                    )}
                    {g.running && g.uptimeSec > 0 && (
                      <span className="text-xs font-normal text-muted-foreground">
                        {fmtUptime(g.uptimeSec)}
                      </span>
                    )}
                  </>
                )}
                description={g.tags.length > 0 ? (
                  <span className="flex flex-wrap gap-1 pt-0.5">
                    {g.tags.map((tag) => (
                      <Badge key={tag} variant="secondary" className="text-[11px]">
                        {tag}
                      </Badge>
                    ))}
                  </span>
                ) : undefined}
              >
                {g.running ? (
                  <div className="grid gap-2.5 sm:grid-cols-3">
                    <Meter label={`${t("common.cpu")} (${g.maxCpu}×)`} usedMb={g.cpuPct} totalMb={100} warn={75} crit={90} unit="percent" />
                    <Meter label={t("common.ram")} usedMb={g.memUsedMb} totalMb={g.memTotalMb} warn={80} crit={92} />
                    <Meter label={t("common.disk")} usedMb={g.diskUsedMb} totalMb={g.diskTotalMb} warn={80} crit={92} />
                  </div>
                ) : (
                  <div className="text-xs text-muted-foreground">
                    {t("proxmox.assigned", {
                      cpus: g.maxCpu,
                      ram: fmtMb(g.memTotalMb, intlLocale),
                      disk: fmtMb(g.diskTotalMb, intlLocale),
                    })}
                  </div>
                )}

                {g.type === "lxc" && (guestApps.length > 0 || (g.running && appsBusy && !appsData)) && (
                  <div className="space-y-1.5 border-t border-border/50 pt-2">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                      <Package className="h-3.5 w-3.5" />
                      <span>{t("proxmox.appsTitle")}</span>
                      {appsBusy && <Loader2 className="h-3 w-3 animate-spin" />}
                    </div>
                    {guestApps.length > 0 ? (
                      <div className="space-y-1.5">
                        {guestApps.map((app) => (
                          <ProxmoxAppRow
                            key={app.id}
                            app={app}
                            allowActions={data.allowActions !== false}
                            onUpdateClick={setPendingAppUpdate}
                          />
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground">{t("proxmox.appsLoading")}</p>
                    )}
                  </div>
                )}

                {data.allowActions !== false && (
                  <div className="flex flex-wrap gap-2">
                    {!g.running ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setPendingAction({ guest: g, action: "start" })}
                      >
                        <Play /> {t("proxmox.start")}
                      </Button>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setPendingAction({ guest: g, action: "reboot" })}
                        >
                          <RotateCw /> {t("proxmox.reboot")}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setPendingAction({ guest: g, action: "shutdown" })}
                        >
                          <Power /> {t("proxmox.shutdown")}
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </CollapsibleCard>
              )
            })}
          </div>
        </>
      )}

      {pendingAction && (
        <Dialog open onOpenChange={() => !acting && setPendingAction(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {pendingAction.guest.name} ({pendingAction.guest.type.toUpperCase()} {pendingAction.guest.vmid})
              </DialogTitle>
              <DialogDescription>
                {pendingAction.action === "start"
                  ? t("proxmox.confirmStart")
                  : pendingAction.action === "reboot"
                    ? t("proxmox.confirmReboot")
                    : t("proxmox.confirmShutdown")}
              </DialogDescription>
            </DialogHeader>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setPendingAction(null)} disabled={acting}>
                {t("common.cancel")}
              </Button>
              <Button
                variant={pendingAction.action === "shutdown" ? "destructive" : "default"}
                onClick={runGuestAction}
                disabled={acting}
              >
                {acting && <Loader2 className="animate-spin" />} {t("common.confirm")}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {pendingAppUpdate && (
        <ProxmoxAppUpdateDialog
          app={pendingAppUpdate}
          onClose={(didUpdate) => {
            const name = pendingAppUpdate.name
            setPendingAppUpdate(null)
            if (didUpdate) {
              notify(t("proxmox.appUpdateNotice", { name }))
              void refreshApps(true)
              void load(true)
            }
          }}
        />
      )}

      {settingsOpen && (
        <ProxmoxSettingsDialog
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          onSaved={(next) => {
            setSettingsOpen(false)
            onAddonChange({ proxmox: next })
            notify(t("proxmox.configSaved"))
            void load(true)
          }}
        />
      )}
    </div>
  )
}

export function ProxmoxSettingsDialog({
  open,
  onOpenChange,
  onSaved,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  onSaved: (next: ProxmoxAddonState) => void
}) {
  const { t } = useI18n()
  const [enabled, setEnabled] = useState(false)
  const [host, setHost] = useState("")
  const [user, setUser] = useState("root")
  const [allowActions, setAllowActions] = useState(true)
  const [lockedOff, setLockedOff] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState("")

  useEffect(() => {
    if (!open) return
    let active = true
    api.addons()
      .then((res) => {
        if (!active) return
        const p = res.proxmox
        if (p) {
          setEnabled(p.enabled)
          setHost(p.host || "")
          setUser(p.user || "root")
          setAllowActions(p.allowActions !== false)
          setLockedOff(Boolean(p.lockedOff))
        }
      })
      .catch((e) => {
        if (active) setErr(e instanceof Error ? e.message : t("proxmox.loadSettingsFailed"))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [open, t])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErr("")
    setBusy(true)
    try {
      const r = await api.proxmoxConfig({ enabled, host, user, allowActions })
      onSaved(r.config)
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : t("common.saveFailed"))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("proxmox.settingsTitle")}</DialogTitle>
          <DialogDescription>
            {t("proxmox.settingsDesc")}
          </DialogDescription>
        </DialogHeader>
        {loading ? (
          <Loader2 className="mx-auto my-4 h-5 w-5 animate-spin text-muted-foreground" />
        ) : (
          <form onSubmit={submit} className="space-y-3">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={enabled} disabled={lockedOff} onCheckedChange={(v) => setEnabled(Boolean(v))} />
              <span>{t("proxmox.enableInBrand", { brand: BRAND.brandName })}</span>
            </label>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">{t("endpoints.hostLabel")}</label>
              <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder={t("proxmox.hostPlaceholder")} />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">{t("endpoints.sshUserLabel")}</label>
              <Input value={user} onChange={(e) => setUser(e.target.value)} placeholder={"root"} />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={allowActions} onCheckedChange={(v) => setAllowActions(Boolean(v))} />
              <span>{t("proxmox.allowActionsLabel")}</span>
            </label>
            {err && <p className="text-xs text-error">{err}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
              <Button type="submit" disabled={busy || lockedOff}>
                {busy && <Loader2 className="animate-spin" />} {t("common.save")}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
