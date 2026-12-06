import { useState } from "react"
import {
  api,
  type AppUpdateEvent,
  type AppUpdateResult,
  type HostAppsResponse,
  type ManagedApp,
} from "@/lib/api"
import { useI18n } from "@/i18n/core"
import { cn } from "@/lib/utils"
import { CollapsibleCard } from "@/components/CollapsibleCard"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Download,
  ExternalLink,
  Loader2,
  Package,
  RefreshCw,
} from "lucide-react"

function appSourceKey(
  sourceType: ManagedApp["sourceType"]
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

export function AppRow({
  app,
  allowActions,
  onUpdateClick,
}: {
  app: ManagedApp
  allowActions: boolean
  onUpdateClick: (app: ManagedApp) => void
}) {
  const { t } = useI18n()
  const [servicesOpen, setServicesOpen] = useState(false)
  const hasServices = (app.services?.length ?? 0) > 1
  const currentLabel = app.currentVersion || t("proxmox.appUnknownVersion")
  const availLabel = app.availableVersion || (app.updateAvailable ? t("proxmox.appUpdateReady") : currentLabel)

  const serviceUrlOwners = new Map<string, string>()
  const servicesWithUrls = (app.services ?? []).filter((s) => (s.urls?.length ?? 0) > 0)
  if (servicesWithUrls.length > 1) {
    for (const svc of servicesWithUrls) {
      for (const u of svc.urls ?? []) {
        if (!serviceUrlOwners.has(u)) serviceUrlOwners.set(u, svc.name)
      }
    }
  }

  return (
    <div className={cn("rounded-md border border-border/70 bg-muted/25 p-2.5 space-y-2", !app.running && "opacity-75")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-medium">{app.name}</span>
            <Badge variant="outline" className="text-[11px]">
              {t(appSourceKey(app.sourceType))}
            </Badge>
            {!app.running && (
              <Badge variant="secondary" className="text-[11px]">
                {t("common.stopped")}
              </Badge>
            )}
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
                .map((url) => {
                  const owner = serviceUrlOwners.get(url)
                  return (
                    <a
                      key={url}
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={t("proxmox.appOpenUrl", { name: owner ? `${app.name} (${owner})` : app.name, url })}
                      className="inline-flex max-w-full items-center gap-1 rounded border border-border/70 bg-background/60 px-1.5 py-0.5 font-mono text-[11px] text-primary transition-colors hover:bg-accent"
                    >
                      <ExternalLink className="h-3 w-3 shrink-0" />
                      {owner && <span className="shrink-0 text-muted-foreground">{owner} ·</span>}
                      <span className="truncate">{url}</span>
                    </a>
                  )
                })}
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
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="truncate font-mono text-[11px] text-foreground">{svc.name}</span>
                {(svc.urls ?? [])
                  .filter((u) => /^https?:\/\//i.test(u))
                  .map((url) => (
                    <a
                      key={url}
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 font-mono text-[11px] text-primary hover:underline"
                    >
                      <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                      <span>{url}</span>
                    </a>
                  ))}
              </div>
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

export function AppUpdateDialog<TApp extends ManagedApp>({
  app,
  targetLabel,
  onRunUpdate,
  onClose,
}: {
  app: TApp
  targetLabel: string
  onRunUpdate: (onEvent: (ev: AppUpdateEvent) => void) => Promise<AppUpdateResult<TApp>>
  onClose: (didUpdate: boolean, updatedName?: string) => void
}) {
  const { t } = useI18n()
  const [phase, setPhase] = useState<"confirm" | "running" | "done">("confirm")
  const [logs, setLogs] = useState<string[]>([])
  const [result, setResult] = useState<{ ok: boolean; reason?: string; app?: TApp } | null>(null)

  const startUpdate = async () => {
    setPhase("running")
    setLogs([])
    setResult(null)
    try {
      const res = await onRunUpdate((ev) => {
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
    <Dialog open onOpenChange={() => !busy && onClose(Boolean(result?.ok), app.name)}>
      <DialogContent className="max-h-[85dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("proxmox.appConfirmTitle", { name: app.name })}</DialogTitle>
          <DialogDescription>
            {canConfirmVersions
              ? t("apps.confirmDesc", {
                  target: targetLabel,
                  current: app.currentVersion,
                  available: app.availableVersion,
                })
              : t("apps.confirmDescGeneric", {
                  name: app.name,
                  target: targetLabel,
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
            <Button variant={result?.ok ? "default" : "outline"} disabled={busy} onClick={() => onClose(Boolean(result?.ok), app.name)}>
              {busy && <Loader2 className="animate-spin" />}
              {t("proxmox.appClose")}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function HostAppsSection({
  host,
  hostName,
  allowActions,
  appsData,
  appsBusy,
  onRefresh,
  onUpdated,
}: {
  host: string
  hostName: string
  allowActions: boolean
  appsData: HostAppsResponse | null
  appsBusy: boolean
  onRefresh: () => void
  onUpdated: () => void
}) {
  const { t } = useI18n()
  const [filter, setFilter] = useState<"all" | "running" | "stopped">("all")
  const [pendingUpdate, setPendingUpdate] = useState<ManagedApp | null>(null)
  const [notice, setNotice] = useState("")

  const allApps = appsData?.apps ?? []
  if (allApps.length === 0) return null

  const runningCount = allApps.filter((a) => a.running).length
  const stoppedCount = allApps.length - runningCount
  const updatableApps = allApps.filter((a) => a.updateAvailable && a.updateSupported)
  const showFilters = runningCount > 0 && stoppedCount > 0

  const visibleApps = allApps.filter((a) => {
    if (filter === "running") return a.running
    if (filter === "stopped") return !a.running
    return true
  })

  return (
    <>
      <CollapsibleCard
        id={`host.${host}.apps`}
        title={
          <>
            <Package className="h-4 w-4" />
            <span>{t("host.appsTitle")}</span>
            <Badge variant="secondary" className="tabular-nums">{allApps.length}</Badge>
            {updatableApps.length > 0 && (
              <Badge variant="warn" className="tabular-nums">
                {updatableApps.length === 1
                  ? t("proxmox.appsUpdateBadge", { count: 1 })
                  : t("proxmox.appsUpdatesBadge", { count: updatableApps.length })}
              </Badge>
            )}
          </>
        }
        contentClassName="space-y-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {showFilters && (
              <>
                <Button size="sm" variant={filter === "all" ? "default" : "outline"} onClick={() => setFilter("all")}>
                  {t("proxmox.filterAll", { count: allApps.length })}
                </Button>
                <Button size="sm" variant={filter === "running" ? "default" : "outline"} onClick={() => setFilter("running")}>
                  {t("proxmox.filterRunning", { count: runningCount })}
                </Button>
                <Button size="sm" variant={filter === "stopped" ? "default" : "outline"} onClick={() => setFilter("stopped")}>
                  {t("proxmox.filterStopped", { count: stoppedCount })}
                </Button>
              </>
            )}
          </div>
          <Button size="sm" variant="outline" onClick={onRefresh} disabled={appsBusy}>
            <RefreshCw className={cn(appsBusy && "animate-spin")} /> {t("proxmox.appsRefresh")}
          </Button>
        </div>

        {notice && (
          <div className="flex items-center gap-2 rounded-md border border-success/40 bg-success/10 px-3 py-2 text-xs text-success">
            <Check className="h-3.5 w-3.5 shrink-0" />
            <span>{notice}</span>
          </div>
        )}

        {updatableApps.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning/5 p-2.5">
            <div className="flex items-center gap-2 text-xs font-medium text-warning">
              <Package className="h-4 w-4 shrink-0" />
              <span>
                {updatableApps.length === 1
                  ? t("proxmox.appsUpdateBadge", { count: 1 })
                  : t("proxmox.appsUpdatesBanner", { count: updatableApps.length })}
              </span>
            </div>
            {allowActions && (
              <div className="flex flex-wrap gap-1.5">
                {updatableApps.slice(0, 6).map((app) => (
                  <Button
                    key={app.id}
                    size="sm"
                    variant="outline"
                    onClick={() => setPendingUpdate(app)}
                  >
                    <Download />
                    <span>{app.name}</span>
                    {app.availableVersion && (
                      <span className="font-mono text-xs text-warning">{app.availableVersion}</span>
                    )}
                  </Button>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="space-y-1.5">
          {visibleApps.map((app) => (
            <AppRow
              key={app.id}
              app={app}
              allowActions={allowActions}
              onUpdateClick={setPendingUpdate}
            />
          ))}
        </div>
      </CollapsibleCard>

      {pendingUpdate && (
        <AppUpdateDialog
          app={pendingUpdate}
          targetLabel={hostName}
          onRunUpdate={(onEvent) => api.hostAppUpdateStream(host, pendingUpdate.id, onEvent)}
          onClose={(didUpdate, updatedName) => {
            setPendingUpdate(null)
            if (didUpdate) {
              if (updatedName) setNotice(t("proxmox.appUpdateNotice", { name: updatedName }))
              onUpdated()
            }
          }}
        />
      )}
    </>
  )
}
